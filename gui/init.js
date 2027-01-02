var __create = Object.create;
var __getProtoOf = Object.getPrototypeOf;
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toESMCache_node;
var __toESMCache_esm;
var __toESM = (mod, isNodeMode, target) => {
  var canCache = mod != null && typeof mod === "object";
  if (canCache) {
    var cache = isNodeMode ? __toESMCache_node ??= new WeakMap : __toESMCache_esm ??= new WeakMap;
    var cached = cache.get(mod);
    if (cached)
      return cached;
  }
  target = mod != null ? __create(__getProtoOf(mod)) : {};
  const to = isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", { value: mod, enumerable: true }) : target;
  if (mod && typeof mod === "object" || typeof mod === "function") {
    for (let key of __getOwnPropNames(mod))
      if (!__hasOwnProp.call(to, key))
        __defProp(to, key, {
          get: __accessProp.bind(mod, key),
          enumerable: true
        });
  }
  if (canCache)
    cache.set(mod, to);
  return to;
};
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true
    });
};

// src/gui/init.ts
var exports_init = {};
__export(exports_init, {
  default: () => init_default
});
module.exports = __toCommonJS(exports_init);
var import_plugin = __toESM(require("@opencode/plugin"), 1);
var import_ui = __toESM(require("@opencode/ui"), 1);

// src/role-marks.ts
var MARKS = { Coordinator: "◆", Worker: "■", Reviewer: "◎", Investigator: "△", Challenger: "✕" };
var OWN = "○";
var markOf = (role) => Object.hasOwn(MARKS, role) && MARKS[role] || OWN;
var markedName = (name, role) => role ? `${markOf(role)} ${name}` : name;

// src/tasks.ts
var TASK_STATUSES = [
  { id: "waiting_human", label: "Needs you", description: "Waiting for the human: an answer, an approval or something only they can do.", urgency: 0, tone: "warning" },
  { id: "blocked", label: "Blocked", description: "Cannot continue until something other than the human changes.", urgency: 0.1, tone: "danger" },
  { id: "in_review", label: "In review", description: "Work is done and a PR is waiting for review or merge.", urgency: 0.5, tone: "warning" },
  { id: "ready", label: "Ready", description: "Done and tested, but not merged, released or live yet.", urgency: 0.6, tone: "warning" },
  { id: "verifying", label: "Testing", description: "Written, and being tested or tried out.", urgency: 0.75, tone: "accent" },
  { id: "working", label: "Working", description: "An agent is working on it now.", urgency: 0.85, tone: "accent" },
  { id: "pending", label: "Pending", description: "Planned, but nobody has started it.", urgency: 0.95, tone: "muted" },
  { id: "paused", label: "On hold", description: "Put aside on purpose, to be picked up later.", urgency: 0.97, tone: "muted" },
  { id: "completed", label: "Completed", description: "Finished: the work is done and its PRs are merged. The task stays on the roadmap as a record.", urgency: 1, tone: "success" },
  { id: "cancelled", label: "Cancelled", description: "Dropped or replaced: it will not be done. The task stays on the roadmap as a record; say why in the note.", urgency: 1, tone: "muted" }
];
var TASK_STATUS_IDS = TASK_STATUSES.map((s) => s.id);
var taskTone = (status) => TASK_STATUSES.find((s) => s.id === status)?.tone ?? "muted";
var isClosed = (task2) => task2.status === "completed" || task2.status === "cancelled";
var canArchive = (all, task2) => {
  if (task2.archived || !isClosed(task2))
    return false;
  if (task2.parent && all.some((t) => t.id === task2.parent))
    return false;
  const open = (id) => all.some((t) => t.parent === id && (!isClosed(t) || open(t.id)));
  return !open(task2.id);
};
var deletionScope = (all, entries, id) => {
  const subtasks = [];
  const walk = (parent) => {
    for (const child of all.filter((t) => t.parent === parent)) {
      subtasks.push(child);
      walk(child.id);
    }
  };
  walk(id);
  const family = new Set([id, ...subtasks.map((t) => t.id)]);
  return { subtasks, prs: entries.filter((e) => family.has(e.task)) };
};

// src/agents.ts
var STUCK_MS = 10 * 60000;
var RECENT_MS = 24 * 60 * 60000;
var isActive = (agent) => agent.busy || agent.running > 0 || !!agent.helpers;
function lastSeen(agent, now) {
  if (agent.busy)
    return "working now";
  if (agent.running > 0)
    return agent.running === 1 ? "running a command" : `running ${agent.running} commands`;
  if (agent.helpers)
    return agent.helpers === 1 ? "1 subagent working" : `${agent.helpers} subagents working`;
  if (agent.lastActive === null)
    return "activity unknown";
  const s = Math.max(0, Math.round((now - agent.lastActive) / 1000));
  const span = s < 5 ? "just now" : s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 172800 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
  return span === "just now" ? span : `active ${span}`;
}

// src/sync.ts
var countsOf = (snapshot) => ({
  ...snapshot.merged ? { merged: snapshot.merged } : {},
  prs: snapshot.entries.length,
  questions: snapshot.questions.filter((q) => q.status === "pending").length,
  roadmap: snapshot.tasks.filter((t) => !t.archived).length,
  agents: snapshot.agents.filter(isActive).length,
  ...snapshot.agents.some((a) => a.stuck) ? { stuck: snapshot.agents.filter((a) => a.stuck).length } : {}
});
var usageOf = (queue) => ({
  capacity: queue.capacity,
  used: queue.used,
  freeMemoryMb: queue.freeMemoryMb,
  memPercent: queue.memPercent,
  cpuPercent: queue.cpuPercent,
  ...queue.restart ? { restart: queue.restart } : {},
  ...queue.error ? { error: queue.error } : {}
});
function mergeParts(base, parts) {
  const { work, ...usage } = parts.usage ?? { ...usageOf(base.queue), work: base.work };
  return {
    states: parts.states ?? base.states,
    entries: parts.entries ?? base.entries,
    tasks: parts.tasks ?? base.tasks,
    questions: parts.questions ?? base.questions,
    agents: parts.agents ?? base.agents,
    ...work ? { work } : {},
    queue: {
      ...usage,
      jobs: parts.jobs ?? base.queue.jobs,
      recent: parts.recent ?? base.queue.recent
    },
    counts: parts.counts ?? base.counts,
    account: parts.account ?? base.account
  };
}
var ALWAYS = ["states", "questions", "jobs", "recent", "usage", "counts", "account"];
var BY_TAB = {
  prs: ["entries", "tasks"],
  roadmap: ["tasks", "entries"],
  agents: ["agents", "entries", "tasks"],
  questions: []
};
var tabParts = (tab) => [...ALWAYS, ...BY_TAB[tab ?? "prs"] ?? BY_TAB.prs];

// src/templates.ts
var BLANK = /\{\{\s*([^{}]*?[^{}\s])\s*\}\}/g;
var blanksOf = (task2) => [...new Set([...task2.matchAll(BLANK)].map((match) => match[1]))];
var fillBlanks = (task2, values) => task2.replace(BLANK, (whole, name) => Object.hasOwn(values, name) ? values[name] : whole);

// src/action-text.ts
var HUMAN = "human";
var KINDS = {
  implement: { label: "Implement", doing: "implementing", done: "implemented", role: "builtin:worker", access: ["full"] },
  investigate: { label: "Investigate", doing: "investigating", done: "investigated", role: "builtin:reviewer", access: ["check", "plan"] },
  review: { label: "Review", doing: "reviewing", done: "reviewed", role: "builtin:reviewer", access: ["check"] },
  fix: { label: "Fix", doing: "fixing", done: "fixed", role: "builtin:worker", access: ["full"] },
  audit: { label: "Audit", doing: "auditing", done: "audited", role: "builtin:reviewer", access: ["check"] }
};
var ACTION_KINDS = Object.keys(KINDS);
var AUDIT = "audit";
var ASK_KINDS = ["implement", "investigate", "review", "fix"];
var ASK_ON = { implement: "issue", investigate: "issue", review: "pr", fix: "pr" };
var ASK_LABELS = { implement: "board:implement", investigate: "board:investigate", review: "board:review", fix: "board:fix" };
var PRIORITIES = ["P0", "P1", "P2", "P3"];
function actionsFor(on, state = {}) {
  if (on === "issue")
    return { main: "implement", more: ["investigate"] };
  if (state.broken)
    return { main: "fix", more: ["review"] };
  if (!state.reviewed)
    return { main: "review", more: ["fix"] };
  return { more: ["review", "fix"] };
}
var stands = (finding) => finding.state === "open" || finding.state === "rejected";
var openFindings = (findings) => findings.filter(stands).toSorted((a, b) => a.priority.localeCompare(b.priority));
var findingState = (finding) => unchecked(finding) ? "fixed, not checked yet" : { open: "", fixed: "fixed", rejected: "rejected by the fix", withdrawn: "withdrawn", dismissed: "dismissed" }[finding.state];
var unchecked = (finding) => !!finding.audit && finding.state === "fixed" && !!finding.claimed;
var findingNotes = ({ report, checkedBy }) => [
  ...report ? [`Reported by ${report.by}: ${report.how}`] : [],
  ...checkedBy ? [checkedBy === HUMAN ? "Marked as fixed by you" : `Checked by ${checkedBy}`] : []
];
var identity = (url) => url.replace(/^https?:\/\//i, "").replace("/-/", "/").replace(/\/+$/, "").toLowerCase();
var sameURL = (a, b) => !!a && !!b && identity(a) === identity(b);
var findingsOf = (findings, url) => Object.entries(findings).flatMap(([key, list]) => sameURL(key, url) ? list : []);
function workOn(url, actions, findings) {
  const own = actions.filter((action) => sameURL(action.url, url));
  const found = findingsOf(findings, url);
  return { actions: own, working: own.filter((action) => action.state === "working"), latest: own[0], findings: found, open: openFindings(found) };
}
var reviewedAt = (work, head) => work.actions.some((action) => action.kind === "review" && !!action.result && (!head || !action.head || action.head === head));
function buttonsFor(on, work, state = {}) {
  const fitting = actionsFor(on, { reviewed: reviewedAt(work, state.head), broken: state.broken || work.open.length > 0 });
  const busy = (kind) => work.working.some((action) => action.kind === kind);
  return {
    main: work.working.length || !fitting.main ? undefined : fitting.main,
    more: [...work.working.length && fitting.main ? [fitting.main] : [], ...fitting.more].filter((kind) => !busy(kind))
  };
}
var holding = (view, url) => {
  const held = !!view?.holds?.some((item) => sameURL(item, url));
  const waiting = held ? undefined : Object.entries(view?.waiting ?? {}).find(([item]) => sameURL(item, url))?.[1];
  const skips = held ? [] : (Object.entries(view?.skips ?? {}).find(([item]) => sameURL(item, url))?.[1] ?? []).slice(0, 5);
  return { held, offer: view?.merges || held ? held ? RELEASE : HOLD : undefined, note: held ? HELD : waiting, skips };
};
var skipLabel = (check) => `Do not wait for ${check}`;
var skipQuestion = (number, check) => ({
  title: `Merge #${number} without ${check}?`,
  body: `The check ${check} has not reported for this commit. If nothing else stands against it, the board merges it without. A check that only the base branch has had is not waited for on later pull requests either.`
});
var HOLD = "Hold: do not merge by itself";
var RELEASE = "Release the hold";
var HELD = "On hold: the board does not merge it";
var BROKEN = ["resolving_conflicts", "fixing_ci"];
var rowButtons = (on, work, head, state) => buttonsFor(on, work, { head, broken: BROKEN.includes(state ?? "") });
var otherPulls = (items, entries) => items?.pulls.filter((item) => !entries.some((entry) => sameURL(entry.url, item.url))) ?? [];
var numberIn = (url) => Number(url.match(/(\d+)\/?$/)?.[1]) || undefined;
var toneOf = (action, findings = []) => action.state !== "done" ? action.state : action.outside || action.kind === "review" && action.result?.verdict && action.result.verdict !== "approve" || (action.kind === "review" || action.kind === "audit") && findings.some((f) => stands(f) && action.result?.findings.includes(f.id)) ? "findings" : "done";
function statusLine(action, findings = []) {
  return action.asker ? `${standing(action, findings)} · Asked by ${action.asker}` : standing(action, findings);
}
function standing(action, findings) {
  const which = action.finding ? ` ${action.finding}` : "";
  const round = action.loop ? `round ${action.loop.round} of ${action.loop.of}` : "";
  if (action.state === "working")
    return [`${action.agent} is ${KINDS[action.kind].doing}${which}`, round].filter(Boolean).join(" · ");
  if (action.state === "stopped")
    return `${action.agent} stopped: ${action.reason ?? "no result"}`;
  const head = `${KINDS[action.kind].done[0].toUpperCase()}${KINDS[action.kind].done.slice(1)}${which} by ${action.agent}`;
  if (action.kind === "implement" || action.finding)
    return action.pr ? `${head} in PR #${numberIn(action.pr)}` : head;
  const own = findings.filter((finding) => action.result?.findings.includes(finding.id));
  if (action.kind === "audit")
    return `${head} · ${own.length || action.round === 1 ? tally(own) : "no new findings"}`;
  const what = action.kind === "review" ? outcome(own, action.result?.verdict) : action.kind === "fix" && action.result?.fixed.length ? `${action.result.fixed.length} fixed` : "";
  return [head, round, what, action.outside ? "does not count" : "", action.posted ? "posted" : "not posted"].filter(Boolean).join(" · ");
}
var POST_CHECKBOX = { implement: "", investigate: "Post the result on the issue", review: "Post the review on the PR", fix: "Post the result on the PR", audit: "" };
var POST_BUTTON = { implement: "", investigate: "Post as comment", review: "Post review", fix: "Post result", audit: "" };
function auditOf(actions, findings) {
  const found = findings[AUDIT] ?? [];
  const runs = actions.filter((action) => action.kind === "audit");
  return {
    latest: runs[0],
    handedIn: runs.find((action) => action.result),
    working: runs.find((action) => action.state === "working"),
    open: openFindings(found),
    claimed: found.filter(unchecked),
    closed: found.filter((finding) => !stands(finding) && !unchecked(finding)),
    all: found,
    fix: (id) => actions.find((action) => action.finding === id)
  };
}
function auditLine(audit) {
  if (!audit.latest)
    return "An agent reads the code and reports what is wrong.";
  if (audit.latest.state !== "done")
    return standing(audit.latest, audit.all);
  const open = audit.open.length ? `${audit.open.length} open: ${PRIORITIES.map((priority) => [audit.open.filter((f) => f.priority === priority).length, priority]).filter(([count]) => count).map(([count, priority]) => `${count} ${priority}`).join(", ")}` : "";
  const waiting = audit.claimed.length;
  const fixed = waiting + audit.closed.filter((finding) => finding.state === "fixed").length;
  const done = !fixed ? "" : !waiting ? `${fixed} fixed` : waiting === fixed ? `${fixed} fixed, not checked yet` : `${fixed} fixed, ${waiting} not checked yet`;
  return [open, done].filter(Boolean).join(" · ") || "No open findings";
}
var publicQuestion = (ids) => `${ids.join(", ")} ${ids.length === 1 ? "is a security finding" : "are security findings"} and the repository is public, so anyone can read the issue.`;
function parseLimit(typed) {
  const text = typed.trim().replace(/^\$/, "").trim();
  if (!text)
    return;
  const amount = Number(text);
  return amount > 0 && Number.isFinite(amount) ? amount : NaN;
}
var FOLDER_LABEL = "Folder to audit, below your home folder";
var FINDING_HINT = "A Worker fixes this finding in a copy of the repository and opens a pull request.";
var startHint = (kind, owner, asksFolder) => ({
  audit: asksFolder ? "An agent reads one folder, changes nothing and reports what is wrong here." : "An agent reads the whole repository in a copy of its own, changes nothing and reports what is wrong here.",
  implement: "A new agent works in a copy of the repository and opens a pull request that closes the issue.",
  investigate: "A new agent looks for the cause and reports it here.",
  review: "A new agent checks the pull request and reports its findings here.",
  fix: owner ? `${owner} has this pull request and gets the work.` : "A new agent fixes the findings, failing checks and conflicts, and pushes to the pull request. Comments are not passed on: say below what else to change."
})[kind];
var noWriteAccess = (author) => `${author} has no write access to this repository.`;
var goalFromIssue = (number, title, url) => `Resolve issue #${number}: ${title}
${url}`;
var issueOfGoal = (text) => Number(/^Resolve issue #(\d+):[^\n]*\n\S+\/issues\/\1(?!\d)/.exec(text)?.[1]) || undefined;
var tally = (findings) => findings.length ? `${findings.length} finding${findings.length === 1 ? "" : "s"} (${PRIORITIES.map((priority) => [findings.filter((f) => f.priority === priority).length, priority]).filter(([count]) => count).map(([count, priority]) => `${count} ${priority}`).join(", ")})` : "no findings";
var outcome = (findings, verdict) => {
  if (verdict === "unread")
    return findings.length ? `${tally(findings)}, not all read` : "could not read all of it";
  return verdict === "changes" && !findings.length ? "not approved" : tally(findings);
};
var SEP = String.raw`(?:\\|/|%5c|%2f)`;

// src/roadmap.ts
var taskUrgency = (task2) => TASK_STATUSES.find((s) => s.id === task2.status)?.urgency ?? 1;
var ROOT_ORDER = ["waiting_human", "working", "verifying", "blocked", "ready", "pending", "in_review", "paused", "completed", "cancelled"];
var rootRank = (task2) => ROOT_ORDER.indexOf(task2.status);
var buildRoadmap = (everything) => [
  ...buildSection(everything.filter((t) => !t.archived), false),
  ...buildSection(everything.filter((t) => t.archived), true)
];
var buildSection = (all, archived) => {
  const known = new Set(all.map((t) => t.id));
  const order = (a, b) => taskUrgency(a) - taskUrgency(b) || a.createdAt - b.createdAt;
  const rootOrder = (a, b) => rootRank(a) - rootRank(b) || a.createdAt - b.createdAt;
  const rows = [];
  const walk = (parent, trail) => {
    const kids = all.filter((t) => parent === null ? !t.parent || !known.has(t.parent) : t.parent === parent).toSorted(parent === null ? rootOrder : order);
    kids.forEach((task2, index) => {
      const last = index === kids.length - 1;
      const prefix = trail.length === 0 ? "" : trail.slice(1).map((more) => more ? "│  " : "   ").join("") + (last ? "└─ " : "├─ ");
      rows.push({ task: task2, depth: trail.length, prefix, archived });
      walk(task2.id, [...trail, !last]);
    });
  };
  walk(null, []);
  return rows;
};
var ROADMAP_PARTS = [
  { tone: "success", label: "Completed" },
  { tone: "accent", label: "In progress" },
  { tone: "warning", label: "Waiting" },
  { tone: "danger", label: "Blocked" },
  { tone: "muted", label: "Not started" }
];
var counted = (task2) => !task2.archived && task2.status !== "cancelled";
var roadmapParts = (all) => ROADMAP_PARTS.map((part) => ({ ...part, count: all.filter((task2) => counted(task2) && taskTone(task2.status) === part.tone).length })).filter((part) => part.count > 0);
function outline(everything, toggled, filter) {
  const sorted = buildRoadmap(everything.filter((task2) => !task2.archived));
  if (filter) {
    const title = new Map(everything.map((task2) => [task2.id, task2.title]));
    return sorted.filter(({ task: task2 }) => counted(task2) && taskTone(task2.status) === filter).map(({ task: task2 }) => ({ kind: "task", key: task2.id, task: task2, depth: 0, under: task2.parent ? title.get(task2.parent) : undefined }));
  }
  const known = new Set(sorted.map(({ task: task2 }) => task2.id));
  const below = new Map;
  for (const { task: task2 } of sorted) {
    const parent = task2.parent && known.has(task2.parent) ? task2.parent : "";
    below.set(parent, [...below.get(parent) ?? [], task2]);
  }
  const progressOf = (id) => (below.get(id) ?? []).reduce((sum, task2) => {
    const deeper = progressOf(task2.id);
    return { done: sum.done + deeper.done + (task2.status === "completed" ? 1 : 0), total: sum.total + deeper.total + (counted(task2) ? 1 : 0) };
  }, { done: 0, total: 0 });
  const settled = (task2) => isClosed(task2) && (below.get(task2.id) ?? []).every(settled);
  const rows = [];
  const add = (task2, depth) => {
    const parent = below.has(task2.id);
    const folded = parent && toggled.has(task2.id);
    rows.push({ kind: "task", key: task2.id, task: task2, depth, ...parent ? { progress: progressOf(task2.id), folded } : {} });
    if (!parent || folded)
      return;
    if (settled(task2))
      for (const child of below.get(task2.id))
        add(child, depth + 1);
    else
      walk(task2.id, depth + 1);
  };
  const walk = (parent, depth) => {
    const all = below.get(parent) ?? [];
    const closed = all.filter(settled);
    for (const task2 of all)
      if (!settled(task2))
        add(task2, depth);
    if (closed.length === 0)
      return;
    const key = `closed:${parent}`;
    const folded = !toggled.has(key);
    rows.push({ kind: "closed", key, depth, count: closed.length, completed: closed.every((task2) => task2.status === "completed"), folded });
    if (!folded)
      for (const task2 of closed)
        add(task2, depth);
  };
  walk("", 0);
  return rows;
}

// src/resume-text.ts
var shownStops = (agent) => (agent.resume ?? []).filter((row) => row.state !== "stopped" || !agent.busy);
function until(at, now) {
  const minutes = Math.ceil((at - now) / 60000);
  return minutes <= 1 ? "in under a minute" : minutes < 90 ? `in ${minutes} min` : minutes < 2880 ? `in ${Math.round(minutes / 60)} h` : `in ${Math.round(minutes / 1440)} days`;
}
function resumeLine(row, now) {
  const what = row.limit ? "Usage limit" : "Provider error";
  const line = row.state === "stopped" ? `Stopped on an error. ${row.why ?? ""}`.trim() : row.state === "trying" ? `${what}, trying again now` : row.at === undefined ? `${what}, waiting for the provider` : `${what}, trying again ${until(row.at, now)}`;
  return row.subagent ? `Subagent "${row.subagent}": ${line.charAt(0).toLowerCase()}${line.slice(1)}` : line;
}

// src/gui/format.ts
function age(at, now) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 60 ? "now" : s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
}
var ago = (at, now) => {
  const text = age(at, now);
  return text === "now" ? "just now" : `${text} ago`;
};
var count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
var dots = (...parts) => parts.filter(Boolean).join(" · ");
var stateTone = (urgency) => urgency < 0.2 ? "warning" : urgency < 0.45 ? "danger" : urgency < 0.7 ? "accent" : undefined;
var taskTone2 = (status) => {
  const tone = taskTone(status);
  return tone === "muted" ? undefined : tone;
};
function outcome2(row) {
  if (row.overBudget)
    return { ok: false, text: "Over memory budget" };
  if (row.timedOut)
    return { ok: false, text: "Timed out" };
  if (row.cancelled)
    return { ok: false, text: "Cancelled" };
  if (row.exitCode === 0)
    return { ok: true, text: "Done" };
  return { ok: false, text: row.exitCode === null ? "Failed" : `Failed (exit ${row.exitCode})` };
}

// src/gui/files.ts
function fileParts(ui) {
  const muted = (content, more = {}) => ui.text(content, { size: 12, lineHeight: 16, color: "text-muted", wrap: true, ...more });
  const heading = (content, end) => ui.row({ w: "full", gap: 8, align: "center", pt: 4 }, [ui.text(content, { size: 13, lineHeight: 16, weight: "medium", color: "text-strong", role: "heading" }), end ?? null]);
  const counts = (item) => item.binary ? muted("binary", { wrap: false }) : ui.row({ gap: 6 }, [
    ui.text(`+${item.additions}`, { size: 12, lineHeight: 16, color: "status-success", tabular: true }),
    ui.text(`-${item.deletions}`, { size: 12, lineHeight: 16, color: "status-danger", tabular: true })
  ]);
  const note = (content, tone) => ui.row({ w: "full", gap: 8, align: "start", role: tone === "danger" ? "alert" : "status" }, [
    ui.icon("circle-exclamation", { size: 16, color: `status-${tone}` }),
    ui.text(content, { size: 13, lineHeight: 16, color: "text-base", wrap: true, grow: 1, shrink: true, minW: 0 })
  ]);
  const card = (key, rows) => ui.col({ key, w: "full", radius: 8, border: "border-weak", clip: true }, rows);
  const fileList = (files, press, mark) => card("files", files.map((file) => ui.row({
    key: `file:${file.path}`,
    w: "full",
    gap: 8,
    px: 12,
    py: 7,
    align: "center",
    role: "button",
    label: `${file.path}, ${file.status}`,
    focusable: true,
    hover: "surface-hover",
    press: "surface-press",
    onPress: press(file)
  }, [
    ui.icon(`file:${file.path.split("/").at(-1)}`, { size: 16 }),
    ui.text(file.path, { size: 13, lineHeight: 16, color: "text-chrome", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0, help: file.oldPath ? `Renamed from ${file.oldPath}` : undefined }),
    mark?.(file) ?? null,
    file.status === "modified" ? null : muted(file.status, { wrap: false }),
    counts(file)
  ])));
  const fileBar = (file, back) => ui.row({ w: "full", gap: 8, align: "center" }, [
    ui.iconButton({ key: "review-back", icon: "arrow-left", variant: "ghost", label: "All files", help: "All files", onPress: back }),
    ui.text(file.path, { size: 13, lineHeight: 16, weight: "medium", color: "text-strong", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0 }),
    counts(file)
  ]);
  const diffBox = (path, document) => ui.col({ key: `diff:${path}`, w: "full", grow: 1, minH: 0, shrink: true, radius: 8, border: "border-weak", clip: true }, [ui.diffView({ w: "full", h: "full", diff: document, mode: "unified", file: path })]);
  return { muted, heading, counts, note, card, fileList, fileBar, diffBox };
}

// src/goals.ts
var awaitsCause = (goal) => goal.kind === "bug" && !goal.conclusion && goal.steps.length > 0 && goal.steps.every((step) => step.state === "done" || step.state === "cancelled");

// src/usage.ts
var noTotals = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0 });
var tokenCount = (t) => t.input + t.output + t.cacheRead + t.cacheWrite;
var amount = (n) => {
  if (n < 1000)
    return `${n}`;
  if (n < 9950)
    return `${(n / 1000).toFixed(1)}k`;
  if (n < 999500)
    return `${Math.round(n / 1000)}k`;
  if (n < 999950000)
    return `${(n / 1e6).toFixed(1)}M`;
  return `${(n / 1e9).toFixed(1)}B`;
};
var money = (cost) => cost > 0 && cost < 0.005 ? "<$0.01" : `$${cost.toFixed(2)}`;
var priced = (t) => t.unpriced === 0 ? money(t.cost) : t.cost === 0 ? "cost unknown" : `${money(t.cost)} + unknown`;
var spendWords = (t) => ({ tokens: `${amount(tokenCount(t))} tokens`, cost: priced(t) });
var spendParts = (t) => [
  `in ${amount(t.input)}`,
  `out ${amount(t.output)}`,
  `cache read ${amount(t.cacheRead)}`,
  `cache write ${amount(t.cacheWrite)}`,
  priced(t)
];

// src/gui/goals.ts
var START = "goal";
var isOver = (goal) => goal.status === "done" || goal.status === "cancelled";
var limitReached = (goal) => goal.status === "paused" && goal.budget !== undefined && goal.spent >= goal.budget;
var needsHuman = (goal) => !isOver(goal) && (goal.status === "awaiting_approval" || limitReached(goal) || goal.steps.some((step) => step.ask));
var NEEDS_YOU = { label: "Needs you", like: "waiting_human" };
var GOAL_LOOKS = {
  planning: { label: "Planning", like: "working" },
  awaiting_approval: NEEDS_YOU,
  running: { label: "Running", like: "working" },
  paused: { label: "Paused", like: "paused" },
  done: { label: "Done", like: "completed" },
  cancelled: { label: "Cancelled", like: "cancelled" }
};
var STEP_LOOKS = {
  waiting: { label: "Waiting", like: "pending" },
  ready: { label: "Ready", like: "pending" },
  working: { label: "Working", like: "working" },
  reviewing: { label: "In review", like: "in_review" },
  done: { label: "Done", like: "completed" },
  failed: { label: "Failed", like: "blocked" },
  blocked: { label: "Blocked", like: "blocked" },
  cancelled: { label: "Cancelled", like: "cancelled" }
};
var VERDICT_LOOKS = {
  holds: { label: "Holds", like: "completed" },
  ruled_out: { label: "Ruled out", like: "cancelled" },
  unclear: { label: "Unclear", like: "paused" }
};
var theoryLook = (step) => {
  if (step.verdict)
    return VERDICT_LOOKS[step.verdict];
  if (step.state === "working")
    return { label: "Investigating", like: "working" };
  if (step.state === "reviewing")
    return { label: "Being challenged", like: "in_review" };
  return step.state === "done" ? { label: "Not challenged", like: "paused" } : STEP_LOOKS[step.state];
};
var KINDS2 = [
  { name: "Goal", does: "A plan of steps, worked through once you approve it.", ask: "What should be done?" },
  { kind: "bug", name: "Find a bug", does: "Rival theories of its cause, each investigated and then challenged.", ask: "What goes wrong, and when?" },
  { kind: "split", name: "One big change", does: "One recipe and many small parts at once, then a check of the whole.", ask: "What should change?" }
];
var kindName = (kind) => KINDS2.find((item) => item.kind === kind).name;
var dollars = (amount) => `$${amount.toFixed(2)}`;
var spentOf = (goal) => spendWords({ ...noTotals(), cost: goal.spent, unpriced: goal.unpriced ? 1 : 0 }).cost;
var costOf = (goal) => {
  const spent = spentOf(goal);
  if (goal.budget === undefined)
    return spent;
  return goal.unpriced && goal.spent === 0 ? `${spent}, limit ${dollars(goal.budget)}` : `${spent} of ${dollars(goal.budget)}`;
};
var doneOf = (steps) => steps.filter((step) => step.state === "done").length;
var partsOf = (goal) => goal.steps.filter((step) => step.files && step.state !== "cancelled");
var progressOf = (goal) => {
  if (!goal.steps.length)
    return "No plan yet";
  if (goal.kind === "split")
    return `${doneOf(partsOf(goal))} of ${count(partsOf(goal).length, "part")} done`;
  if (goal.kind === "bug" && goal.conclusion) {
    const fix = goal.steps.filter((step) => !step.theory);
    return dots(goal.conclusion.theory ? "Cause found" : "No theory survived", fix.length > 0 && `${doneOf(fix)} of ${count(fix.length, "fix step")}`);
  }
  if (goal.kind === "bug") {
    const theories = goal.steps.filter((step) => step.theory);
    return `${theories.filter((step) => step.state === "done" || step.state === "cancelled").length} of ${count(theories.length, "theory", "theories")} checked`;
  }
  return `${doneOf(goal.steps)} of ${count(goal.steps.length, "step")}`;
};
var reason = (error) => error instanceof Error ? error.message : String(error);
var fitted = (content, most) => content.replace(new RegExp(`\\S{${most}}(?=\\S)`, "g"), `$&
`);
function createGoals(ctx, ui, host) {
  const Dialog = ctx.GetService("Dialog");
  const Toast = ctx.GetService("Toast");
  const open = new Map;
  const fields = new Map;
  const text = ctx.CreateEditor();
  const limit = ctx.CreateEditor();
  let showOver = false;
  let showParts = false;
  let showBriefs = false;
  let sending;
  let starting;
  let startFolder = "";
  let saving = false;
  let kind;
  const picked = ctx.CreateSignal();
  const keyOf = (feed, id) => `${feed.server}\x00${feed.directory}\x00${id}`;
  const run = async (feed, id, method, input, done, failed) => {
    if (sending)
      return false;
    sending = id;
    host.changed();
    let sent = false;
    try {
      await feed.run(method, input);
      sent = true;
      Toast.Success(done);
    } catch (error) {
      Toast.Error(failed, reason(error));
    }
    await host.reload(feed);
    sending = undefined;
    host.changed();
    return sent;
  };
  const change = async (feed, id) => {
    const field = fields.get(keyOf(feed, id));
    const what = field?.Text().trim();
    if (what && await run(feed, id, "changeGoal", { id, text: what }, "Sent to the Coordinator", "Could not send the changes"))
      field.SetText("");
  };
  const fieldFor = (feed, id) => {
    const key = keyOf(feed, id);
    if (fields.has(key))
      return;
    const field = ctx.CreateEditor();
    fields.set(key, field);
    field.KeyPressed.Connect((pressed) => {
      if (pressed === "Shift+Enter")
        return field.Insert(`
`);
      if (pressed === "Enter")
        change(feed, id);
    });
  };
  const actions = (feed) => ({
    show(id) {
      showParts = showBriefs = false;
      if (id === undefined)
        open.delete(feed);
      else {
        open.set(feed, id);
        fieldFor(feed, id);
      }
      host.changed();
    },
    toggleOver() {
      showOver = !showOver;
      host.changed();
    },
    toggleParts() {
      showParts = !showParts;
      host.changed();
    },
    toggleBriefs() {
      showBriefs = !showBriefs;
      host.changed();
    },
    start(initial = "") {
      starting = feed;
      startFolder = feed.directory;
      feed.run("roles", {}).then(({ folder }) => {
        if (!folder || starting !== feed)
          return;
        startFolder = folder;
        picked.Fire();
      }, () => {
        return;
      });
      kind = undefined;
      text.SetText(initial);
      limit.SetText("");
      Dialog.Open(START);
    },
    approve: (goal) => void run(feed, goal.id, "approveGoal", { id: goal.id }, "Plan approved", "Could not approve the plan"),
    change: (goal) => void change(feed, goal.id),
    async menu(goal, place) {
      const done = isOver(goal);
      const choice = await host.menus.open(place, {
        minWidth: 200,
        items: [
          { id: "open", title: "Open goal", icon: "task" },
          { id: "copy", title: "Copy text", icon: "copy" },
          { id: "select", title: "Select", icon: "check" },
          ...done ? [] : [
            { kind: "separator" },
            ...goal.status === "awaiting_approval" ? [] : [goal.status === "paused" ? { id: "resume", title: "Resume goal", icon: "refresh" } : { id: "pause", title: "Pause goal", icon: "clock" }],
            { id: "limit", title: "Change limit", icon: "pencil-line" },
            { id: "cancel", title: "Cancel goal", icon: "circle-x", danger: true }
          ]
        ]
      });
      if (choice === "open")
        this.show(goal.id);
      else if (choice === "copy")
        ctx.GetService("System").CopyText(goal.text);
      else if (choice === "select")
        host.select(feed, `goal:${goal.id}`);
      else if (choice === "pause" || choice === "resume")
        this.pause(goal, choice === "pause");
      else if (choice === "limit")
        this.limit(goal);
      else if (choice === "cancel")
        this.cancel(goal);
    },
    openPr: (goal) => void run(feed, goal.id, "openGoalPr", { id: goal.id }, "Pull request opened", "Could not open the pull request"),
    viewPr: (url) => host.view(feed, url),
    pause: (goal, paused) => void run(feed, goal.id, "pauseGoal", { id: goal.id, paused }, paused ? "Goal paused" : "Goal resumed", paused ? "Could not pause the goal" : "Could not resume the goal"),
    async cancel(goal) {
      const sure = await host.answered(Dialog.ConfirmAsync({ title: `Cancel "${goal.title}"?`, body: "The steps that are not done are dropped.", confirmLabel: "Cancel goal", cancelLabel: "Keep goal", destructive: true }));
      if (sure)
        await run(feed, goal.id, "cancelGoal", { id: goal.id }, `Cancelled "${goal.title}"`, "Could not cancel the goal");
    },
    async limit(goal) {
      const typed = await host.answered(Dialog.PromptAsync({
        title: "Spending limit",
        body: "In US dollars, over every agent of the goal. Leave it empty for no limit.",
        initial: goal.budget === undefined ? "" : String(goal.budget),
        placeholder: "No limit",
        confirmLabel: "Save"
      }));
      if (typeof typed !== "string")
        return;
      const budget = parseLimit(typed);
      if (Number.isNaN(budget))
        return void Toast.Error("Could not change the limit", `"${typed.trim()}" is not an amount in dollars`);
      await run(feed, goal.id, "limitGoal", { id: goal.id, ...budget === undefined ? {} : { budget } }, "Limit saved", "Could not change the limit");
    },
    async decide(goal, step, decision) {
      if (decision === "stop") {
        const sure = await host.answered(Dialog.ConfirmAsync({ title: `Stop "${step.title}"?`, body: "The board stops working on this step.", confirmLabel: "Stop step", destructive: true }));
        if (!sure)
          return;
      }
      const done = { accept: "Step accepted", again: "One more round", stop: "Step stopped" }[decision];
      await run(feed, goal.id, "decideStep", { id: goal.id, step: step.id, decision }, done, "Could not send the decision");
    }
  });
  const submit = async () => {
    const feed = starting;
    const budget = parseLimit(limit.Text());
    if (!feed || saving || !text.Text().trim() || Number.isNaN(budget))
      return;
    saving = true;
    host.changed();
    try {
      const { name } = await feed.run("startGoal", { text: text.Text().trim(), ...budget === undefined ? {} : { budget }, ...kind ? { kind } : {} });
      Toast.Success(`Started ${name}`);
      if (starting === feed) {
        starting = undefined;
        Dialog.Close();
        host.closed();
      }
    } catch (error) {
      Toast.Error("Could not start the goal", reason(error));
    }
    saving = false;
    host.changed();
    await host.reload(feed);
  };
  const dismiss = () => {
    if (!starting)
      return;
    starting = undefined;
    host.closed();
  };
  ctx.AddDialog({
    id: START,
    onDismiss: dismiss,
    render: (view) => {
      if (!starting)
        return null;
      picked.Version();
      const budget = parseLimit(limit.Text());
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.col({ w: "full", gap: 4 }, [
          ui.text("Start goal", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading" }),
          ui.text(`A Coordinator plans it in ${fitted(startFolder, 32)}. Work starts when you approve the plan.`, { size: 13, lineHeight: 18, color: "text-muted", wrap: true })
        ]),
        ui.col({ w: "full", gap: 6, role: "group", label: "Kind" }, KINDS2.map((item) => ui.col({ key: `goal-kind-row:${item.kind ?? "steps"}`, w: "full" }, [
          ui.radio({
            key: `goal-kind:${item.kind ?? "steps"}`,
            text: item.name,
            checked: kind === item.kind,
            onChange: view.Handler(() => {
              kind = item.kind;
              picked.Fire();
            })
          }),
          ui.row({ w: "full", pl: 24 }, [ui.text(item.does, { size: 13, lineHeight: 18, color: "text-muted", wrap: true, grow: 1, minW: 0 })])
        ]))),
        ui.field({ key: "goal-text", w: "full", minH: 140, maxH: 320, editor: text, multiline: true, placeholder: KINDS2.find((item) => item.kind === kind).ask, label: "Goal", onSubmit: view.Handler(() => void submit()) }),
        ui.col({ w: "full", gap: 4 }, [
          ui.text("Spending limit in dollars", { size: 12, lineHeight: 16, color: "text-muted" }),
          ui.field({ key: "goal-limit", w: 160, editor: limit, placeholder: "No limit", label: "Spending limit in dollars", invalid: Number.isNaN(budget), onSubmit: view.Handler(() => void submit()) })
        ]),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({
            key: "goal-cancel",
            text: "Cancel",
            variant: "ghost",
            onPress: view.Handler(() => {
              dismiss();
              Dialog.Close();
            })
          }),
          ui.button({ key: "goal-start", text: "Start goal", variant: "primary", loading: saving, disabled: !text.Text().trim() || Number.isNaN(budget), onPress: view.Handler(() => void submit()) })
        ])
      ]);
    }
  });
  return {
    actions,
    state: (feed) => {
      const id = open.get(feed);
      return { open: id, showOver, showParts, showBriefs, sending, change: id === undefined ? undefined : fields.get(keyOf(feed, id)) };
    },
    version: (feed) => fields.get(keyOf(feed, open.get(feed) ?? ""))?.Version()
  };
}
function drawGoals(kit, data, state, act) {
  const { ui, on, now, text, title, muted, small, pressable, strip, listRow, listHeading, message, glyph } = kit;
  const fit = (content) => fitted(content, kit.narrow ? 28 : 40);
  const body = (key, children) => ui.col({ key: `body:goals:${key}`, w: "full", grow: 1, minH: 0, scrollY: true }, children);
  const word = (look) => {
    const tone = taskTone2(look.like);
    return ui.text(look.label, { size: 11, lineHeight: 16, color: tone === undefined ? "text-muted" : tone === "accent" ? "accent" : `status-${tone}` });
  };
  const lookOf = (goal) => {
    if (needsHuman(goal))
      return NEEDS_YOU;
    return goal.status === "planning" && awaitsCause(goal) ? { label: "Concluding", like: "working" } : GOAL_LOOKS[goal.status];
  };
  const buttons = (children) => ui.frame({ w: "full", direction: "row", wrap: true, gap: 8 }, children);
  const button = (key, name, variant, disabled, run) => ui.button({ key, text: name, size: "small", variant, disabled, onPress: on(run) });
  const start = () => ui.button({ key: "start-goal", text: "Start goal", icon: "plus-small", size: "small", variant: "neutral", onPress: on(act.start) });
  const goalRow = (goal) => {
    const look = lookOf(goal);
    const key = `goal:${goal.id}`;
    const pick = kit.pick(key, goal.title);
    const menu = (place) => act.menu(goal, place);
    return listRow({ key, ...pick?.props ?? { ...pressable(`${goal.title}, ${look.label}`, () => act.show(goal.id)), ...kit.context(key, menu) } }, pick?.mark ?? glyph({ status: look.like }), [title(fit(goal.title), { maxLines: 3 }), small(dots(goal.kind && kindName(goal.kind), progressOf(goal), costOf(goal)), { color: "text-muted", tabular: true })], [word(look), pick ? null : kit.dotsButton(key, goal.title, menu)]);
  };
  const list = (goals) => {
    const current = goals.filter((goal) => !isOver(goal)).sort((a, b) => Number(needsHuman(b)) - Number(needsHuman(a)) || b.createdAt - a.createdAt);
    const over = goals.filter(isOver).sort((a, b) => b.updatedAt - a.updatedAt);
    return body("", [
      strip({ key: "goals-head", direction: "row", gap: 8, px: 16, py: 8, align: "center", justify: "between" }, [muted(current.length ? count(current.length, "open goal") : "No open goals"), start()]),
      ...current.map(goalRow),
      over.length ? listHeading("Finished", over.length, { key: "goals-over", ...pressable(`Finished, ${over.length}`, act.toggleOver) }, null, ui.icon(state.showOver ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" })) : null,
      ...state.showOver ? over.map(goalRow) : []
    ]);
  };
  const detail = (goal) => {
    const sending = state.sending !== undefined;
    const approval = goal.status === "awaiting_approval";
    const name = (sessionID) => goal.names[sessionID] ?? "Agent";
    const cancel = () => button("goal-cancel-run", "Cancel goal", "danger", sending, () => act.cancel(goal));
    const asks = (step) => !!step.ask && !isOver(goal);
    const lookFor = (step) => asks(step) ? NEEDS_YOU : STEP_LOOKS[step.state];
    const waits = (step) => {
      const on = ["waiting", "ready", "blocked"].includes(step.state) ? goal.steps.filter((other) => step.after.includes(other.id) && other.state !== "done") : [];
      if (!on.length)
        return null;
      const names = goal.kind === "split" && on.length > 3 ? `${on.length} parts` : fit(on.map((other) => other.title).join(", "));
      return small(`Waits for ${names}`, { color: "text-muted" });
    };
    const row = (step, look, lines) => {
      const session = step.state === "reviewing" ? step.reviewer ?? step.worker : step.worker ?? step.reviewer;
      return listRow({ key: `step:${step.id}`, ...session ? pressable(`${step.title}, ${look.label}`, () => act.session(session, name(session))) : {} }, glyph({ status: look.like }), [
        title(fit(step.title)),
        ...lines,
        step.reason && step.state !== "done" ? muted(fit(step.reason), { selectable: true, color: step.state === "failed" || step.state === "blocked" ? "status-danger" : "text-muted" }) : null
      ], [word(look)]);
    };
    const stepRow = (step) => row(step, lookFor(step), [
      small(dots(step.role, step.worker && name(step.worker), step.reviewer && `reviewed by ${name(step.reviewer)}`, !step.review && "not reviewed", step.rounds > 0 && count(step.rounds, "review round"))),
      waits(step),
      approval ? muted(fit(step.brief), { selectable: true }) : null,
      step.result ? muted(fit(step.result), { selectable: true }) : null
    ]);
    const theoryRow = (step) => row(step, asks(step) ? NEEDS_YOU : theoryLook(step), [
      step.worker ? small(dots(name(step.worker), step.reviewer && `challenged by ${name(step.reviewer)}`)) : null,
      approval && step.state === "waiting" ? muted(fit(step.brief), { selectable: true }) : null,
      step.result ? muted(fit(`Investigator: ${step.result}`), { selectable: true, maxLines: 6 }) : null,
      step.challenge ? muted(fit(`Challenger: ${step.challenge}`), { selectable: true, maxLines: 6 }) : null
    ]);
    const partRow = (step) => row(step, lookFor(step), [
      small(fit(step.files.join(", ")), { maxLines: 2 }),
      step.worker ? small(dots(name(step.worker), step.reviewer && `reviewed by ${name(step.reviewer)}`, step.rounds > 0 && count(step.rounds, "review round"))) : null,
      waits(step),
      approval && state.showBriefs ? muted(fit(step.brief), { selectable: true }) : null
    ]);
    const decision = (step) => strip({ key: `decide:${step.id}`, direction: "col", gap: 8, px: 16, py: 10, fill: "surface-1", role: "group", label: `Decide about ${step.title}` }, [
      title(fit(step.ask), { selectable: true }),
      buttons([
        button(`accept:${step.id}`, "Accept", "primary", sending, () => act.decide(goal, step, "accept")),
        button(`again:${step.id}`, "One more round", "neutral", sending, () => act.decide(goal, step, "again")),
        button(`stop:${step.id}`, "Stop", "danger", sending, () => act.decide(goal, step, "stop"))
      ])
    ]);
    const rows = (steps, draw) => steps.flatMap((step) => [draw(step), asks(step) ? decision(step) : null]);
    const noPlan = () => goal.steps.length ? null : strip({ key: "no-plan", direction: "row", px: 16, py: 11 }, [muted("No plan yet")]);
    const section = (key, head, content) => strip({ key, direction: "col", gap: 6, px: 16, py: 12 }, [
      title(fit(head), { weight: "medium", color: "text-strong" }),
      muted(fit(content), { color: "text-base", selectable: true })
    ]);
    const theories = goal.steps.filter((step) => step.theory);
    const conclusion = () => {
      if (!goal.conclusion)
        return null;
      const cause = theories.find((step) => step.id === goal.conclusion.theory);
      return section("cause", cause ? `Cause: ${cause.title}` : "No theory survived", goal.conclusion.text);
    };
    const bug = () => {
      const fix = goal.steps.filter((step) => !step.theory);
      return [
        listHeading("Theories", theories.length),
        noPlan(),
        ...rows(theories, theoryRow),
        fix.length ? listHeading("Fix", fix.length) : null,
        ...rows(fix, stepRow)
      ];
    };
    const split = () => {
      const parts = goal.steps.filter((step) => step.files);
      const total = partsOf(goal).length;
      const rank = (step) => asks(step) || step.state === "failed" || step.state === "blocked" ? 0 : step.state === "working" || step.state === "reviewing" ? 1 : 2;
      const finished = parts.filter((step) => step.state === "done" || step.state === "cancelled");
      const open = parts.filter((step) => !finished.includes(step)).sort((a, b) => rank(a) - rank(b));
      const check = goal.steps.filter((step) => !step.files);
      const recipe = goal.recipe ? section("recipe", "Recipe for every part", goal.recipe) : null;
      return [
        approval ? recipe : null,
        listHeading("Parts", total),
        noPlan(),
        approval || !total ? null : strip({ key: "progress", direction: "col", gap: 8, px: 16, py: 12 }, [
          title(progressOf(goal), { tabular: true }),
          ui.progressBar({ w: "full", value: doneOf(parts), max: total, height: 6, tone: "accent", label: "Parts done" })
        ]),
        ...rows(open, partRow),
        finished.length ? listHeading("Finished", finished.length, { key: "parts-done", ...pressable(`Finished parts, ${finished.length}`, act.toggleParts) }, null, ui.icon(state.showParts ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" })) : null,
        ...state.showParts ? rows(finished, partRow) : [],
        check.length ? strip({ key: "check-head", direction: "row", px: 16, py: 8, role: "heading" }, [small("Then, over all of it", { color: "text-muted" })]) : null,
        ...rows(check, stepRow),
        approval ? null : recipe
      ];
    };
    const look = lookOf(goal);
    const kind = goal.kind && kindName(goal.kind);
    return body(goal.id, [
      strip({ key: "goal-nav", direction: "row", px: 8, py: 4 }, [
        ui.button({ key: "goal-back", text: "All goals", icon: "arrow-left", size: "small", variant: "ghost-muted", onPress: on(() => act.show(undefined)) })
      ]),
      strip({ key: "goal-head", direction: "col", gap: 8, px: 16, py: 12 }, [
        text(fit(goal.title), { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", selectable: true }),
        ui.row({ gap: 6, align: "center" }, [glyph({ status: look.like }), word(look), kind ? small(kind, { color: "text-muted" }) : null]),
        goal.reason ? muted(fit(goal.reason), { selectable: true }) : null,
        isOver(goal) || approval ? null : buttons([
          goal.status === "paused" ? button("goal-resume", "Resume", "neutral", sending, () => act.pause(goal, false)) : button("goal-pause", "Pause", "neutral", sending, () => act.pause(goal, true)),
          cancel()
        ])
      ]),
      approval ? strip({ key: "approval", direction: "col", gap: 8, px: 16, py: 12 }, [
        title(goal.conclusion ? "The fix waits for your approval" : "The plan waits for your approval", { weight: "medium", color: "text-strong" }),
        buttons([
          button("goal-approve", "Approve", "primary", sending, () => act.approve(goal)),
          cancel(),
          goal.kind === "split" ? button("goal-briefs", state.showBriefs ? "Hide briefs" : "Show briefs", "ghost-muted", false, act.toggleBriefs) : null
        ]),
        state.change ? kit.inputBar(ui.field({
          key: `change:${goal.id}`,
          grow: 1,
          shrink: true,
          minW: 0,
          mt: 2,
          mb: 6,
          variant: "bare",
          editor: state.change,
          multiline: true,
          maxH: 160,
          placeholder: "What should change?",
          label: "What should change in the plan",
          readOnly: sending,
          keys: ["Enter", "Shift+Enter"],
          onSubmit: on(() => act.change(goal))
        }), button("goal-change", "Ask for changes", "neutral", sending || !state.change.Text().trim(), () => act.change(goal))) : null
      ]) : null,
      conclusion(),
      strip({ key: "about", direction: "col", gap: 6, px: 16, py: 12 }, [
        text(fit(goal.text), { size: 13, lineHeight: 20, color: "text-base", selectable: true }),
        goal.coordinator ? ui.row({ key: "coordinator", radius: 6, px: 6, py: 4, ml: -6, ...pressable(`Go to ${name(goal.coordinator)}'s session`, () => act.session(goal.coordinator, name(goal.coordinator))), help: "Go to session" }, [
          muted(`Led by ${name(goal.coordinator)}`)
        ]) : null,
        goal.branch && (goal.kind !== "bug" || goal.steps.some((step) => !step.theory)) ? small(`Branch ${fit(goal.branch)}`, { selectable: true }) : null,
        goal.pr ? buttons([button("goal-pr-view", "View PR", "neutral", false, () => act.viewPr(goal.pr))]) : goal.status === "done" && goal.branch && issueOfGoal(goal.text) && goal.steps.some((step) => !step.theory && step.state === "done") ? buttons([button("goal-pr", "Open PR", "primary", sending, () => act.openPr(goal))]) : null
      ]),
      strip({ key: "cost", direction: "col", gap: 8, px: 16, py: 12 }, [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.col({ grow: 1, shrink: true, minW: 0 }, [title(goal.budget === undefined ? `${spentOf(goal)} spent, no limit` : costOf(goal), { tabular: true })]),
          isOver(goal) ? null : button("goal-limit-change", "Change limit", "neutral", sending, () => act.limit(goal))
        ]),
        goal.budget === undefined ? null : ui.progressBar({
          w: "full",
          value: Math.min(goal.spent, goal.budget),
          max: goal.budget,
          height: 6,
          tone: goal.spent >= goal.budget ? "danger" : goal.spent >= goal.budget * 0.8 ? "warning" : "accent",
          label: "Spending limit used"
        }),
        goal.unpriced ? small("Part of the work ran on a model without a known price.", { color: "text-muted" }) : null
      ]),
      ...goal.kind === "bug" ? bug() : goal.kind === "split" ? split() : [listHeading("Steps", goal.steps.length), noPlan(), ...rows(goal.steps, stepRow)],
      goal.notes.length ? listHeading("Notes", goal.notes.length) : null,
      ...goal.notes.map((note) => strip({ key: `note:${note.id}`, direction: "col", gap: 4, px: 16, py: 10 }, [
        muted(fit(note.text), { color: "text-base", selectable: true }),
        small(dots(note.agent && (goal.names[note.agent] ?? note.agent), ago(note.at, now)))
      ]))
    ]);
  };
  const { goals, goalsProblem } = data;
  if (!goals)
    return body("", [
      goalsProblem ? message("circle-exclamation", "The goals did not load", goalsProblem, ui.button({ key: "retry", text: "Try again", size: "small", variant: "neutral", onPress: on(act.retry) })) : ui.col({ w: "full", grow: 1, center: true, py: 48 }, [ui.loader({ size: 16 })])
    ]);
  const opened = goals.find((goal) => goal.id === state.open);
  if (opened)
    return detail(opened);
  if (goals.length)
    return list(goals);
  return body("", [message("task", "No goals yet", "A goal is split into steps that your agents work through once you approve the plan.", start())]);
}

// src/gui/items.ts
var ISSUE = "issue";
var START2 = "start-action";
var issueTarget = (item) => ({ on: "issue", number: item.number, url: item.url, title: item.title, author: item.author, item });
var pullTarget = (item, entry) => ({ on: "pr", number: item.number, url: entry?.url ?? item.url, title: entry?.title ?? item.title, author: item.author, head: item.head, item, entry });
var entryTarget = (entry) => ({ on: "pr", number: entry.pr ?? 0, url: entry.url, title: entry.title, entry });
var same = (a, b) => a.toLowerCase() === b.toLowerCase();
var pullOf = (items, entry) => items?.pulls.find((item) => same(item.url, entry.url));
var workFor = (acts, url) => workOn(url, acts?.actions ?? [], acts?.findings ?? {});
var buttonsOf = (target, work) => rowButtons(target.on, work, target.head, target.entry?.state);
var TONES = { working: "accent", stopped: "status-warning", findings: "status-warning", done: "status-success" };
var statusRow = (ui, action, findings, size, end) => ui.row({ w: "full", gap: 6, align: "start" }, [
  ui.box({ w: 6, h: 6, radius: 3, mt: size === 11 ? 4 : 6, fill: TONES[toneOf(action, findings)] }),
  ui.text(fitted(statusLine(action, findings), 40), { size, lineHeight: size === 11 ? 14 : 18, color: "text-muted", wrap: true, maxLines: 3, grow: 1, shrink: true, minW: 0 }),
  end ?? null
]);
var mainButton = (kit, target, kind, act) => kind ? kit.ui.button({ key: `${kind}:${target.on}:${target.number}`, text: KINDS[kind].label, label: `${KINDS[kind].label} #${target.number}`, size: "small", variant: "neutral", onPress: kit.on(() => act.start(target, kind)) }) : null;
function itemRow(kit, acts, target, key, lines, act, offered = true, color = target.item?.draft ? "icon-weak" : "status-success") {
  const { ui, narrow, on } = kit;
  const pick = kit.pick(key, target.title);
  const open = (place) => act.menu(target, place, key);
  const work = workFor(acts, target.url);
  const latest = work.working[0] ?? work.latest;
  const button = acts && offered && !pick ? mainButton(kit, target, buttonsOf(target, work).main, act) : null;
  const what = target.on === "issue" ? "issue" : "PR";
  return kit.listRow({ key, ...pick?.props ?? { ...kit.pressable(target.title, () => act.open(target)), ...kit.context(key, open) } }, pick?.mark ?? ui.icon(target.on === "issue" ? "info" : "branch", { size: 16, color }), [
    ...lines,
    latest ? statusRow(ui, latest, work.findings, 11) : null,
    holding(acts, target.url).note ? kit.small(holding(acts, target.url).note, { color: "text-muted" }) : null,
    narrow && button ? ui.row({ w: "full", pt: 4 }, [button]) : null
  ], pick ? [] : [narrow ? null : button, narrow ? null : ui.iconButton({ key: `browser:${target.url}`, icon: "arrow-up-right", variant: "ghost-muted", size: "small", label: `Open ${what} in browser`, help: `Open ${what} in browser`, onPress: on(() => act.browser(target.url)) }), kit.dotsButton(key, target.title, open, !narrow)]);
}
var badges = (ui, labels) => labels.length ? ui.frame({ w: "full", direction: "row", wrap: true, gap: 4, role: "group", label: "Labels" }, labels.map((text) => ui.badge({ key: `label:${text}`, text, variant: "subtle" }))) : null;
var hostLines = (kit, item) => [
  kit.title(item.title, { maxLines: 2 }),
  kit.small(dots(`#${item.number}`, item.author, ago(item.createdAt, kit.now), item.draft && "Draft")),
  badges(kit.ui, item.labels)
];
function auditRow(kit, acts, act) {
  const { ui, narrow, on } = kit;
  const audit = auditOf(acts.actions, acts.findings);
  const latest = audit.latest;
  const button = audit.working ? null : ui.button({ key: "audit:start", text: "Audit", label: "Audit the codebase", size: "small", variant: "neutral", onPress: on(act.startAudit) });
  return kit.listRow({ key: "audit", ...kit.pressable("Codebase audit", act.audit) }, ui.icon("magnifying-glass", { size: 16, color: "icon-weak" }), [kit.title("Codebase audit"), latest && latest.state !== "done" ? statusRow(ui, latest, audit.all, 11) : kit.small(auditLine(audit)), narrow && button ? ui.row({ w: "full", pt: 4 }, [button]) : null], [narrow ? null : button]);
}
var cutNote = (kit, what) => kit.strip({ key: `cut:${what}`, direction: "row", px: 16, py: 6 }, [kit.muted(`The host has more open ${what} than are listed here`, { grow: 1, shrink: true, minW: 0 })]);
function drawIssues(kit, data, act) {
  const { ui, on } = kit;
  const { items, acts } = data;
  const body = (children) => ui.col({ key: "body:issues", w: "full", grow: 1, minH: 0, scrollY: true }, children);
  if (!items)
    return body([ui.col({ w: "full", grow: 1, center: true, py: 48 }, [ui.loader({ size: 16 })])]);
  const audit = acts ? auditRow(kit, acts, act) : null;
  if (items.problem)
    return body([
      audit,
      kit.message("info", items.signIn ? "Not signed in" : "The issues did not load", items.problem, items.signIn ? ui.button({ key: "issues-signin", text: "Sign in", size: "small", variant: "neutral", onPress: on(act.signIn) }) : ui.button({ key: "issues-retry", text: "Try again", size: "small", variant: "neutral", onPress: on(act.reload) }))
    ]);
  const head = kit.strip({ key: "issues-head", direction: "row", gap: 8, px: 16, py: 6, align: "center" }, [
    kit.muted(fitted(items.repo ?? "", 36), { grow: 1, shrink: true, minW: 0 }),
    ui.iconButton({ key: "issues-reload", icon: "refresh", variant: "ghost-muted", size: "small", label: "Read the issues again", help: "Read the issues again", onPress: on(act.reload) })
  ]);
  if (!items.issues.length)
    return body([audit, head, kit.message("info", "No open issues", "Open issues of the repository appear here")]);
  const more = items.cut?.issues ? cutNote(kit, "issues") : null;
  return body([audit, head, more, ...items.issues.map((item) => itemRow(kit, acts, issueTarget(item), `issue:${item.number}`, hostLines(kit, item), act))]);
}
function drawOtherPulls(kit, data, entries, act) {
  const others = otherPulls(data.items, entries);
  if (!others.length)
    return null;
  return kit.ui.col({ key: "others", w: "full" }, [
    kit.listHeading("Open on the repository", others.length),
    data.items?.cut?.pulls ? cutNote(kit, "pull requests") : null,
    ...others.map((item) => itemRow(kit, data.acts, pullTarget(item), `other:${item.number}`, hostLines(kit, item), act))
  ]);
}
function createItems(ctx, ui, host) {
  const Dialog = ctx.GetService("Dialog");
  const Layout = ctx.GetService("Layout");
  const Toast = ctx.GetService("Toast");
  const System = ctx.GetService("System");
  const changed = ctx.CreateSignal();
  const instruction = ctx.CreateEditor();
  const limit = ctx.CreateEditor();
  const folder = ctx.CreateEditor();
  const { muted, heading, note, card } = fileParts(ui);
  const reason = (error) => error instanceof Error ? error.message : String(error);
  const details = new Map;
  const keyOf = (feed, target) => `${feed.server}\x00${feed.directory}\x00${target.url}`;
  const read = async (feed, target) => {
    const key = keyOf(feed, target);
    const held = details.get(key) ?? {};
    details.set(key, held);
    try {
      const detail = await feed.run("hostItem", { on: target.on, number: target.number });
      if (Array.isArray(detail.comments))
        held.detail = detail;
      held.problem = undefined;
    } catch (error) {
      held.problem = reason(error);
    }
    changed.Fire();
  };
  let issue;
  const toggled = new Set;
  let starting;
  const openStart = (next) => {
    const acts = host.data(next.feed).acts;
    starting = { ...next, role: acts?.roles.find((item) => item.kind === next.kind)?.standard ?? "", post: (next.target && acts?.post[next.kind]) ?? false, sending: false };
    instruction.SetText("");
    limit.SetText("");
    folder.SetText("");
    Dialog.Open(START2);
    if (next.target)
      read(next.feed, next.target);
  };
  const start = (feed, target, kind, back) => openStart({ feed, target, kind, back });
  const startProject = (feed, finding, back) => openStart({ feed, kind: finding ? "fix" : "audit", finding, back });
  const leaveStart = () => {
    const from = starting;
    if (!from)
      return;
    starting = undefined;
    if (from.back)
      from.back();
    else
      host.closed();
  };
  const submit = async () => {
    const mine = starting;
    if (!mine || mine.sending)
      return;
    const { feed, target, finding, kind } = mine;
    const budget = kind === "audit" ? parseLimit(limit.Text()) : undefined;
    if (Number.isNaN(budget))
      return;
    mine.sending = true;
    changed.Fire();
    const typed = instruction.Text().trim();
    const under = kind === "audit" ? folder.Text().trim() : "";
    const what = target ? `#${target.number}` : finding?.id ?? "the codebase";
    try {
      const { agent } = await feed.run("startAction", {
        kind,
        ...target ? { number: target.number } : {},
        ...finding ? { finding: finding.id } : {},
        ...mine.role ? { role: mine.role } : {},
        ...typed ? { instruction: typed } : {},
        ...budget === undefined ? {} : { budget },
        ...under ? { folder: under } : {},
        ...target && kind !== "implement" ? { post: mine.post } : {}
      });
      Toast.Success(`${agent} is ${KINDS[kind].doing} ${what}`);
      if (starting === mine) {
        Dialog.Close();
        leaveStart();
      }
    } catch (error) {
      Toast.Error(`Could not ${KINDS[kind].label.toLowerCase()} ${what}`, reason(error));
      mine.sending = false;
      changed.Fire();
    }
    await host.reload(feed);
  };
  ctx.AddDialog({
    id: START2,
    onDismiss: () => {
      starting = undefined;
      host.closed();
    },
    render: (view) => {
      changed.Version();
      host.version();
      const mine = starting;
      if (!mine)
        return null;
      const { feed, target, finding, kind } = mine;
      const acts = host.data(feed).acts;
      const roles = acts?.roles.find((item) => item.kind === kind)?.roles ?? [];
      const owner = kind === "fix" ? target?.entry?.agent : undefined;
      const detail = target && details.get(keyOf(feed, target))?.detail;
      const about = target?.title ?? finding?.title;
      const title = target ? `${KINDS[kind].label} ${target.on === "issue" ? "issue" : "PR"} #${target.number}` : finding ? `Fix finding ${finding.id}` : "Audit the codebase";
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.col({ w: "full", gap: 4 }, [
          ui.text(title, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true }),
          about ? ui.text(fitted(about, 36), { size: 13, lineHeight: 18, color: "text-chrome", wrap: true, maxLines: 2 }) : null,
          ui.text(finding ? FINDING_HINT : startHint(kind, owner, acts?.asksFolder), { size: 13, lineHeight: 18, color: "text-muted", wrap: true })
        ]),
        detail?.writer === false ? note(noWriteAccess(detail.author), "warning") : null,
        roles.length && !owner ? ui.row({ w: "full", gap: 12, align: "center" }, [
          ui.text("Role", { size: 13, lineHeight: 16, color: "text-strong", grow: 1 }),
          ui.select({
            key: "start-role",
            label: "Role",
            maxW: 200,
            value: mine.role,
            options: roles.map((name) => ({ value: name, label: name })),
            onChange: view.Handler((event) => {
              mine.role = String(event.value);
              changed.Fire();
            })
          })
        ]) : null,
        ui.field({ key: "start-instruction", w: "full", minH: 72, maxH: 200, editor: instruction, multiline: true, placeholder: "Anything to add (optional)", label: "Instruction", onSubmit: view.Handler(() => void submit()) }),
        kind === "audit" && acts?.asksFolder ? ui.col({ w: "full", gap: 6 }, [
          ui.text(FOLDER_LABEL, { size: 12, lineHeight: 16, color: "text-muted", wrap: true }),
          ui.field({ key: "start-folder", w: "full", editor: folder, placeholder: "projects/app", label: FOLDER_LABEL, onSubmit: view.Handler(() => void submit()) })
        ]) : null,
        kind === "audit" ? ui.col({ w: "full", gap: 6 }, [
          ui.text("Spending limit in dollars", { size: 12, lineHeight: 16, color: "text-muted" }),
          ui.field({ key: "start-limit", w: 160, editor: limit, placeholder: "No limit", label: "Spending limit in dollars", invalid: Number.isNaN(parseLimit(limit.Text())), onSubmit: view.Handler(() => void submit()) })
        ]) : null,
        !target || kind === "implement" ? null : ui.checkbox({
          key: "start-post",
          text: POST_CHECKBOX[kind],
          checked: mine.post,
          onChange: view.Handler((event) => {
            mine.post = !!event.checked;
            changed.Fire();
          })
        }),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({
            key: "start-cancel",
            text: "Cancel",
            variant: "ghost",
            onPress: view.Handler(() => {
              Dialog.Close();
              leaveStart();
            })
          }),
          ui.button({ key: "start-confirm", text: KINDS[kind].label, variant: "primary", loading: mine.sending, onPress: view.Handler(() => void submit()) })
        ])
      ]);
    }
  });
  const change = async (feed, target, method, input, done, failed) => {
    try {
      await feed.run(method, input, 60);
      Toast.Success(done);
    } catch (error) {
      Toast.Error(failed, reason(error));
    }
    await Promise.all([host.reload(feed, true), read(feed, target)]);
  };
  const comment = async (feed, target, back) => {
    const body = await host.compose({ title: `Comment on #${target.number}`, placeholder: "Comment", label: "Comment", confirm: "Comment" });
    back();
    if (body)
      await change(feed, target, "commentItem", { on: target.on, number: target.number, body }, "Comment posted", "Could not comment");
  };
  const close = async (feed, target, back) => {
    const what = target.on === "issue" ? "issue" : "PR";
    const typed = await Dialog.PromptAsync({ title: `Close ${what} #${target.number}?`, body: "Add a comment to say why, or leave it empty.", placeholder: "Comment", confirmLabel: `Close ${what}` });
    back();
    if (typeof typed !== "string")
      return;
    await change(feed, target, "closeItem", { on: target.on, number: target.number, ...typed.trim() ? { comment: typed.trim() } : {} }, `Closed #${target.number}`, `Could not close #${target.number}`);
  };
  const post = async (feed, target, action, back) => {
    let text;
    try {
      text = (await feed.run("resultText", { id: action.id })).text;
    } catch (error) {
      return void Toast.Error("Could not read the result", reason(error));
    }
    const edited = await host.compose({ title: `${POST_BUTTON[action.kind]} on #${target.number}`, hint: action.kind === "review" ? "Posted as a comment review." : "Posted as a comment.", placeholder: "Text", label: "Text", initial: text, confirm: "Post" });
    back();
    if (edited)
      await change(feed, target, "postResult", { id: action.id, text: edited }, "Posted", "Could not post");
  };
  const skip = async (feed, target, check, back) => {
    const sure = await Dialog.ConfirmAsync({ ...skipQuestion(target.number, check), confirmLabel: "Do not wait" });
    back();
    if (sure)
      await change(feed, target, "skipCheck", { url: target.url, check }, `Not waiting for ${check}`, "Could not change what the merge waits for");
  };
  const menu = async (feed, target, place, back, also = []) => {
    const acts = host.data(feed).acts;
    const ours = !!acts && (target.on === "issue" || !!target.item);
    if (!ours && !also.length)
      return;
    const what = target.on === "issue" ? "issue" : "PR";
    const merging = ours && target.on === "pr" ? holding(acts, target.url) : undefined;
    const choice = await host.menus.open(place, {
      minWidth: 200,
      items: [
        ...(ours ? buttonsOf(target, workFor(acts, target.url)).more : []).map((kind) => ({ id: kind, title: KINDS[kind].label, icon: kind === "investigate" ? "magnifying-glass" : kind === "review" ? "review" : "pencil-line" })),
        ...ours && target.on === "issue" ? [{ id: "goal", title: "Start goal", icon: "task" }] : [],
        ...ours ? [{ id: "comment", title: "Comment", icon: "comment" }] : [],
        ...merging?.offer ? [{ id: "hold", title: merging.offer, icon: "stop" }] : [],
        ...(merging?.skips ?? []).map((check) => ({ id: `skip:${check}`, title: skipLabel(check), icon: "close" })),
        ...also.map(({ id, title, icon }) => ({ id, title, icon })),
        ...ours ? [{ kind: "separator" }, { id: "close", title: `Close ${what}`, icon: "circle-x", danger: true }] : []
      ]
    });
    if (!choice)
      return;
    if (choice === "goal") {
      issue = undefined;
      host.goal(feed, goalFromIssue(target.number, target.title, target.url));
    } else if (choice === "hold")
      await change(feed, target, "holdPr", { url: target.url, held: !merging.held }, merging.held ? "Released" : "On hold", "Could not change the hold");
    else if (choice.startsWith("skip:"))
      await skip(feed, target, choice.slice(5), back);
    else if (choice === "comment")
      await comment(feed, target, back);
    else if (choice === "close")
      await close(feed, target, back);
    else if (choice in KINDS)
      start(feed, target, choice, back);
    else
      also.find((item) => item.id === choice)?.run();
  };
  const work = (view, { feed, target, back, leave }) => {
    const { findings, actions } = workFor(host.data(feed).acts, target.url);
    const shown = actions.find((action) => action.result)?.id;
    const on = (run) => view.Handler(() => run());
    const link = (key, text, run, variant = "ghost") => ui.button({ key, text, size: "small", variant, onPress: on(run) });
    const prose = (source) => ui.markdown({ source, size: "normal" });
    const finding = (item) => ui.col({ key: `finding:${item.id}`, w: "full", gap: 2 }, [
      ui.text(fitted([item.id, item.priority, item.title, findingState(item)].filter(Boolean).join(" · "), 36), { size: 13, lineHeight: 18, weight: "medium", color: findingState(item) && item.state !== "rejected" ? "text-muted" : "text-strong", wrap: true, selectable: true }),
      item.file ? muted(fitted(item.line ? `${item.file}:${item.line}` : item.file, 36), { selectable: true }) : null,
      prose(item.body),
      item.fix ? prose(`Suggested fix: ${item.fix}`) : null
    ]);
    return actions.map((action) => {
      const result = action.result;
      const open = !!result && action.id === shown !== toggled.has(action.id);
      const fold = open ? "Hide result" : "Show result";
      const found = result ? findings.filter((item) => result.findings.includes(item.id)).sort((a, b) => a.priority.localeCompare(b.priority)) : [];
      const pr = action.pr;
      return card(`action:${action.id}`, [
        ui.col({ w: "full", gap: 8, px: 12, py: 10 }, [
          statusRow(ui, action, findings, 13, ui.row({ gap: 4, align: "center" }, [
            muted(age(action.finishedAt ?? action.startedAt, System.Now()), { wrap: false }),
            result ? ui.iconButton({
              key: `result:${action.id}`,
              icon: open ? "chevron-down" : "chevron-right",
              variant: "ghost-muted",
              size: "small",
              label: fold,
              help: fold,
              onPress: on(() => {
                if (!toggled.delete(action.id))
                  toggled.add(action.id);
                changed.Fire();
              })
            }) : null
          ])),
          action.instruction ? muted(fitted(`Instruction: ${action.instruction}`, 36)) : null,
          action.problem ? note(action.problem, "danger") : null,
          ...open ? [
            prose(result.summary),
            ...found.map(finding),
            result.fixed.length ? muted(`Fixed since the last review: ${result.fixed.join(", ")}`) : null,
            muted("Checked"),
            prose(result.checked)
          ] : [],
          ui.frame({ w: "full", direction: "row", wrap: true, gap: 4, align: "center" }, [
            link(`session:${action.id}`, `Go to ${action.agent}`, () => {
              leave();
              host.session(feed, action.sessionID, action.agent);
            }),
            action.taskID ? link(`task:${action.id}`, "Open task", () => {
              leave();
              host.task(feed);
            }) : null,
            pr ? link(`pr:${action.id}`, `Open PR #${numberIn(pr)}`, () => {
              leave();
              host.pull(feed, { on: "pr", number: numberIn(pr), url: pr, title: action.title });
            }) : null,
            result && action.posted ? link(`posted:${action.id}`, "Open comment", () => host.browser(action.posted.url)) : null,
            result && !action.posted && action.kind !== "implement" ? ui.button({ key: `post:${action.id}`, text: POST_BUTTON[action.kind], size: "small", variant: "neutral", loading: action.posting, onPress: on(() => void post(feed, target, action, back)) }) : null
          ])
        ])
      ]);
    });
  };
  const conversation = (feed, target) => {
    const held = details.get(keyOf(feed, target));
    const detail = held?.detail;
    if (!detail)
      return [held?.problem ? note(held.problem, "danger") : ui.row({ w: "full", justify: "center", py: 16 }, [ui.loader({ size: 16 })])];
    return [
      target.on === "pr" ? heading("Description") : null,
      detail.writer === false ? note(noWriteAccess(detail.author), "warning") : null,
      detail.body.trim() ? ui.markdown({ key: "item-body", source: detail.body, size: "normal" }) : muted("No description"),
      detail.comments.length ? heading(count(detail.comments.length, "comment")) : null,
      ...detail.comments.map((item, index) => ui.col({ key: `comment:${index}`, w: "full", gap: 4 }, [muted(dots(item.author, ago(item.createdAt, System.Now()))), ui.markdown({ source: item.body, size: "normal" })]))
    ];
  };
  const buttons = (view, where, state, also = []) => {
    const { feed, target, back } = where;
    const acts = host.data(feed).acts;
    const detail = details.get(keyOf(feed, target))?.detail;
    if (!acts || detail && detail.state !== "open")
      return [];
    const { main } = buttonsFor(target.on, workFor(acts, target.url), { head: target.head, broken: state.broken });
    return [
      ui.iconButton({ key: "item-more", icon: "outline-dots", variant: "ghost-muted", label: "More actions", help: "More actions", onPress: view.Handler(() => void menu(feed, target, "item-more", back, also)) }),
      ...main ? [ui.button({ key: `item-${main}`, text: KINDS[main].label, variant: state.quiet ? "neutral" : "primary", onPress: view.Handler(() => start(feed, target, main, back)) })] : []
    ];
  };
  const openIssue = (feed, target) => {
    issue = { feed, target };
    Dialog.Open(ISSUE);
    read(feed, target);
  };
  const closeIssue = () => {
    issue = undefined;
    Dialog.Close();
    host.closed();
  };
  ctx.AddDialog({
    id: ISSUE,
    size: "x-large",
    onDismiss: () => {
      issue = undefined;
      host.closed();
    },
    render: (view) => {
      changed.Version();
      host.version();
      const mine = issue;
      if (!mine)
        return null;
      const { feed, target } = mine;
      host.seen(feed);
      const detail = details.get(keyOf(feed, target))?.detail;
      const narrow = Layout.Narrow();
      const where = {
        feed,
        target,
        back: () => {
          if (issue === mine)
            Dialog.Open(ISSUE);
        },
        leave: () => {
          issue = undefined;
          Dialog.Close();
        }
      };
      const browse = { id: "browser", title: "Open in browser", icon: "arrow-up-right", run: () => host.browser(target.url) };
      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, [
            ui.text(fitted(`#${target.number} ${detail?.title ?? target.title}`, 36), { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true, maxLines: 3, selectable: true }),
            detail ? muted(dots(detail.state === "open" ? "Open" : "Closed", detail.author, ago(detail.createdAt, System.Now()))) : null,
            badges(ui, detail?.labels ?? target.item?.labels ?? [])
          ]),
          ui.iconButton({ key: "item-copy", icon: "copy", variant: "ghost-muted", label: "Copy link", help: "Copy link", onPress: view.Handler(() => System.CopyText(target.url)) }),
          ui.iconButton({ key: "item-reload", icon: "refresh", variant: "ghost-muted", label: "Reload", help: "Reload", onPress: view.Handler(() => void Promise.all([read(feed, target), host.reload(feed, true)])) })
        ]),
        ui.col({ key: "item-scroll", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [...work(view, where), ...conversation(feed, target)]),
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 8, justify: "end", align: "center" }, [
          narrow ? null : ui.button({ key: "item-browser", text: "Open in browser", variant: "ghost", onPress: view.Handler(() => host.browser(target.url)) }),
          ui.button({ key: "item-close", text: "Close", variant: "neutral", onPress: view.Handler(closeIssue) }),
          ...buttons(view, where, {}, narrow ? [browse] : [])
        ])
      ]);
    }
  });
  return {
    rows: (feed) => ({
      open: (target) => target.on === "issue" ? openIssue(feed, target) : host.pull(feed, target),
      start: (target, kind) => start(feed, target, kind),
      menu: (target, place, key) => void menu(feed, target, place, () => host.closed(), host.rowMenu(feed, target, key)),
      browser: host.browser,
      reload: () => void host.reload(feed, true),
      signIn: host.signIn,
      audit: () => host.audit(feed),
      startAudit: () => startProject(feed, undefined, () => host.closed())
    }),
    startProject,
    openIssue,
    read,
    detail: (feed, target) => details.get(keyOf(feed, target))?.detail,
    work,
    conversation,
    buttons,
    version: () => changed.Version()
  };
}

// src/work.ts
function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
}
var timed = (text, at, now) => at === undefined ? text : `${text} · ${span(now - at)}`;
function workLine(work, now) {
  const [first] = work.waits;
  if (first?.you)
    return { text: timed(first.text, first.since, now), alert: true };
  if (work.stuck)
    return { text: `Looks stuck: ${work.stuck}`, alert: true };
  const commands = work.now.filter((r) => r.kind === "command");
  const helpers = work.now.filter((r) => r.kind === "subagent");
  const also = helpers.length ? ` · ${helpers.length === 1 ? "1 subagent" : `${helpers.length} subagents`}` : "";
  if (first && (work.held || work.now.length === 0))
    return { text: timed(first.text, first.since, now) };
  if (commands.length)
    return { text: `${timed(commands[0].text, commands[0].since, now)}${also}` };
  if (helpers.length)
    return { text: timed(helpers.length === 1 ? helpers[0].text : `${helpers.length} subagents working`, helpers[0].since, now) };
  if (work.now.length)
    return { text: timed(work.now[0].text, work.now[0].since, now) };
  if (work.idle !== undefined)
    return { text: work.idle === null ? "Nothing running" : `Nothing running · last active ${span(now - work.idle)} ago` };
  if (work.done.length)
    return { text: `${work.done[0].text} · ${span(now - work.done[0].at)} ago` };
  return;
}
function workSections(work, now) {
  const sign = (at) => at === undefined ? "" : now - at < 60000 ? " · active now" : ` · last sign ${span(now - at)} ago`;
  const running = work.now.map((r) => ({ text: `${timed(r.text, r.since, now)}${sign(r.seen)}` }));
  if (work.stuck)
    running.unshift({ text: `Looks stuck: ${work.stuck}`, alert: true });
  if (work.idle !== undefined)
    running.push({ text: work.idle === null ? "Nothing running" : `Nothing running · last active ${span(now - work.idle)} ago` });
  const sections = [
    { heading: "Now", lines: running },
    { heading: "Waiting", lines: work.waits.map((w) => ({ text: timed(w.text.replace(/^Waiting for /, "For "), w.since, now), ...w.you ? { alert: true } : {} })) },
    { heading: "Done", lines: work.done.map((d) => ({ text: `${d.text} · ${span(now - d.at)} ago`, ...d.failed ? { alert: true } : {} })) }
  ];
  return sections.filter((section) => section.lines.length);
}

// src/update-words.ts
function updateWords({ version, wanted, auto }) {
  if (!version)
    return;
  if (version.checks === "failed")
    return "Its checks failed";
  if (version.checks === "pending")
    return wanted ? "Updates once its checks pass and OpenCode is idle" : "Its checks are running";
  const checks = version.checks === "passed" ? "Checks passed" : "Checks not read";
  return auto ? `${checks} · updates when OpenCode is idle` : checks;
}

// src/view/answer.ts
function formatAnswer(labels, text = "") {
  const own = text.trim();
  const picked = labels.length > 1 ? labels.map((label) => `- ${label}`).join(`
`) : labels[0] ?? "";
  return [picked, own].filter(Boolean).join(`

`);
}

// src/gui/menu.ts
var spotKey = ({ key, x, y }) => `spot:${key}:${x},${y}`;
var FRESH_MS = 1000;
var DRAWN_SEC = 0.05;
function createMenus(input) {
  let hovered = false;
  let last;
  return {
    mouse: () => hovered && !input.narrow(),
    spot: () => last,
    hover() {
      if (hovered)
        return;
      hovered = true;
      input.redraw();
    },
    down(spot) {
      last = { ...spot, at: input.now() };
      input.redraw();
    },
    async open(place, spec) {
      if (typeof place !== "string")
        return input.open({ ...spec, ...place });
      const spot = last?.key === place && input.now() - last.at < FRESH_MS ? last : undefined;
      if (!spot)
        return input.open({ ...spec, anchorKey: place, align: "start" });
      await task.wait(DRAWN_SEC);
      return input.open({ ...spec, anchorKey: spotKey(spot), align: "start" });
    }
  };
}

// src/board.ts
var emptySnapshot = {
  states: [],
  entries: [],
  tasks: [],
  questions: [],
  agents: [],
  queue: { capacity: 0, used: 0, freeMemoryMb: 0, memPercent: 0, cpuPercent: 0, jobs: [], recent: [] }
};
var keyOf = (item, index) => {
  const value = item;
  return String(value?.id ?? value?.url ?? value?.sessionID ?? index);
};
var same2 = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
function shareStructure(previous, next) {
  const out = { ...next };
  for (const key of Object.keys(next)) {
    const before = previous[key];
    const after = next[key];
    if (same2(before, after)) {
      out[key] = before;
      continue;
    }
    if (!Array.isArray(before) || !Array.isArray(after))
      continue;
    const old = new Map(before.map((item, index) => [keyOf(item, index), item]));
    const items = after.map((item, index) => {
      const match = old.get(keyOf(item, index));
      return match !== undefined && same2(match, item) ? match : item;
    });
    out[key] = items.length === before.length && items.every((item, index) => item === before[index]) ? before : items;
  }
  return out;
}

// src/gui/feed.ts
var outputOf = (reply) => reply.json && typeof reply.json === "object" && "output" in reply.json ? reply.json.output : reply.json;
var errorOf = (reply) => {
  const body = reply.json;
  const said = body?.message ?? body?.error?.message ?? body?.data?.message;
  return String(said || reply.error || reply.text || `The server answered ${reply.status}`).slice(0, 200);
};
var NO_METHOD = /method_not_found|Unknown RPC method/i;
function failureOf(reply) {
  if (reply.status === 0)
    return "offline";
  const text = `${reply.text ?? ""} ${reply.error ?? ""}`;
  if (NO_METHOD.test(text))
    return "no-method";
  if (reply.status === 404 || /rpc\.unavailable|RPC is unavailable/i.test(text))
    return "missing";
  return "error";
}
var failureOfError = (error) => error.failure ?? "error";
var lacksMethod = (error) => failureOfError(error) === "no-method";
function createFeed(input) {
  const now = input.now ?? Date.now;
  let snapshot = emptySnapshot;
  let status = "loading";
  let error = "";
  let loadedAt = 0;
  const hashes = {};
  let running;
  let queued;
  let whole = false;
  const fail = (reply) => {
    const kind = failureOf(reply);
    const next = kind === "no-method" ? "error" : kind;
    const text = errorOf(reply);
    if (next === status && text === error)
      return;
    status = next;
    error = text;
    input.onChange();
  };
  const accept = (next) => {
    const shared = shareStructure(snapshot, next);
    const same = status === "ready" && Object.keys(shared).every((key) => shared[key] === snapshot[key]);
    loadedAt = now();
    status = "ready";
    error = "";
    snapshot = shared;
    if (!same)
      input.onChange();
  };
  const load = async (want) => {
    if (!whole) {
      const have = {};
      for (const part of want)
        if (hashes[part])
          have[part] = hashes[part];
      const reply = await input.call("sync", { have, want });
      if (reply.ok) {
        const changed = outputOf(reply)?.changed ?? {};
        const parts = {};
        for (const name of Object.keys(changed)) {
          const piece = changed[name];
          if (!piece)
            continue;
          parts[name] = piece.data;
          hashes[name] = piece.hash;
        }
        return accept(mergeParts(snapshot, parts));
      }
      if (failureOf(reply) !== "no-method")
        return fail(reply);
      whole = true;
    }
    const reply = await input.call("list", {});
    if (!reply.ok)
      return fail(reply);
    accept(outputOf(reply));
  };
  const refresh = (parts) => {
    if (running) {
      queued = new Set([...queued ?? [], ...parts]);
      return running;
    }
    running = (async () => {
      let want = parts;
      while (want) {
        try {
          await load(want);
        } catch (reason) {
          fail({ ok: false, status: -1, text: reason instanceof Error ? reason.message : String(reason) });
        }
        want = queued ? [...queued] : undefined;
        queued = undefined;
      }
    })().finally(() => {
      running = undefined;
    });
    return running;
  };
  return {
    server: input.server,
    directory: input.directory,
    status: () => status,
    error: () => error,
    snapshot: () => snapshot,
    has: (part) => whole ? loadedAt > 0 : hashes[part] !== undefined,
    loadedAt: () => loadedAt,
    refresh,
    async run(method, args, timeoutSec) {
      const reply = await input.call(method, args, timeoutSec);
      if (!reply.ok)
        throw Object.assign(new Error(reply.status === 0 ? "The server did not answer" : errorOf(reply)), { failure: failureOf(reply) });
      return outputOf(reply);
    }
  };
}

// src/gui/projects.ts
var MISSING_MS = 60000;
function createProjects(now, onChange) {
  const held = new Map;
  const of = (server) => {
    let mine = held.get(server);
    if (!mine)
      held.set(server, mine = { asked: -Infinity });
    return mine;
  };
  const read = async (feed) => {
    const mine = of(feed.server);
    if (mine.missing && now() - mine.asked < MISSING_MS)
      return;
    mine.asked = now();
    const before = JSON.stringify([mine.hash, mine.problem, mine.missing]);
    try {
      const answer = await feed.run("projects", mine.hash ? { have: mine.hash } : {});
      mine.problem = undefined;
      mine.missing = false;
      if (answer.data) {
        mine.data = answer.data;
        mine.hash = answer.hash;
      }
    } catch (error) {
      const failure = failureOfError(error);
      if (failure === "no-method") {
        mine.missing = true;
        mine.data = mine.hash = mine.problem = undefined;
      } else if (failure === "error")
        mine.problem = error.message;
    }
    if (JSON.stringify([mine.hash, mine.problem, mine.missing]) !== before)
      onChange();
  };
  return {
    of: (server) => of(server),
    load: (feed) => {
      const mine = of(feed.server);
      return mine.reading ??= read(feed).finally(() => mine.reading = undefined);
    }
  };
}
var offered = (state) => !state.missing && (state.data ? state.data.known > 1 : state.all);
var showsAll = (state) => state.all && offered(state);
var needsYou = (data) => (data?.projects ?? []).flatMap((project) => project.agents.filter((agent) => agent.state === "waiting").map((agent) => ({ project, agent }))).sort((a, b) => (a.agent.since ?? 0) - (b.agent.since ?? 0));
function drawScope(kit, view, state, act) {
  if (!offered(state))
    return null;
  const waiting = needsYou(state.data).length;
  return kit.ui.segmented({
    key: "scope-switch",
    showLabels: true,
    label: "Agents shown",
    value: state.all ? "all" : "this",
    items: [
      { id: "this", label: "This project" },
      { id: "all", label: waiting ? `All projects ${waiting}` : "All projects" }
    ],
    onChange: view.Handler((event) => act.scope(event.value === "all"))
  });
}
var stateWords = (state) => state === "waiting" ? ["Needs you", "status-warning"] : state === "stuck" ? ["Looks stuck", "status-warning"] : state === "working" ? ["Working", "accent"] : ["Idle", "icon-weak"];
function drawProjects(kit, state, act, retry) {
  const { ui, now, on, title, muted, small, pressable, listRow, listHeading, message, chip, roleMark } = kit;
  const fit = (content) => fitted(content, kit.narrow ? 28 : 40);
  const { data } = state;
  if (!data)
    return [
      state.problem ? message("circle-exclamation", "The projects did not load", state.problem, ui.button({ key: "retry", text: "Try again", size: "small", variant: "neutral", onPress: on(retry) })) : ui.col({ w: "full", center: true, py: 48 }, [ui.loader({ size: 16 })])
    ];
  const row = (project, agent, lines) => listRow({ key: `project-agent:${project.id}:${agent.sessionID}`, ...pressable(`${agent.name}, ${project.name}`, () => act.agent(project, agent)) }, roleMark(agent.role), [title(agent.name, { weight: "medium", color: "text-strong" }), ...lines], [chip(`state:${project.id}:${agent.sessionID}`, ...stateWords(agent.state), {})]);
  const waiting = needsYou(data);
  const needs = waiting.length ? [
    listHeading("Needs you", waiting.length, { key: "needs-you" }, ui.box({ w: 6, h: 6, radius: 3, fill: "status-warning" })),
    ...waiting.map(({ project, agent }) => row(project, agent, [
      agent.note ? muted(fit(agent.note), { maxLines: 3, color: "text-chrome" }) : null,
      small(dots(fit(project.name), agent.role, agent.since !== undefined && ago(agent.since, now)))
    ]))
  ] : [];
  const summary = (project) => {
    const working = project.agents.filter((agent) => agent.state === "working").length;
    return dots(working > 0 && `${working} working`, project.questions > 0 && count(project.questions, "question"), project.plans > 0 && `${count(project.plans, "plan")} to approve`, project.decisions > 0 && `${count(project.decisions, "goal")} to decide`);
  };
  const group = (project) => ui.col({ key: `project:${project.id}`, w: "full" }, [
    ui.frame({ key: `project-head:${project.id}`, w: "full", direction: "col", gap: 2, px: 16, pt: 14, pb: 6, role: "heading", label: project.name, help: project.directory }, [
      title(fit(project.name), { weight: "medium", color: "text-strong" }),
      summary(project) ? small(summary(project)) : null,
      project.error ? small(fit(`This board could not be read: ${project.error}`), { color: "status-danger", maxLines: 3 }) : null
    ]),
    ...project.agents.filter((agent) => agent.state !== "waiting").map((agent) => {
      const seen = agent.state === "working" ? "working now" : lastSeen({ busy: false, running: 0, lastActive: agent.lastActive ?? null }, now);
      return row(project, agent, [
        small(dots(agent.role, seen)),
        agent.work ? small(fit(agent.work), { maxLines: 2, color: "text-muted" }) : null,
        agent.state === "stuck" ? small(fit(`Looks stuck: ${agent.note}`), { maxLines: 3, color: "status-warning" }) : null
      ]);
    })
  ]);
  if (data.projects.length === 0)
    return [message("brain", "Nothing going on", "Agents at work in your projects appear here")];
  return [...needs, ...data.projects.map(group)];
}

// src/gui/role-icons.ts
var ICONS = { Coordinator: "branch-out", Worker: "code", Reviewer: "eye", Investigator: "magnifying-glass", Challenger: "shield" };
var OWN2 = "graduation-cap";
var roleIcon = (role) => Object.hasOwn(ICONS, role) ? ICONS[role] : OWN2;
var roleOfTitle = (title) => Object.keys(ICONS).find((role) => title?.startsWith(`${markOf(role)} `));
function createRoleBadges(Sessions) {
  const given = new Map;
  return () => {
    if (typeof Sessions.SetOwner !== "function")
      return;
    for (const session of Sessions.List()) {
      const role = roleOfTitle(session.title);
      if (given.get(session.id) === role)
        continue;
      try {
        Sessions.SetOwner(session.id, role ? { badge: role, icon: roleIcon(role) } : undefined);
      } catch {}
      if (role)
        given.set(session.id, role);
      else
        given.delete(session.id);
    }
  };
}
function addRoleHeader(ctx, ui) {
  if (typeof ctx.AddSlot !== "function")
    return;
  const Sessions = ctx.GetService("Sessions");
  return ctx.AddSlot({
    id: "role",
    at: "session.header",
    render: (_view, props) => {
      const role = props.sessionId ? roleOfTitle(Sessions.Get(props.sessionId, props.server)?.title) : undefined;
      if (!role)
        return null;
      const icon = ui.icon(roleIcon(role), { size: 16, color: role === "Coordinator" ? "accent" : "icon-base" });
      return ui.row({ gap: 6, align: "center", help: role }, props.compact ? [icon] : [icon, ui.text(role, { size: 13, color: "text-weak" })]);
    }
  });
}

// src/gui/view.ts
var TABS = [
  { id: "questions", label: "Questions", icon: "speech-bubble" },
  { id: "goals", label: "Goals", icon: "task" },
  { id: "roadmap", label: "Roadmap", icon: "checklist" },
  { id: "prs", label: "PRs", icon: "branch" },
  { id: "issues", label: "Issues", icon: "info" },
  { id: "agents", label: "Agents", icon: "brain" },
  { id: "queue", label: "Queue", icon: "console" },
  { id: "activity", label: "Activity", icon: "clock" }
];
var NEEDS = {
  questions: ["questions"],
  goals: [],
  roadmap: ["tasks"],
  prs: ["entries", "states"],
  issues: [],
  agents: ["agents", "states"],
  queue: ["jobs", "recent", "usage"],
  activity: []
};
var openQuestions = (snapshot) => snapshot.questions.filter((q) => q.status === "pending").sort((a, b) => a.askedAt - b.askedAt);
var currentQuestion = (snapshot, chosen) => {
  const open = openQuestions(snapshot);
  return open.find((q) => q.id === chosen) ?? open[0];
};
function pickedOptions(question, picked, typed) {
  if (picked)
    return picked.filter((index) => question.options[index]);
  if (typed.trim())
    return [];
  const recommended = question.options.flatMap((option, index) => option.recommended ? [index] : []);
  return question.multiple ? recommended : recommended.slice(0, 1);
}
function togglePick(question, picked, typed, index) {
  const now = pickedOptions(question, picked, typed);
  if (now.includes(index))
    return question.multiple || typed.trim() ? now.filter((item) => item !== index) : now;
  return question.multiple ? [...now, index].sort((a, b) => a - b) : [index];
}
var answerOf = (question, picked, typed) => formatAnswer(pickedOptions(question, picked, typed).map((index) => question.options[index].label), typed) || undefined;
function drawPanel(ui, view, props, feed, state, act) {
  const { now } = state;
  const snapshot = feed.snapshot();
  const narrow = props.width < 420;
  const on = (run) => view.Handler(() => run());
  const text = (content, more) => ui.text(content, more.noWrap ? more : { wrap: true, ...more });
  const title = (content, more = {}) => text(content, { size: 13, lineHeight: 16, color: "text-chrome", ...more });
  const muted = (content, more = {}) => text(content, { size: 12, lineHeight: 16, color: "text-muted", ...more });
  const small = (content, more = {}) => text(content, { size: 11, lineHeight: 14, color: "text-faint", ...more });
  const grown = { grow: 1, shrink: true, minW: 0 };
  const pressable = (label, run) => ({
    role: "button",
    label,
    focusable: true,
    hover: "surface-hover",
    press: "surface-press",
    onPress: on(run)
  });
  const opensMenu = (key, label, open) => ({
    key,
    ...pressable(label, () => open(key)),
    menuTrigger: true,
    onHover: view.Handler((event) => void (event.entered && state.menus.hover())),
    onContextMenu: view.Handler(({ x, y }) => open(x === undefined || y === undefined ? key : { x, y })),
    onDrag: state.menus.mouse() ? view.Handler(({ phase, x, y }) => void (phase === "down" && x !== undefined && y !== undefined && state.menus.down({ key, x, y }))) : undefined
  });
  const spot = state.menus.spot();
  const menuMark = (key) => spot && spot.key === key ? ui.box({ key: spotKey(spot), pin: { left: spot.x, top: spot.y }, w: 1, h: 1 }) : null;
  const menuVersion = `${state.menus.mouse()}|${spot && spotKey(spot)}`;
  const strip = (props, children) => ui.frame({ w: "full", border: "border-weak", borderSides: [0, 0, 0.5, 0], ...props }, children);
  const dot = (tone, more = {}) => ui.box({ w: 6, h: 6, radius: 3, fill: tone === "accent" ? "accent" : `status-${tone}`, ...more });
  const colorOf = (tone, none) => tone === undefined ? none : tone === "accent" ? "accent" : `status-${tone}`;
  const icon = (name, tone) => ui.icon(name, { size: 16, color: colorOf(tone, "icon-weak") });
  const listRow = (props, lead, lines, end = []) => ui.frame({ w: "full", direction: "row", gap: 10, px: 16, py: 9, align: "start", ...props }, [lead, ui.col({ ...grown, gap: 4 }, lines), ...end, menuMark(props.key)]);
  const listHeading = (name, amount, more = {}, lead, end) => ui.frame({ w: "full", direction: "row", gap: 6, px: 16, pt: 14, pb: 6, align: "center", role: "heading", label: `${name}, ${amount}`, ...more }, [
    lead,
    ui.text(name, { size: 12, lineHeight: 16, weight: 500, color: "text-muted" }),
    ui.text(String(amount), { size: 11, lineHeight: 14, color: "text-faint" }),
    end
  ]);
  const ending = (about, label = "", tone) => ui.row({ gap: 4 }, [
    about ? ui.text(label ? `${about} ·` : about, { size: 12, lineHeight: 16, color: "text-faint", tabular: true }) : null,
    label ? ui.text(label, { size: 12, lineHeight: 16, color: colorOf(tone, "text-muted") }) : null
  ]);
  const roleMark = (role) => role ? ui.box({ w: 16, h: 16, help: role }, [ui.icon(roleIcon(role), { size: 16, color: role === "Coordinator" ? "accent" : "icon-base" })]) : icon("brain");
  const chip = (key, label, fill, press, current = false) => ui.frame({ key, direction: "row", gap: 6, h: 20, px: 7, radius: 5, align: "center", fill: current ? "surface-selected" : "surface-1", ...press }, [
    ui.box({ w: 6, h: 6, radius: 3, fill }),
    ui.text(label, { size: 11, lineHeight: 14, color: current ? "text-strong" : "text-muted", tabular: true })
  ]);
  const { selection } = state;
  const pick = (key, label) => {
    if (!selection.keys)
      return;
    const checked = selection.keys.has(key);
    return {
      props: { ...pressable(label, () => act.select.toggle(key)), role: "checkbox", checked, fill: checked ? "surface-selected" : undefined },
      mark: ui.box({ w: 16, h: 16, center: true }, [ui.checkbox({ text: "", checked, presentation: true, surface: "layer-1" })])
    };
  };
  const dotsButton = (key, label, open, beside = false) => ui.box({ my: beside ? 0 : -4 }, [ui.iconButton({ key: `more:${key}`, icon: "outline-dots", variant: "ghost-muted", size: "small", menuTrigger: true, label: `Actions for ${label}`, help: "More actions", onPress: on(() => open(`more:${key}`)) })]);
  const context = (key, open) => ({
    onContextMenu: view.Handler(({ x, y }) => open(x === undefined || y === undefined ? key : { x, y }))
  });
  const message = (name, head, body, action) => ui.col({ w: "full", grow: 1, center: true, px: 24, py: 48 }, [
    icon(name),
    text(head, { size: 13, lineHeight: 20, weight: "medium", color: "text-strong", textAlign: "center", mt: 8, role: "heading" }),
    body ? text(body, { size: 13, lineHeight: 20, color: "text-muted", textAlign: "center", maxW: 400, mt: 4 }) : null,
    action ? ui.box({ mt: 16 }, [action]) : null
  ]);
  const retry = () => ui.button({ key: "retry", text: "Try again", size: "small", variant: "neutral", onPress: on(act.retry) });
  const card = (key, children, more = {}) => ui.frame({ key, direction: "col", w: "full", fill: "bg-base", radius: 10, shadow: "raised", ...more }, children);
  const option = (question, index, chosen, disabled) => {
    const item = question.options[index];
    return ui.option({
      key: `option:${question.id}:${index}`,
      direction: "row",
      w: "full",
      gap: 10,
      px: 10,
      py: 7,
      radius: 6,
      align: "center",
      label: item.label,
      focusable: true,
      disabled,
      selected: chosen,
      fill: chosen && !question.multiple ? "surface-selected" : undefined,
      hover: "surface-hover",
      press: "surface-press",
      onPress: on(() => act.pick(question, index))
    }, [
      question.multiple ? ui.checkbox({ text: "", checked: chosen, presentation: true, surface: "layer-1" }) : null,
      ui.col({ ...grown, gap: 2 }, [
        text(item.recommended ? `${item.label} (Recommended)` : item.label, { size: 13, lineHeight: 20, color: "text-strong" }),
        item.description ? muted(item.description) : null
      ]),
      chosen && !question.multiple ? ui.icon("check", { size: 16, color: "icon-base" }) : null
    ]);
  };
  const thread = (question) => ui.col({ key: `thread:${question.id}`, w: "full", gap: 12 }, [
    ...question.thread.map((entry, index) => ui.col({ key: `message:${index}`, w: "full", gap: 4 }, [
      muted(entry.role === "user" ? "You" : question.agent ?? "The agent"),
      entry.role === "user" ? text(entry.text, { size: 13, lineHeight: 20, color: "text-strong", selectable: true }) : ui.markdown({ source: entry.text, size: "normal" })
    ])),
    question.thinking ? ui.row({ gap: 8, align: "center" }, [ui.loader({ size: 14 }), muted(`${question.agent ?? "The agent"} is writing a reply`)]) : null
  ]);
  const inputBar = (field, button) => ui.row({ w: "full", minH: 44, gap: 8, pl: 16, pr: 8, py: 8, radius: 10, fill: "surface-1", shadow: "raised", align: "end" }, [field, button]);
  const openCard = (question) => {
    const sending = state.sending === question.id;
    const chosen = pickedOptions(question, state.picked, state.answer.Text());
    const asking = state.asking || question.thread.length > 0 || question.thinking;
    return ui.col({ key: `question:${question.id}`, w: "full", gap: 8 }, [
      card(`card:${question.id}`, [
        ui.row({ w: "full", gap: 8, pl: 10, pr: 4, align: "start" }, [
          text(question.question, { ...grown, size: 13, lineHeight: 16, weight: "medium", color: "text-strong", selectable: true, role: "heading", my: 8 }),
          ui.iconButton({ key: `dismiss:${question.id}`, icon: "close", variant: "ghost-muted", label: "Dismiss", help: "Dismiss", mt: 2, disabled: sending, onPress: on(() => act.dismiss(question)) })
        ]),
        ui.row({ w: "full", gap: 8, pl: 10, pr: 4, align: "center" }, [
          ui.row({
            key: `asker:${question.id}`,
            px: 6,
            py: 4,
            ml: -6,
            radius: 6,
            shrink: true,
            minW: 0,
            ...pressable(`Go to ${question.agent ?? "the agent"}'s session`, () => act.session(question.sessionID, "This question")),
            help: "Go to session"
          }, [muted(dots(question.agent ?? "Agent", ago(question.askedAt, now)), { truncate: true, noWrap: true })]),
          ui.spacer({ grow: 1 }),
          asking ? null : ui.button({ key: `aside:${question.id}`, text: "Ask the agent", variant: "ghost-muted", size: "normal", disabled: sending, onPress: on(act.toggleAsking) })
        ]),
        question.wish ? ui.col({ w: "full", gap: 2, px: 10, pt: 4, pb: 4 }, [muted("Standing wish"), text(question.wish, { size: 13, lineHeight: 18, color: "text-strong", selectable: true })]) : null,
        question.context.trim() ? ui.box({ w: "full", px: 10, pt: 4, pb: 8 }, [ui.markdown({ source: question.context, size: "normal" })]) : null,
        question.options.length ? ui.listbox({ key: `options:${question.id}`, w: "full", gap: 1, focusGroup: true, label: question.multiple ? `${question.question} Pick any number.` : question.question }, question.options.map((_, index) => option(question, index, chosen.includes(index), sending))) : null
      ], { pad: 6 }),
      inputBar(ui.field({
        key: `answer:${question.id}`,
        ...grown,
        mt: 2,
        mb: 6,
        variant: "bare",
        editor: state.answer,
        multiline: true,
        maxH: 160,
        placeholder: "Type your answer…",
        label: "Your answer",
        readOnly: sending,
        keys: ["Enter", "Shift+Enter"],
        onSubmit: on(() => act.answer(question))
      }), ui.button({
        key: `send:${question.id}`,
        text: "Send",
        variant: "primary",
        size: "normal",
        loading: sending,
        disabled: answerOf(question, state.picked, state.answer.Text()) === undefined,
        onPress: on(() => act.answer(question))
      })),
      asking ? ui.col({ key: `side:${question.id}`, w: "full", gap: 12, pt: 8 }, [
        question.thread.length || question.thinking ? ui.box({ w: "full", px: 16 }, [thread(question)]) : null,
        inputBar(ui.field({
          key: `side-field:${question.id}`,
          ...grown,
          mt: 2,
          mb: 6,
          variant: "bare",
          editor: state.side,
          placeholder: "Ask about this question…",
          label: "Side question",
          readOnly: question.thinking,
          onSubmit: on(() => act.ask(question))
        }), ui.button({ key: `ask:${question.id}`, text: "Ask", variant: "neutral", size: "normal", disabled: question.thinking || !state.side.Text().trim(), onPress: on(() => act.ask(question)) }))
      ]) : null
    ]);
  };
  const questions = () => {
    const open = openQuestions(snapshot);
    if (open.length === 0)
      return [message("circle-check", "No open questions", "Questions from your agents appear here")];
    if (selection.keys)
      return open.map((question) => {
        const key = `question:${question.id}`;
        const { props, mark } = pick(key, question.question);
        return card(key, [listRow({ key: `pick:${key}`, radius: 10, ...props }, mark, [title(question.question, { maxLines: 2, color: "text-strong" }), muted(dots(question.agent, ago(question.askedAt, now)))])]);
      });
    const current = currentQuestion(snapshot, state.openQuestion);
    return open.map((question) => question === current ? openCard(question) : card(`question:${question.id}`, [
      ui.row({ w: "full", gap: 8, px: 10, py: 8, radius: 6, align: "center", ...pressable(question.question, () => act.open(question)) }, [
        ui.col({ ...grown, gap: 4 }, [title(question.question, { maxLines: 2, weight: "medium", color: "text-strong" }), muted(dots(question.agent, ago(question.askedAt, now)))]),
        icon("chevron-down")
      ])
    ], { pad: 6 }));
  };
  const { spend } = state.extras;
  const spent = (used) => dots(spendWords(used).tokens, spendWords(used).cost);
  const usage = (more) => spend && tokenCount(spend.total) > 0 ? ui.text(spent(spend.total), { key: "usage", size: 12, lineHeight: 16, color: "text-muted", tabular: true, help: [...spendParts(spend.total), more].filter(Boolean).join(`
`) }) : null;
  const stateOf = (id) => snapshot.states.find((item) => item.id === id);
  const prsOf = (id) => snapshot.entries.filter((entry) => entry.task === id);
  const statusOf = (task2) => TASK_STATUSES.find((status) => status.id === task2.status)?.label ?? task2.status;
  const glyph = (task2) => {
    const named = {
      waiting_human: "circle-exclamation",
      blocked: "lock",
      in_review: "eye",
      ready: "circle-check",
      verifying: "flask",
      completed: "circle-check",
      cancelled: "circle-x",
      paused: "clock"
    };
    const name = named[task2.status];
    if (name)
      return icon(name, taskTone2(task2.status));
    return ui.box({ w: 16, h: 16, pad: 2 }, [
      ui.frame({ w: 12, h: 12, radius: 6, border: colorOf(taskTone2(task2.status), "icon-weak"), align: "center", justify: "center" }, [task2.status === "working" ? dot("accent") : null])
    ]);
  };
  const indent = (depth) => 8 + Math.min(depth, narrow ? 3 : 8) * (narrow ? 12 : 16);
  const roadmapRow = (props, fold, children) => ui.frame({ w: "full", direction: "row", gap: 8, pr: 16, py: 9, align: "start", ...props }, [ui.box({ w: 16, h: 16 }, [fold]), ...children, menuMark(props.key)]);
  const foldButton = (key, folded, name) => ui.box({ key: `fold:${key}`, w: 16, h: 16, radius: 4, ...pressable(folded ? `Show tasks of ${name}` : `Hide tasks of ${name}`, () => act.fold(key)) }, [
    ui.icon(folded ? "chevron-right" : "chevron-down", { size: 16, color: "icon-weak" })
  ]);
  const issuesOf = (id) => {
    const found = new Map((state.extras.acts?.actions ?? []).filter((action) => action.taskID === id && action.on === "issue" && action.number).map((action) => [action.url, action]));
    return [...found.values()];
  };
  const taskRow = (row) => {
    const { task: task2 } = row;
    const key = `task:${task2.id}`;
    const closed = isClosed(task2) || task2.archived;
    const urgent = task2.status === "waiting_human" || task2.status === "blocked";
    const used = spend?.tasks[task2.id];
    const work = snapshot.work?.find((item) => item.task === task2.id);
    const opened = state.toggled.has(`work:${task2.id}`);
    const told = work && workLine(work, now);
    const line = told && (told.alert || opened || row.folded !== false && !told.text.startsWith("Nothing running")) ? told : undefined;
    const picked = pick(key, task2.title);
    const chips = picked ? [] : [
      ...prsOf(task2.id).map((entry) => chip(`chip:${entry.url}`, entry.pr ? `PR #${entry.pr}` : "PR", colorOf(stateTone(stateOf(entry.state)?.urgency ?? 1), "icon-weak"), { my: -2, ...pressable(`Review ${entry.title}`, () => act.review(entry)), help: entry.title })),
      ...issuesOf(task2.id).map((action) => {
        const item = state.extras.items?.issues.find((issue) => sameURL(issue.url, action.url));
        return chip(`chip:${task2.id}:${action.url}`, `Issue #${action.number}`, item ? "status-success" : "icon-weak", {
          my: -2,
          ...pressable(`Open issue #${action.number}`, () => act.items.open(item ? issueTarget(item) : { on: "issue", number: action.number, url: action.url, title: action.title })),
          help: action.title
        });
      })
    ];
    return roadmapRow({ pl: indent(row.depth), help: task2.note || undefined, ...picked ? { key, ...picked.props } : opensMenu(key, `${task2.title}, ${statusOf(task2)}`, (place) => act.taskMenu(task2, place)) }, row.folded === undefined ? null : foldButton(task2.id, row.folded, task2.title), [
      picked?.mark ?? glyph(task2),
      ui.col({ ...grown, gap: 4 }, [
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 6, align: "center" }, [
          title(task2.title, { maxLines: 2, shrink: true, minW: 0, color: closed ? "text-muted" : "text-strong" }),
          row.progress?.total ? ui.text(`${row.progress.done}/${row.progress.total}`, { size: 11, lineHeight: 14, color: "text-faint", tabular: true }) : null,
          ...chips
        ]),
        row.under ? small(row.under, { truncate: true, noWrap: true }) : null,
        task2.note && (opened || urgent && !closed && !line?.text.includes(task2.note)) ? small(task2.note, { maxLines: opened ? 12 : 3, color: "text-muted" }) : null,
        line ? ui.box({ key: `work:${task2.id}`, w: "full", radius: 4, ...picked ? {} : pressable(`${opened ? "Hide" : "Show"} progress: ${line.text}`, () => act.fold(`work:${task2.id}`)) }, [
          small(line.text, { ...opened ? { maxLines: 4 } : { truncate: true, noWrap: true }, color: line.alert ? "status-warning" : "text-faint" })
        ]) : null,
        work && opened ? ui.col({ key: `progress:${task2.id}`, w: "full", gap: 8, pt: 4, pb: 2 }, workSections(work, now).map((section) => ui.col({ key: section.heading, w: "full", gap: 2 }, [
          small(section.heading, { weight: 500, color: "text-muted" }),
          ...section.lines.map((item) => small(item.text, { maxLines: 4, color: item.alert ? "status-warning" : "text-muted" }))
        ]))) : null,
        used && opened ? small(spent(used), { tabular: true, help: spendParts(used).join(`
`) }) : null
      ]),
      ending(narrow ? "" : task2.agent ?? "", statusOf(task2), taskTone2(task2.status))
    ]);
  };
  const closedRow = (row) => roadmapRow({ key: row.key, pl: indent(row.depth), ...pressable(`${row.count} ${row.completed ? "completed" : "closed"}`, () => act.fold(row.key)) }, icon(row.folded ? "chevron-right" : "chevron-down"), [icon("circle-check", "success"), title(`${row.count} ${row.completed ? "completed" : "closed"}`, { color: "text-muted" })]);
  const newTask = (small = false) => small ? ui.iconButton({ key: "new-task", icon: "plus-small", size: "small", variant: "neutral", label: "New task", help: "New task", onPress: on(act.newTask) }) : ui.button({ key: "new-task", text: "New task", icon: "plus-small", size: "small", variant: "neutral", onPress: on(act.newTask) });
  const progress = () => {
    const parts = roadmapParts(snapshot.tasks);
    const total = parts.reduce((sum, part) => sum + part.count, 0);
    if (total === 0)
      return snapshot.tasks.length ? strip({ key: "progress", direction: "row", px: 16, py: 8, justify: "end" }, [newTask()]) : null;
    const done = parts.find((part) => part.tone === "success")?.count ?? 0;
    const fill = (tone) => colorOf(tone === "muted" ? undefined : tone, "icon-weak");
    return strip({ key: "progress", direction: "col", gap: 10, px: 16, py: 14 }, [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        title(`${done} of ${total} completed`, { weight: "medium", color: "text-strong" }),
        muted(`${Math.round(done / total * 100)}%`, { tabular: true }),
        ui.spacer({ grow: 1 }),
        usage(spend && tokenCount(spend.untied) > 0 ? `${spendWords(spend.untied).tokens} not tied to a task` : undefined),
        newTask(narrow)
      ]),
      ui.row({ w: "full", h: 6, radius: 3, clip: true, role: "img", label: parts.map((part) => `${part.count} ${part.label.toLowerCase()}`).join(", ") }, parts.map((part) => ui.box({ key: `part:${part.tone}`, h: 6, minW: 4, grow: part.count, fill: fill(part.tone) }))),
      ui.frame({ w: "full", direction: "row", wrap: true, gap: 6, role: "group", label: "Show only", focusGroup: true }, parts.map((part) => {
        const current = state.filter === part.tone;
        return chip(`filter:${part.tone}`, `${part.count} ${part.label.toLowerCase()}`, fill(part.tone), { ...pressable(`${part.label}, ${part.count}`, () => act.filter(current ? undefined : part.tone)), selected: current }, current);
      }))
    ]);
  };
  const roadmap = () => {
    if (snapshot.tasks.length === 0)
      return message("checklist", "No tasks yet", "Tasks appear here when your agents plan their work", newTask());
    const filter = roadmapParts(snapshot.tasks).some((part) => part.tone === state.filter) ? state.filter : undefined;
    const active = outline(snapshot.tasks, state.toggled, filter);
    const archived = filter ? [] : buildRoadmap(snapshot.tasks).flatMap((row) => row.archived ? [{ kind: "task", key: row.task.id, task: row.task, depth: row.depth }] : []);
    const rows = [...active, ...state.showArchived ? archived : []];
    const divider = archived.length ? active.length : -1;
    return ui.virtualList({
      key: "roadmap",
      w: "full",
      h: "full",
      grow: 1,
      minH: 0,
      count: rows.length + (divider < 0 ? 0 : 1),
      estimatedRowHeight: 34,
      version: `${menuVersion}|${narrow}|${selection.keys && [...selection.keys].join()}|${JSON.stringify(spend?.tasks)}|${snapshot.entries.length}|${state.extras.acts?.actions.length}|${state.extras.items?.issues.length}|${feed.loadedAt()}|${state.showArchived}|${filter}|${[...state.toggled].join()}`,
      rowKey: (index) => {
        if (index === divider)
          return "archived";
        const row = rows[index > divider && divider >= 0 ? index - 1 : index];
        return row.kind === "task" ? `task:${row.task.id}` : row.key;
      },
      renderRow: (index) => {
        if (index === divider)
          return listHeading("Archived", archived.length, { key: "archived", ...pressable(`Archived, ${archived.length}`, act.toggleArchived) }, null, ui.icon(state.showArchived ? "chevron-down" : "chevron-right", { size: 14, color: "icon-weak" }));
        const row = rows[index > divider && divider >= 0 ? index - 1 : index];
        return row.kind === "closed" ? closedRow(row) : taskRow(row);
      }
    });
  };
  const prRow = (entry) => {
    const item = pullOf(state.extras.items, entry);
    return itemRow(kit, state.extras.acts, item ? pullTarget(item, entry) : entryTarget(entry), `pr:${entry.url}`, [
      title(entry.title, { maxLines: 2 }),
      small(dots(entry.pr ? `#${entry.pr}` : null, entry.agent, ago(entry.updatedAt, now))),
      entry.note ? small(entry.note, { maxLines: 3, color: "text-muted" }) : null
    ], { ...act.items, open: () => act.review(entry) }, !!item, colorOf(stateTone(stateOf(entry.state)?.urgency ?? 1), "icon-weak"));
  };
  const prs = () => {
    const others = drawOtherPulls(kit, state.extras, snapshot.entries, act.items);
    if (snapshot.entries.length === 0)
      return [others ?? message("branch", "No open PRs", "Pull requests your agents open appear here")];
    const own = snapshot.states.slice().sort((a, b) => a.urgency - b.urgency).map((group) => ({ group, entries: snapshot.entries.filter((entry) => entry.state === group.id) })).filter(({ entries }) => entries.length > 0).map(({ group, entries }) => {
      const tone = stateTone(group.urgency);
      return ui.col({ key: `state:${group.id}`, w: "full" }, [listHeading(group.label, entries.length, {}, tone ? dot(tone) : null), ...entries.map(prRow)]);
    });
    return [...own, others];
  };
  const agents = () => {
    const scope = drawScope(kit, view, state.projects, act.projects);
    const head = (children) => strip({ key: "agents-head", direction: "col", gap: 10, px: 16, py: 10 }, children);
    if (showsAll(state.projects))
      return [head([scope]), ...drawProjects(kit, state.projects, act.projects, act.retry)];
    const button = ui.button({ key: "start-agent", text: "Start agent", icon: "plus-small", size: "small", variant: "neutral", onPress: on(() => act.startAgent()) });
    if (snapshot.agents.length === 0)
      return [scope && head([scope]), message("brain", "No agents yet", "Agents that worked in the last day or have open work appear here", button)];
    const working = snapshot.agents.filter((agent) => isActive(agent)).length;
    const counted = muted(`${working} of ${snapshot.agents.length} working`);
    const line = (children) => ui.row({ w: "full", gap: 8, align: "center", justify: "between" }, children);
    const start = head(scope ? [line([scope, button]), line([counted, usage()])] : [line([ui.row({ gap: 12, align: "center" }, [counted, usage()]), button])]);
    const left = snapshot.agents.filter((agent) => shownStops(agent).some((row) => row.state === "stopped")).length;
    const failures = left ? strip({ key: "failures", direction: "col", gap: 4, px: 16, py: 12, fill: "status-danger-bg", role: "status" }, [
      ui.row({ gap: 8, align: "center" }, [dot("danger"), title(`${left} ${left === 1 ? "agent" : "agents"} stopped on an error`, { weight: "medium", color: "text-strong" })]),
      muted("Try now continues an agent where it stopped.")
    ]) : null;
    const stopRow = (row) => {
      const open = state.toggled.has(`error:${row.sessionID}`);
      const stopped = row.state === "stopped";
      const choose = (key, label, variant, run) => ui.button({ key: `${key}:${row.sessionID}`, text: label, size: "small", variant, onPress: on(run) });
      const buttons = ui.frame({ direction: "row", wrap: true, gap: 4, align: "center" }, [
        choose("resume-error", open ? "Hide error" : "Show error", "ghost", () => act.fold(`error:${row.sessionID}`)),
        stopped ? null : choose("resume-stop", "Stop trying", "ghost", () => act.resume(row.sessionID, "stop")),
        row.state === "trying" ? null : choose("resume-now", "Try now", "neutral", () => act.resume(row.sessionID, "now"))
      ]);
      return ui.frame({ key: `resume:${row.sessionID}`, w: "full", direction: narrow ? "col" : "row", gap: 8, px: 10, py: 8, radius: 6, align: narrow ? "start" : "center", fill: stopped ? "status-danger-bg" : "status-warning-bg" }, [
        ui.col({ ...narrow ? { w: "full" } : grown, gap: 2 }, [
          muted(resumeLine(row, now), { color: stopped ? "status-danger" : "status-warning" }),
          open ? small(row.error, { color: "text-muted", selectable: true }) : null
        ]),
        buttons
      ]);
    };
    const stateOfAgent = (agent) => {
      const stops = shownStops(agent);
      if (snapshot.questions.some((question) => question.status === "pending" && question.sessionID === agent.sessionID))
        return ["Needs your answer", "warning"];
      if (stops.some((row) => row.state === "stopped"))
        return ["Stopped on an error", "danger"];
      if (stops.length)
        return ["Trying again", "warning"];
      if (agent.stuck)
        return ["Looks stuck", "warning"];
      return isActive(agent) ? ["Working", "accent"] : ["Idle"];
    };
    return [
      failures,
      start,
      ...snapshot.agents.map((agent) => {
        const used = spend?.agents[agent.sessionID];
        const [label, tone] = stateOfAgent(agent);
        const row = `agent-row:${agent.sessionID}`;
        const origin = dots(agent.role, agent.startedBy && `by ${agent.startedBy}`);
        const picked = pick(row, agent.name);
        return strip({ direction: "row", gap: 10, px: 16, py: 12, align: "start", ...picked ? { key: row, ...picked.props } : opensMenu(row, agent.name, (place) => act.agentMenu(agent, place)) }, [
          picked?.mark ?? roleMark(agent.role),
          ui.col({ ...grown, gap: 6 }, [
            ui.row({ w: "full", gap: 8, align: "start" }, [
              ui.frame({ ...grown, direction: "row", wrap: true, gap: 6, align: "center" }, [title(agent.name, { weight: "medium", color: "text-strong" }), origin ? muted(origin, { color: "text-faint" }) : null]),
              chip(`state:${agent.sessionID}`, label, colorOf(tone, "icon-weak"), { mt: -2 })
            ]),
            small(dots(lastSeen(agent, now), used && spent(used)), { tabular: true, help: used && spendParts(used).join(`
`) }),
            agent.stuck ? muted(`Looks stuck: ${agent.stuck.reason}`, { maxLines: 3, color: "status-warning" }) : null,
            ...picked ? [] : shownStops(agent).map(stopRow),
            agent.tasks.length && !picked ? ui.col({ key: "tasks", w: "full" }, agent.tasks.map((item) => {
              const key = `agent:${agent.sessionID}:task:${item.id}`;
              const task2 = snapshot.tasks.find((candidate) => candidate.id === item.id);
              return ui.frame({ w: "full", direction: "row", gap: 8, py: 3, radius: 4, align: "start", ...task2 ? opensMenu(key, item.title, (place) => act.taskMenu(task2, place)) : { key, ...pressable(item.title, () => act.session(agent.sessionID, agent.name)) } }, [
                ui.box({ w: 6, h: 6, radius: 3, mt: 5, fill: colorOf(taskTone2(item.status), "icon-weak") }),
                ui.frame({ ...grown, direction: "row", wrap: true, gap: 6 }, [muted(item.title, { maxLines: 2, color: "text-chrome", shrink: true, minW: 0 }), muted(statusOf(item), { color: "text-faint" })]),
                menuMark(key)
              ]);
            })) : null,
            agent.prs.length && !picked ? ui.frame({ key: "prs", w: "full", direction: "row", wrap: true, gap: 6 }, agent.prs.map((item) => {
              const entry = snapshot.entries.find((candidate) => sameURL(candidate.url, item.url));
              const group = stateOf(item.state);
              return chip(`agent:${agent.sessionID}:pr:${item.url}`, item.pr ? `#${item.pr}` : "PR", colorOf(stateTone(group?.urgency ?? 1), "icon-weak"), {
                ...pressable(`${item.title}, ${group?.label ?? item.state}`, () => entry ? act.review(entry) : act.session(agent.sessionID, agent.name)),
                help: `${item.title} · ${group?.label ?? item.state}`
              });
            })) : null
          ]),
          menuMark(row)
        ]);
      })
    ];
  };
  const queue = () => {
    const { jobs, recent, cpuPercent, memPercent, used, capacity, error } = snapshot.queue;
    const running = jobs.filter((job) => job.state === "running");
    const waiting = jobs.filter((job) => job.state !== "running");
    const row = (key, lead, label, meta, sessionID, ended = false) => {
      const job = { id: key.slice(4), description: label, sessionID };
      const picked = pick(key, label);
      const menu = (place) => act.jobMenu(job, ended, place);
      return listRow({ key, ...picked?.props ?? { ...pressable(`${label}, ${meta}`, () => act.output(job)), ...context(key, menu) } }, picked?.mark ?? lead, [title(label, { maxLines: 2 }), narrow ? small(meta, { maxLines: 2 }) : null], [narrow ? null : ending(meta), picked ? null : dotsButton(key, label, menu)]);
    };
    const section = (name, rows) => rows.length ? ui.col({ key: `queue:${name}`, w: "full" }, [listHeading(name, rows.length), ...rows]) : null;
    const meter = (name, percent) => ui.col({ ...grown, gap: 8 }, [
      ui.row({ w: "full", justify: "between" }, [muted(name), muted(`${percent}%`, { color: "text-chrome", tabular: true })]),
      ui.progressBar({ value: percent, max: 100, height: 6, tone: percent >= 90 ? "danger" : percent >= 75 ? "warning" : "neutral", label: name })
    ]);
    const { restart: hold } = snapshot.queue;
    const link = (key, name, action, variant = "neutral") => ui.button({ key, text: name, size: "small", variant, onPress: on(() => act.restart(action)) });
    const restart = () => {
      if (!hold)
        return null;
      if (hold.phase === "off")
        return strip({ key: "restart", direction: "row", gap: 12, px: 16, py: 10, align: "center" }, [
          ui.col({ ...grown, gap: 2 }, [
            title("Restart OpenCode"),
            hold.failed ? small(`Not restarted: ${hold.failed}`, { color: "status-danger" }) : small("Waits until agents and commands are done", { color: "text-muted" })
          ]),
          link("restart-idle", "Restart when idle", "idle")
        ]);
      const names = (label, list) => list.length ? muted(`${label}: ${list.join(", ")}`) : null;
      const { target } = hold;
      const heading = hold.phase === "ready" ? "Ready to restart" : target ? hold.phase === "restarting" ? "Updating the board" : "Waiting to update" : hold.phase === "restarting" ? "Restarting OpenCode" : "Waiting to restart";
      return strip({ key: "restart", direction: "col", gap: 6, px: 16, py: 12, role: "status" }, [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          hold.phase === "ready" ? dot("warning") : ui.loader({ size: 14 }),
          title(heading, { weight: "medium", ...grown }),
          hold.phase === "waiting" && hold.auto ? link("restart-now", target ? "Update now" : "Restart now", "now", "ghost") : null,
          hold.phase === "restarting" ? null : link("restart-cancel", "Cancel", "cancel")
        ]),
        target ? muted(`${target.commit} · ${target.title}`) : null,
        names("Agents", hold.agents),
        names("Commands", hold.commands),
        hold.how ? text(hold.how, { size: 12, lineHeight: 16, color: "text-chrome", selectable: true }) : null,
        small(hold.phase === "restarting" ? "Held work goes on after it" : "New commands and messages are held")
      ]);
    };
    const newVersion = () => {
      const update = hold?.update;
      if (!update || hold.target)
        return null;
      const { version, last, blocked } = update;
      const words = version && updateWords(update);
      if (!words && !last && !blocked)
        return null;
      return strip({ key: "update", direction: "row", gap: 12, px: 16, py: 10, align: "center" }, [
        ui.col({ ...grown, gap: 2 }, [
          version ? title("New version of the board") : null,
          version ? small(`${version.commit} · ${version.title}`, { maxLines: 2, color: "text-muted" }) : null,
          words ? small(words, { maxLines: 2, color: version.checks === "failed" ? "status-danger" : "text-muted" }) : null,
          blocked ? small(blocked, { maxLines: 4, color: "status-warning" }) : null,
          last ? small(`${last.text} · ${ago(last.at, now)}`, { maxLines: 4, color: last.failed ? "status-danger" : "text-muted" }) : null
        ]),
        version && hold.phase === "off" && !update.wanted && version.checks !== "failed" ? ui.button({ key: "update-idle", text: "Update when idle", size: "small", variant: "neutral", onPress: on(() => act.update()) }) : null,
        update.wanted ? link("update-cancel", "Cancel", "cancel") : null
      ]);
    };
    return [
      strip({ key: "load", direction: "col", gap: 10, px: 16, py: 14 }, [
        ui.row({ w: "full", gap: 24 }, [meter("CPU", cpuPercent), meter("Memory", memPercent)]),
        muted(`${used} of ${capacity} slots in use`),
        error ? small(error, { color: "status-danger" }) : null
      ]),
      newVersion(),
      restart(),
      jobs.length || recent.length ? null : message("console", "No commands yet", "Commands your agents queue appear here"),
      section("Running", running.map((job) => row(`job:${job.id}`, ui.loader({ size: 16 }), job.description, dots(job.agent, job.weight, age(job.startedAt ?? job.queuedAt, now), job.paused && "paused", job.restored && "resumed"), job.sessionID))),
      section("Waiting", waiting.map((job) => row(`job:${job.id}`, icon("clock"), job.description, dots(job.agent, job.weight, `queued ${ago(job.queuedAt, now)}`), job.sessionID))),
      section("Finished", recent.map((job) => {
        const result = outcome2(job);
        return row(`job:${job.id}`, icon(result.ok ? "circle-check" : "circle-x", result.ok ? "success" : "danger"), job.description, dots(result.text, job.agent, job.weight, ago(job.finishedAt, now)), job.sessionID, true);
      }))
    ];
  };
  const KINDS = { task: "checklist", pr: "branch", command: "console", question: "speech-bubble", agent: "brain" };
  const activity = () => {
    const { activity: items, problem } = state.extras;
    if (!items)
      return problem ? message("circle-exclamation", "The activity did not load", problem, retry()) : ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 16 })]);
    if (items.length === 0)
      return message("clock", "No activity yet", "What your agents do appears here");
    const spanOf = (at) => now - at < 3600000 ? "Last hour" : now - at < 86400000 ? "Last 24 hours" : "Earlier";
    const rows = [];
    for (const span of ["Last hour", "Last 24 hours", "Earlier"]) {
      const inside = items.filter((item) => spanOf(item.at) === span);
      if (inside.length)
        rows.push({ span, count: inside.length }, ...inside);
    }
    return ui.virtualList({
      key: "activity",
      w: "full",
      h: "full",
      grow: 1,
      minH: 0,
      count: rows.length,
      estimatedRowHeight: 34,
      version: `${menuVersion}|${narrow}|${items[0].id}|${rows.length}|${Math.floor(now / 30000)}|${feed.loadedAt()}`,
      rowKey: (index) => {
        const row = rows[index];
        return "span" in row ? row.span : `activity:${row.id}`;
      },
      renderRow: (index) => {
        const row = rows[index];
        if ("span" in row)
          return listHeading(row.span, row.count);
        const key = `activity:${row.id}`;
        return listRow(row.kind === "task" || row.kind === "agent" ? opensMenu(key, row.text, (place) => act.item(row, place)) : { key, ...pressable(row.text, () => act.item(row, key)) }, icon(KINDS[row.kind], row.tone), [
          title(row.text, { maxLines: 2 }),
          narrow ? small(dots(row.agent, ago(row.at, now))) : null
        ], [narrow ? null : ending(dots(row.agent, ago(row.at, now)))]);
      }
    });
  };
  const kit = { ui, narrow, now, on, text, title, muted, small, pressable, strip, listRow, listHeading, message, inputBar, glyph, chip, roleMark, pick, dotsButton, context };
  const goals = () => drawGoals(kit, state.extras, state.goals, { ...act.goals, session: act.session, retry: act.retry });
  const counts = snapshot.counts ?? countsOf(snapshot);
  const numbers = {
    questions: counts.questions,
    goals: state.extras.goals?.filter(needsHuman).length ?? 0,
    roadmap: counts.roadmap,
    prs: counts.prs,
    issues: state.extras.items?.issues.length ?? 0,
    agents: counts.agents,
    queue: snapshot.queue.jobs.length,
    activity: 0
  };
  const offered = TABS.filter((item) => (item.id !== "goals" || state.tab === "goals" || !!state.extras.goals || !!state.extras.goalsProblem) && (item.id !== "issues" || !state.extras.noIssues));
  const tabs = ui.box({ ...grown, scrollX: true, pl: narrow ? 8 : 12, py: 8 }, [
    ui.frame({ key: "tabs", direction: "row", gap: narrow ? 2 : 6, role: "group", label: "Board", focusGroup: true }, offered.map((item) => {
      const current = item.id === state.tab && !state.settings;
      const iconOnly = narrow && !current;
      const amount = numbers[item.id] && (!narrow || item.id === "questions" || item.id === "goals") ? String(numbers[item.id]) : "";
      return ui.frame({
        key: `tab-${item.id}`,
        direction: "row",
        h: 24,
        px: (narrow ? 8 : 10) - (current ? 1 : 0),
        gap: 4,
        help: iconOnly ? item.label : undefined,
        radius: 6,
        align: "center",
        role: "tab",
        label: numbers[item.id] ? `${item.label}, ${numbers[item.id]}` : item.label,
        focusable: true,
        selected: current,
        border: current ? "border-weak" : undefined,
        hover: current ? undefined : "surface-hover",
        onPress: on(() => act.tab(item.id))
      }, [
        iconOnly ? ui.icon(item.icon, { size: 16, color: "icon-base" }) : null,
        iconOnly && !amount ? null : ui.text(iconOnly ? amount : [item.label, amount].filter(Boolean).join(" "), { size: 13, lineHeight: 16, color: current ? "text-strong" : "text-muted" })
      ]);
    }))
  ]);
  const root = (children) => ui.col({ key: "the-board", w: "full", h: "full", minH: 0, fill: "bg-base" }, children);
  const loaded = feed.status();
  if (feed.loadedAt() === 0) {
    if (loaded === "missing")
      return root([message("extensions", "The board is not on this server", "Add opencode-the-board to the plugins of this server's opencode.jsonc to see its board here", retry())]);
    if (loaded === "offline")
      return root([message("circle-exclamation", "Can't reach this server", "The board loads when the server is back", retry())]);
    if (loaded === "error")
      return root([message("circle-exclamation", "The board did not load", feed.error(), retry())]);
    return root([ui.col({ w: "full", grow: 1, center: true, gap: 10 }, [ui.loader({ size: 16 }), title("Loading the board…", { color: "text-muted" })])]);
  }
  const banner = loaded === "ready" ? null : strip({ key: "stale", direction: "row", gap: 8, px: 16, py: 8, align: "center", role: "status" }, [
    dot("warning"),
    text(`${loaded === "offline" ? "Can't reach this server" : loaded === "missing" ? "The board plugin stopped" : "The board did not load"} · showing the board from ${ago(feed.loadedAt(), now)}`, { size: 12, lineHeight: 16, color: "text-muted", ...grown }),
    retry()
  ]);
  const body = state.settings ? ui.col({ key: "body:settings", w: "full", grow: 1, minH: 0, scrollY: true, px: narrow ? 8 : 16, pt: 16, pb: 24 }, [state.settings]) : !NEEDS[state.tab].every((part) => feed.has(part)) ? ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 16 })]) : state.tab === "roadmap" ? ui.col({ key: "body:roadmap", w: "full", grow: 1, minH: 0 }, [progress(), roadmap()]) : state.tab === "activity" ? ui.col({ key: "body:activity", w: "full", grow: 1, minH: 0 }, [activity()]) : state.tab === "goals" ? goals() : state.tab === "issues" ? drawIssues(kit, state.extras, act.items) : ui.col({ key: `body:${state.tab}`, w: "full", grow: 1, minH: 0, scrollY: true, ...state.tab === "questions" ? { pad: narrow ? 8 : 12, gap: 8 } : {} }, state.tab === "questions" ? questions() : state.tab === "prs" ? prs() : state.tab === "agents" ? agents() : queue());
  const selectBar = () => {
    const { keys, actions, sending } = selection;
    if (!keys || state.settings)
      return null;
    const inline = actions.length > (narrow ? 2 : 4) ? actions.slice(0, narrow ? 1 : 3) : actions;
    const rest = actions.slice(inline.length);
    const labelOf = (action) => action.amount < keys.size ? `${action.label} (${action.amount})` : action.label;
    const close = ui.iconButton({ key: "select-stop", icon: "close", variant: "ghost-muted", size: "small", label: "Stop selecting", help: "Stop selecting", onPress: on(act.select.stop) });
    const bar = (children) => ui.frame({ key: "select-bar", w: "full", direction: "row", wrap: true, gap: 6, px: narrow ? 8 : 12, py: 8, align: "center", border: "border-weak", borderSides: [0.5, 0, 0, 0], role: "group", label: "Selected rows" }, children);
    if (sending)
      return bar([ui.loader({ size: 14 }), muted(`${sending.done} of ${sending.total} done`, { tabular: true, role: "status" })]);
    return bar([
      close,
      muted(`${keys.size} selected`, { color: "text-strong", tabular: true, noWrap: true }),
      ui.button({ key: "select-all", text: selection.all ? "Select none" : "Select all", size: "small", variant: "ghost", onPress: on(act.select.all) }),
      ui.spacer({ grow: 1 }),
      ...inline.map((action) => ui.button({ key: `select:${action.id}`, text: labelOf(action), size: "small", variant: action.danger ? "danger" : "neutral", onPress: on(() => act.select.run(action.id, `select:${action.id}`)) })),
      rest.length ? ui.button({ key: "select-more", text: "More", size: "small", variant: "neutral", menuTrigger: true, onPress: on(() => act.select.more(rest.map((action) => action.id), "select-more")) }) : null
    ]);
  };
  const selecting = !!selection.keys;
  const selectButton = () => {
    if (!selection.offered || state.settings)
      return null;
    const press = on(() => selecting ? act.select.stop() : act.select.start());
    const variant = selecting ? "neutral" : "ghost-muted";
    return props.width >= 820 ? ui.button({ key: "select", icon: "check", text: "Select", variant, size: "small", label: "Select several", onPress: press }) : ui.iconButton({ key: "select", icon: "check", variant, size: "small", label: "Select several", help: "Select several", onPress: press });
  };
  const header = ui.row({ w: "full", align: "center", gap: 4, pr: narrow ? 8 : 12 }, [
    tabs,
    selectButton(),
    props.width >= 820 ? ui.button({ key: "settings", icon: "settings-gear", text: "Settings", variant: state.settings ? "neutral" : "ghost-muted", size: "small", label: "Board settings", onPress: on(() => act.settings()) }) : ui.iconButton({ key: "settings", icon: "settings-gear", variant: state.settings ? "neutral" : "ghost-muted", size: "small", label: "Board settings", help: "Board settings", onPress: on(() => act.settings()) })
  ]);
  return root([header, ui.divider(), banner, body, selectBar()]);
}

// src/gui/bulk.ts
var reason2 = (error) => error instanceof Error ? error.message : String(error);
var statusItems = (current) => TASK_STATUSES.map((status) => ({ id: `status:${status.id}`, title: status.label, checked: status.id === current }));
var parentsFor = (all, moved) => {
  const inside = new Set(moved.map((task2) => task2.id));
  for (const { task: task2 } of buildRoadmap(all))
    if (task2.parent && inside.has(task2.parent))
      inside.add(task2.id);
  return all.filter((task2) => !task2.archived && !inside.has(task2.id));
};
var over = (goal) => goal.status === "done" || goal.status === "cancelled";
function createBulk(ctx, host) {
  const Dialog = ctx.GetService("Dialog");
  const Toast = ctx.GetService("Toast");
  const System = ctx.GetService("System");
  let picking;
  let sending;
  const rowsOf = (feed) => {
    const snapshot = feed.snapshot();
    const { items, goals } = host.data(feed);
    const tab = host.tab(feed);
    if (tab === "questions")
      return openQuestions(snapshot).map((question) => ({ key: `question:${question.id}`, on: "question", question }));
    if (tab === "goals")
      return (goals ?? []).filter((goal) => !over(goal) || host.goalsOver(feed)).map((goal) => ({ key: `goal:${goal.id}`, on: "goal", goal }));
    if (tab === "roadmap") {
      const { toggled, filter, archived } = host.roadmap();
      const shown = outline(snapshot.tasks, toggled, filter).flatMap((row) => row.kind === "task" ? [row.task] : []);
      const put = archived && !filter ? snapshot.tasks.filter((task2) => task2.archived) : [];
      return [...shown, ...put].map((task2) => ({ key: `task:${task2.id}`, on: "task", task: task2 }));
    }
    if (tab === "prs")
      return [
        ...snapshot.entries.map((entry) => {
          const item = pullOf(items, entry);
          return { key: `pr:${entry.url}`, on: "item", target: item ? pullTarget(item, entry) : entryTarget(entry) };
        }),
        ...otherPulls(items, snapshot.entries).map((item) => ({ key: `other:${item.number}`, on: "item", target: pullTarget(item) }))
      ];
    if (tab === "issues")
      return (items?.issues ?? []).map((item) => ({ key: `issue:${item.number}`, on: "item", target: issueTarget(item) }));
    if (tab === "agents")
      return host.everywhere() ? [] : snapshot.agents.map((agent) => ({ key: `agent-row:${agent.sessionID}`, on: "agent", agent }));
    if (tab === "queue")
      return [...snapshot.queue.jobs.map((job) => ({ job, ended: false })), ...snapshot.queue.recent.map((job) => ({ job, ended: true }))].map(({ job, ended }) => ({ key: `job:${job.id}`, on: "job", job: { id: job.id, description: job.description, ended } }));
    return [];
  };
  const current = (feed) => picking?.feed === feed && picking.tab === host.tab(feed) ? picking : undefined;
  const each = async (feed, rows, words, call) => {
    if (sending || !rows.length)
      return;
    sending = { done: 0, total: rows.length };
    host.changed();
    const failed = [];
    for (const row of rows) {
      try {
        await call(row);
      } catch (error) {
        failed.push({ key: row.key, why: `${nameOf(row)}: ${reason2(error)}` });
      }
      sending = { done: sending.done + 1, total: rows.length };
      host.changed();
    }
    const went = rows.length - failed.length;
    if (failed.length)
      Toast.Error(went ? `${words.done} ${went} of ${count(rows.length, words.one, words.many)}` : words.failed, failed.slice(0, 3).map((item) => item.why).concat(failed.length > 3 ? [`${failed.length - 3} more`] : []).join(`
`));
    else
      Toast.Success(`${words.done} ${count(went, words.one, words.many)}`);
    picking = failed.length && picking?.feed === feed ? { ...picking, keys: new Set(failed.map((item) => item.key)) } : undefined;
    await host.reload(feed);
    sending = undefined;
    host.changed();
  };
  const nameOf = (row) => row.on === "item" ? `#${row.target.number}` : row.on === "task" ? row.task.title : row.on === "agent" ? row.agent.name : row.on === "job" ? row.job.description : row.on === "goal" ? row.goal.title : row.question.question;
  const sure = (title, confirmLabel, body, destructive = true) => host.answered(Dialog.ConfirmAsync({ title, body, confirmLabel, destructive }));
  const forQuestions = (feed, rows) => {
    const answer = (question) => answerOf(question, undefined, "");
    const ready = rows.filter(({ question }) => answer(question) !== undefined);
    return [
      { id: "recommended", label: "Answer as recommended", icon: "circle-check", rows: ready, run: () => each(feed, ready, { done: "Answered", one: "question", failed: "Could not send the answers" }, ({ question }) => feed.run("answer", { id: question.id, answer: answer(question) })) },
      {
        id: "dismiss",
        label: "Dismiss",
        icon: "circle-x",
        danger: true,
        rows,
        run: async () => {
          if (await sure(`Dismiss ${count(rows.length, "question")}?`, "Dismiss", "The agents are told to decide without you."))
            await each(feed, rows, { done: "Dismissed", one: "question", failed: "Could not dismiss the questions" }, ({ question }) => feed.run("dismiss", { id: question.id }));
        }
      }
    ];
  };
  const forGoals = (feed, rows) => {
    const open = rows.filter(({ goal }) => !over(goal));
    const running = open.filter(({ goal }) => goal.status === "running" || goal.status === "planning");
    const paused = open.filter(({ goal }) => goal.status === "paused");
    const pause = (to) => ({ goal }) => feed.run("pauseGoal", { id: goal.id, paused: to });
    return [
      { id: "pause", label: "Pause", icon: "clock", rows: running, run: () => each(feed, running, { done: "Paused", one: "goal", failed: "Could not pause the goals" }, pause(true)) },
      { id: "resume", label: "Resume", icon: "refresh", rows: paused, run: () => each(feed, paused, { done: "Resumed", one: "goal", failed: "Could not resume the goals" }, pause(false)) },
      {
        id: "cancel",
        label: "Cancel goals",
        icon: "circle-x",
        danger: true,
        rows: open,
        run: async () => {
          if (await sure(`Cancel ${count(open.length, "goal")}?`, "Cancel goals", "The steps that are not done are dropped."))
            await each(feed, open, { done: "Cancelled", one: "goal", failed: "Could not cancel the goals" }, ({ goal }) => feed.run("cancelGoal", { id: goal.id }));
        }
      }
    ];
  };
  const forTasks = (feed, rows) => {
    const all = feed.snapshot().tasks;
    const parents = new Map(all.map((task2) => [task2.id, task2.parent]));
    const roots = (list) => {
      const ids = new Set(list.map(({ task: task2 }) => task2.id));
      const under = (id) => !!id && (ids.has(id) || under(parents.get(id)));
      return list.filter(({ task: task2 }) => !under(task2.parent));
    };
    const open = rows.filter(({ task: task2 }) => !task2.archived);
    const archivable = roots(rows.filter(({ task: task2 }) => canArchive(all, task2)));
    const archived = roots(rows.filter(({ task: task2 }) => task2.archived));
    const tops = roots(rows);
    return [
      {
        id: "status",
        label: "Set status",
        icon: "checklist",
        rows: open,
        run: async (place) => {
          const choice = await host.menus.open(place, { minWidth: 160, items: statusItems() });
          const status = TASK_STATUSES.find((item) => `status:${item.id}` === choice);
          if (status)
            await each(feed, open, { done: `Set to ${status.label}:`, one: "task", failed: "Could not change the tasks" }, ({ task: task2 }) => feed.run("saveTask", { id: task2.id, status: status.id }));
        }
      },
      { id: "archive", label: "Archive", icon: "archive", rows: archivable, run: () => each(feed, archivable, { done: "Archived", one: "task", failed: "Could not archive the tasks" }, ({ task: task2 }) => feed.run("archive", { id: task2.id })) },
      { id: "restore", label: "Restore", icon: "refresh", rows: archived, run: () => each(feed, archived, { done: "Restored", one: "task", failed: "Could not restore the tasks" }, ({ task: task2 }) => feed.run("unarchive", { id: task2.id })) },
      {
        id: "move",
        label: "Move under",
        icon: "chevron-right",
        rows: open,
        run: async () => {
          const moved = roots(open);
          const options = [{ value: "", label: "Top level" }, ...parentsFor(all, moved.map(({ task: task2 }) => task2)).map((task2) => ({ value: task2.id, label: task2.title }))];
          const parent = await host.answered(Dialog.SelectAsync({ title: `Move ${count(moved.length, "task")} under`, options }));
          if (typeof parent === "string")
            await each(feed, moved, { done: "Moved", one: "task", failed: "Could not move the tasks" }, ({ task: task2 }) => feed.run("saveTask", { id: task2.id, parent }));
        }
      },
      { id: "copy", label: "Copy titles", icon: "copy", rows, run: async () => copy(rows.map(({ task: task2 }) => task2.title), "title") },
      {
        id: "delete",
        label: "Delete",
        icon: "trash",
        danger: true,
        rows,
        run: async () => {
          if (await sure(`Delete ${count(rows.length, "task")}?`, "Delete tasks", "Their subtasks go with them. PRs stay open on their host."))
            await each(feed, tops, { done: "Deleted", one: "task", failed: "Could not delete the tasks" }, ({ task: task2 }) => feed.run("deleteTask", { id: task2.id }));
        }
      }
    ];
  };
  const copy = (lines, one) => {
    System.CopyText(lines.join(`
`));
    Toast.Success(`Copied ${count(lines.length, one)}`);
  };
  const forItems = (feed, rows) => {
    const { acts } = host.data(feed);
    const issues = rows[0]?.target.on === "issue";
    const one = issues ? "issue" : "PR";
    const ours = acts ? rows.filter(({ target }) => !!target.item) : [];
    const start = (kind) => {
      const fit = ours.filter(({ target }) => {
        const { main, more } = rowButtons(target.on, workFor(acts, target.url), target.head, target.entry?.state);
        return main === kind || more.includes(kind);
      });
      return {
        id: kind,
        label: KINDS[kind].label,
        icon: kind === "investigate" ? "magnifying-glass" : kind === "review" ? "review" : "pencil-line",
        rows: fit,
        run: async () => {
          if (!await sure(`${KINDS[kind].label} ${count(fit.length, one)}?`, KINDS[kind].label, `An agent starts on each ${one}.`, false))
            return;
          await each(feed, fit, { done: "Started on", one, failed: "Could not start the agents" }, ({ target }) => {
            const role = acts.roles.find((item) => item.kind === kind)?.standard;
            return feed.run("startAction", { kind, number: target.number, ...role ? { role } : {}, ...kind === "implement" ? {} : { post: acts.post[kind] ?? false } });
          });
        }
      };
    };
    const holds = issues ? [] : ours.filter(({ target }) => !!holding(acts, target.url).offer);
    const held = holds.filter(({ target }) => holding(acts, target.url).held);
    const free = holds.filter(({ target }) => !holding(acts, target.url).held);
    const hold = (to) => ({ target }) => feed.run("holdPr", { url: target.url, held: to }, 60);
    const listed = rows.filter(({ target }) => !!target.entry);
    return [
      ...issues ? [start("implement"), start("investigate")] : [start("review"), start("fix")],
      {
        id: "comment",
        label: "Comment",
        icon: "comment",
        rows: ours,
        run: async () => {
          const body = await host.compose({ title: `Comment on ${count(ours.length, one)}`, placeholder: "Comment", label: "Comment", confirm: "Comment" });
          if (body)
            await each(feed, ours, { done: "Commented on", one, failed: "Could not comment" }, ({ target }) => feed.run("commentItem", { on: target.on, number: target.number, body }, 60));
        }
      },
      { id: "hold", label: "Hold", icon: "stop", rows: free, run: () => each(feed, free, { done: "On hold:", one, failed: "Could not hold the PRs" }, hold(true)) },
      { id: "release", label: "Release", icon: "circle-check", rows: held, run: () => each(feed, held, { done: "Released", one, failed: "Could not release the PRs" }, hold(false)) },
      { id: "copy", label: "Copy links", icon: "copy", rows, run: async () => copy(rows.map(({ target }) => target.url), "link") },
      {
        id: "remove",
        label: "Remove from board",
        icon: "trash",
        rows: listed,
        run: async () => {
          if (await sure(`Remove ${count(listed.length, one)} from the board?`, "Remove", "They stay open on their host."))
            await each(feed, listed, { done: "Removed", one, failed: "Could not remove the PRs" }, ({ target }) => feed.run("remove", { url: target.url }));
        }
      },
      {
        id: "close",
        label: "Close",
        icon: "circle-x",
        danger: true,
        rows: ours,
        run: async () => {
          const typed = await host.answered(Dialog.PromptAsync({ title: `Close ${count(ours.length, one)}?`, body: "Add a comment to say why, or leave it empty.", placeholder: "Comment", confirmLabel: `Close ${count(ours.length, one)}` }));
          if (typeof typed !== "string")
            return;
          const comment = typed.trim();
          await each(feed, ours, { done: "Closed", one, failed: `Could not close the ${one}s` }, ({ target }) => feed.run("closeItem", { on: target.on, number: target.number, ...comment ? { comment } : {} }, 60));
        }
      }
    ];
  };
  const forAgents = (feed, rows) => {
    const busy = rows.filter(({ agent }) => agent.busy);
    const failed = rows.filter(({ agent }) => stoppedIn(agent).length);
    const quiet = rows.filter(({ agent }) => canPutAway(feed, agent));
    return [
      {
        id: "message",
        label: "Message",
        icon: "pencil-line",
        rows,
        run: async () => {
          const text = await host.compose({ title: `Message ${count(rows.length, "agent")}`, hint: "Each of them gets it. Those that are idle start working on it at once.", placeholder: "What should they do?", label: "Message", confirm: "Send" });
          if (text)
            await each(feed, rows, { done: "Sent to", one: "agent", failed: "Could not send the message" }, ({ agent }) => feed.run("messageAgent", { sessionID: agent.sessionID, text }));
        }
      },
      {
        id: "resume",
        label: "Try now",
        icon: "refresh",
        rows: failed,
        run: () => each(feed, failed, { done: "Continuing", one: "agent", failed: "Could not continue the agents" }, async ({ agent }) => {
          for (const sessionID of stoppedIn(agent))
            await feed.run("resumeAgent", { sessionID, action: "now" });
        })
      },
      { id: "archive", label: "Archive", icon: "archive", rows: quiet, run: () => each(feed, quiet, { done: "Archived", one: "agent", failed: "Could not archive the agents" }, ({ agent }) => feed.run("archiveAgent", { sessionID: agent.sessionID })) },
      {
        id: "stop",
        label: "Stop",
        icon: "stop",
        danger: true,
        rows: busy,
        run: async () => {
          if (await sure(`Stop ${count(busy.length, "agent")}?`, "Stop agents", busy.map(({ agent }) => agent.name).join(", ")))
            await each(feed, busy, { done: "Stopped", one: "agent", failed: "Could not stop the agents" }, ({ agent }) => feed.run("stopAgent", { sessionID: agent.sessionID }));
        }
      }
    ];
  };
  const forJobs = (feed, rows) => {
    const ended = rows.filter(({ job }) => job.ended);
    const live = rows.filter(({ job }) => !job.ended);
    return [
      { id: "again", label: "Run again", icon: "refresh", rows: ended, run: () => each(feed, ended, { done: "Queued", one: "command", failed: "Could not run the commands again" }, ({ job }) => feed.run("rerunJob", { id: job.id })) },
      {
        id: "cancel",
        label: "Cancel commands",
        icon: "circle-x",
        danger: true,
        rows: live,
        run: async () => {
          if (await sure(`Cancel ${count(live.length, "command")}?`, "Cancel commands"))
            await each(feed, live, { done: "Cancelled", one: "command", failed: "Could not cancel the commands" }, ({ job }) => feed.run("cancelJob", { id: job.id }));
        }
      }
    ];
  };
  const workOf = (feed, rows) => {
    const of = (on) => rows.filter((row) => row.on === on);
    if (!rows.length)
      return [];
    const list = { question: () => forQuestions(feed, of("question")), goal: () => forGoals(feed, of("goal")), task: () => forTasks(feed, of("task")), item: () => forItems(feed, of("item")), agent: () => forAgents(feed, of("agent")), job: () => forJobs(feed, of("job")) }[rows[0].on]();
    return list.filter((work) => work.rows.length);
  };
  const picked = (feed) => {
    const mine = current(feed);
    return mine ? rowsOf(feed).filter((row) => mine.keys.has(row.key)) : [];
  };
  const set = (feed, keys) => {
    if (sending)
      return;
    picking = { feed, tab: host.tab(feed), keys: new Set(keys) };
    host.changed();
  };
  const actions = (feed) => ({
    start: (key) => set(feed, key ? [key] : []),
    toggle(key) {
      const keys = new Set(current(feed)?.keys);
      if (!keys.delete(key))
        keys.add(key);
      set(feed, keys);
    },
    all() {
      const rows = rowsOf(feed);
      set(feed, picked(feed).length === rows.length ? [] : rows.map((row) => row.key));
    },
    stop() {
      if (sending)
        return;
      picking = undefined;
      host.changed();
    },
    run: (id, place) => void workOf(feed, picked(feed)).find((work) => work.id === id)?.run(place),
    async more(ids, place) {
      const work = workOf(feed, picked(feed)).filter((item) => ids.includes(item.id));
      const calm = work.filter((item) => !item.danger);
      const harsh = work.filter((item) => item.danger);
      const entry = (item) => ({ id: item.id, title: item.label, icon: item.icon, danger: item.danger, detail: String(item.rows.length) });
      const choice = await host.menus.open(place, { minWidth: 200, items: [...calm.map(entry), ...calm.length && harsh.length ? [{ kind: "separator" }] : [], ...harsh.map(entry)] });
      await work.find((item) => item.id === choice)?.run(place);
    }
  });
  return {
    actions,
    state(feed) {
      const rows = rowsOf(feed);
      const mine = current(feed);
      if (!mine)
        return { offered: rows.length > 0, actions: [] };
      const chosen = rows.filter((row) => mine.keys.has(row.key));
      return {
        offered: true,
        keys: new Set(chosen.map((row) => row.key)),
        all: rows.length > 0 && chosen.length === rows.length,
        actions: workOf(feed, chosen).map(({ id, label, icon, danger, rows: on }) => ({ id, label, icon, danger, amount: on.length })),
        sending
      };
    }
  };
}
var stoppedIn = (agent) => shownStops(agent).filter((row) => row.state === "stopped").map((row) => row.sessionID);
var canPutAway = (feed, agent) => !isActive(agent) && !openQuestions(feed.snapshot()).some((question) => question.sessionID === agent.sessionID) && !feed.snapshot().queue.jobs.some((job) => job.sessionID === agent.sessionID);

// src/patch.ts
function wholePatch(file, patch) {
  const body = patch.endsWith(`
`) ? patch : `${patch}
`;
  if (/^(diff --git|--- )/.test(body))
    return body;
  const before = file.oldPath ?? file.path;
  return `diff --git a/${before} b/${file.path}
--- ${file.status === "added" ? "/dev/null" : `a/${before}`}
+++ ${file.status === "removed" ? "/dev/null" : `b/${file.path}`}
${body}`;
}
function codeLines(patch) {
  const lines = [];
  let before = 0;
  let after = 0;
  let left = 0;
  let right = 0;
  for (const line of patch.split(`
`)) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      before = Number(hunk[1]);
      left = Number(hunk[2] ?? 1);
      after = Number(hunk[3]);
      right = Number(hunk[4] ?? 1);
      continue;
    }
    if (left <= 0 && right <= 0)
      continue;
    const sign = line[0];
    if (sign === "\\")
      continue;
    const text = line.slice(1);
    if (sign === "-")
      lines.push({ old: before++, text }), left--;
    else if (sign === "+")
      lines.push({ new: after++, text }), right--;
    else
      lines.push({ old: before++, new: after++, text }), left--, right--;
  }
  return lines;
}

// src/comments.ts
var MAX_COMMENTS = 50;
var MAX_COMMENT_CHARS = 4000;
var MAX_QUOTE_CHARS = 2000;
function parseLines(typed) {
  if (!typed.trim())
    return {};
  const found = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(typed);
  const line = Number(found?.[1]);
  const endLine = Number(found?.[2] ?? line);
  if (!found || line < 1 || endLine < line)
    return;
  return { line, ...endLine > line ? { endLine } : {} };
}
function quoteLines(patch, side, line, endLine = line) {
  const found = codeLines(patch).filter((item) => item[side] !== undefined && item[side] >= line && item[side] <= endLine);
  if (found[0]?.[side] !== line || found.at(-1)?.[side] !== endLine)
    return;
  const quote = found.map((item) => item.text).join(`
`);
  return quote.length > MAX_QUOTE_CHARS ? `${quote.slice(0, MAX_QUOTE_CHARS - 1)}…` : quote;
}
function commentPlace({ line, endLine, side }) {
  if (!line)
    return "";
  const lines = endLine && endLine !== line ? `lines ${line}-${endLine}` : `line ${line}`;
  return side === "old" ? `${lines} before the change` : lines;
}

// src/gui/changes.ts
var CHANGES = "changes";
var READ_SEC = 60;
var reason3 = (error) => error instanceof Error ? error.message : String(error);
function createChanges(ctx, ui, act) {
  const Dialog = ctx.GetService("Dialog");
  const Diff = ctx.GetService("Diff");
  const Toast = ctx.GetService("Toast");
  const changed = ctx.CreateSignal();
  const lines = ctx.CreateEditor();
  const words = ctx.CreateEditor();
  const { muted, heading, counts, note, card, fileList, fileBar, diffBox } = fileParts(ui);
  let shown;
  const drafts = new Map;
  const typed = new Map;
  const commentsOf = (mine) => drafts.get(mine.key) ?? [];
  const typedKey = (mine, path) => `${mine.key}\x00${path}`;
  const putAway = () => {
    if (shown?.file)
      typed.set(typedKey(shown, shown.file.path), { lines: lines.Text(), words: words.Text(), side: shown.side });
  };
  const read = async (mine) => {
    mine.changes = undefined;
    mine.problem = undefined;
    changed.Fire();
    try {
      mine.changes = await mine.feed.run("agentChanges", { sessionID: mine.agent.sessionID }, READ_SEC);
    } catch (error) {
      mine.problem = reason3(error);
    }
    if (shown === mine)
      changed.Fire();
  };
  const readFile = async (mine, file) => {
    mine.diff = undefined;
    mine.at = 0;
    changed.Fire();
    let diff;
    try {
      const answer = await mine.feed.run("agentDiff", { sessionID: mine.agent.sessionID, path: file.path }, READ_SEC);
      diff = { answer, documents: answer.patches.map((patch) => Diff.FromPatch(patch)) };
    } catch (error) {
      diff = { failed: reason3(error) };
    }
    if (shown !== mine || mine.file !== file)
      return;
    mine.diff = diff;
    mine.at = "answer" in diff ? Math.max(0, diff.documents.length - 1) : 0;
    changed.Fire();
  };
  const openFile = (mine, file) => {
    mine.file = file;
    const kept = typed.get(typedKey(mine, file.path));
    lines.SetText(kept?.lines ?? "");
    words.SetText(kept?.words ?? "");
    mine.side = kept?.side ?? "new";
    readFile(mine, file);
  };
  const toList = (mine) => {
    putAway();
    mine.file = undefined;
    changed.Fire();
  };
  const patchShown = (mine) => mine.diff && "answer" in mine.diff ? mine.diff.answer.patches[mine.at] : undefined;
  const pending = (mine) => {
    const place = parseLines(lines.Text());
    if (!place)
      return { problem: "Type a line or a range, such as 12-18." };
    let quote;
    if (place.line) {
      const patch = patchShown(mine);
      quote = patch === undefined ? undefined : quoteLines(patch, mine.side, place.line, place.endLine);
      if (quote === undefined)
        return { problem: "Those lines are not in this diff." };
    }
    const text = words.Text().trim();
    if (!text)
      return { quote };
    if (text.length > MAX_COMMENT_CHARS)
      return { quote, problem: `A comment holds ${MAX_COMMENT_CHARS} characters.` };
    if (commentsOf(mine).length >= MAX_COMMENTS)
      return { quote, problem: `Send these first: a message holds ${MAX_COMMENTS} comments.` };
    const side = place.line && mine.side === "old" ? { side: mine.side } : {};
    return { quote, comment: { file: mine.file.path, ...place, ...side, ...quote ? { quote } : {}, text } };
  };
  const add = (mine) => {
    const { comment } = mine.file ? pending(mine) : {};
    if (!comment)
      return;
    drafts.set(mine.key, [...commentsOf(mine), comment]);
    typed.delete(typedKey(mine, comment.file));
    lines.SetText("");
    words.SetText("");
    changed.Fire();
  };
  const remove = (mine, comment) => {
    drafts.set(mine.key, commentsOf(mine).filter((item) => item !== comment));
    changed.Fire();
  };
  const close = () => {
    putAway();
    shown = undefined;
    Dialog.Close();
    act.closed();
  };
  const send = async (mine) => {
    const comments = commentsOf(mine);
    if (!comments.length || mine.sending)
      return;
    mine.sending = true;
    mine.problem = undefined;
    changed.Fire();
    try {
      await mine.feed.run("commentAgent", { sessionID: mine.agent.sessionID, comments });
      drafts.set(mine.key, commentsOf(mine).filter((item) => !comments.includes(item)));
      Toast.Success(`Sent ${count(comments.length, "comment")} to ${mine.agent.name}`);
      if (shown === mine)
        close();
      act.sent(mine.feed);
    } catch (error) {
      mine.problem = `Could not send: ${reason3(error)}`;
      if (shown !== mine)
        Toast.Error("Could not send the comments", reason3(error));
    } finally {
      mine.sending = false;
      changed.Fire();
    }
  };
  ctx.AddDialog({
    id: CHANGES,
    size: "x-large",
    onDismiss: () => {
      putAway();
      shown = undefined;
      act.closed();
    },
    render: (view) => {
      changed.Version();
      lines.Version();
      words.Version();
      if (!shown)
        return null;
      const mine = shown;
      const { changes, file, diff } = mine;
      const on = (run) => view.Handler(run);
      const comments = commentsOf(mine);
      const draftList = (items, named) => card("drafts", items.map((comment, index) => {
        const place = [named ? comment.file : "", commentPlace(comment) || "whole file"].filter(Boolean).join(", ");
        return ui.row({ key: `draft:${index}`, w: "full", gap: 8, px: 12, py: 7, align: "start" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
            muted(place),
            ui.text(comment.text, { size: 13, lineHeight: 18, color: "text-base", wrap: true, maxLines: 4 })
          ]),
          ui.iconButton({ key: `draft-remove:${index}`, icon: "trash", variant: "ghost-muted", label: "Remove comment", help: "Remove comment", disabled: mine.sending, onPress: on(() => remove(mine, comment)) })
        ]);
      }));
      const list = (loaded) => ui.col({ key: "list", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [
        loaded.note ? muted(loaded.note) : null,
        loaded.files.length ? heading(count(loaded.files.length + loaded.omitted, "changed file"), counts(loaded.files.reduce((sum, item) => ({ additions: sum.additions + item.additions, deletions: sum.deletions + item.deletions }), { additions: 0, deletions: 0 }))) : heading("No changes"),
        loaded.files.length ? fileList(loaded.files, (item) => on(() => openFile(mine, item)), (item) => {
          const own = comments.filter((comment) => comment.file === item.path).length;
          return own ? muted(count(own, "comment"), { wrap: false, color: "text-strong" }) : null;
        }) : null,
        loaded.omitted ? muted(`${count(loaded.omitted, "more file")} not listed`) : null,
        comments.length ? heading("Comments") : null,
        comments.length ? draftList(comments, true) : null
      ]);
      const fileView = (open) => {
        const documents = diff && "answer" in diff ? diff.documents : [];
        const document = documents[mine.at];
        const { quote, comment, problem } = pending(mine);
        const own = comments.filter((item) => item.file === open.path);
        const step = (by) => on(() => {
          mine.at += by;
          changed.Fire();
        });
        return ui.col({ key: "file", w: "full", grow: 1, minH: 0, shrink: true, gap: 8 }, [
          fileBar(open, on(() => toList(mine))),
          diff && "answer" in diff && diff.answer.cut ? note(diff.answer.note, "warning") : null,
          documents.length > 1 ? ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.iconButton({ key: "change-earlier", icon: "chevron-left", variant: "ghost", label: "Earlier change", help: "Earlier change", disabled: mine.at === 0, onPress: step(-1) }),
            muted(`Change ${mine.at + 1} of ${documents.length}`, { wrap: false }),
            ui.iconButton({ key: "change-later", icon: "chevron-right", variant: "ghost", label: "Later change", help: "Later change", disabled: mine.at === documents.length - 1, onPress: step(1) })
          ]) : null,
          !diff ? ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 16 })]) : "failed" in diff ? note(diff.failed, "danger") : document ? diffBox(open.path, document) : muted(diff.answer.note || "No text changes"),
          own.length ? ui.col({ w: "full", maxH: 120, shrink: true, scrollY: true }, [draftList(own, false)]) : null,
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.field({ key: "comment-lines", grow: 1, shrink: true, minW: 0, editor: lines, placeholder: "Line, such as 12 or 12-18", label: "Line or range" }),
            ui.select({
              key: "comment-side",
              label: "Line numbers",
              maxW: 140,
              value: mine.side,
              options: [{ value: "new", label: "New lines" }, { value: "old", label: "Old lines" }],
              onChange: view.Handler((event) => {
                mine.side = event.value === "old" ? "old" : "new";
                changed.Fire();
              })
            })
          ]),
          quote !== undefined ? ui.text(quote || "(empty line)", { w: "full", mono: true, size: 12, lineHeight: 18, color: "text-base", wrap: true, maxLines: 3 }) : null,
          ui.field({ key: "comment-text", w: "full", minH: 60, maxH: 140, editor: words, multiline: true, placeholder: "What should change?", label: "Comment", onSubmit: on(() => add(mine)) }),
          ui.row({ w: "full", gap: 8, align: "center" }, [
            muted(problem ?? (lines.Text().trim() ? "" : "Without a line the comment is on the whole file."), { grow: 1, shrink: true, minW: 0 }),
            ui.button({ key: "comment-add", text: "Add comment", variant: "neutral", disabled: !comment, onPress: on(() => add(mine)) })
          ])
        ]);
      };
      const about = changes && changes.source === "copy" ? dots(changes.branch, changes.base ? `since ${changes.base.slice(0, 7)}` : "") : "";
      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, [
            ui.text(`Changes by ${mine.agent.name}`, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true, maxLines: 2 }),
            about ? muted(about) : null
          ]),
          ui.iconButton({
            key: "changes-reload",
            icon: "refresh",
            variant: "ghost-muted",
            label: "Reload",
            help: "Reload",
            disabled: mine.sending,
            onPress: on(() => {
              read(mine);
              if (mine.file)
                readFile(mine, mine.file);
            })
          })
        ]),
        mine.problem ? note(mine.problem, "danger") : null,
        changes ? file ? fileView(file) : list(changes) : ui.col({ w: "full", grow: 1, center: true }, [mine.problem ? null : ui.loader({ size: 16 })]),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "changes-close", text: "Close", variant: "ghost", onPress: on(close) }),
          ui.button({
            key: "changes-send",
            text: comments.length ? `Send ${count(comments.length, "comment")}` : "Send comments",
            variant: "primary",
            disabled: !comments.length,
            loading: mine.sending,
            onPress: on(() => void send(mine))
          })
        ])
      ]);
    }
  });
  return (feed, agent) => {
    shown = { feed, agent, key: `${feed.server}\x00${agent.sessionID}`, at: 0, side: "new", sending: false };
    Dialog.Open(CHANGES);
    read(shown);
  };
}

// src/gui/compose.ts
var COMPOSE = "compose";
function createCompose(ctx, ui, closed) {
  const Dialog = ctx.GetService("Dialog");
  const text = ctx.CreateEditor();
  const changed = ctx.CreateSignal();
  let open;
  const finish = (value) => {
    const current = open;
    open = undefined;
    if (!current)
      return;
    current.resolve(value?.trim() || (value !== undefined && current.draft.empty ? "" : undefined));
    closed();
  };
  const send = () => {
    if (!text.Text().trim() && !open?.draft.empty)
      return;
    finish(text.Text());
    Dialog.Close();
  };
  ctx.AddDialog({
    id: COMPOSE,
    onDismiss: () => finish(undefined),
    render: (view) => {
      if (!open)
        return null;
      changed.Version();
      const { draft } = open;
      const { choice } = draft;
      const chosen = choice?.options.find((option) => option.value === choice.value);
      const hint = chosen?.hint ?? draft.hint;
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.col({ w: "full", gap: 4 }, [
          ui.text(draft.title, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true }),
          hint ? ui.text(hint, { size: 13, lineHeight: 18, color: "text-muted", wrap: true }) : null
        ]),
        ui.field({ key: "compose-text", w: "full", minH: 140, maxH: 320, editor: text, multiline: true, placeholder: draft.placeholder, label: draft.label, onSubmit: view.Handler(send) }),
        choice ? ui.row({ w: "full", gap: 12, align: "center" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
            ui.text(choice.label, { size: 13, lineHeight: 16, color: "text-strong" }),
            chosen?.note ? ui.text(chosen.note, { size: 12, lineHeight: 16, color: "text-muted", wrap: true }) : null
          ]),
          ui.select({
            key: "compose-choice",
            label: choice.label,
            maxW: 180,
            value: choice.value,
            options: choice.options.map(({ value, label }) => ({ value, label })),
            onChange: view.Handler((event) => {
              choice.value = String(event.value);
              changed.Fire();
            })
          })
        ]) : null,
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({
            key: "compose-cancel",
            text: "Cancel",
            variant: "ghost",
            onPress: view.Handler(() => {
              finish(undefined);
              Dialog.Close();
            })
          }),
          ui.button({ key: "compose-send", text: draft.confirm, variant: "primary", disabled: !text.Text().trim() && !draft.empty, onPress: view.Handler(send) })
        ])
      ]);
    }
  });
  return (draft) => new Promise((resolve) => {
    finish(undefined);
    text.SetText(draft.initial ?? "");
    open = { draft, resolve };
    Dialog.Open(COMPOSE);
  });
}

// src/gui/extras.ts
var SPEND_MS = 5000;
var NO_GOALS_MS = 60000;
function createExtras(now, onChange) {
  const held = new Map;
  const of = (feed) => {
    let mine = held.get(feed);
    if (!mine)
      held.set(feed, mine = { asked: -Infinity, goalsAsked: -Infinity, goalsStale: true, issuesAsked: -Infinity });
    return mine;
  };
  const readGoals = async (feed) => {
    const mine = of(feed);
    if (mine.noGoals && now() - mine.goalsAsked < NO_GOALS_MS)
      return;
    mine.goalsAsked = now();
    mine.goalsStale = false;
    const before = JSON.stringify([mine.goals, mine.goalsProblem, mine.noGoals]);
    try {
      mine.goals = (await feed.run("goals", {})).goals;
      mine.goalsProblem = undefined;
      mine.noGoals = false;
    } catch (error) {
      const failure = failureOfError(error);
      if (failure === "no-method") {
        mine.noGoals = true;
        mine.goals = mine.goalsProblem = undefined;
      } else if (failure === "error")
        mine.goalsProblem = error.message;
      else
        mine.goalsStale = true;
    }
    if (JSON.stringify([mine.goals, mine.goalsProblem, mine.noGoals]) !== before)
      onChange();
  };
  const goals = (feed) => {
    const mine = of(feed);
    return mine.reading = (mine.reading ?? Promise.resolve()).then(() => readGoals(feed));
  };
  const spend = async (feed) => {
    const mine = of(feed);
    if (now() - mine.asked < SPEND_MS - 500)
      return;
    mine.asked = now();
    const answer = await feed.run("spend", { have: mine.spendHash }).catch(() => {
      return;
    });
    if (!answer?.data)
      return;
    mine.spendHash = answer.hash;
    mine.spend = answer.data;
    onChange();
  };
  const activity = async (feed) => {
    const mine = of(feed);
    try {
      const answer = await feed.run("activity", { have: mine.activityHash });
      if (!answer.items && !mine.problem)
        return;
      mine.problem = undefined;
      if (answer.items) {
        mine.activityHash = answer.hash;
        mine.activity = answer.items;
      }
    } catch (error) {
      mine.problem = error instanceof Error ? error.message : String(error);
    }
    onChange();
  };
  const acts = async (feed) => {
    const mine = of(feed);
    if (mine.noIssues && now() - mine.issuesAsked < NO_GOALS_MS)
      return;
    mine.issuesAsked = now();
    const before = JSON.stringify([mine.acts, mine.noIssues]);
    try {
      const answer = await feed.run("actions", {});
      if (Array.isArray(answer.actions))
        mine.acts = answer;
      mine.noIssues = false;
    } catch (error) {
      if (failureOfError(error) === "no-method") {
        mine.noIssues = true;
        mine.acts = mine.items = undefined;
      }
    }
    if (JSON.stringify([mine.acts, mine.noIssues]) !== before)
      onChange();
  };
  const items = async (feed, fresh = false) => {
    const mine = of(feed);
    if (mine.noIssues)
      return;
    const before = JSON.stringify(mine.items);
    try {
      const answer = await feed.run("hostItems", fresh ? { fresh: true } : {});
      if (Array.isArray(answer.issues) && Array.isArray(answer.pulls))
        mine.items = answer;
    } catch (error) {
      const failure = failureOfError(error);
      if (failure === "error")
        mine.items = { issues: [], pulls: [], problem: error.message };
    }
    if (JSON.stringify(mine.items) !== before)
      onChange();
  };
  const lists = (feed, fresh = false) => {
    const mine = of(feed);
    return mine.listing = (mine.listing ?? Promise.resolve()).then(async () => {
      await acts(feed);
      await items(feed, fresh);
    });
  };
  return {
    of: (feed) => of(feed),
    lists,
    goals,
    changed: (feed) => {
      of(feed).goalsStale = true;
    },
    load: async (feed, tab) => {
      await Promise.all([
        tab === "goals" || of(feed).goalsStale ? goals(feed) : undefined,
        tab === "activity" ? activity(feed) : tab === "agents" || tab === "roadmap" ? spend(feed) : undefined,
        tab === "issues" || tab === "prs" ? lists(feed) : tab === "agents" || tab === "roadmap" ? acts(feed) : undefined
      ]);
    }
  };
}

// src/gui/audit.ts
var DIALOG = "audit";
function createAudit(ctx, ui, host) {
  const Dialog = ctx.GetService("Dialog");
  const Toast = ctx.GetService("Toast");
  const System = ctx.GetService("System");
  const changed = ctx.CreateSignal();
  const { muted, heading, card } = fileParts(ui);
  const reason = (error) => error instanceof Error ? error.message : String(error);
  const money = (value) => `$${value.toFixed(2)}`;
  let shown;
  const picked = new Set;
  const toggled = new Set;
  let creating = false;
  const toggle = (set, key) => {
    if (!set.delete(key))
      set.add(key);
    changed.Fire();
  };
  const open = (feed) => {
    if (shown?.feed !== feed)
      picked.clear();
    shown = { feed };
    Dialog.Open(DIALOG);
    host.reload(feed);
  };
  const close = () => {
    shown = undefined;
    Dialog.Close();
  };
  const createIssues = async (feed, ids, back) => {
    if (creating)
      return;
    creating = true;
    changed.Fire();
    try {
      let made = await feed.run("createIssues", { ids }, 120);
      if (made.ask) {
        const sure = await Dialog.ConfirmAsync({ title: "Create a public issue?", body: publicQuestion(made.ask), confirmLabel: "Create public issue" });
        back();
        if (!sure)
          made = { created: [] };
        else
          made = await feed.run("createIssues", { ids, publicOK: true }, 120);
      }
      if (made.created.length)
        Toast.Success(made.created.length === 1 ? `Created issue #${made.created[0].number}` : `Created ${made.created.length} issues`);
      if (made.problem)
        Toast.Error("Could not create every issue", made.problem);
      else if (made.created.length)
        picked.clear();
    } catch (error) {
      Toast.Error("Could not create the issue", reason(error));
    }
    creating = false;
    changed.Fire();
    await host.reload(feed);
  };
  const change = async (feed, input, done, failed) => {
    try {
      await feed.run("dismissFinding", input);
      Toast.Success(done);
    } catch (error) {
      Toast.Error(failed, reason(error));
    }
    await host.reload(feed);
  };
  const dismiss = async (feed, finding, back) => {
    const typed = await Dialog.PromptAsync({ title: `Dismiss ${finding.id}?`, body: "Later audits leave it out. Say why.", placeholder: "Reason", confirmLabel: "Dismiss" });
    back();
    if (typed?.trim())
      await change(feed, { id: finding.id, reason: typed.trim() }, `Dismissed ${finding.id}`, `Could not dismiss ${finding.id}`);
  };
  const markFixed = (feed, id) => change(feed, { id, fixed: true }, `Marked ${id} as fixed`, `Could not mark ${id} as fixed`);
  const reopen = (feed, id) => change(feed, { id, reopen: true }, `Reopened ${id}`, `Could not reopen ${id}`);
  const on = (view, run) => view.Handler(() => run());
  const link = (view, key, text, run, variant = "ghost") => ui.button({ key, text, size: "small", variant, onPress: on(view, run) });
  const ways = (view, { feed, leave }, action) => [
    link(view, `session:${action.id}`, `Go to ${action.agent}`, () => (leave(), host.session(feed, action.sessionID, action.agent))),
    action.taskID ? link(view, `task:${action.id}`, "Open task", () => (leave(), host.task(feed))) : null,
    action.pr ? link(view, `pr:${action.id}`, `Open PR #${numberIn(action.pr)}`, () => (leave(), host.pull(feed, { number: numberIn(action.pr), url: action.pr, title: action.title }))) : null
  ];
  const run = (view, where, action) => {
    const result = action.result;
    const unfolded = !!result && action.id === where.audit.handedIn?.id !== toggled.has(action.id);
    const fold = unfolded ? "Hide summary" : "Show summary";
    return card(`run:${action.id}`, [
      ui.col({ w: "full", gap: 8, px: 12, py: 10 }, [
        statusRow(ui, action, where.audit.all, 13, ui.row({ gap: 4, align: "center" }, [
          muted(age(action.finishedAt ?? action.startedAt, System.Now()), { wrap: false }),
          result ? ui.iconButton({ key: `summary:${action.id}`, icon: unfolded ? "chevron-down" : "chevron-right", variant: "ghost-muted", size: "small", label: fold, help: fold, onPress: on(view, () => toggle(toggled, action.id)) }) : null
        ])),
        action.spent !== undefined && action.budget !== undefined ? muted(`${money(action.spent)} of ${money(action.budget)} used`) : null,
        action.instruction ? muted(fitted(`Instruction: ${action.instruction}`, 36)) : null,
        ...unfolded ? [ui.markdown({ source: result.summary, size: "normal" }), muted("Checked"), ui.markdown({ source: result.checked, size: "normal" })] : [],
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 4, align: "center" }, ways(view, where, action))
      ])
    ]);
  };
  const finding = (view, where, item) => {
    const { feed, audit, back, leave } = where;
    const open = item.state === "open";
    const idle = audit.fix(item.id)?.state !== "working";
    const unfolded = toggled.has(`finding:${item.id}`);
    const fix = audit.fix(item.id);
    const head = `${item.id} · ${item.priority}`;
    const place = item.file && (item.line ? `${item.file}:${item.line}` : item.file);
    return card(`finding:${item.id}`, [
      ui.col({ w: "full", gap: 6, px: 12, py: 10 }, [
        ui.row({ w: "full", gap: 8, align: "center" }, [
          open && !item.issue ? ui.checkbox({ key: `pick:${item.id}`, text: head, checked: picked.has(item.id), onChange: on(view, () => toggle(picked, item.id)) }) : muted(head, { wrap: false }),
          item.security ? ui.badge({ text: "security", variant: "subtle" }) : null,
          open ? null : muted(findingState(item))
        ]),
        ui.text(fitted(item.title, 34), { size: 13, lineHeight: 18, weight: "medium", color: open ? "text-strong" : "text-muted", wrap: true, selectable: true }),
        place ? muted(fitted(place, 34), { selectable: true }) : null,
        item.dismissed ? muted(fitted(`Dismissed: ${item.dismissed}`, 34)) : null,
        ...findingNotes(item).map((note) => muted(fitted(note, 34), { selectable: true })),
        ...unfolded ? [ui.markdown({ source: item.body, size: "normal" }), item.fix ? ui.markdown({ source: `Suggested fix: ${item.fix}`, size: "normal" }) : null] : [],
        fix ? statusRow(ui, fix, audit.all, 11) : null,
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 4, align: "center" }, [
          link(view, `details:${item.id}`, unfolded ? "Hide details" : "Details", () => toggle(toggled, `finding:${item.id}`)),
          item.issue ? link(view, `issue:${item.id}`, `Open issue #${item.issue.number}`, () => (leave(), host.issue(feed, { ...item.issue, title: item.title }))) : open ? link(view, `create:${item.id}`, "Create issue", () => void createIssues(feed, [item.id], back), "neutral") : null,
          open && idle ? link(view, `fix:${item.id}`, "Fix", () => host.start(feed, item, back), "neutral") : null,
          open && idle || item.claimed ? link(view, `fixed:${item.id}`, "Mark as fixed", () => void markFixed(feed, item.id)) : null,
          open && idle ? link(view, `dismiss:${item.id}`, "Dismiss", () => void dismiss(feed, item, back)) : null,
          item.state === "dismissed" || item.state === "fixed" ? link(view, `reopen:${item.id}`, "Reopen", () => void reopen(feed, item.id)) : null,
          ...fix ? ways(view, where, fix) : []
        ])
      ])
    ]);
  };
  ctx.AddDialog({
    id: DIALOG,
    size: "x-large",
    onDismiss: () => {
      shown = undefined;
      host.closed();
    },
    render: (view) => {
      changed.Version();
      host.version();
      const mine = shown;
      if (!mine)
        return null;
      const { feed } = mine;
      host.seen(feed);
      const acts = host.data(feed).acts;
      const audit = auditOf(acts?.actions ?? [], acts?.findings ?? {});
      const where = {
        feed,
        audit,
        back: () => {
          if (shown === mine)
            Dialog.Open(DIALOG);
        },
        leave: close
      };
      const runs = [...new Set([audit.latest, audit.handedIn])].filter((action) => action !== undefined);
      const chosen = audit.open.filter((item) => picked.has(item.id) && !item.issue);
      const older = toggled.has("closed");
      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.col({ w: "full", gap: 4 }, [
          ui.text("Codebase audit", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading" }),
          muted(auditLine(audit))
        ]),
        ui.col({ key: "audit-scroll", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [
          acts ? null : ui.row({ w: "full", justify: "center", py: 16 }, [ui.loader({ size: 16 })]),
          ...runs.map((action) => run(view, where, action)),
          audit.open.length ? heading(count(audit.open.length, "open finding")) : audit.handedIn ? muted("No open findings.") : null,
          ...audit.open.map((item) => finding(view, where, item)),
          audit.claimed.length ? heading(`${audit.claimed.length} fixed, not checked yet`) : null,
          ...audit.claimed.map((item) => finding(view, where, item)),
          audit.closed.length ? ui.row({ w: "full" }, [link(view, "closed-findings", `${older ? "Hide" : "Show"} ${audit.closed.length} fixed or dismissed`, () => toggle(toggled, "closed"))]) : null,
          ...older ? audit.closed.map((item) => finding(view, where, item)) : []
        ]),
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 8, justify: "end", align: "center" }, [
          ui.button({ key: "audit-close", text: "Close", variant: "neutral", onPress: on(view, () => (close(), host.closed())) }),
          chosen.length ? ui.button({ key: "audit-issues", text: `Create ${count(chosen.length, "issue")}`, variant: "neutral", loading: creating, onPress: on(view, () => void createIssues(feed, chosen.map((item) => item.id), where.back)) }) : null,
          acts && !audit.working ? ui.button({ key: "audit-start", text: audit.latest ? "Audit again" : "Audit", variant: "primary", onPress: on(view, () => host.start(feed, undefined, where.back)) }) : null
        ])
      ]);
    }
  });
  return { open };
}

// src/gui/notify.ts
function createQuestionWatch(startedAt) {
  const seen = new Set;
  const loaded = new Set;
  return {
    take(server, directory, questions) {
      const project = `${server}\x00${directory}`;
      const known = loaded.has(project);
      loaded.add(project);
      const fresh = [];
      for (const question of questions) {
        const key = `${server}\x00${question.id}`;
        if (seen.has(key))
          continue;
        seen.add(key);
        if (question.status === "pending" && (known || question.askedAt >= startedAt))
          fresh.push(question);
      }
      return fresh.sort((a, b) => a.askedAt - b.askedAt);
    }
  };
}
function createMergeWatch(startedAt) {
  const seen = new Set;
  return {
    take(server, merged) {
      const fresh = merged.filter((item) => item.at >= startedAt && !seen.has(`${server}\x00${item.id}`));
      for (const item of fresh)
        seen.add(`${server}\x00${item.id}`);
      return fresh;
    }
  };
}
function howToTell(window) {
  if (!window.focused)
    return "system";
  return window.showingQuestions ? "nothing" : "toast";
}
var KEEP = 100;
var claim = (claims, key) => claims.includes(key) ? undefined : [...claims, key].slice(-KEEP);
var questionTitle = (question) => `${question.agent ?? "An agent"} has a question`;

// src/view/log.ts
var LOG_LINES = 500;
var ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
function readableLog(raw, max = LOG_LINES) {
  const lines = raw.replace(ESCAPES, "").replace(/\r+\n/g, `
`).split(`
`).map((line) => line.split("\r").findLast((part) => part !== "") ?? "");
  return lines.slice(-max - (lines.at(-1) === "" ? 1 : 0)).join(`
`).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

// src/gui/output.ts
var OUTPUT = "output";
var READ_SEC2 = 1;
var KEEP2 = 256 * 1024;
var reason4 = (error) => error instanceof Error ? error.message : String(error);
var wrapped = (line) => line.replace(/\S{80}(?=\S)/g, `$&
`) || " ";
var statusOf = (log) => {
  if (!log)
    return { text: "Loading" };
  if (log.state === "queued")
    return { text: "Waiting for its turn" };
  if (log.state === "running")
    return { text: "Running", tone: "success" };
  if (log.exitCode === 0)
    return { text: "Finished" };
  return { text: log.exitCode === null ? "Stopped" : `Failed (exit ${log.exitCode})`, tone: "danger" };
};
function createOutput(ctx, ui, act) {
  const Dialog = ctx.GetService("Dialog");
  const System = ctx.GetService("System");
  const changed = ctx.CreateSignal();
  let shown;
  const read = async (mine) => {
    let more = true;
    try {
      const part = await mine.feed.run("jobLog", { id: mine.job.id, ...mine.next === undefined ? {} : { offset: mine.next } });
      if (shown !== mine)
        return;
      mine.log = { state: part.state, exitCode: part.exitCode, skipped: mine.log?.skipped || part.skipped };
      mine.problem = undefined;
      if (part.text)
        mine.raw = (mine.raw + part.text).slice(-KEEP2);
      more = part.state !== "finished" || part.next !== mine.next;
      mine.next = part.next;
    } catch (error) {
      if (shown !== mine)
        return;
      mine.problem = reason4(error);
    }
    changed.Fire();
    if (more)
      task.delay(READ_SEC2, () => void (shown === mine && read(mine)));
  };
  const scrolled = (mine, y, maxY) => {
    if (y >= maxY - 8)
      mine.follow = true;
    else if (y < mine.y)
      mine.follow = false;
    mine.y = y;
  };
  const close = () => {
    shown = undefined;
    Dialog.Close();
    act.closed();
  };
  ctx.AddDialog({
    id: OUTPUT,
    size: "large",
    onDismiss: () => {
      shown = undefined;
      act.closed();
    },
    render: (view) => {
      changed.Version();
      if (!shown)
        return null;
      const { feed, job, raw, log, problem } = shown;
      const status = statusOf(log);
      const text = readableLog(raw).trimEnd();
      const lines = [...log?.skipped ? ["Earlier output is in the log file."] : [], ...text.split(`
`)];
      const mine = shown;
      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.row({ w: "full", gap: 12, align: "center" }, [
          ui.text(job.description, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0 }),
          ui.row({ gap: 6, align: "center" }, [
            status.tone ? ui.box({ w: 6, h: 6, radius: 3, fill: `status-${status.tone}` }) : null,
            ui.text(status.text, { size: 12, lineHeight: 16, color: "text-muted" })
          ])
        ]),
        ui.col({ key: `log:${job.id}`, w: "full", grow: 1, minH: 0, shrink: true, fill: "surface-1", border: "border-weak", radius: 8, clip: true }, [
          text ? ui.virtualList({
            key: "log-lines",
            w: "full",
            h: "full",
            grow: 1,
            minH: 0,
            count: lines.length,
            estimatedRowHeight: 18,
            version: `${job.id}|${shown.next}|${lines.length}`,
            scrollToIndex: shown.follow ? lines.length - 1 : undefined,
            onScroll: view.Handler((event) => scrolled(mine, event.y ?? 0, event.maxY ?? 0)),
            renderRow: (index) => ui.col({ w: "full", px: 12, pt: index === 0 ? 10 : 0, pb: index === lines.length - 1 ? 10 : 0 }, [
              ui.text(wrapped(lines[index]), { w: "full", mono: true, size: 12, lineHeight: 18, color: "text-base", wrap: true, selectable: true })
            ])
          }) : ui.box({ px: 12, py: 10 }, [ui.text(log ? "No output yet" : "", { size: 12, lineHeight: 18, color: "text-muted" })])
        ]),
        problem ? ui.text(problem, { size: 12, lineHeight: 16, color: "status-danger", wrap: true }) : null,
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          log && log.state !== "finished" ? ui.button({ key: "output-cancel", text: "Cancel command", variant: "danger", onPress: view.Handler(() => void act.cancel(feed, job)) }) : null,
          text ? ui.button({ key: "output-copy", text: "Copy", variant: "ghost", onPress: view.Handler(() => System.CopyText(text)) }) : null,
          job.sessionID ? ui.button({
            key: "output-session",
            text: "Go to session",
            variant: "ghost",
            onPress: view.Handler(() => {
              close();
              act.session(feed, job);
            })
          }) : null,
          ui.button({ key: "output-close", text: "Close", variant: "neutral", onPress: view.Handler(close) })
        ])
      ]);
    }
  });
  return (feed, job) => {
    shown = { feed, job, raw: "", follow: true, y: 0 };
    Dialog.Open(OUTPUT);
    read(shown);
  };
}

// src/gui/pill.ts
var SEEN_MS = 12000;
var FORGET_MS = 10 * 60000;
var SOON_SEC = 0.3;
var LATER_SEC = 1.5;
var FIRST_RETRY_SEC = 1.5;
var FIRST_RETRIES = 8;
var RETRY_MS = 15000;
var NAME_CHARS = 24;
var cut = (text, chars) => text.length > chars ? `${text.slice(0, chars - 1).trimEnd()}…` : text;
var named = (item) => `${item.note === "paused" ? "paused " : ""}${item.name}`;
var PLURAL = { command: "commands", subagent: "subagents", agent: "agents", goal: "steps", pr: "pull requests" };
var ICONS2 = { question: "speech-bubble", resume: "clock", command: "console", subagent: "bubble-5", agent: "brain", goal: "checklist", pr: "branch" };
function pillLabel(items, now) {
  const [first, ...rest] = items;
  const questions = items.filter((item) => item.kind === "question").length;
  if (questions)
    return { label: questions === 1 ? "Needs your answer" : `Needs ${questions} answers`, icon: ICONS2.question, tone: "warning" };
  const more = rest.length ? ` +${rest.length}` : "";
  if (first.resume)
    return { label: `${resumeLine({ ...first.resume, subagent: undefined }, now)}${more}`, icon: ICONS2.resume, tone: "warning" };
  const alike = rest.length > 0 && items.every((item) => item.kind === first.kind && !item.you);
  const times = (alike ? items : [first]).flatMap((item) => item.since === undefined ? [] : [item.since]);
  const what = alike ? `${items.length} ${PLURAL[first.kind]}` : `${cut(named(first), NAME_CHARS)}${more}`;
  return { label: `Waiting for ${what}${times.length ? ` · ${span(now - Math.min(...times))}` : ""}`, icon: ICONS2[first.kind], tone: first.you ? "warning" : "accent" };
}
function pillRows(items, now, act) {
  const rows = items.flatMap((item, index) => {
    const id = `${item.kind}:${index}`;
    const time = item.since === undefined ? undefined : span(now - item.since);
    const row = item.resume;
    if (!row) {
      const detail = item.note === "queued" && time ? `queued · ${time}` : time;
      return [{ id, label: cut(named(item), 60), icon: ICONS2[item.kind], ...item.you ? { tone: "warning" } : {}, ...detail ? { detail } : {}, run: () => act.open(item) }];
    }
    const who = row.subagent ? { detail: cut(row.subagent, 24) } : {};
    return [
      { id, label: resumeLine({ ...row, subagent: undefined }, now), icon: ICONS2.resume, tone: "warning", ...who, run: () => act.open(item) },
      ...row.state === "waiting" ? [{ id: `${id}:now`, label: "Try now", icon: "refresh", ...who, run: () => act.resume(row.sessionID, "now") }] : [],
      { id: `${id}:stop`, label: "Stop trying", icon: "stop", ...who, run: () => act.resume(row.sessionID, "stop") }
    ];
  });
  return [...rows, { id: "board", label: "Open board", icon: "checklist", run: () => act.board() }];
}
function createPill(ctx, deps) {
  if (typeof ctx.AddComposerPill !== "function")
    return;
  const Sessions = ctx.GetService("Sessions");
  const Servers = ctx.GetService("Servers");
  const System = ctx.GetService("System");
  const sessions = new Map;
  const without = new Set;
  const onScreen = (one) => System.Now() - one.seenAt < SEEN_MS || Sessions.Routed()?.id === one.sessionID;
  const load = async (one) => {
    if (without.has(one.server))
      return;
    if (one.loading)
      return void (one.again = true);
    one.loading = true;
    one.stale = false;
    one.askedAt = System.Now();
    try {
      const { waits } = await deps.feed(one.server, one.directory).run("waits", { sessionIDs: [one.sessionID] });
      one.items = waits?.[one.sessionID] ?? [];
      one.failures = 0;
    } catch (error) {
      if (lacksMethod(error)) {
        without.add(one.server);
        one.items = [];
      } else if (++one.failures <= FIRST_RETRIES)
        task.delay(FIRST_RETRY_SEC, () => void (one.failures && load(one)));
      else
        one.items = [];
    }
    delete one.loading;
    pill.Refresh();
    if (one.again) {
      delete one.again;
      load(one);
    }
  };
  const soon = (one, seconds = SOON_SEC) => {
    const due = System.Now() + seconds * 1000;
    if (one.due !== undefined && one.due <= due)
      return;
    one.due = due;
    task.delay(seconds, () => {
      if (one.due !== due)
        return;
      delete one.due;
      load(one);
    });
  };
  const turned = (one, busy) => {
    if (one.busy === busy)
      return;
    one.busy = busy;
    soon(one);
  };
  const pill = ctx.AddComposerPill({
    id: "waits",
    show: (props) => {
      if (!props.sessionId)
        return null;
      const session = Sessions.Get(props.sessionId);
      const server = session?.serverId ?? Servers.Current() ?? "local";
      const key = `${server}\x00${props.sessionId}`;
      const directory = session?.directory ?? props.directory;
      let one = sessions.get(key);
      if (!one)
        sessions.set(key, one = { server, sessionID: props.sessionId, directory, items: [], busy: !!session?.busy, seenAt: 0, askedAt: 0, stale: true, failures: 0 });
      if (one.directory !== directory) {
        one.directory = directory;
        one.stale = true;
      }
      one.seenAt = System.Now();
      turned(one, !!session?.busy);
      if (one.stale) {
        one.stale = false;
        soon(one);
      }
      const { items } = one;
      if (!items.length)
        return null;
      const now = System.Now();
      const feed = deps.feed(one.server, one.directory);
      const label = pillLabel(items, now);
      const rows = pillRows(items, now, {
        open: (item) => deps.open(feed, item),
        resume: (sessionID, action) => deps.resume(feed, sessionID, action),
        board: () => deps.board(props.sessionId)
      });
      return { ...label, title: label.label, rows };
    }
  });
  Sessions.Changed?.Connect((session) => {
    const one = sessions.get(`${session.serverId}\x00${session.id}`);
    if (one)
      turned(one, session.busy);
  });
  const changed = (server, directory) => {
    for (const one of sessions.values()) {
      if (one.server !== server)
        continue;
      if (onScreen(one))
        soon(one, directory && directory !== one.directory ? LATER_SEC : SOON_SEC);
      else
        one.stale = true;
    }
  };
  return {
    changed,
    lost(server) {
      for (const one of sessions.values())
        if (one.server === server)
          one.items = [];
      pill.Refresh();
    },
    reconnected(server) {
      without.delete(server);
      changed(server);
    },
    tick() {
      for (const [key, one] of sessions) {
        if (!onScreen(one)) {
          if (System.Now() - one.seenAt > FORGET_MS)
            sessions.delete(key);
        } else if (one.failures && System.Now() - one.askedAt >= RETRY_MS)
          load(one);
      }
      if (sessions.size)
        pill.Refresh();
    }
  };
}

// src/view/checks.ts
function unpassed(checks) {
  const counts = [["fail", "failed"], ["pending", "pending"], ["approval", "waiting for approval"]].map(([state, word]) => ({ n: checks.filter((c) => c.state === state).length, word })).filter((c) => c.n > 0);
  return counts.length ? counts.map(({ n, word }, i) => `${n} ${i === 0 ? n === 1 ? "check " : "checks " : ""}${word}`).join(", ") : undefined;
}

// src/gui/review.ts
var REVIEW = "review";
var DECISIONS = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required", NONE: "No review" };
var CONFLICTS = { none: "No conflicts", conflicting: "Has conflicts", unknown: "Conflicts not checked yet" };
var CHECKS = {
  pass: { icon: "circle-check", color: "status-success", text: "Passed" },
  fail: { icon: "circle-x", color: "status-danger", text: "Failed" },
  pending: { icon: "clock", color: "icon-weak", text: "Pending" },
  approval: { icon: "circle-exclamation", color: "status-warning", text: "Waiting for approval" }
};
var STATES = { OPEN: "Open", CLOSED: "Closed", MERGED: "Merged" };
var reason5 = (error) => error instanceof Error ? error.message : String(error);
var mergeLabel = (method) => method.id === "merge" ? "Merge" : method.id === "squash" ? "Squash and merge" : method.label === "Rebase" ? "Rebase and merge" : "Fast-forward merge";
function createReview(ctx, ui, act, extra) {
  const Dialog = ctx.GetService("Dialog");
  const Diff = ctx.GetService("Diff");
  const System = ctx.GetService("System");
  const Layout = ctx.GetService("Layout");
  const Toast = ctx.GetService("Toast");
  const changed = ctx.CreateSignal();
  const { muted, heading, counts, note, card, fileList, fileBar, diffBox } = fileParts(ui);
  let shown;
  const read = async (mine) => {
    mine.review = undefined;
    changed.Fire();
    try {
      mine.review = await mine.feed.run("prReview", { url: mine.entry.url });
    } catch (error) {
      mine.problem ??= reason5(error);
    }
    if (shown === mine)
      changed.Fire();
  };
  const openFile = async (mine, file) => {
    mine.view = "file";
    mine.file = file;
    mine.diff = undefined;
    changed.Fire();
    let diff;
    try {
      const answer = await mine.feed.run("prDiff", { url: mine.entry.url, path: file.path, head: mine.review.head });
      diff = { answer, document: answer.patch ? Diff.FromPatch(wholePatch(file, answer.patch)) : undefined };
    } catch (error) {
      diff = { failed: reason5(error) };
    }
    if (shown !== mine || mine.file !== file)
      return;
    mine.diff = diff;
    changed.Fire();
  };
  const merge = async (mine, method) => {
    const review = mine.review;
    if (!review || mine.merging)
      return;
    mine.merging = true;
    mine.problem = undefined;
    changed.Fire();
    try {
      await mine.feed.run("mergePr", { url: mine.entry.url, sha: review.head, method });
      Toast.Success(`Merged #${review.number}`);
      if (shown === mine)
        close();
      act.merged(mine.feed);
    } catch (error) {
      mine.problem = `Could not merge: ${reason5(error)}`;
      if (shown !== mine)
        return void Toast.Error("Could not merge", reason5(error));
      mine.view = "overview";
      read(mine);
    } finally {
      mine.merging = false;
      changed.Fire();
    }
  };
  const close = () => {
    shown = undefined;
    Dialog.Close();
    act.closed();
  };
  ctx.AddDialog({
    id: REVIEW,
    size: "x-large",
    onDismiss: () => {
      shown = undefined;
      act.closed();
    },
    render: (view) => {
      changed.Version();
      extra.version();
      if (!shown)
        return null;
      const mine = shown;
      act.seen(mine.feed);
      const narrow = Layout.Narrow();
      const at = {
        feed: mine.feed,
        entry: mine.entry,
        narrow,
        back: () => {
          if (shown === mine)
            Dialog.Open(REVIEW);
        },
        leave: close
      };
      const { entry, review } = mine;
      const on = (run) => view.Handler(run);
      const go = (next) => () => {
        mine.view = next;
        changed.Fire();
      };
      const overview = (loaded) => ui.col({ key: "overview", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [
        loaded.blocked && loaded.state === "OPEN" && !mine.outside ? note(`Cannot merge: ${loaded.blocked}`, "warning") : null,
        ...extra.work(view, at),
        heading(loaded.checks.length ? "Checks" : "No checks"),
        loaded.checks.length ? card("checks", loaded.checks.map((check, index) => {
          const look = CHECKS[check.state];
          return ui.row({ key: `check:${index}`, w: "full", gap: 8, px: 12, py: 7, align: "center" }, [
            ui.icon(look.icon, { size: 16, color: look.color }),
            ui.text(check.name, { size: 13, lineHeight: 16, color: "text-chrome", truncate: true, noWrap: true, grow: 1, shrink: true, minW: 0 }),
            muted(look.text, { wrap: false })
          ]);
        })) : null,
        heading(count(loaded.fileCount, "changed file"), counts(loaded)),
        fileList(loaded.files, (file) => on(() => void openFile(mine, file))),
        loaded.omitted ? muted(`${count(loaded.omitted, "more file")} not listed`) : null,
        ...extra.conversation(mine.feed, entry)
      ]);
      const fileView = (file) => {
        const { diff } = mine;
        const body = !diff ? ui.col({ w: "full", grow: 1, center: true }, [ui.loader({ size: 16 })]) : "failed" in diff ? note(diff.failed, "danger") : diff.document ? diffBox(file.path, diff.document) : muted(diff.answer.note || "No text changes");
        return ui.col({ key: "file", w: "full", grow: 1, minH: 0, shrink: true, gap: 12 }, [
          fileBar(file, on(go("overview"))),
          diff && "answer" in diff && diff.answer.cut ? note("The rest of this diff is left out (over 200 KB)", "warning") : null,
          body
        ]);
      };
      const toSessionWords = entry.agent ? `Go to ${entry.agent}` : "Go to session";
      const toSession = () => {
        close();
        act.session(mine.feed, entry);
      };
      const mergeable = review?.state === "OPEN" && !!review.methods.length && !mine.outside;
      const broken = !!review && (review.conflicts === "conflicting" || review.checks.some((check) => check.state === "fail"));
      const standing = extra.standing(mine.feed, entry);
      const needsFix = broken || standing.flagged;
      const own = extra.buttons(view, at, { broken, quiet: mergeable && !review.blocked && !needsFix }, narrow ? [
        { id: "browser", title: "Open in browser", icon: "arrow-up-right", run: () => act.browser(entry.url) },
        ...entry.sessionID ? [{ id: "session", title: toSessionWords, icon: "speech-bubble", run: toSession }] : []
      ] : []);
      const folded = narrow && own.length > 0;
      const method = review?.methods.find((item) => item.id === mine.method) ?? review?.methods[0];
      const mergeView = (loaded) => ui.col({ key: "merge", w: "full", grow: 1, minH: 0, shrink: true, scrollY: true, gap: 12 }, [
        heading(`Merge into ${loaded.base}`),
        muted(`Merges ${loaded.branch} at commit ${loaded.head.slice(0, 7)}.`),
        unpassed(loaded.checks) ? note(unpassed(loaded.checks), "warning") : null,
        ui.col({ key: "methods", w: "full", gap: 2 }, loaded.methods.map((item) => ui.option({
          key: `method:${item.id}`,
          direction: "row",
          w: "full",
          gap: 10,
          px: 12,
          py: 8,
          radius: 6,
          align: "center",
          label: item.label,
          focusable: true,
          disabled: mine.merging,
          selected: item.id === method?.id,
          fill: item.id === method?.id ? "surface-selected" : undefined,
          hover: "surface-hover",
          press: "surface-press",
          onPress: on(() => {
            mine.method = item.id;
            changed.Fire();
          })
        }, [
          ui.text(item.label, { size: 13, lineHeight: 20, color: "text-strong", grow: 1 }),
          item.id === method?.id ? ui.icon("check", { size: 16, color: "icon-base" }) : null
        ])))
      ]);
      const footer = mine.view === "merge" && review && method ? [
        ui.button({ key: "merge-cancel", text: "Back", variant: "ghost", disabled: mine.merging, onPress: on(go("overview")) }),
        ui.button({ key: "merge-confirm", text: mergeLabel(method), variant: "primary", loading: mine.merging, onPress: on(() => void merge(mine, method.id)) })
      ] : [
        folded ? null : ui.button({ key: "review-browser", text: "Open in browser", variant: "ghost", onPress: on(() => act.browser(entry.url)) }),
        entry.sessionID && !folded ? ui.button({ key: "review-session", text: toSessionWords, variant: "ghost", onPress: on(toSession) }) : null,
        ui.button({ key: "review-close", text: "Close", variant: "neutral", onPress: on(close) }),
        ...own,
        mergeable ? ui.button({ key: "review-merge", text: "Merge", variant: needsFix ? "neutral" : "primary", disabled: !!review.blocked, onPress: on(go("merge")) }) : null
      ];
      return ui.col({ w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.row({ w: "full", gap: 8, align: "start" }, [
          ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, [
            ui.text(`${entry.pr ? `#${entry.pr} ` : ""}${review?.title ?? entry.title}`, { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading", wrap: true, maxLines: 2 }),
            review ? muted(dots(review.draft ? "Draft" : STATES[review.state], review.review === "NONE" && extra.standing(mine.feed, entry).reviewed ? "" : DECISIONS[review.review] ?? review.review, CONFLICTS[review.conflicts], `${review.branch} → ${review.base}`)) : null
          ]),
          ui.iconButton({ key: "review-copy", icon: "copy", variant: "ghost-muted", label: "Copy link", help: "Copy link", onPress: on(() => System.CopyText(entry.url)) }),
          ui.iconButton({
            key: "review-reload",
            icon: "refresh",
            variant: "ghost-muted",
            label: "Reload",
            help: "Reload",
            disabled: !review || mine.merging,
            onPress: on(() => {
              mine.problem = undefined;
              mine.view = "overview";
              read(mine);
              extra.load(mine.feed, mine.entry);
            })
          })
        ]),
        mine.problem ? note(mine.problem, "danger") : null,
        review ? mine.view === "file" && mine.file ? fileView(mine.file) : mine.view === "merge" ? mergeView(review) : overview(review) : ui.col({ w: "full", grow: 1, center: true }, [mine.problem ? null : ui.loader({ size: 16 })]),
        ui.frame({ w: "full", direction: "row", wrap: true, gap: 8, justify: "end", align: "center" }, footer)
      ]);
    }
  });
  return (feed, entry, outside = false) => {
    shown = { feed, entry, view: "overview", merging: false, outside };
    Dialog.Open(REVIEW);
    read(shown);
    extra.load(feed, entry);
  };
}

// src/wishes.ts
var MAX_WISHES = 10;
var MAX_PROJECT_WISHES = 5;
var MAX_WISH_CHARS = 200;

// src/view/platforms.ts
var PLATFORMS = {
  github: { name: "GitHub", host: "github.com", tool: "gh" },
  gitlab: { name: "GitLab", host: "gitlab.com", tool: "glab" },
  gitea: { name: "Gitea", host: "gitea.com", tool: "" },
  forgejo: { name: "Forgejo", host: "codeberg.org", tool: "" }
};
var PLAIN_HTTP = "Plain http sends the token unencrypted. Use it only on a network you trust.";
var SSH_HOST_HINT = "The host name in its SSH remotes, such as ssh.example.com:2222";
function tokenHelp(kind, host, http = false) {
  const base = `${http ? "http" : "https"}://${host}`;
  if (kind === "gitea" || kind === "forgejo")
    return {
      url: `${base}/user/settings/applications`,
      lines: ["A token with read:user, write:repository and write:issue."]
    };
  if (kind === "gitlab")
    return {
      url: `${base}/-/user_settings/personal_access_tokens?name=the-board&scopes=api`,
      lines: ["A token with the api scope (read_api cannot comment)."]
    };
  return {
    url: `${base}/settings/personal-access-tokens/new`,
    lines: ["A fine-grained token with Pull requests and Issues (read/write), and Contents, Commit statuses, Checks, Metadata (read)."]
  };
}
function hostOf(typed, kind) {
  const rest = typed.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const slash = rest.indexOf("/");
  if (slash < 0)
    return rest.toLowerCase();
  const host = rest.slice(0, slash).toLowerCase();
  return kind === "gitea" || kind === "forgejo" ? `${host}${rest.slice(slash)}` : host;
}
var isPlainHttp = (typed) => /^\s*http:\/\//i.test(typed);
function usedHere(accounts) {
  const used = new Set;
  for (const host of new Set(accounts.map((a) => a.host))) {
    const onHost = accounts.filter((a) => a.host === host);
    const chosen = onHost.find((a) => a.pinned) ?? onHost.find((a) => a.default) ?? onHost[0];
    if (chosen)
      used.add(chosen.id);
  }
  return used;
}

// src/gui/automation.ts
var reason6 = (error) => error instanceof Error ? error.message : String(error);
function createPullSettings(ctx, ui, input) {
  const Toast = ctx.GetService("Toast");
  const Dialog = ctx.GetService("Dialog");
  let loaded;
  let failed = "";
  const load = async (feed) => {
    const found = await feed.run("automation", {}).then((result) => result, (error) => lacksMethod(error) ? undefined : reason6(error));
    if (input.feed() !== feed)
      return;
    loaded = typeof found === "object" && typeof found.review === "boolean" ? found : undefined;
    failed = typeof found === "string" ? found : "";
    input.changed();
  };
  const reset = () => {
    loaded = undefined;
    failed = "";
  };
  const set = async (feed, change) => {
    try {
      await feed.run("saveAutomation", change);
      Toast.Success("Setting saved");
    } catch (error) {
      Toast.Error("Could not save the setting", reason6(error));
    }
    await load(feed);
  };
  const ASK = {
    merge: {
      title: "Let the board merge pull requests?",
      body: "The board merges by itself when its review of the latest commit approved it with nothing above P3 open, CI has passed, there are no conflicts, nobody asked for changes and the author may write to the repository. Changes to CI definitions and to files that OpenCode loads are left to you. This applies to pull requests opened or changed from now on. A pull request can be held back from its menu.",
      confirmLabel: "Turn on merging"
    },
    mergeWithoutCI: { title: "Merge pull requests that have no CI?", body: "A commit on which no check ran is then merged on the board's review alone.", confirmLabel: "Merge without CI" }
  };
  const flip = async (feed, key, on) => {
    if (on && (key === "merge" || key === "mergeWithoutCI") && !await Dialog.ConfirmAsync(ASK[key]))
      return input.changed();
    await set(feed, { [key]: on });
  };
  const toggle = (feed, key, title, description) => {
    const id = key === "mergeWithoutCI" ? "pulls-no-ci" : `pulls-${key}`;
    return ui.settingsRow({ key: `row:${id}`, id: key === "review" ? "pulls" : id, title, description }, ui.switch({ key: id, label: title, checked: loaded[key], onChange: (event) => void flip(feed, key, !!event.checked) }));
  };
  const number = (feed, key, title, description, choices) => {
    const id = key === "perDay" ? "pulls-per-day" : "pulls-rounds";
    return ui.settingsRow({ key: `row:${id}`, id, title, description }, ui.select({
      key: id,
      label: title,
      value: String(loaded[key]),
      options: [...new Set([...choices, loaded[key]])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: String(n) })),
      onChange: (event) => void set(feed, { [key]: Number(event.value) })
    }));
  };
  const waitFor = async (feed, base, check) => {
    try {
      await feed.run("waitForCheck", { base, check });
      Toast.Success(`Waiting for ${check} again`);
    } catch (error) {
      Toast.Error("Could not change what the merge waits for", reason6(error));
    }
    await load(feed);
  };
  const dropped = (feed) => (loaded.unwaited ?? []).map(({ base, check }, i) => ui.settingsRow({ key: `row:pulls-unwaited:${base}:${check}`, id: `pulls-unwaited-${i}`, title: `Not waiting for ${check}`, description: `Pull requests into ${base}, until one reports it` }, ui.button({ key: `pulls-wait-${i}`, text: "Wait for it", variant: "neutral", onPress: () => void waitFor(feed, base, check) })));
  const section = (feed) => {
    if (!feed || !loaded && !failed)
      return null;
    if (!loaded)
      return ui.settingsList({ key: "pulls", title: "Pull requests" }, [ui.settingsRow({ key: "row:pulls-review", id: "pulls", title: "Pull requests", description: failed })]);
    const { review, fix, merge, spent, repository, problem, passed } = loaded;
    const starts = review || fix;
    const on = starts || merge;
    return ui.settingsList({ key: "pulls", title: "Pull requests" }, [
      toggle(feed, "review", "Review them by itself", dots("A Reviewer starts on a new pull request, and on new commits, of the board's agents or of people with write access", repository, on && problem, on && passed)),
      toggle(feed, "fix", "Review and fix until clean", "Findings on the board's own pull requests go to their agent or a fixer, then they are reviewed again. P3 findings do not hold them up."),
      fix ? number(feed, "rounds", "Rounds of fixes, at most", "Then, or when a round fixes nothing, the board asks you", [1, 2, 3, 5]) : null,
      toggle(feed, "merge", "Merge when all is green", dots("Merges a pull request that a board review of its latest commit approved, with passing CI and nothing against it", merge && !starts && "Only what you have reviewed, while nothing is reviewed by itself")),
      merge ? toggle(feed, "mergeWithoutCI", "Also without CI", "Merges a commit on which no check ran") : null,
      ...merge ? dropped(feed) : [],
      starts ? toggle(feed, "post", "Post the results", "Each review and fix goes on its pull request as a comment") : null,
      starts ? number(feed, "perDay", "Automatic starts a day, at most", spent ? "Today's are used up" : "In this project", [1, 2, 3, 5, 10, 20, 50]) : null
    ]);
  };
  return { load, reset, section };
}

// src/gui/rules.ts
var RULE_DIALOG = "rule";
var WEEK = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]];
var EVENTS = [["issue", "A new issue"], ["ci", "CI fails on a branch"], ["daily", "A time of day"], ["hours", "Every few hours"]];
var ASKED_NAME = "Label or comment";
var HINTS = {
  issue: "{title}, {number} and {url} stand for the issue. Its text is added below the task.",
  ci: "{branch}, {check}, {title} and {url} stand for the failure.",
  asked: "",
  daily: "",
  hours: ""
};
var ANYONE = "Strangers can then start this agent and write text it reads.";
var whenWords = (trigger) => {
  if (trigger.type === "issue")
    return trigger.label ? `New issue labelled ${trigger.label}` : "New issue";
  if (trigger.type === "ci")
    return `CI fails on ${trigger.branch ?? "the default branch"}`;
  if (trigger.type === "asked")
    return "A label or a /board comment";
  if (trigger.type === "hours")
    return trigger.hours === 1 ? "Every hour" : `Every ${trigger.hours} hours`;
  const days = WEEK.filter(([day]) => trigger.days.includes(day)).map(([, name]) => name);
  return `${days.length ? days.join(", ") : "Every day"} at ${trigger.time}`;
};
var lastWords = (rule) => {
  const run = rule.last;
  if (run.status === "failed")
    return `Not started: ${run.reason}`;
  if (run.status === "waiting")
    return rule.spent ? "Waiting for tomorrow" : "Waiting for room";
  if (run.status === "starting")
    return "Starting";
  if (run.state === "working")
    return `${run.agent} is working`;
  if (run.state === "asking")
    return `${run.agent} is waiting for your answer`;
  if (run.state === "gone")
    return `${run.agent}'s session is deleted`;
  return run.result ? `${run.agent}: ${run.result}` : `${run.agent} finished`;
};
var reason7 = (error) => error instanceof Error ? error.message : String(error);
function createRuleSettings(ctx, ui, input) {
  const Dialog = ctx.GetService("Dialog");
  const Menu = ctx.GetService("Menu");
  const Toast = ctx.GetService("Toast");
  const System = ctx.GetService("System");
  const name = ctx.CreateEditor();
  const label = ctx.CreateEditor();
  const branch = ctx.CreateEditor();
  const time = ctx.CreateEditor();
  const text = ctx.CreateEditor();
  const people = ctx.CreateEditor();
  const limit = ctx.CreateEditor();
  const labels = { implement: ctx.CreateEditor(), investigate: ctx.CreateEditor(), review: ctx.CreateEditor(), fix: ctx.CreateEditor() };
  let loaded;
  let failed = "";
  let draft = { type: "issue", days: [], hours: 24, role: "", perDay: 5, anyone: false, post: false, audit: false };
  let saving = false;
  const usable = () => input.roles().filter((role) => !role.hidden);
  const load = async (feed) => {
    const rules = await feed.run("rules", {}).then((result) => result, (error) => lacksMethod(error) ? undefined : reason7(error));
    if (input.feed() !== feed)
      return;
    loaded = typeof rules === "object" && Array.isArray(rules.rules) ? rules : undefined;
    failed = typeof rules === "string" ? rules : "";
    input.changed();
  };
  const reset = () => {
    loaded = undefined;
    failed = "";
  };
  const act = async (feed, method, args, done, problem) => {
    try {
      await feed.run(method, args);
      Toast.Success(done);
    } catch (error) {
      Toast.Error(problem, reason7(error));
    }
    await input.reload(feed);
  };
  const run = async (feed, rule, again) => {
    try {
      const made = await feed.run("runRule", { id: rule.id, ...again ? { run: again } : {} });
      if (made.status === "failed")
        Toast.Error("Could not start the agent", made.reason);
      else
        Toast.Success(made.status === "waiting" ? "Waiting for room" : made.agent ? `Started ${made.agent}` : "Starting");
    } catch (error) {
      Toast.Error("Could not run the rule", reason7(error));
    }
    await input.reload(feed);
  };
  const edit = (rule) => {
    const trigger = rule?.trigger;
    draft = {
      id: rule?.id,
      type: trigger?.type ?? "issue",
      days: trigger?.type === "daily" ? [...trigger.days] : [],
      hours: trigger?.type === "hours" ? trigger.hours : 24,
      role: rule?.role ?? (usable().find((role) => role.name === "Worker") ?? usable()[0])?.id ?? "",
      perDay: rule?.perDay ?? 5,
      anyone: rule?.anyone ?? false,
      post: trigger?.type === "asked" && trigger.post,
      audit: rule?.audit ?? false
    };
    limit.SetText(rule?.budget === undefined ? "" : String(rule.budget));
    people.SetText(trigger?.type === "asked" ? trigger.people.join(", ") : "");
    for (const kind of ASK_KINDS)
      labels[kind].SetText(trigger?.type === "asked" ? trigger.labels[kind] : ASK_LABELS[kind]);
    name.SetText(rule?.name ?? "");
    label.SetText(trigger?.type === "issue" ? trigger.label ?? "" : "");
    branch.SetText(trigger?.type === "ci" ? trigger.branch ?? "" : "");
    time.SetText(trigger?.type === "daily" ? trigger.time : "09:00");
    text.SetText(rule?.task ?? "");
    Dialog.Open(RULE_DIALOG);
  };
  const trigger = () => {
    if (draft.type === "issue")
      return { type: "issue", ...label.Text().trim() ? { label: label.Text().trim() } : {} };
    if (draft.type === "ci")
      return { type: "ci", ...branch.Text().trim() ? { branch: branch.Text().trim() } : {} };
    if (draft.type === "daily")
      return { type: "daily", time: time.Text().trim(), days: draft.days };
    if (draft.type === "hours")
      return { type: "hours", hours: draft.hours };
    return {
      type: "asked",
      labels: Object.fromEntries(ASK_KINDS.map((kind) => [kind, labels[kind].Text().trim()])),
      people: people.Text().split(/[\s,]+/).filter(Boolean),
      post: draft.post
    };
  };
  const asked = () => draft.type === "asked";
  const scheduled = () => draft.type === "daily" || draft.type === "hours";
  const auditing = () => draft.audit && scheduled();
  const ready = () => !!name.Text().trim() && (asked() || (auditing() ? !Number.isNaN(parseLimit(limit.Text())) : !!text.Text().trim() && !!draft.role)) && (draft.type !== "daily" || /^([01]?\d|2[0-3]):[0-5]\d$/.test(time.Text().trim()));
  const save = async () => {
    const feed = input.feed();
    if (!feed || saving || !ready())
      return;
    saving = true;
    input.changed();
    try {
      const budget = auditing() ? parseLimit(limit.Text()) : undefined;
      await feed.run("saveRule", {
        ...draft.id ? { id: draft.id } : {},
        name: name.Text().trim(),
        trigger: trigger(),
        role: asked() || auditing() ? "" : draft.role,
        task: asked() ? "" : text.Text().trim(),
        perDay: draft.perDay,
        anyone: draft.type === "issue" && draft.anyone,
        ...auditing() ? { audit: true, ...budget === undefined ? {} : { budget } } : {}
      });
      Toast.Success("Rule saved");
      Dialog.Close();
    } catch (error) {
      Toast.Error("Could not save the rule", reason7(error));
    }
    saving = false;
    await input.reload(feed);
  };
  const change = (next) => {
    Object.assign(draft, next);
    input.changed();
  };
  const titled = (heading, control) => ui.col({ w: "full", gap: 6 }, [ui.text(heading, { size: 12, lineHeight: 16, color: "text-muted" }), control]);
  const choice = (key, heading, value, options, pick) => ui.row({ w: "full", gap: 12, align: "center", justify: "between" }, [
    ui.text(heading, { size: 13, lineHeight: 16, color: "text-strong" }),
    ui.select({ key, label: heading, value, options: options.map(([value, label]) => ({ value, label })), onChange: (event) => pick(String(event.value)) })
  ]);
  const numbers = (values, value) => [...new Set([...values, value])].sort((a, b) => a - b).map((n) => [String(n), String(n)]);
  const eventFields = (onSubmit) => {
    if (draft.type === "issue")
      return [
        titled("Label", ui.field({ key: "rule-label", w: "full", editor: label, placeholder: "Any label", label: "Label", onSubmit })),
        ui.col({ w: "full", gap: 4 }, [
          ui.checkbox({ key: "rule-anyone", text: "Also issues by people without write access", checked: draft.anyone, onChange: (event) => change({ anyone: !!event.checked }) }),
          ui.text(ANYONE, { size: 12, lineHeight: 16, color: draft.anyone ? "status-warning" : "text-muted", wrap: true })
        ])
      ];
    if (draft.type === "asked") {
      const labelled = (on, heading) => titled(heading, ui.col({ w: "full", gap: 6 }, ASK_KINDS.filter((kind) => ASK_ON[kind] === on).map((kind) => ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.text(KINDS[kind].label, { size: 13, lineHeight: 16, color: "text-strong", w: 80, shrink: false }),
        ui.field({ key: `rule-label-${kind}`, grow: 1, shrink: true, minW: 0, editor: labels[kind], placeholder: "No label", label: `Label for ${KINDS[kind].label}`, onSubmit })
      ]))));
      return [
        ui.text("People with write access add a label, or write a comment that starts with /board implement, investigate, review or fix. Words after the command are the instruction.", { size: 12, lineHeight: 16, color: "text-muted", wrap: true }),
        labelled("issue", "Labels on issues"),
        labelled("pr", "Labels on pull requests"),
        titled("Others who may ask", ui.field({ key: "rule-people", w: "full", editor: people, placeholder: "User names, separated by commas", label: "Others who may ask", onSubmit })),
        ui.checkbox({ key: "rule-post", text: "Post the result on the issue or PR", checked: draft.post, onChange: (event) => change({ post: !!event.checked }) })
      ];
    }
    if (draft.type === "ci")
      return [titled("Branch", ui.field({ key: "rule-branch", w: "full", editor: branch, placeholder: "Default branch", label: "Branch", onSubmit }))];
    if (draft.type === "hours")
      return [choice("rule-hours", "Hours between runs", String(draft.hours), numbers([1, 2, 3, 4, 6, 8, 12, 24, 48, 168], draft.hours), (value) => change({ hours: Number(value) }))];
    return [
      titled("Time on the server's clock", ui.field({ key: "rule-time", w: 120, editor: time, placeholder: "09:00", label: "Time", onSubmit })),
      titled("Days, or none for every day", ui.row({ w: "full", gap: 12, wrap: true }, WEEK.map(([day, short]) => ui.checkbox({
        key: `rule-day:${day}`,
        text: short,
        checked: draft.days.includes(day),
        onChange: (event) => change({ days: event.checked ? [...draft.days, day] : draft.days.filter((other) => other !== day) })
      }))))
    ];
  };
  ctx.AddDialog({
    id: RULE_DIALOG,
    title: "Rule",
    render: (view) => {
      input.version();
      const submit = view.Handler(() => void save());
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.text(asked() ? "Labels and comments" : draft.id ? "Edit rule" : "Add rule", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong", role: "heading" }),
        asked() ? null : ui.field({ key: "rule-name", w: "full", editor: name, placeholder: "Name", label: "Name", onSubmit: submit }),
        asked() ? null : choice("rule-event", "When", draft.type, EVENTS, (value) => change({ type: value })),
        ...eventFields(submit),
        scheduled() ? ui.checkbox({ key: "rule-audit", text: "Audit the codebase", checked: draft.audit, onChange: (event) => change({ audit: !!event.checked }) }) : null,
        auditing() ? titled("Spending limit in dollars", ui.field({ key: "rule-limit", w: 160, editor: limit, placeholder: "No limit", label: "Spending limit in dollars", invalid: Number.isNaN(parseLimit(limit.Text())), onSubmit: submit })) : null,
        asked() || auditing() ? null : choice("rule-role", "Role", draft.role, usable().map((role) => [role.id, role.name]), (role) => change({ role })),
        asked() ? null : ui.field({ key: "rule-task", w: "full", minH: 100, maxH: 240, editor: text, multiline: true, placeholder: auditing() ? "Anything to add (optional)" : "What the agent should do", label: auditing() ? "Instruction" : "Task", onSubmit: submit }),
        HINTS[draft.type] ? ui.text(HINTS[draft.type], { size: 12, lineHeight: 16, color: "text-muted", wrap: true }) : null,
        choice("rule-per-day", "Agents a day, at most", String(draft.perDay), numbers([1, 2, 3, 5, 10, 20, 50], draft.perDay), (value) => change({ perDay: Number(value) })),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "rule-cancel", text: "Cancel", variant: "ghost", onPress: () => Dialog.Close() }),
          ui.button({ key: "rule-save", text: "Save", variant: "primary", disabled: !ready(), loading: saving, onPress: () => void save() })
        ])
      ]);
    }
  });
  const menu = async (feed, rule) => {
    const picked = await Menu.OpenAsync({
      anchorKey: `rule:${rule.id}`,
      align: "end",
      minWidth: 160,
      items: [
        { id: "run", title: "Run now" },
        { id: "edit", title: "Edit" },
        { id: "delete", title: "Delete", icon: "trash", danger: true }
      ]
    });
    if (picked === "run")
      await run(feed, rule);
    else if (picked === "edit")
      edit(rule);
    else if (picked === "delete" && await Dialog.ConfirmAsync({ title: `Delete "${rule.name}"?`, body: "Agents it has started go on.", confirmLabel: "Delete rule", destructive: true }))
      await act(feed, "removeRule", { id: rule.id }, `Deleted "${rule.name}"`, "Could not delete the rule");
  };
  const lastRow = (feed, rule) => {
    const last = rule.last;
    return last ? ui.settingsRow({ key: `row:run:${rule.id}`, id: `rule-run:${rule.id}`, title: `${last.text} · ${ago(last.at, System.Now())}`, description: lastWords(rule) }, last.status === "failed" ? ui.button({ key: `rule-retry:${rule.id}`, text: "Try again", variant: "neutral", onPress: () => void run(feed, rule, last.id) }) : last.sessionID && last.state !== "gone" ? ui.button({ key: `rule-open:${rule.id}`, text: "Open", label: `Open ${last.agent}`, variant: "neutral", onPress: () => input.open(feed, last.sessionID, last.agent ?? "This run") }) : undefined) : null;
  };
  const rows = (feed, rule) => {
    const now = System.Now();
    const next = rule.next === undefined ? "" : `Next in ${age(now, rule.next)}`;
    return [
      ui.settingsRow({
        key: `row:rule:${rule.id}`,
        id: `rule:${rule.id}`,
        title: rule.name,
        description: dots(whenWords(rule.trigger), rule.audit ? "Codebase audit" : rule.roleName, rule.anyone && "Anyone's issues", rule.waiting > 0 && `${rule.waiting} waiting`, next, rule.problem, !rule.last && rule.passed && `Passed over: ${rule.passed}`)
      }, ui.row({ gap: 8, align: "center" }, [
        ui.switch({
          key: `rule-on:${rule.id}`,
          label: `${rule.name} is on`,
          checked: rule.enabled,
          onChange: () => void act(feed, "setRule", { id: rule.id, enabled: !rule.enabled }, rule.enabled ? "Rule off" : "Rule on", "Could not change the rule")
        }),
        ui.iconButton({ key: `rule:${rule.id}`, icon: "dot-grid", label: `Options for ${rule.name}`, variant: "ghost", menuTrigger: true, onPress: () => void menu(feed, rule) })
      ])),
      lastRow(feed, rule)
    ];
  };
  const askedRule = () => loaded?.rules.find((rule) => rule.trigger.type === "asked");
  const turn = (feed, rule, on) => rule ? act(feed, "setRule", { id: rule.id, enabled: on }, on ? "Labels and comments on" : "Labels and comments off", "Could not change the setting") : act(feed, "saveRule", { name: ASKED_NAME, trigger: { type: "asked", labels: ASK_LABELS, people: [], post: false }, role: "", task: "", perDay: 5, anyone: false }, "Labels and comments on", "Could not change the setting");
  const asks = (feed) => {
    if (!feed || !loaded)
      return null;
    const rule = askedRule();
    return ui.settingsList({ key: "asks", title: "Labels and comments" }, [
      ui.settingsRow({
        key: "row:asks",
        id: "asks",
        title: "Start work when asked",
        description: dots("A label such as board:implement, or a /board comment, from people with write access", loaded.repository, rule?.enabled && rule.problem)
      }, ui.switch({ key: "asks", label: "Start work when asked", checked: !!rule?.enabled, onChange: (event) => void turn(feed, rule, !!event.checked) })),
      rule ? ui.settingsRow({
        key: "row:asks-more",
        id: "asks-more",
        title: "Labels, people and daily limit",
        description: dots(`${rule.perDay} agents a day, at most`, rule.waiting > 0 && `${rule.waiting} waiting`, rule.passed && `Passed over: ${rule.passed}`)
      }, ui.button({ key: "asks-edit", text: "Edit", label: "Edit labels, people and daily limit", variant: "neutral", onPress: () => edit(rule) })) : null,
      rule ? lastRow(feed, rule) : null
    ]);
  };
  const section = (feed) => {
    if (!feed || !loaded && !failed)
      return null;
    const where = loaded && dots(`Rules of ${loaded.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? loaded.folder}`, loaded.repository);
    return ui.settingsList({ key: "rules", title: "Start agents on events" }, [
      ...(loaded?.rules ?? []).filter((rule) => rule.trigger.type !== "asked").flatMap((rule) => rows(feed, rule)),
      ui.settingsRow({ key: "row:rules", id: "rules", title: "Add rule", description: failed || where || "" }, ui.button({ key: "add-rule", text: "Add rule", variant: "neutral", disabled: !loaded, onPress: () => edit() }))
    ]);
  };
  return { load, reset, asks, section };
}

// src/gui/settings.ts
var SETTINGS = "board";
var TEMPLATE_DIALOG = "template";
var ROLE_DIALOG = "role";
var WISH_DIALOG = "wish";
var SAME_MODEL = "Same as whoever starts it";
var ACCESS_WORDS = { lead: "Works in the project itself", full: "Edits in its own copy", check: "Runs checks, edits nothing", plan: "Reads and plans" };
var AWAY_MS = 1e4;
var RULES_MS = 5000;
var shorten = (value, max = 110) => {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max).replace(/\s+\S*$/, "")}…`;
};
var reason8 = (error) => error instanceof Error ? error.message : String(error);
function addSettings(ctx, ui, input) {
  const Dialog = ctx.GetService("Dialog");
  const Menu = ctx.GetService("Menu");
  const Toast = ctx.GetService("Toast");
  const System = ctx.GetService("System");
  const Models = ctx.GetService("Models");
  const changed = ctx.CreateSignal();
  const name = ctx.CreateEditor();
  const text = ctx.CreateEditor();
  const roleName = ctx.CreateEditor();
  const instructions = ctx.CreateEditor();
  const wishText = ctx.CreateEditor();
  let accounts;
  let wishes;
  let wishesFailed = "";
  let wishDraft = { project: false };
  let roles;
  let rolesFailed = "";
  let draft = { access: "full", starts: false };
  let templates;
  let options;
  let failed = "";
  let from;
  let drawnAt = 0;
  let editing;
  let saving = false;
  const rules = createRuleSettings(ctx, ui, {
    feed: () => from,
    changed: () => changed.Fire(),
    version: () => changed.Version(),
    reload: (feed) => rules.load(feed),
    open: input.session,
    roles: () => roles ?? []
  });
  const pulls = createPullSettings(ctx, ui, { feed: () => from, changed: () => changed.Fire() });
  setInterval(() => {
    if (!from || System.Now() - drawnAt >= AWAY_MS)
      return;
    rules.load(from);
    pulls.load(from);
  }, RULES_MS);
  const load = async (feed) => {
    rules.load(feed);
    pulls.load(feed);
    try {
      const [first, second, third, fourth, fifth] = await Promise.all([
        feed.run("accounts", {}),
        feed.run("templates", {}),
        feed.run("settings", {}).catch(() => {
          return;
        }),
        feed.run("roles", {}).then((result) => result.roles, (error) => lacksMethod(error) ? undefined : reason8(error)),
        feed.run("wishes", {}).then((result) => result.wishes, (error) => lacksMethod(error) ? undefined : reason8(error))
      ]);
      if (from !== feed)
        return;
      wishes = Array.isArray(fifth) ? fifth : undefined;
      wishesFailed = typeof fifth === "string" ? fifth : "";
      accounts = first.accounts;
      templates = second.templates;
      options = third;
      roles = Array.isArray(fourth) ? fourth : undefined;
      rolesFailed = typeof fourth === "string" ? fourth : "";
      failed = "";
    } catch (error) {
      if (from !== feed)
        return;
      failed = reason8(error);
    }
    changed.Fire();
  };
  const act = async (feed, method, args, done, problem) => {
    try {
      const result = await feed.run(method, args);
      Toast.Success(typeof done === "string" ? done : done(result));
      return true;
    } catch (error) {
      Toast.Error(problem, reason8(error));
      return false;
    } finally {
      await load(feed);
    }
  };
  const signedIn = (result) => `Signed in as ${result.login}`;
  const signIn = async (feed, kind, host, http = false) => {
    const { name: platform, tool } = PLATFORMS[kind];
    const importable = !!tool && await feed.run("importable", { kind, host }).then((result) => result.available, () => false);
    const help = tokenHelp(kind, host, http);
    const way = await Dialog.SelectAsync({
      title: `Sign in to ${host}`,
      options: [
        ...importable ? [{ value: "import", label: `Import from ${tool}`, description: `Uses the login ${tool} has on the server's machine` }] : [],
        { value: "open", label: "Create a token", description: `Opens ${platform} in your browser` },
        { value: "paste", label: "Paste a token", description: "Uses a token you already have" }
      ]
    });
    if (!way)
      return;
    if (way === "import")
      return void await act(feed, "importAccount", { kind, host, ...http ? { http } : {} }, signedIn, "Could not import the login");
    if (way === "open")
      System.OpenExternal(help.url);
    const token = (await Dialog.PromptAsync({ title: `${platform} token for ${host}`, body: help.lines.join(`
`), placeholder: "Token", confirmLabel: "Add account", secret: true }))?.trim();
    if (token)
      await act(feed, "addAccount", { kind, host, token, ...http ? { http } : {} }, signedIn, "Could not add the account");
  };
  const addAccount = async (feed) => {
    const kinds = Object.keys(PLATFORMS);
    const kind = await Dialog.SelectAsync({
      title: "Add account",
      options: kinds.map((kind) => ({ value: kind, label: PLATFORMS[kind].name, description: `${PLATFORMS[kind].host} or your own server` }))
    });
    if (!kind)
      return;
    const typed = await Dialog.PromptAsync({ title: `${PLATFORMS[kind].name} server`, initial: PLATFORMS[kind].host, placeholder: "git.example.com", confirmLabel: "Continue" }) ?? "";
    const host = hostOf(typed, kind);
    if (!host)
      return;
    const http = isPlainHttp(typed);
    if (http && !await Dialog.ConfirmAsync({ title: `Use plain http for ${host}?`, body: PLAIN_HTTP, confirmLabel: "Use plain http" }))
      return;
    await signIn(feed, kind, host, http);
  };
  const editSshHost = async (feed, account) => {
    const next = await Dialog.PromptAsync({ title: `SSH address of ${account.host}`, body: SSH_HOST_HINT, initial: account.sshHost ?? "", placeholder: "Same as the web address", confirmLabel: "Save" });
    if (typeof next === "string" && next.trim() !== (account.sshHost ?? ""))
      await act(feed, "setSshHost", { id: account.id, sshHost: next.trim() }, "SSH address saved", "Could not save the SSH address");
  };
  const accountMenu = async (feed, account) => {
    const saved = account.source !== "env";
    const choice = await Menu.OpenAsync({
      anchorKey: `account:${account.id}`,
      align: "end",
      minWidth: 200,
      items: [
        account.pinned ? { id: "unpin", title: "Use default in this project" } : { id: "use", title: "Use in this project" },
        { id: "default", title: `Make default for ${account.host}`, enabled: saved && !account.default },
        { id: "token", title: "Replace token", enabled: saved },
        ...account.host === PLATFORMS[account.kind]?.host ? [] : [{ id: "ssh", title: "Change SSH address", enabled: saved }],
        { kind: "separator" },
        { id: "remove", title: "Remove account", icon: "trash", danger: true, enabled: saved }
      ]
    });
    if (choice === "use")
      await act(feed, "pinAccount", { id: account.id }, `This project uses ${account.login}`, "Could not switch the account");
    else if (choice === "unpin")
      await act(feed, "pinAccount", { id: "", host: account.host }, `This project uses the default for ${account.host}`, "Could not switch the account");
    else if (choice === "default")
      await act(feed, "setDefaultAccount", { id: account.id }, `${account.login} is the default for ${account.host}`, "Could not change the default");
    else if (choice === "token")
      await signIn(feed, account.kind, account.host, account.http);
    else if (choice === "ssh")
      await editSshHost(feed, account);
    else if (choice === "remove") {
      const sure = await Dialog.ConfirmAsync({ title: `Remove ${account.login}?`, body: `This deletes the saved token for ${account.host}.`, confirmLabel: "Remove account", destructive: true });
      if (sure)
        await act(feed, "removeAccount", { id: account.id }, `Removed ${account.login}`, "Could not remove the account");
    }
  };
  const set = (feed, change) => void act(feed, "saveSettings", change, "Setting saved", "Could not save the setting");
  const editReview = async (feed, current) => {
    const next = await Dialog.PromptAsync({ title: "Comment on new PRs", body: "Leave it empty to post none.", initial: current, placeholder: "@claude review this pull request.", confirmLabel: "Save" });
    if (typeof next === "string" && next.trim() !== current)
      set(feed, { reviewRequest: next.trim() });
  };
  const numbers = (key, label, choices, value, name, pick) => ui.select({
    key,
    label,
    value: String(value),
    options: [...new Set([...choices, value])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: name(n) })),
    onChange: (event) => pick(Number(event.value))
  });
  const isModel = (model) => (entry) => entry.providerId === model?.providerID && entry.modelId === model.id;
  const modelName = (model) => dots(Models.List().find(isModel(model))?.name ?? `${model.providerID}/${model.id}`, model.variant);
  const editRole = (role) => {
    draft = role ? { id: role.id, access: role.access, starts: role.starts, model: role.model } : { access: "full", starts: false };
    roleName.SetText(role?.name ?? "");
    instructions.SetText(role?.instructions ?? "");
    Dialog.Open(ROLE_DIALOG);
  };
  const pickModel = async () => {
    const provider = (entry) => entry.providerName ?? entry.providerId;
    const list = [...Models.List()].sort((a, b) => provider(a).localeCompare(provider(b)) || a.name.localeCompare(b.name));
    const at = list.findIndex(isModel(draft.model));
    const picked = await Dialog.SelectAsync({
      title: "Model",
      placeholder: "Search models",
      value: at >= 0 ? String(at) : draft.model ? undefined : "",
      options: [{ value: "", label: SAME_MODEL }, ...list.map((entry, index) => ({ value: String(index), label: entry.name, group: provider(entry) }))]
    });
    if (typeof picked === "string" && picked !== String(at)) {
      const entry = picked === "" ? undefined : list[Number(picked)];
      draft.model = entry && { id: entry.modelId, providerID: entry.providerId };
    }
    task.delay(0.1, () => Dialog.Open(ROLE_DIALOG));
  };
  const saveRole = async () => {
    const feed = input.feed();
    const [called, told] = [roleName.Text().trim(), instructions.Text().trim()];
    if (!feed || saving || !called || !told)
      return;
    saving = true;
    changed.Fire();
    const { id, access, starts, model } = draft;
    const saved = await act(feed, "saveRole", { ...id ? { id } : {}, name: called, instructions: told, access, starts, ...model ? { model } : {} }, "Role saved", "Could not save the role");
    saving = false;
    if (saved)
      Dialog.Close();
    changed.Fire();
  };
  const roleMenu = async (feed, role) => {
    const choice = await Menu.OpenAsync({
      anchorKey: `role:${role.id}`,
      align: "end",
      minWidth: 160,
      items: [
        { id: "edit", title: "Edit" },
        { id: "delete", title: "Delete", icon: "trash", danger: true }
      ]
    });
    if (choice === "edit")
      editRole(role);
    else if (choice === "delete" && await Dialog.ConfirmAsync({ title: `Delete "${role.name}"?`, body: "Agents already started with it keep it.", confirmLabel: "Delete role", destructive: true }))
      await act(feed, "removeRole", { id: role.id }, `Deleted "${role.name}"`, "Could not delete the role");
  };
  ctx.AddDialog({
    id: ROLE_DIALOG,
    title: "Role",
    render: (view) => {
      changed.Version();
      const ready = !!roleName.Text().trim() && !!instructions.Text().trim();
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.text(draft.id ? "Edit role" : "Add role", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong" }),
        ui.field({ key: "role-name", w: "full", editor: roleName, placeholder: "Name", label: "Name" }),
        ui.field({ key: "role-instructions", w: "full", minH: 120, maxH: 240, editor: instructions, multiline: true, placeholder: "How an agent with this role works", label: "Instructions", onSubmit: view.Handler(() => void saveRole()) }),
        ui.col({ w: "full", gap: 6, role: "group", label: "What it may do" }, [
          ui.text("What it may do", { size: 12, lineHeight: 16, color: "text-muted" }),
          ...Object.keys(ACCESS_WORDS).map((access) => ui.radio({
            key: `role-access:${access}`,
            text: ACCESS_WORDS[access],
            checked: draft.access === access,
            onChange: () => {
              draft.access = access;
              changed.Fire();
            }
          }))
        ]),
        ui.checkbox({
          key: "role-starts",
          text: "May start agents",
          checked: draft.starts,
          onChange: (event) => {
            draft.starts = !!event.checked;
            changed.Fire();
          }
        }),
        draft.model || Models.List().length ? ui.row({ w: "full", gap: 12, align: "center", justify: "between" }, [
          ui.text("Model", { size: 13, lineHeight: 16, color: "text-strong" }),
          ui.button({ key: "role-model", text: draft.model ? modelName(draft.model) : SAME_MODEL, variant: "neutral", onPress: () => void pickModel() })
        ]) : null,
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "role-cancel", text: "Cancel", variant: "ghost", onPress: () => Dialog.Close() }),
          ui.button({ key: "role-save", text: "Save", variant: "primary", disabled: !ready, loading: saving, onPress: () => void saveRole() })
        ])
      ]);
    }
  });
  const editWish = (wish) => {
    wishDraft = wish ? { id: wish.id, project: wish.project } : { project: false };
    wishText.SetText(wish?.text ?? "");
    Dialog.Open(WISH_DIALOG);
  };
  const saveWish = async () => {
    const feed = input.feed();
    const told = wishText.Text().trim();
    if (!feed || saving || !told || told.length > MAX_WISH_CHARS)
      return;
    saving = true;
    changed.Fire();
    const saved = await act(feed, "saveWish", { ...wishDraft, text: told }, "Wish saved", "Could not save the wish");
    saving = false;
    if (saved)
      Dialog.Close();
    changed.Fire();
  };
  const wishMenu = async (feed, wish) => {
    const choice = await Menu.OpenAsync({
      anchorKey: `wish:${wish.id}`,
      align: "end",
      minWidth: 160,
      items: [
        { id: "edit", title: "Edit" },
        { id: "delete", title: "Delete", icon: "trash", danger: true }
      ]
    });
    if (choice === "edit")
      editWish(wish);
    else if (choice === "delete" && await Dialog.ConfirmAsync({ title: "Delete this wish?", body: wish.text, confirmLabel: "Delete wish", destructive: true }))
      await act(feed, "removeWish", { id: wish.id }, "Wish deleted", "Could not delete the wish");
  };
  wishText.KeyPressed.Connect((key) => {
    if (key === "Enter")
      saveWish();
  });
  ctx.AddDialog({
    id: WISH_DIALOG,
    title: "Standing wish",
    render: (view) => {
      changed.Version();
      const length = wishText.Text().trim().length;
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.text(wishDraft.id ? "Edit wish" : "Add wish", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong" }),
        ui.field({ key: "wish-text", w: "full", minH: 72, maxH: 160, editor: wishText, multiline: true, placeholder: "Test it yourself", label: "Wish", keys: ["Enter"], onSubmit: view.Handler(() => void saveWish()) }),
        ui.text(`${length} of ${MAX_WISH_CHARS} characters`, { size: 12, lineHeight: 16, color: length > MAX_WISH_CHARS ? "status-danger" : "text-muted" }),
        ui.checkbox({
          key: "wish-project",
          text: "Only this project",
          checked: wishDraft.project,
          onChange: (event) => {
            wishDraft.project = !!event.checked;
            changed.Fire();
          }
        }),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "wish-cancel", text: "Cancel", variant: "ghost", onPress: () => Dialog.Close() }),
          ui.button({ key: "wish-save", text: "Save", variant: "primary", disabled: !length || length > MAX_WISH_CHARS, loading: saving, onPress: () => void saveWish() })
        ])
      ]);
    }
  });
  const edit = (template) => {
    editing = template;
    name.SetText(template?.name ?? "");
    text.SetText(template?.task ?? "");
    Dialog.Open(TEMPLATE_DIALOG);
  };
  const save = async () => {
    const feed = input.feed();
    if (!feed || saving || !name.Text().trim() || !text.Text().trim())
      return;
    saving = true;
    changed.Fire();
    const saved = await act(feed, "saveTemplate", { ...editing ? { id: editing.id } : {}, name: name.Text().trim(), task: text.Text().trim() }, "Template saved", "Could not save the template");
    saving = false;
    if (saved)
      Dialog.Close();
    changed.Fire();
  };
  const templateMenu = async (feed, template) => {
    const choice = await Menu.OpenAsync({
      anchorKey: `template:${template.id}`,
      align: "end",
      minWidth: 160,
      items: [
        { id: "edit", title: "Edit" },
        { id: "delete", title: "Delete", icon: "trash", danger: true }
      ]
    });
    if (choice === "edit")
      edit(template);
    else if (choice === "delete" && await Dialog.ConfirmAsync({ title: `Delete "${template.name}"?`, confirmLabel: "Delete template", destructive: true }))
      await act(feed, "removeTemplate", { id: template.id }, `Deleted "${template.name}"`, "Could not delete the template");
  };
  ctx.AddDialog({
    id: TEMPLATE_DIALOG,
    title: "Task template",
    render: (view) => {
      changed.Version();
      const ready = !!name.Text().trim() && !!text.Text().trim();
      return ui.col({ w: "full", gap: 12, px: 20, pt: 16, pb: 20 }, [
        ui.text(editing ? "Edit template" : "Add template", { size: 15, lineHeight: 20, weight: "medium", color: "text-strong" }),
        ui.field({ key: "template-name", w: "full", editor: name, placeholder: "Name", label: "Name" }),
        ui.field({ key: "template-task", w: "full", minH: 160, editor: text, multiline: true, placeholder: "What the agent should do", label: "Task", onSubmit: view.Handler(() => void save()) }),
        ui.text("Write {{name}} for a part you fill in when you start it.", { size: 12, lineHeight: 16, color: "text-muted" }),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "template-cancel", text: "Cancel", variant: "ghost", onPress: () => Dialog.Close() }),
          ui.button({ key: "template-save", text: "Save", variant: "primary", disabled: !ready, loading: saving, onPress: () => void save() })
        ])
      ]);
    }
  });
  const more = (key, label, run) => ui.iconButton({ key, icon: "dot-grid", label, variant: "ghost", menuTrigger: true, onPress: run });
  const page = {
    id: SETTINGS,
    title: "Board",
    description: "Git accounts, notifications, standing wishes, agents, roles, task templates and rules",
    icon: "checklist",
    entries: [
      { id: "accounts", title: "Board accounts", description: "Sign in to git hosts", keywords: "github gitlab gitea forgejo codeberg token login git" },
      { id: "notifications", title: "Board notifications", description: "Tell me about new questions", keywords: "alert question" },
      { id: "wishes", title: "Standing wishes", description: "What every agent is told you want", keywords: "preferences instructions always parallel test" },
      { id: "capacity", title: "Commands at once", description: "How many queued commands run together", keywords: "queue capacity parallel" },
      { id: "agents-max", title: "Agents at once", description: "How many started agents work together", keywords: "agent limit parallel" },
      { id: "roles", title: "Agent roles", description: "Instructions and limits an agent is started with", keywords: "coordinator worker reviewer model" },
      { id: "stuck", title: "Stuck agent warning", description: "How long an agent may be quiet", keywords: "agent minutes" },
      { id: "resume", title: "Resume agents after an error", description: "Continues agents a provider error stopped", keywords: "provider error retry outage usage limit auto continue subagent" },
      { id: "review", title: "Comment on new PRs", description: "Asks a reviewer for a review", keywords: "pull request claude review" },
      { id: "update", title: "Update the board by itself", description: "Loads new versions of the board", keywords: "upgrade restart version" },
      { id: "templates", title: "Task templates", description: "Saved tasks that start an agent", keywords: "agent prompt" },
      { id: "made-with", title: "Say it was made with OpenCode and The Board", description: "A line under what agents write on a git host", keywords: "footer attribution signature pull request issue comment review" },
      { id: "pulls", title: "Pull requests", description: "Review them by itself", keywords: "pull request automatic review merge fix" },
      { id: "asks", title: "Labels and comments", description: "Start work when asked on an issue or pull request", keywords: "label comment /board implement investigate review fix automatic" },
      { id: "rules", title: "Start agents on events", description: "New issues, failing CI and schedules", keywords: "rule trigger automation issue ci cron audit" }
    ],
    render: () => {
      changed.Version();
      const feed = input.feed();
      const now = System.Now();
      if (feed && (feed !== from || now - drawnAt > AWAY_MS)) {
        if (feed !== from) {
          accounts = templates = options = roles = wishes = undefined;
          rolesFailed = wishesFailed = "";
          rules.reset();
          pulls.reset();
        }
        from = feed;
        task.defer(() => void load(feed));
      }
      drawnAt = now;
      const used = usedHere(accounts ?? []);
      const waiting = !feed ? "Open a project to see this" : failed || "Loading";
      return ui.col({ w: "full", gap: 32 }, [
        ui.settingsList({ key: "accounts", title: "Accounts" }, [
          ...(accounts ?? []).map((account) => ui.settingsRow({
            key: `row:${account.id}`,
            id: `account:${account.id}`,
            title: account.login || "Token from the environment",
            description: [
              account.host,
              account.http ? "Plain http" : "",
              account.sshHost ? `SSH ${account.sshHost}` : "",
              account.refused ? "Token refused" : "",
              used.has(account.id) ? "Used in this project" : "",
              account.default ? "Default" : ""
            ].filter(Boolean).join(" · ")
          }, more(`account:${account.id}`, `Options for ${account.login || account.host}`, () => void accountMenu(feed, account)))),
          ui.settingsRow({ key: "row:accounts", id: "accounts", title: accounts?.length === 0 ? "No accounts yet" : "Add account", description: accounts ? "Sign in to a git host to work with its pull requests" : waiting }, ui.button({ key: "add-account", text: "Add account", variant: "neutral", disabled: !accounts, onPress: () => void addAccount(feed) }))
        ]),
        ui.settingsList({ key: "notifications", title: "Notifications" }, [
          ui.settingsRow({ key: "row:notifications", id: "notifications", title: "New questions", description: "Notify me when an agent asks something or the board merges a PR" }, ui.switch({ key: "notify", label: "New questions", checked: input.notify.Get(), onChange: (event) => {
            input.notify.Set(!!event.checked);
            changed.Fire();
          } }))
        ]),
        wishes || wishesFailed ? ui.settingsList({ key: "wishes", title: "Standing wishes" }, [
          ...(wishes ?? []).map((wish) => ui.settingsRow({ key: `row:${wish.id}`, id: `wish:${wish.id}`, title: wish.text, description: wish.project ? "This project" : "Every project" }, more(`wish:${wish.id}`, `Options for ${shorten(wish.text, 60)}`, () => void wishMenu(feed, wish)))),
          ui.settingsRow({ key: "row:wishes", id: "wishes", title: "Add wish", description: wishesFailed || `Every agent is told these. Up to ${MAX_WISHES} for every project and ${MAX_PROJECT_WISHES} for this one.` }, ui.button({ key: "add-wish", text: "Add wish", variant: "neutral", disabled: !wishes, onPress: () => editWish() }))
        ]) : null,
        options ? ui.settingsList({ key: "agents", title: "Agents" }, [
          options.maxAgents === undefined ? null : ui.settingsRow({ key: "row:agents-max", id: "agents-max", title: "Agents at once", description: "Agents started by agents, at work in one project" }, numbers("agents-max", "Agents at once", Array.from({ length: 20 }, (_, index) => index + 1), options.maxAgents, String, (maxAgents) => set(feed, { maxAgents }))),
          ui.settingsRow({ key: "row:stuck", id: "stuck", title: "Stuck agent warning", description: "How long an agent with unfinished work may be quiet" }, numbers("stuck", "Stuck agent warning", [5, 10, 15, 30, 60, 120], options.stuckMinutes, (n) => `${n} min`, (stuckMinutes) => set(feed, { stuckMinutes }))),
          options.autoResume === undefined ? null : ui.settingsRow({ key: "row:resume", id: "resume", title: "Resume agents after an error", description: "After a passing provider error or a usage limit, continues the agents and subagents it stopped once the provider answers" }, ui.switch({ key: "resume", label: "Resume agents after an error", checked: options.autoResume, onChange: (event) => void set(feed, { autoResume: !!event.checked }) }))
        ]) : null,
        options ? ui.settingsList({ key: "queue", title: "Command queue" }, [
          ui.settingsRow({ key: "row:capacity", id: "capacity", title: "Commands at once", description: `A heavy command counts as ${options.heavyCost}` }, numbers("capacity", "Commands at once", [1, 2, 3, 4, 5, 6, 8, 10, 12], options.capacity, String, (capacity) => set(feed, { capacity })))
        ]) : null,
        options ? ui.settingsList({ key: "host", title: "On the git host" }, [
          ui.settingsRow({ key: "row:review", id: "review", title: "Comment on new PRs", description: options.reviewRequest || "None" }, ui.button({ key: "review", text: "Edit", label: "Edit the comment on new PRs", variant: "neutral", onPress: () => void editReview(feed, options.reviewRequest) })),
          options.madeWith === undefined ? null : ui.settingsRow({ key: "row:made-with", id: "made-with", title: "Say it was made with OpenCode and The Board", description: "A line under what agents write on a git host" }, ui.switch({ key: "made-with", label: "Say it was made with OpenCode and The Board", checked: options.madeWith, onChange: () => set(feed, { madeWith: !options.madeWith }) }))
        ]) : null,
        options?.autoUpdate !== undefined ? ui.settingsList({ key: "updates", title: "Updates" }, [
          ui.settingsRow({ key: "row:update", id: "update", title: "Update the board by itself", description: "Loads a new version once its checks pass and no agent has been in a turn for 20 seconds, then restarts OpenCode" }, ui.switch({ key: "update", label: "Update the board by itself", checked: options.autoUpdate, onChange: (event) => void set(feed, { autoUpdate: !!event.checked }) }))
        ]) : null,
        roles || rolesFailed ? ui.settingsList({ key: "roles", title: "Roles" }, [
          ...(roles ?? []).map((role) => ui.settingsRow({ key: `row:${role.id}`, id: `role:${role.id}`, title: role.name, description: dots(ACCESS_WORDS[role.access], role.starts && "May start agents", role.model && modelName(role.model)) }, role.builtin ? ui.switch({
            key: `role:${role.id}`,
            label: `Show ${role.name}`,
            checked: !role.hidden,
            onChange: () => void act(feed, "hideRole", { id: role.id, hidden: !role.hidden }, role.hidden ? "Role shown" : "Role hidden", "Could not change the role")
          }) : more(`role:${role.id}`, `Options for ${role.name}`, () => void roleMenu(feed, role)))),
          ui.settingsRow({ key: "row:roles", id: "roles", title: "Add role", description: rolesFailed || "Instructions and limits an agent is started with" }, ui.button({ key: "add-role", text: "Add role", variant: "neutral", disabled: !roles, onPress: () => editRole() }))
        ]) : null,
        ui.settingsList({ key: "templates", title: "Task templates" }, [
          ...(templates ?? []).map((template) => ui.settingsRow({ key: `row:${template.id}`, id: `template:${template.id}`, title: template.name, description: shorten(template.task) }, template.builtin ? ui.switch({
            key: `template:${template.id}`,
            label: `Show ${template.name}`,
            checked: !template.hidden,
            onChange: () => void act(feed, "hideTemplate", { id: template.id, hidden: !template.hidden }, template.hidden ? "Template shown" : "Template hidden", "Could not change the template")
          }) : more(`template:${template.id}`, `Options for ${template.name}`, () => void templateMenu(feed, template)))),
          ui.settingsRow({ key: "row:templates", id: "templates", title: "Add template", description: templates ? "A saved task that starts an agent" : waiting }, ui.button({ key: "add-template", text: "Add template", variant: "neutral", disabled: !templates, onPress: () => edit() }))
        ]),
        pulls.section(feed),
        rules.asks(feed),
        rules.section(feed)
      ]);
    }
  };
  ctx.AddSettingsPage(page);
  return { draw: (view) => page.render(view, {}), version: () => changed.Version() };
}

// src/gui/app.ts
var PANEL = "board";
var WINDOW = "board-window";
var WINDOW_WIDTH = { wide: 900, narrow: 360 };
var EVENT = "rpc.the-board.updated";
var WATCHED = ["questions", "counts"];
var TICK_MS = 5000;
var POLL_BUSY_MS = 5000;
var POLL_QUIET_MS = 14000;
var RETRY_MS2 = 15000;
var FIRST_RETRY_SEC2 = 1.5;
var FIRST_RETRIES2 = 8;
var SHOWN_WAIT_SEC = 0.3;
var WATCHED_WAIT_SEC = 2;
var SIDE_QUESTION_SEC = 300;
var reason9 = (error) => error instanceof Error ? error.message : String(error);
function setup(ctx, ui) {
  const App = ctx.GetService("App");
  const Server = ctx.GetService("Server");
  const Servers = ctx.GetService("Servers");
  const Sessions = ctx.GetService("Sessions");
  const Tabs = ctx.GetService("Tabs");
  const Layout = ctx.GetService("Layout");
  const Dialog = ctx.GetService("Dialog");
  const Menu = ctx.GetService("Menu");
  const Toast = ctx.GetService("Toast");
  const Notifications = ctx.GetService("Notifications");
  const System = ctx.GetService("System");
  const Store = ctx.GetService("Store");
  const changed = ctx.CreateSignal();
  const answer = ctx.CreateEditor();
  const side = ctx.CreateEditor();
  const savedTab = Store.Value("tab", "questions");
  const allProjects = Store.Value("allProjects", false);
  const told = Store.Value("told", []);
  const notify = Store.Value("notify", true);
  const watch = createQuestionWatch(System.Now());
  const merges = createMergeWatch(System.Now());
  let inSettings = false;
  const showTab = (next) => {
    inSettings = false;
    savedTab.Set(next);
  };
  const tab = () => TABS.some((item) => item.id === savedTab.Get()) ? savedTab.Get() : "questions";
  let focused = true;
  let openQuestion;
  let held;
  let picked;
  let asking = false;
  let sending;
  let showArchived = false;
  let toggled = new Set;
  let filter;
  const drafts = new Map;
  const feeds = new Map;
  const lastLoad = new Map;
  const waiting = new Set;
  let shown;
  let asked = "";
  const menus = createMenus({ open: (spec) => Menu.OpenAsync(spec), now: () => System.Now(), narrow: () => Layout.Narrow(), redraw: () => changed.Fire() });
  const extras = createExtras(() => System.Now(), () => changed.Fire());
  const projects = createProjects(() => System.Now(), () => changed.Fire());
  const isShown = (feed) => shown?.feed === feed && System.Now() - shown.at < TICK_MS * 2.5;
  const tabOf = (feed) => tab() === "goals" && extras.of(feed).noGoals ? "questions" : tab() === "issues" && extras.of(feed).noIssues ? "prs" : tab();
  const partsFor = (feed) => isShown(feed) ? tabParts(tab() === "queue" || tab() === "goals" ? "questions" : tab()) : WATCHED;
  const feedFor = (server, directory) => {
    const key = `${server}\x00${directory}`;
    const known = feeds.get(key);
    if (known)
      return known;
    const feed = createFeed({
      server,
      directory,
      now: () => System.Now(),
      call: (method, input, timeout) => Server.RpcAsync("the-board", method, input, { server, directory, ...timeout ? { timeout } : {} }),
      onChange: () => {
        if (feed.status() === "ready" && feed.has("questions"))
          for (const question of watch.take(server, directory, feed.snapshot().questions))
            tell(feed, question);
        for (const item of merges.take(server, feed.snapshot().counts?.merged ?? []))
          tellMerged(feed, item);
        if (shown?.feed === feed)
          hold();
        changed.Fire();
      }
    });
    feeds.set(key, feed);
    return feed;
  };
  const early = new Map;
  const load = async (feed) => {
    lastLoad.set(feed, System.Now());
    if (isShown(feed))
      extras.load(feed, tab());
    if (isShown(feed) && tab() === "agents")
      projects.load(feed);
    await feed.refresh(partsFor(feed));
    const tries = early.get(feed) ?? 0;
    if (feed.loadedAt() > 0 || tries >= FIRST_RETRIES2)
      return;
    early.set(feed, tries + 1);
    task.delay(FIRST_RETRY_SEC2, () => {
      if (feed.loadedAt() === 0)
        load(feed);
    });
  };
  const loadSoon = (feed) => {
    extras.changed(feed);
    if (waiting.has(feed))
      return;
    waiting.add(feed);
    task.delay(isShown(feed) ? SHOWN_WAIT_SEC : WATCHED_WAIT_SEC, () => {
      waiting.delete(feed);
      load(feed);
    });
  };
  const routedFeed = () => {
    const session = Sessions.Routed();
    return session ? feedFor(session.serverId, session.directory) : undefined;
  };
  const nearFeed = () => {
    const routed = routedFeed();
    if (routed)
      return routed;
    const route = App.Route();
    const server = route.server ?? Servers.Current();
    if (server && route.directory)
      return feedFor(server, route.directory);
    if (shown)
      return shown.feed;
    const session = [...Sessions.Open(), ...Sessions.List()].find((item) => item?.directory);
    return session ? feedFor(session.serverId, session.directory) : [...feeds.values()][0];
  };
  let windowed = false;
  const openWindow = () => {
    windowed = true;
    Dialog.Open(WINDOW);
  };
  const leaveWindow = () => {
    if (!windowed)
      return;
    windowed = false;
    Dialog.Close();
  };
  const back = () => {
    if (!windowed)
      return;
    task.delay(0.1, () => {
      if (windowed && !Dialog.AnyOpen())
        Dialog.Open(WINDOW);
    });
  };
  const answered = async (dialog) => {
    const result = await dialog;
    back();
    return result;
  };
  const toggle = () => {
    if (Sessions.Routed())
      Layout.TogglePanel(PANEL);
    else if (windowed)
      leaveWindow();
    else
      openWindow();
  };
  const follow = () => {
    const sessions = [Sessions.Routed(), ...Sessions.Open()];
    for (const session of sessions) {
      if (!session?.directory)
        continue;
      const feed = feedFor(session.serverId, session.directory);
      if (feed.loadedAt() === 0 && !lastLoad.has(feed))
        load(feed);
    }
    const near = nearFeed();
    if (near && near.loadedAt() === 0 && !lastLoad.has(near))
      load(near);
    titlebar.Refresh();
  };
  const looking = (id) => focused && !!shown && isShown(shown.feed) && tabOf(shown.feed) === "questions" && openQuestions(shown.feed.snapshot()).some((question) => question.id === id);
  const reveal = (feed, question) => {
    choose(question.id);
    showTab("questions");
    leaveWindow();
    Tabs.Open({ server: feed.server, sessionId: question.sessionID });
    Layout.OpenPanel(PANEL, { sessionId: question.sessionID });
    changed.Fire();
  };
  const tell = (feed, question) => {
    if (!notify.Get())
      return;
    task.delay(focused ? 1 : 2.5, () => {
      if (!openQuestions(feed.snapshot()).some((open) => open.id === question.id))
        return;
      const key = `${feed.server}:${question.id}`;
      const claims = claim(told.Get(), key);
      if (!claims)
        return;
      told.Set(claims);
      const how = howToTell({ focused, showingQuestions: looking(question.id) });
      if (how === "nothing")
        return;
      if (how === "toast")
        Toast.Show({
          title: questionTitle(question),
          description: question.question,
          icon: "speech-bubble",
          duration: 10,
          actions: [{ label: "Open question", run: () => reveal(feed, question) }]
        });
      Notifications.Notify({
        id: `question:${key}`,
        title: questionTitle(question),
        body: question.question,
        server: feed.server,
        sessionId: question.sessionID,
        sound: true,
        onClick: () => reveal(feed, question)
      });
    });
  };
  const tellMerged = (feed, item) => {
    if (!notify.Get())
      return;
    task.delay(focused ? 1 : 2.5, () => {
      const claims = claim(told.Get(), `${feed.server}:merged:${item.id}`);
      if (!claims)
        return;
      told.Set(claims);
      const title = `The board merged PR #${item.number}`;
      if (focused)
        Toast.Show({ title, description: item.title, icon: "branch", duration: 10, actions: [{ label: "Open PR", run: () => openUrl(item.url) }] });
      Notifications.Notify({ id: `merged:${feed.server}:${item.id}`, title, body: item.title, server: feed.server, sound: true, onClick: () => openUrl(item.url) });
    });
  };
  const heldBy = (feed) => {
    const current = currentQuestion(feed.snapshot(), openQuestion);
    return current && `${feed.server}:${current.id}`;
  };
  const hold = () => {
    const next = shown && heldBy(shown.feed);
    if (next === held)
      return;
    if (held)
      drafts.set(held, { answer: answer.Text(), side: side.Text(), picked });
    held = next;
    const draft = next === undefined ? undefined : drafts.get(next);
    picked = draft?.picked;
    asking = !!draft?.side;
    answer.SetText(draft?.answer ?? "");
    side.SetText(draft?.side ?? "");
  };
  const choose = (id) => {
    openQuestion = id;
    hold();
  };
  const settle = (feed, id) => {
    const key = `${feed.server}:${id}`;
    drafts.delete(key);
    if (openQuestion === id)
      openQuestion = undefined;
    if (held !== key)
      return;
    picked = undefined;
    asking = false;
    answer.SetText("");
    side.SetText("");
  };
  const send = async (feed, question, method, input, done) => {
    if (sending)
      return;
    sending = question.id;
    changed.Fire();
    try {
      await feed.run(method, input);
      settle(feed, question.id);
      Toast.Success(done);
    } catch (error) {
      Toast.Error(method === "answer" ? "Could not send the answer" : "Could not dismiss the question", reason9(error));
    } finally {
      await load(feed);
      sending = undefined;
      changed.Fire();
    }
  };
  const act = async (feed, method, input, done, failed) => {
    try {
      await feed.run(method, input);
      Toast.Success(done);
    } catch (error) {
      Toast.Error(failed, reason9(error));
    }
    await load(feed);
  };
  const openSession = (feed, sessionID, what) => {
    if (!sessionID)
      return void Toast.Info(`${what} has no session`);
    leaveWindow();
    if (!Tabs.Open({ server: feed.server, sessionId: sessionID }))
      Toast.Error("Could not open the session");
  };
  const openAgent = (server, project, agent) => {
    const feed = feedFor(server, Sessions.Get(agent.sessionID)?.directory ?? agent.directory ?? project.directory);
    if (agent.question)
      return reveal(feed, { id: agent.question, sessionID: agent.sessionID });
    openSession(feed, agent.sessionID, agent.name);
    if (!agent.goal)
      return;
    goals.actions(feed).show(agent.goal);
    showTab("goals");
    Layout.OpenPanel(PANEL, { sessionId: agent.sessionID });
    changed.Fire();
  };
  const openUrl = (url) => {
    if (/^https?:\/\//.test(url))
      System.OpenExternal(url);
  };
  const deleteTask = async (feed, item) => {
    const { subtasks, prs } = deletionScope(feed.snapshot().tasks, feed.snapshot().entries, item.id);
    const also = [subtasks.length ? count(subtasks.length, "subtask") : "", prs.length ? `${count(prs.length, "PR")} on the board` : ""].filter(Boolean).join(" and ");
    const sure = await answered(Dialog.ConfirmAsync({
      title: `Delete "${item.title}"?`,
      body: also ? `This also removes ${also}.${prs.length ? " The PRs stay open on their host." : ""}` : "This removes the task from the roadmap.",
      confirmLabel: "Delete task",
      destructive: true
    }));
    if (sure)
      await act(feed, "deleteTask", { id: item.id }, `Deleted "${item.title}"`, "Could not delete the task");
  };
  const aboutItem = (action) => action.on === "project" ? { id: "about", title: "Open audit", icon: "magnifying-glass" } : { id: "about", title: `Open ${action.on === "issue" ? "issue" : "PR"} #${action.number}`, icon: action.on === "issue" ? "info" : "branch" };
  const openAbout = (feed, action) => {
    if (action.on === "project")
      return audit.open(feed);
    if (!action.url || action.number === undefined)
      return;
    const target = { on: action.on, number: action.number, url: action.url, title: action.title };
    if (target.on === "issue")
      items.openIssue(feed, target);
    else
      openPull(feed, target);
  };
  const toggleFold = (key) => {
    const next = new Set(toggled);
    if (!next.delete(key))
      next.add(key);
    toggled = next;
    changed.Fire();
  };
  const taskMenu = async (feed, item, place) => {
    const { tasks, entries } = feed.snapshot();
    const prs = entries.filter((entry) => entry.task === item.id);
    const worked = extras.of(feed).acts?.actions.filter((action) => action.taskID === item.id) ?? [];
    const about = worked[0];
    const detailed = !!item.note || !!extras.of(feed).spend?.tasks[item.id] || feed.snapshot().work?.some((entry) => entry.task === item.id);
    const save = (input, done) => act(feed, "saveTask", { id: item.id, ...input }, done, "Could not change the task");
    const choice = await menus.open(place, {
      minWidth: 200,
      items: [
        ...detailed && tab() === "roadmap" ? [{ id: "work", title: toggled.has(`work:${item.id}`) ? "Hide details" : "Show details", icon: "checklist" }] : [],
        { id: "session", title: "Go to session", icon: "speech-bubble", enabled: !!item.sessionID },
        ...about ? [aboutItem(about)] : [],
        ...prs.map((entry, index) => ({ id: `pr:${index}`, title: entry.pr ? `Review PR #${entry.pr}` : "Review PR", icon: "branch" })),
        ...!item.archived && !isClosed(item) && !item.sessionID ? [{ id: "agent", title: "Start agent on it", icon: "brain" }] : [],
        { kind: "separator" },
        ...item.archived ? [] : [{ id: "status", title: "Set status", icon: "circle-check" }],
        { id: "rename", title: "Rename", icon: "pencil-line" },
        { id: "note", title: item.note ? "Edit note" : "Add note", icon: "comment" },
        ...item.archived ? [] : [{ id: "sub", title: "Add subtask", icon: "plus-small" }, { id: "move", title: "Move under", icon: "chevron-right" }],
        { id: "copy", title: "Copy title", icon: "copy" },
        ...tab() === "roadmap" ? [{ id: "select", title: "Select", icon: "check" }] : [],
        { kind: "separator" },
        ...item.archived ? [{ id: "restore", title: "Restore task", icon: "refresh" }] : [],
        ...canArchive(tasks, item) ? [{ id: "archive", title: "Archive task", icon: "archive" }] : [],
        { id: "delete", title: "Delete task", icon: "trash", danger: true }
      ]
    });
    if (choice === "work")
      toggleFold(`work:${item.id}`);
    else if (choice === "session")
      openSession(feed, item.sessionID, "This task");
    else if (choice === "about")
      openAbout(feed, about);
    else if (choice === "copy")
      System.CopyText(item.title);
    else if (choice === "archive")
      await act(feed, "archive", { id: item.id }, `Archived "${item.title}"`, "Could not archive the task");
    else if (choice === "delete")
      await deleteTask(feed, item);
    else if (choice === "restore")
      await act(feed, "unarchive", { id: item.id }, `Restored "${item.title}"`, "Could not restore the task");
    else if (choice === "select")
      bulk.actions(feed).start(`task:${item.id}`);
    else if (choice === "sub")
      await newTask(feed, item);
    else if (choice === "agent")
      await startAgent(feed, `Work on the roadmap task "${item.title}" (id ${item.id}): keep its status right on the board.${item.note ? `

${item.note}` : ""}`);
    else if (choice === "rename") {
      const title = await answered(Dialog.PromptAsync({ title: "Rename task", initial: item.title, confirmLabel: "Rename" }));
      if (title?.trim() && title.trim() !== item.title)
        await save({ title: title.trim() }, "Task renamed");
    } else if (choice === "note") {
      const note = await compose({ title: `Note on "${item.title}"`, placeholder: "Note", label: "Note", initial: item.note, confirm: "Save", empty: true });
      if (note !== undefined && note !== item.note)
        await save({ note }, "Note saved");
    } else if (choice === "move") {
      const options = [{ value: "", label: "Top level" }, ...parentsFor(tasks, [item]).map((task2) => ({ value: task2.id, label: task2.title }))];
      const parent = await answered(Dialog.SelectAsync({ title: `Move "${item.title}" under`, options }));
      if (typeof parent === "string" && parent !== (item.parent ?? ""))
        await save({ parent }, "Task moved");
    } else if (choice === "status") {
      const picked = await menus.open(place, { minWidth: 160, items: statusItems(item.status) });
      const status = statusItems().find((entry) => entry.id === picked);
      if (status && picked !== `status:${item.status}`)
        await save({ status: picked.slice(7) }, `"${item.title}" is now ${status.title}`);
    } else if (choice?.startsWith("pr:"))
      review(feed, prs[Number(choice.slice(3))]);
  };
  const newTask = async (feed, parent) => {
    const title = await answered(Dialog.PromptAsync({ title: parent ? `New task under "${parent.title}"` : "New task", placeholder: "What has to be done", confirmLabel: "Add task" }));
    if (title?.trim())
      await act(feed, "saveTask", { title: title.trim(), ...parent ? { parent: parent.id } : {} }, "Task added", "Could not add the task");
  };
  const goals = createGoals(ctx, ui, {
    changed: () => changed.Fire(),
    reload: async (feed) => void await Promise.all([extras.goals(feed), load(feed)]),
    answered,
    closed: back,
    view: (feed, url) => {
      const entry = feed.snapshot().entries.find((candidate) => sameURL(candidate.url, url));
      return entry ? review(feed, entry) : openUrl(url);
    },
    menus,
    select: (feed, key) => bulk.actions(feed).start(key)
  });
  const compose = createCompose(ctx, ui, back);
  const changes = createChanges(ctx, ui, { sent: (feed) => void load(feed), closed: back });
  const output = createOutput(ctx, ui, {
    cancel: (feed, job) => act(feed, "cancelJob", { id: job.id }, `Cancelled "${job.description}"`, "Could not cancel the command"),
    session: (feed, job) => openSession(feed, job.sessionID, "This command"),
    closed: back
  });
  const jobMenu = async (feed, job, ended, place) => {
    const choice = await menus.open(place, {
      minWidth: 200,
      items: [
        { id: "output", title: "View output", icon: "console" },
        { id: "session", title: "Go to session", icon: "speech-bubble", enabled: !!job.sessionID },
        { id: "copy", title: "Copy command", icon: "copy" },
        { id: "select", title: "Select", icon: "check" },
        { kind: "separator" },
        ended ? { id: "again", title: "Run again", icon: "refresh" } : { id: "cancel", title: "Cancel command", icon: "circle-x", danger: true }
      ]
    });
    if (choice === "output")
      output(feed, job);
    else if (choice === "session")
      openSession(feed, job.sessionID, "This command");
    else if (choice === "select")
      bulk.actions(feed).start(`job:${job.id}`);
    else if (choice === "again")
      await act(feed, "rerunJob", { id: job.id }, `Queued "${job.description}" again`, "Could not run the command again");
    else if (choice === "cancel")
      await act(feed, "cancelJob", { id: job.id }, `Cancelled "${job.description}"`, "Could not cancel the command");
    else if (choice === "copy") {
      const command = await feed.run("jobLog", { id: job.id }).then((log) => log.command, () => {
        return;
      });
      if (command)
        System.CopyText(command);
      else
        Toast.Info("The command is no longer kept");
    }
  };
  const label = async (feed, agent) => {
    const roles = await feed.run("roles", {}).then((result) => result.roles.filter((role) => !role.hidden)).catch(() => []);
    const options = [{ value: "", label: "No role" }, ...roles.map((role) => ({ value: role.id, label: markedName(role.name, role.name) }))];
    const picked = await answered(Dialog.SelectAsync({ title: `Show ${agent.name} as`, options }));
    if (typeof picked !== "string")
      return;
    const role = roles.find((item) => item.id === picked);
    await act(feed, "labelAgent", { sessionID: agent.sessionID, ...role ? { role: role.id } : {} }, `${markedName(agent.name, role?.name)} is shown ${role ? `as ${role.name}` : "without a role"}`, "Could not change how the agent is shown");
  };
  const agentMenu = async (feed, agent, place) => {
    const about = extras.of(feed).acts?.actions.find((action) => action.sessionID === agent.sessionID);
    const choice = await menus.open(place, {
      minWidth: 200,
      items: [
        { id: "session", title: "Go to session", icon: "speech-bubble" },
        ...about ? [aboutItem(about)] : [],
        { id: "message", title: "Send message", icon: "pencil-line" },
        { id: "changes", title: "View changes", icon: "review" },
        ...!agent.role || agent.shownAs ? [{ id: "label", title: "Show as", icon: "brain" }] : [],
        ...stoppedIn(agent).length ? [{ id: "resume", title: "Try now", icon: "refresh" }] : [],
        ...tab() === "agents" ? [{ id: "select", title: "Select", icon: "check" }] : [],
        { kind: "separator" },
        { id: "archive", title: "Archive agent", icon: "archive", enabled: canPutAway(feed, agent) },
        { id: "stop", title: "Stop agent", icon: "stop", danger: true, enabled: agent.busy }
      ]
    });
    if (choice === "session")
      openSession(feed, agent.sessionID, agent.name);
    else if (choice === "about")
      openAbout(feed, about);
    else if (choice === "changes")
      changes(feed, agent);
    else if (choice === "label")
      await label(feed, agent);
    else if (choice === "select")
      bulk.actions(feed).start(`agent-row:${agent.sessionID}`);
    else if (choice === "resume")
      for (const sessionID of stoppedIn(agent))
        await act(feed, "resumeAgent", { sessionID, action: "now" }, "Continuing", "Could not do that");
    else if (choice === "archive")
      await act(feed, "archiveAgent", { sessionID: agent.sessionID }, `Archived ${agent.name}`, "Could not archive the agent");
    else if (choice === "stop")
      await act(feed, "stopAgent", { sessionID: agent.sessionID }, `Stopped ${agent.name}`, "Could not stop the agent");
    else if (choice === "message") {
      const text = await compose({
        title: `Message ${agent.name}`,
        hint: agent.busy ? "It reads the message during its current turn." : "It starts working on the message at once.",
        placeholder: "What should it do?",
        label: "Message",
        confirm: "Send"
      });
      if (text)
        await act(feed, "messageAgent", { sessionID: agent.sessionID, text }, `Sent to ${agent.name}`, "Could not send the message");
    }
  };
  const roleChoice = async (feed) => {
    const { roles, folder } = await feed.run("roles", {}).then((result) => ({ roles: result.roles.filter((role) => !role.hidden), folder: result.folder ?? feed.directory })).catch(() => ({ roles: [], folder: feed.directory }));
    if (!roles.length)
      return { folder };
    const copied = `It starts from ${folder}, in a session of its own.`;
    const choice = {
      label: "Role",
      value: "",
      options: [{ value: "", label: "No role" }, ...roles.map((role) => ({ value: role.id, label: role.name, note: ACCESS_WORDS[role.access], hint: role.access === "plan" || role.access === "lead" ? undefined : copied }))]
    };
    return { folder, choice };
  };
  const startAgent = async (feed, about) => {
    const templates = about ? [] : await feed.run("templates", {}).then((result) => result.templates.filter((template) => !template.hidden), () => []);
    const { folder, choice } = await roleChoice(feed);
    const picked = templates.length ? await answered(Dialog.SelectAsync({ title: "Start agent", options: [{ value: "", label: "Write a task" }, ...templates.map((template) => ({ value: template.id, label: template.name, group: "Templates" }))] })) : "";
    if (typeof picked !== "string")
      return;
    const template = templates.find((item) => item.id === picked);
    const values = {};
    for (const blank of blanksOf(template?.task ?? "")) {
      const value = await answered(Dialog.PromptAsync({ title: template.name, body: blank, placeholder: blank, confirmLabel: "Continue" }));
      if (typeof value !== "string")
        return;
      if (value.trim())
        values[blank] = value.trim();
    }
    const text = await compose({
      title: template?.name ?? "Start agent",
      hint: `It works in ${folder}, in a session of its own.`,
      placeholder: "What should the agent do?",
      label: "Task",
      initial: template ? fillBlanks(template.task, values) : about ?? "",
      confirm: "Start agent",
      choice
    });
    if (!text)
      return;
    try {
      const { name } = await feed.run("startAgent", { task: text, ...choice?.value ? { role: choice.value } : {} });
      Toast.Success(`Started ${name}`);
    } catch (error) {
      Toast.Error("Could not start the agent", reason9(error));
    }
    await load(feed);
  };
  const restart = async (feed, action) => {
    if (action === "now") {
      const agents = feed.snapshot().queue.restart?.agents ?? [];
      const sure = await answered(Dialog.ConfirmAsync({ title: "Restart now?", body: agents.length ? `This cuts off ${agents.join(", ")}.` : "OpenCode restarts at once.", confirmLabel: "Restart now", destructive: true }));
      if (!sure)
        return;
    }
    try {
      await feed.run("restart", { action });
    } catch (error) {
      Toast.Error(action === "cancel" ? "Could not cancel the restart" : "Could not restart", reason9(error));
    }
    await load(feed);
  };
  const update = async (feed) => {
    try {
      const { current } = await feed.run("update", {});
      if (current)
        Toast.Success("The board is up to date");
    } catch (error) {
      Toast.Error("Could not update the board", reason9(error));
    }
    await load(feed);
  };
  const seen = (feed) => {
    shown = { feed, at: System.Now() };
  };
  const signIn = () => {
    leaveWindow();
    Layout.OpenSettings(SETTINGS);
  };
  const items = createItems(ctx, ui, {
    data: (feed) => extras.of(feed),
    version: () => changed.Version(),
    seen,
    reload: async (feed, fresh) => void await Promise.all([extras.lists(feed, fresh), load(feed)]),
    compose: (draft) => compose(draft),
    menus,
    session: (feed, sessionID, agent) => openSession(feed, sessionID, agent),
    browser: openUrl,
    task: (feed) => {
      leaveWindow();
      showTab("roadmap");
      Layout.OpenPanel(PANEL);
      changed.Fire();
      load(feed);
    },
    pull: (feed, target) => openPull(feed, target),
    goal: (feed, text) => goals.actions(feed).start(text),
    audit: (feed) => audit.open(feed),
    signIn,
    closed: back,
    rowMenu: (feed, target, key) => {
      const { entry } = target;
      const task2 = entry?.task ? feed.snapshot().tasks.find((candidate) => candidate.id === entry.task) : undefined;
      return [
        { id: "browser", title: "Open in browser", icon: "arrow-up-right", run: () => openUrl(target.url) },
        { id: "link", title: "Copy link", icon: "copy", run: () => System.CopyText(target.url) },
        ...entry?.sessionID ? [{ id: "session", title: `Go to ${entry.agent ?? "session"}`, icon: "speech-bubble", run: () => openSession(feed, entry.sessionID, "This PR") }] : [],
        ...task2 ? [{ id: "task", title: "Actions for its task", icon: "checklist", run: () => void taskMenu(feed, task2, key) }] : [],
        ...entry ? [{ id: "remove", title: "Remove from board", icon: "trash", run: () => void removePull(feed, entry) }] : [],
        { id: "select", title: "Select", icon: "check", run: () => bulk.actions(feed).start(key) }
      ];
    }
  });
  const removePull = async (feed, entry) => {
    const sure = await answered(Dialog.ConfirmAsync({ title: `Remove "${entry.title}" from the board?`, body: "The PR stays open on its host.", confirmLabel: "Remove" }));
    if (sure)
      await act(feed, "remove", { url: entry.url }, `Removed "${entry.title}"`, "Could not remove the PR");
  };
  const bulk = createBulk(ctx, {
    data: (feed) => extras.of(feed),
    menus,
    tab: tabOf,
    roadmap: () => ({ toggled, filter, archived: showArchived }),
    goalsOver: (feed) => goals.state(feed).showOver,
    everywhere: () => showsAll({ ...projects.of(shown?.feed.server ?? ""), all: allProjects.Get() }),
    compose,
    answered,
    reload: async (feed) => void await Promise.all([extras.lists(feed, true), extras.goals(feed), load(feed)]),
    changed: () => changed.Fire()
  });
  const audit = createAudit(ctx, ui, {
    data: (feed) => extras.of(feed),
    version: () => changed.Version() + items.version(),
    seen,
    reload: async (feed) => void await Promise.all([extras.lists(feed), load(feed)]),
    start: (feed, finding, back) => items.startProject(feed, finding, back),
    issue: (feed, target) => items.openIssue(feed, { on: "issue", ...target }),
    pull: (feed, target) => openPull(feed, { on: "pr", ...target }),
    session: (feed, sessionID, agent) => openSession(feed, sessionID, agent),
    task: (feed) => {
      leaveWindow();
      showTab("roadmap");
      Layout.OpenPanel(PANEL);
      changed.Fire();
      load(feed);
    },
    closed: back
  });
  const openPull = (feed, target) => {
    const entry = feed.snapshot().entries.find((candidate) => sameURL(candidate.url, target.url));
    if (entry)
      return review(feed, entry);
    review(feed, { url: target.url, pr: target.number, task: "", title: target.title, state: "working", note: "", sessionID: null, updatedAt: 0 }, true);
  };
  const offered = (feed, entry) => {
    const item = pullOf(extras.of(feed).items, entry);
    return item && pullTarget(item, entry);
  };
  const review = createReview(ctx, ui, {
    session: (feed, entry) => openSession(feed, entry.sessionID, "This PR"),
    browser: openUrl,
    merged: (feed) => void load(feed),
    closed: back,
    seen
  }, {
    work: (view, { feed, entry, back, leave }) => items.work(view, { feed, target: offered(feed, entry) ?? entryTarget(entry), back, leave }),
    conversation: (feed, entry) => {
      const target = offered(feed, entry);
      return target ? items.conversation(feed, target) : [];
    },
    buttons: (view, { feed, entry, back, leave }, state, also) => {
      const target = offered(feed, entry);
      return target ? items.buttons(view, { feed, target, back, leave }, state, also) : [];
    },
    load: (feed, entry) => void extras.lists(feed).then(() => {
      const target = offered(feed, entry);
      if (target)
        items.read(feed, target);
    }),
    standing: (feed, entry) => {
      const work = workFor(extras.of(feed).acts, entry.url);
      return { reviewed: work.actions.some((action) => action.kind === "review" && !!action.result), flagged: work.open.length > 0 };
    },
    version: items.version
  });
  const openItem = (feed, item, place) => {
    const { tasks, entries, agents, queue } = feed.snapshot();
    if (item.kind === "command" && item.job) {
      const known = [...queue.jobs, ...queue.recent].find((job) => job.id === item.job);
      return output(feed, { id: item.job, description: known?.description ?? item.text, sessionID: item.session });
    }
    if (item.kind === "question" && openQuestions(feed.snapshot()).some((question) => question.id === item.question)) {
      choose(item.question);
      return actionsFor(feed).tab("questions");
    }
    if (item.kind === "pr" && item.url) {
      const entry = entries.find((candidate) => sameURL(candidate.url, item.url));
      return entry ? review(feed, entry) : openUrl(item.url);
    }
    const about = item.kind === "task" ? tasks.find((candidate) => candidate.id === item.task) : undefined;
    if (about)
      return void taskMenu(feed, about, place);
    const agent = item.kind === "agent" ? agents.find((candidate) => candidate.sessionID === item.session) : undefined;
    if (agent)
      return void agentMenu(feed, agent, place);
    openSession(feed, item.session, item.agent ?? "This item");
  };
  const actionsFor = (feed) => ({
    tab(next) {
      showTab(next);
      changed.Fire();
      load(feed);
    },
    open(question) {
      choose(question.id);
      changed.Fire();
    },
    pick(question, index) {
      picked = togglePick(question, picked, answer.Text(), index);
      changed.Fire();
    },
    toggleAsking() {
      asking = true;
      changed.Fire();
      side.Focus();
    },
    answer(question) {
      const text = answerOf(question, picked, answer.Text());
      if (text !== undefined)
        send(feed, question, "answer", { id: question.id, answer: text }, "Answer sent");
    },
    async ask(question) {
      const text = side.Text().trim();
      if (!text || question.thinking)
        return;
      side.SetText("");
      try {
        await feed.run("btw", { id: question.id, text }, SIDE_QUESTION_SEC);
      } catch (error) {
        await load(feed);
        if (!feed.snapshot().questions.find((item) => item.id === question.id)?.thinking)
          Toast.Error("Could not ask the agent", reason9(error));
      }
      await load(feed);
    },
    async dismiss(question) {
      const sure = await answered(Dialog.ConfirmAsync({
        title: "Dismiss this question?",
        body: `${question.agent ?? "The agent"} is told to decide without you.`,
        confirmLabel: "Dismiss"
      }));
      if (sure)
        await send(feed, question, "dismiss", { id: question.id }, "Question dismissed");
    },
    session: (sessionID, what) => openSession(feed, sessionID, what),
    browser: openUrl,
    taskMenu: (item, place) => void taskMenu(feed, item, place),
    review: (entry) => review(feed, entry),
    items: items.rows(feed),
    toggleArchived() {
      showArchived = !showArchived;
      changed.Fire();
    },
    fold: toggleFold,
    filter(tone) {
      filter = tone;
      changed.Fire();
    },
    retry: () => void load(feed),
    settings() {
      inSettings = !inSettings;
      changed.Fire();
    },
    output: (job) => output(feed, job),
    jobMenu: (job, ended, place) => void jobMenu(feed, job, ended, place),
    select: bulk.actions(feed),
    newTask: () => void newTask(feed),
    agentMenu: (agent, place) => void agentMenu(feed, agent, place),
    startAgent: () => void startAgent(feed),
    resume: (sessionID, action) => void act(feed, "resumeAgent", { sessionID, action }, action === "now" ? "Continuing" : "Left stopped", "Could not do that"),
    restart: (action) => void restart(feed, action),
    update: () => void update(feed),
    item: (item, place) => openItem(feed, item, place),
    goals: goals.actions(feed),
    projects: {
      scope(all) {
        allProjects.Set(all);
        changed.Fire();
      },
      agent: (project, agent) => openAgent(feed.server, project, agent)
    }
  });
  const openWaiting = (feed, item) => {
    if (item.kind === "question")
      return reveal(feed, { id: item.question, sessionID: item.sessionID });
    if (item.kind === "command")
      return output(feed, { id: item.job, description: item.name, sessionID: item.sessionID });
    if (item.kind === "pr") {
      if (!item.pr)
        return openUrl(item.url);
      return void feed.refresh(["entries", "tasks"]).then(() => openPull(feed, { on: "pr", number: item.pr, url: item.url, title: item.name }));
    }
    if (item.sessionID)
      return openSession(feed, item.sessionID, item.name);
    showTab("goals");
    Layout.OpenPanel(PANEL);
    changed.Fire();
  };
  const pill = createPill(ctx, {
    feed: feedFor,
    open: openWaiting,
    resume: (feed, sessionID, action) => actionsFor(feed).resume(sessionID, action),
    board: (sessionId) => Layout.OpenPanel(PANEL, { sessionId })
  });
  answer.KeyPressed.Connect((key) => {
    if (key === "Shift+Enter")
      return answer.Insert(`
`);
    const question = shown && currentQuestion(shown.feed.snapshot(), openQuestion);
    if (key === "Enter" && question && (picked || answer.Text().trim()))
      actionsFor(shown.feed).answer(question);
  });
  const drawBoard = (view, props, feed) => {
    shown = { feed, at: System.Now() };
    const want = `${feed.server}\x00${feed.directory}\x00${tab()}`;
    if (asked !== want) {
      asked = want;
      task.defer(() => void load(feed));
    }
    const mine = heldBy(feed) === held;
    if (!mine)
      task.defer(() => {
        hold();
        changed.Fire();
      });
    const version = [mine, inSettings && settings.version(), changed.Version(), savedTab.Version(), answer.Version(), side.Version(), goals.version(feed), props.width, feed.server, feed.directory].join("|");
    return view.Memo("board", version, () => {
      const state = { tab: tabOf(feed), now: System.Now(), openQuestion, picked: mine ? picked : undefined, asking: mine && asking, sending, showArchived, toggled, filter, extras: extras.of(feed), goals: goals.state(feed), projects: { ...projects.of(feed.server), all: allProjects.Get() }, menus, answer, side, selection: bulk.state(feed), settings: inSettings ? settings.draw(view) : undefined };
      return drawPanel(ui, view, props, feed, state, actionsFor(feed));
    });
  };
  ctx.AddDialog({
    id: WINDOW,
    title: "Board",
    size: "x-large",
    onDismiss: () => {
      windowed = false;
    },
    render: (view) => {
      const feed = nearFeed();
      return feed ? ui.col({ w: "full", h: "full", minH: 0 }, [drawBoard(view, { width: Layout.Narrow() ? WINDOW_WIDTH.narrow : WINDOW_WIDTH.wide }, feed)]) : null;
    }
  });
  ctx.AddPanel({
    id: PANEL,
    title: "Board",
    description: "Questions, goals, roadmap, PRs, agents, queue and activity",
    icon: "checklist",
    tabTitle: (sessionId) => {
      const session = Sessions.Get(sessionId);
      const open = session ? openQuestions(feedFor(session.serverId, session.directory).snapshot()).length : 0;
      return open ? `Board ${open}` : "Board";
    },
    mobile: { title: "Board", order: 50, kind: "menu", icon: "checklist" },
    render: (view, props) => {
      const session = Sessions.Get(props.sessionId);
      const feed = feedFor(session?.serverId ?? Servers.Current() ?? "local", session?.directory ?? props.directory);
      return drawBoard(view, props, feed);
    }
  });
  ctx.AddCommand({
    id: "open",
    title: "Toggle board",
    description: "Questions, goals, roadmap, PRs, agents, queue and activity",
    keywords: "questions goals roadmap tasks pull requests agents queue activity usage",
    group: "Board",
    slash: { name: "board" },
    run: toggle
  });
  ctx.AddCommand({
    id: "questions",
    title: "Answer oldest question",
    group: "Board",
    run: () => {
      const feed = nearFeed();
      const oldest = feed && openQuestions(feed.snapshot())[0];
      if (!oldest)
        return void Toast.Info("No open questions");
      choose(oldest.id);
      showTab("questions");
      if (Sessions.Routed())
        Layout.OpenPanel(PANEL);
      else
        openWindow();
      changed.Fire();
    }
  });
  const titlebar = ctx.AddTitlebarItem({
    id: "board",
    alwaysInTitlebar: true,
    show: () => {
      const feed = nearFeed();
      if (!feed || feed.status() === "missing")
        return null;
      const open = openQuestions(feed.snapshot()).length;
      return {
        icon: "checklist",
        label: open ? `Board ${open}` : "Board",
        title: open ? `Board, ${count(open, "open question")}` : "Board",
        pressed: Sessions.Routed() ? Layout.PanelState(PANEL) === "visible" : windowed
      };
    },
    run: () => {
      const feed = nearFeed();
      if (feed && openQuestions(feed.snapshot()).length && Layout.PanelState(PANEL) !== "visible")
        showTab("questions");
      toggle();
    }
  });
  ctx.AddCommand({
    id: "settings",
    title: "Board settings",
    description: "Git accounts, notifications, agent roles and task templates",
    keywords: "account token github gitlab gitea forgejo notifications templates roles",
    group: "Board",
    run: () => Layout.OpenSettings(SETTINGS)
  });
  const settings = addSettings(ctx, ui, {
    notify,
    feed: nearFeed,
    session: openSession
  });
  const updates = () => {
    try {
      return Server.OnEvent(EVENT, { server: "*" });
    } catch {
      return Server.OnEvent(EVENT);
    }
  };
  updates().Connect((event) => {
    const server = event.server ?? event.serverId;
    pill?.changed(server, event.directory);
    if (event.directory)
      loadSoon(feedFor(server, event.directory));
    const routed = routedFeed();
    if (routed?.server === server)
      loadSoon(routed);
    if (shown && isShown(shown.feed) && shown.feed.server === server)
      loadSoon(shown.feed);
  });
  const ready = new Map;
  const reconnect = () => {
    for (const info of Servers.List()) {
      const up = info.state === "ready";
      if (up && ready.get(info.key) === false) {
        for (const feed of feeds.values())
          if (feed.server === info.key)
            loadSoon(feed);
        pill?.reconnected(info.key);
      } else if (!up && ready.get(info.key))
        pill?.lost(info.key);
      ready.set(info.key, up);
    }
  };
  Servers.Changed.Connect(reconnect);
  Server.Connected.Connect((up) => {
    const current = Servers.Current();
    if (up) {
      for (const feed of feeds.values())
        if (feed.server === current)
          loadSoon(feed);
    }
    if (current)
      pill?.[up ? "reconnected" : "lost"](current);
  });
  Sessions.RoutedChanged.Connect(follow);
  App.RouteChanged.Connect(follow);
  Tabs.Changed.Connect(follow);
  ctx.FocusChanged.Connect((now) => {
    focused = now;
  });
  setInterval(() => {
    pill?.tick();
    badges();
    const near = nearFeed();
    if (near && near.status() !== "ready" && !isShown(near) && System.Now() - (lastLoad.get(near) ?? 0) >= RETRY_MS2)
      load(near);
    if (!shown || !isShown(shown.feed))
      return;
    const { feed } = shown;
    const busy = tab() === "agents" || tabOf(feed) === "goals" || feed.status() !== "ready" || feed.snapshot().queue.jobs.length > 0;
    if (System.Now() - (lastLoad.get(feed) ?? 0) >= (busy ? POLL_BUSY_MS : POLL_QUIET_MS) - 500)
      load(feed);
    changed.Fire();
  }, TICK_MS);
  const badges = createRoleBadges(Sessions);
  const header = addRoleHeader(ctx, ui);
  Sessions.Changed?.Connect(() => {
    badges();
    header?.Refresh();
  });
  reconnect();
  task.defer(follow);
  task.defer(badges);
}

// src/gui/init.ts
var init_default = import_plugin.default.defineWindow((ctx) => setup(ctx, import_ui.default));
