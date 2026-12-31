import { apiOf, parsePr, type Context } from "../forge.js"
import * as gitea from "../gitea.js"
import { ForgeError, type ForgeApi } from "./http.js"

// What a merge by the board waits for, so that a check that has not reported yet is not taken for one that does not exist.

/** A check the base branch requires, and whether a reported check is it. */
export type Required = { name: string; matches: (check: string) => boolean }

/**
 * How far back checks are looked for: the pull requests last merged into the base branch, the commits of this one from both
 * ends, and where neither shows a check, the newest commits of the base branch.
 */
const OTHERS = 5
const BASE = 3
const EARLIER = 5

type Raw = Record<string, any>

const path = (branch: string) => branch.split("/").map(encodeURIComponent).join("/")
const project = (owner: string, repo: string) => `projects/${encodeURIComponent(`${owner}/${repo}`)}`
const none = (error: unknown) => {
  if (error instanceof ForgeError && error.status === 404) return undefined
  throw error
}

/** Empty when the host names none, as GitLab does: there the pipeline as a whole is what has to pass. */
export async function requiredChecks(context: Context, url: string, base: string): Promise<Required[]> {
  const ref = parsePr(url)
  const api = apiOf(context, ref)
  const repo = `repos/${ref.owner}/${ref.repo}`
  if (ref.kind === "gitlab") return []
  const branch = await api.rest("GET", `${repo}/branches/${path(base)}`)
  if (ref.kind === "gitea") return branch.enable_status_check ? ((branch.status_check_contexts ?? []) as string[]).map((name) => ({ name, matches: (check) => gitea.glob(name).test(check) })) : []
  const classic = branch.protection?.required_status_checks
  // Rulesets are not part of the branch's protection. An older server has no such list.
  const rules: Raw[] = (await api.rest("GET", `${repo}/rules/branches/${path(base)}?per_page=100`).catch(none)) ?? []
  const names = new Set<string>([
    ...(classic?.contexts ?? []),
    ...((classic?.checks ?? []) as Raw[]).map((check) => check.context),
    ...rules.filter((rule) => rule.type === "required_status_checks").flatMap((rule) => ((rule.parameters?.required_status_checks ?? []) as Raw[]).map((check) => check.context)),
  ])
  return [...names].map((name) => ({ name, matches: (check) => check === name }))
}

async function checkNames(api: ForgeApi, url: string, sha: string): Promise<string[]> {
  const ref = parsePr(url)
  const repo = `repos/${ref.owner}/${ref.repo}`
  if (ref.kind === "gitea") return (await gitea.readChecks(api, ref, sha)).map((check) => check.name)
  if (ref.kind === "gitlab") {
    const rows: Raw[] = await api.rest("GET", `${project(ref.owner, ref.repo)}/repository/commits/${sha}/statuses?per_page=100`)
    return rows.filter((row) => !["manual", "skipped"].includes(row.status)).map((row) => String(row.name))
  }
  const [runs, statuses] = await Promise.all([api.rest("GET", `${repo}/commits/${sha}/check-runs?per_page=100`), api.rest("GET", `${repo}/commits/${sha}/status?per_page=100`)])
  return [...((runs.check_runs ?? []) as Raw[]).map((run) => String(run.name)), ...((statuses.statuses ?? []) as Raw[]).map((status) => String(status.context))]
}

/**
 * The names of the checks that pull requests had: those last merged into `base`, and this one before `head`; and those of
 * the newest commits of `base`. `baseOnly` are the ones no pull request had: a deployment, say, or a job whose paths none of
 * them touched. Which of the two cannot be told from here.
 */
export async function knownChecks(context: Context, url: string, base: string, head: string, seen: string[] = []): Promise<{ names: string[]; baseOnly: string[] }> {
  const ref = parsePr(url)
  const api = apiOf(context, ref)
  const repo = `repos/${ref.owner}/${ref.repo}`
  const [bases, pulls, merged] =
    ref.kind === "gitlab"
      ? [
          `${project(ref.owner, ref.repo)}/repository/commits?ref_name=${encodeURIComponent(base)}&per_page=${BASE}`,
          `${project(ref.owner, ref.repo)}/merge_requests/${ref.number}/commits?per_page=100`,
          `${project(ref.owner, ref.repo)}/merge_requests?state=merged&target_branch=${encodeURIComponent(base)}&order_by=updated_at&per_page=${OTHERS + 1}`,
        ]
      : ref.kind === "gitea"
        ? [`${repo}/commits?sha=${encodeURIComponent(base)}&limit=${BASE}`, `${repo}/pulls/${ref.number}/commits?limit=50`, `${repo}/pulls?state=closed&sort=recentupdate&limit=30`]
        : [`${repo}/commits?sha=${encodeURIComponent(base)}&per_page=${BASE}`, `${repo}/pulls/${ref.number}/commits?per_page=100`, `${repo}/pulls?state=closed&base=${encodeURIComponent(base)}&sort=updated&direction=desc&per_page=30`]
  const rows = async (from: string) => (await api.rest("GET", from)) as Raw[]
  const shas = async (from: string) => (await rows(from)).map((row) => String(row.sha ?? row.id))
  const own = (await shas(pulls)).filter((sha) => sha !== head)
  // GitLab lists only what was asked for; the others list every closed one.
  const others = (await rows(merged))
    .filter((row) => ref.kind === "gitlab" || ((row.merged === true || !!row.merged_at) && row.base?.ref === base))
    .filter((row) => Number(row.iid ?? row.number) !== ref.number)
    .slice(0, OTHERS)
    .map((row) => String(row.head?.sha ?? row.sha))
  const read = async (commits: string[]) => {
    const names = new Set<string>()
    for (const sha of new Set(commits)) {
      // A head that was pushed over may be gone from the host.
      if (sha !== head) for (const name of (await checkNames(api, url, sha).catch(none)) ?? []) names.add(name)
    }
    return names
  }
  const had = await read([...others, ...(own.length > 2 * EARLIER ? [...own.slice(0, EARLIER), ...own.slice(-EARLIER)] : own), ...seen])
  const baseOnly = [...(await read((await shas(bases)).slice(0, BASE)))].filter((name) => !had.has(name))
  return { names: [...had, ...baseOnly].sort(), baseOnly }
}
