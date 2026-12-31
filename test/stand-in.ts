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
  /** The commits of a branch, or of the pull request "#7". */
  const history = new Map<string, string[]>()
  const protectedBranches = new Set<string>()
  const patches = new Map<number, string>()
  const timeline = new Map<number, Raw[]>()
  const posted: { method: string; path: string; body: any }[] = []
  let ids = 1000
  let base = "http://host"
  /** The host refuses to say who may write. */
  let secretive = false
  /** What the branch endpoint says about main, and whether the account may push. */
  const branch: Raw = { name: "main", user_can_merge: true }
  const merging: { push: boolean; refuse?: string; before?: () => unknown; lost?: boolean } = { push: true }
  let hidden = false
  /** Requests under the repository that match are answered with a 502. */
  const broken: { path?: RegExp } = {}

  const at = () => `${base}/${owner}/${repo}`
  const day = (n: number) => new Date(Date.parse("2026-12-20T00:00:00Z") + n * 3_600_000).toISOString()

  const host = {
    owner,
    repo,
    issues,
    pulls,
    posted,
    writers,
    keepWritersSecret: () => void (secretive = true),
    keepPrivate: () => void (hidden = true),
    branches,
    checks,
    history,
    protectedBranches,
    branch,
    /** What happens at a merge: `before` runs first, `refuse` is the host's no, `lost` merges and answers with an error. */
    merging,
    broken,
    comments: (number: number) => comments.get(number) ?? [],
    reviews: (number: number) => reviews.get(number) ?? [],
    issue(number: number, title: string, { body = "", author = "stranger", labels = [] as string[], said = [] as [string, string][], created = day(number) } = {}) {
      issues.push({ id: ++ids, number, title, body, user: { login: author }, labels: labels.map((name) => ({ name })), created_at: created, state: "open" })
      comments.set(number, said.map(([login, text]) => ({ id: ++ids, user: { login }, body: text, created_at: day(number + 1) })))
      return host
    },
    pull(number: number, title: string, { head = `head${number}`, branch = `topic-${number}`, body = "", author = "stranger", patch = "", mergeable = true, from = `${owner}/${repo}`, created = day(number) } = {}) {
      const lines = (sign: string) => patch.split("\n").filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length
      pulls.push({ id: ++ids, number, title, body, user: { login: author }, labels: [], created_at: created, state: "open", draft: false, mergeable, changed_files: patch ? 1 : 0, additions: lines("+"), deletions: lines("-"), head: { ref: branch, sha: head, repo: { full_name: from } }, base: { ref: "main", sha: "base" } })
      if (from === `${owner}/${repo}`) branches.set(branch, head)
      comments.set(number, [])
      reviews.set(number, [])
      if (patch) patches.set(number, patch)
      return host
    },
    /** Someone adds a label now, as the host records it. */
    label(number: number, name: string, by = owner) {
      const row = [...issues, ...pulls].find((item) => item.number === number)!
      if (!row.labels.some((label: Raw) => label.name === name)) row.labels.push({ name })
      row.updated_at = new Date().toISOString()
      timeline.set(number, [...(timeline.get(number) ?? []), { id: ++ids, type: "label", body: "1", label: { name }, user: { login: by }, created_at: row.updated_at }])
      return host
    },
    /** Someone writes a comment now. */
    say(number: number, by: string, body: string) {
      comments.set(number, [...(comments.get(number) ?? []), { id: ++ids, user: { login: by }, body, created_at: new Date().toISOString() }])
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
      if (broken.path?.test(rest)) return json({ message: "Bad gateway" }, 502)
      const issueRow = (row: Raw) => ({ ...row, html_url: `${at()}/issues/${row.number}` })
      const pullRow = (row: Raw) => ({ ...row, html_url: `${at()}/pulls/${row.number}` })
      let found: RegExpMatchArray | null
      if (!rest) return json({ default_branch: "main", allow_merge_commits: true, private: hidden, permissions: { push: merging.push } })
      if (rest === "issues" && request.method === "GET") {
        const open = issues.filter((row) => row.state === "open").map(issueRow)
        // With `since` and no type it lists pull requests too, as Gitea does.
        const since = url.searchParams.get("since")
        if (!since) return paged(open)
        const also = url.searchParams.get("type") ? [] : pulls.filter((row) => row.state === "open").map((row) => ({ ...pullRow(row), pull_request: {} }))
        return paged([...open, ...also].filter((row: Raw) => String(row.updated_at ?? row.created_at) >= since))
      }
      if (rest === "issues/comments") {
        const since = url.searchParams.get("since") ?? ""
        return paged(
          [...comments].flatMap(([number, list]) => {
            const request = pulls.some((row) => row.number === number)
            const address = `${at()}/${request ? "pulls" : "issues"}/${number}`
            return list.filter((row) => row.created_at >= since).map((row) => ({ html_url: `${address}#issuecomment-${row.id}`, ...row, issue_url: request ? "" : address, pull_request_url: request ? address : "" }))
          }),
        )
      }
      if ((found = rest.match(/^issues\/(\d+)\/timeline$/))) return paged((timeline.get(Number(found[1])) ?? []).filter((row) => row.created_at >= (url.searchParams.get("since") ?? "")))
      if (rest === "issues") {
        const number = Math.max(0, ...issues.map((row) => row.number), ...pulls.map((row) => row.number)) + 1
        host.issue(number, body.title, { body: body.body, author: account, created: new Date().toISOString() })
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
        host.pull(number, body.title, { body: body.body, branch: body.head, author: account, created: new Date().toISOString() })
        return json(pullRow(pulls.at(-1)!), 201)
      }
      if (rest === "pulls") return paged(pulls.filter((row) => row.state === (url.searchParams.get("state") === "closed" ? "closed" : "open")).map(pullRow))
      if ((found = rest.match(/^pulls\/(\d+)(\.diff)?$/))) {
        const row = pulls.find((item) => item.number === Number(found![1]))
        if (!row) return missing()
        if (found[2]) return new Response(patches.get(row.number) ?? "")
        if (request.method === "PATCH") Object.assign(row, body)
        return json(pullRow(row))
      }
      if ((found = rest.match(/^pulls\/(\d+)\/merge$/))) {
        const row = pulls.find((item) => item.number === Number(found![1]))
        if (!row || row.state !== "open") return missing()
        await merging.before?.()
        if (merging.refuse) return json({ message: merging.refuse }, 405)
        if (body.head_commit_id !== row.head.sha) return json({ message: "head out of date" }, 409)
        Object.assign(row, { state: "closed", merged: true })
        return merging.lost ? json({ message: "Bad gateway" }, 502) : json({})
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
        const made = { id, user: { login: account }, state: body.event, commit_id: body.commit_id, body: body.body, comments: body.comments, comments_count: body.comments?.length ?? 0, html_url: `${at()}/pulls/${number}#issuecomment-${id}`, submitted_at: day(number + 3) }
        reviews.set(number, [...list, made])
        return json(made, 201)
      }
      if ((found = rest.match(/^pulls\/(\d+)\/reviews\/(\d+)\/comments$/))) return paged([])
      if ((found = rest.match(/^commits\/([^/]+)\/status$/))) return json({ statuses: page > 1 ? [] : (checks.get(found[1]!) ?? []) })
      const commits = (of: string) => paged((history.get(of) ?? []).map((sha) => ({ sha })))
      if (rest === "commits") return commits(url.searchParams.get("sha") ?? "")
      if ((found = rest.match(/^pulls\/(\d+)\/commits$/))) return commits(`#${found[1]}`)
      if (rest.startsWith("branches/")) {
        const name = decodeURIComponent(rest.slice(9))
        if (name !== "main" && !branches.has(name)) return missing()
        const at = pulls.find((row) => row.head.ref === name)?.head.sha ?? branches.get(name) ?? "base"
        return json({ ...(name === "main" ? branch : { name, user_can_merge: true }), protected: protectedBranches.has(name), commit: { id: at } })
      }
      if ((found = rest.match(/^collaborators\/([^/]+)\/permission$/))) return secretive ? json({ message: "Must have admin access" }, 403) : json({ permission: writers.has(decodeURIComponent(found[1]!)) ? "write" : "read" })
      return missing()
    },
  }
  return host
}
