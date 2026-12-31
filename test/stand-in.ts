// A git host for tests and for looking at the panel: it answers as Gitea does, and keeps what it is given in memory.

type Raw = Record<string, any>

export type StandIn = ReturnType<typeof standIn>

export function standIn({ owner = "me", repo = "app", account = "bot" } = {}) {
  const issues: Raw[] = []
  const pulls: Raw[] = []
  const comments = new Map<number, Raw[]>()
  const reviews = new Map<number, Raw[]>()
  const writers = new Set([owner, account])
  const branches = new Map<string, string>()
  const checks = new Map<string, Raw[]>()
  const patches = new Map<number, string>()
  const posted: { method: string; path: string; body: any }[] = []
  let ids = 1000
  let base = "http://host"

  const at = () => `${base}/${owner}/${repo}`
  const day = (n: number) => new Date(Date.parse("2026-12-20T00:00:00Z") + n * 3_600_000).toISOString()

  const host = {
    owner,
    repo,
    issues,
    pulls,
    posted,
    writers,
    branches,
    checks,
    comments: (number: number) => comments.get(number) ?? [],
    reviews: (number: number) => reviews.get(number) ?? [],
    issue(number: number, title: string, { body = "", author = "stranger", labels = [] as string[], said = [] as [string, string][] } = {}) {
      issues.push({ id: ++ids, number, title, body, user: { login: author }, labels: labels.map((name) => ({ name })), created_at: day(number), state: "open" })
      comments.set(number, said.map(([login, text]) => ({ id: ++ids, user: { login }, body: text, created_at: day(number + 1) })))
      return host
    },
    pull(number: number, title: string, { head = `head${number}`, branch = `topic-${number}`, body = "", author = "stranger", patch = "", mergeable = true, from = `${owner}/${repo}` } = {}) {
      const lines = (sign: string) => patch.split("\n").filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length
      pulls.push({ id: ++ids, number, title, body, user: { login: author }, labels: [], created_at: day(number), state: "open", draft: false, mergeable, changed_files: patch ? 1 : 0, additions: lines("+"), deletions: lines("-"), head: { ref: branch, sha: head, repo: { full_name: from } }, base: { ref: "main", sha: "base" } })
      if (from === `${owner}/${repo}`) branches.set(branch, head)
      comments.set(number, [])
      reviews.set(number, [])
      if (patch) patches.set(number, patch)
      return host
    },
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      base = url.origin
      const path = url.pathname.replace(/^\/api\/v1\//, "")
      const body = request.method === "GET" ? undefined : ((await request.json().catch(() => undefined)) as any)
      if (request.method !== "GET") posted.push({ method: request.method, path, body })
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
      const missing = () => json({ message: "Not found" }, 404)
      const page = Number(url.searchParams.get("page") ?? 1)
      const paged = (rows: Raw[]) => json(page > 1 ? [] : rows)
      const prefix = `repos/${owner}/${repo}`
      if (path === "user") return json({ login: account })
      if (!path.startsWith(prefix)) return missing()
      const rest = path.slice(prefix.length + 1)
      const issueRow = (row: Raw) => ({ ...row, html_url: `${at()}/issues/${row.number}` })
      const pullRow = (row: Raw) => ({ ...row, html_url: `${at()}/pulls/${row.number}` })
      let found: RegExpMatchArray | null
      if (!rest) return json({ default_branch: "main", allow_merge_commits: true })
      if (rest === "issues" && request.method === "GET") return paged(issues.filter((row) => row.state === "open").map(issueRow))
      if (rest === "issues") {
        const number = Math.max(0, ...issues.map((row) => row.number), ...pulls.map((row) => row.number)) + 1
        host.issue(number, body.title, { body: body.body, author: account })
        return json(issueRow(issues.at(-1)!), 201)
      }
      if ((found = rest.match(/^issues\/(\d+)$/))) {
        const row = issues.find((item) => item.number === Number(found![1]))
        if (!row) return missing()
        if (request.method === "PATCH") Object.assign(row, body)
        return json(issueRow(row))
      }
      if ((found = rest.match(/^issues\/(\d+)\/comments$/))) {
        const number = Number(found[1])
        const list = comments.get(number) ?? []
        if (request.method === "GET") return paged(list)
        const id = ++ids
        const made = { id, user: { login: account }, body: body.body, created_at: day(number + 2), html_url: `${at()}/${pulls.some((p) => p.number === number) ? "pulls" : "issues"}/${number}#issuecomment-${id}` }
        comments.set(number, [...list, made])
        return json(made, 201)
      }
      if (rest === "pulls" && request.method === "POST") {
        const number = Math.max(0, ...issues.map((row) => row.number), ...pulls.map((row) => row.number)) + 1
        host.pull(number, body.title, { body: body.body, branch: body.head, author: account })
        return json(pullRow(pulls.at(-1)!), 201)
      }
      if (rest === "pulls") return paged(pulls.filter((row) => row.state === "open").map(pullRow))
      if ((found = rest.match(/^pulls\/(\d+)(\.diff)?$/))) {
        const row = pulls.find((item) => item.number === Number(found![1]))
        if (!row) return missing()
        if (found[2]) return new Response(patches.get(row.number) ?? "")
        if (request.method === "PATCH") Object.assign(row, body)
        return json(pullRow(row))
      }
      if ((found = rest.match(/^pulls\/(\d+)\/files$/))) {
        const patch = patches.get(Number(found[1])) ?? ""
        const { additions, deletions } = pulls.find((item) => item.number === Number(found![1]))!
        return paged([...patch.matchAll(/^diff --git a\/(\S+)/gm)].map((match) => ({ filename: match[1], status: "changed", additions, deletions })))
      }
      if ((found = rest.match(/^pulls\/(\d+)\/reviews$/))) {
        const number = Number(found[1])
        const list = reviews.get(number) ?? []
        if (request.method === "GET") return paged(list)
        const id = ++ids
        const made = { id, user: { login: account }, state: body.event, body: body.body, comments: body.comments, comments_count: body.comments?.length ?? 0, html_url: `${at()}/pulls/${number}#issuecomment-${id}`, submitted_at: day(number + 3) }
        reviews.set(number, [...list, made])
        return json(made, 201)
      }
      if ((found = rest.match(/^pulls\/(\d+)\/reviews\/(\d+)\/comments$/))) return paged([])
      if ((found = rest.match(/^commits\/([^/]+)\/status$/))) return json({ statuses: page > 1 ? [] : (checks.get(found[1]!) ?? []) })
      if (rest.startsWith("branches/")) {
        const name = decodeURIComponent(rest.slice(9))
        if (name !== "main" && !branches.has(name)) return missing()
        return json({ name, user_can_merge: true, commit: { id: branches.get(name) ?? "base" } })
      }
      if ((found = rest.match(/^collaborators\/([^/]+)\/permission$/))) return json({ permission: writers.has(decodeURIComponent(found[1]!)) ? "write" : "read" })
      return missing()
    },
  }
  return host
}
