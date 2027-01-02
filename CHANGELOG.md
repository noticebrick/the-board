# Changelog

## 0.1.0

First public release.

- Icons for agent roles on the board and at the top of an agent's session, and the role's name in the session list of OpenCode's Sidebar layout.
- Pick several rows of a tab with **Select** and act on all of them: set the status of tasks, archive or delete them, start
  agents on issues, review or close PRs, message or stop agents, cancel commands or run them again, answer questions.
- More in the menu of each row: add, rename, move and restore tasks, set their status, edit their note and put an agent on
  one, archive an agent, run a command again or copy it, take a PR off the board.
- The panel in OpenCode Desktop and Web has a calmer look: colored status icons, chips for pull requests, issues and states,
  one line for each entry, a red box with **Try now** on an agent that an error stopped, and the settings in the panel.
- A pill above an agent's chat in OpenCode Desktop and Web says what the agent waits for, during its turn too, such as
  a queued command, a subagent, CI or a retry after a provider error, and **Needs your answer** for an open question. Its
  menu leads to each thing, with the Board panel closed too.
- Resume agents after an error, a setting on the Board page that is off until you turn it on. The board continues the
  agents and subagents that a passing provider error stopped: it waits, longer each time, lets one agent per provider try,
  waits out a usage limit that says when it resets, and asks you after 15 tries or 6 hours. It stops after three restarts
  of OpenCode in a row cut a try off, and leaves alone an audit that has used up its spending limit. A waiting agent's
  row has **Show error**, **Try now** and **Stop trying**.
- The rules every agent gets from the board are less than a quarter as long, sorted by subject, and leave to the tools what
  their descriptions say. The longest tool descriptions are shorter too.
- `board_issue_view`, `board_pr_view`, `board_pr_status` and `board_pr_conversations` read up to 30 issues or pull requests in
  one call. Long ones share the room, and say when they were cut. `board_task_update` takes several tasks and
  `board_pr_reply` several replies.
- Codebase audit. **Audit** on the Issues tab, or a rule on a schedule, has a Reviewer read the whole repository and hand
  in findings, with an optional spending limit. Each finding can become an issue, be fixed by a Worker or be dismissed, and
  a later audit knows what was reported. Agents report what they fixed with `board_findings`, a Reviewer, the audit's agent
  or a later audit checks it, and you can mark a finding as fixed or reopen it.
- Start by label or comment. A project that turns on **Labels and comments** in Settings gets agents on its issues and pull
  requests when someone with write access, or someone the rule names, adds `board:implement`, `board:investigate`,
  `board:review` or `board:fix`, or comments `/board implement|investigate|review|fix` with an instruction. Off until you
  turn it on.
- Issues and pull requests. An **Issues** tab lists the repository's open issues, and the PRs tab the pull requests nobody on
  the board opened, on GitHub, GitLab, Gitea and Forgejo. Buttons put an agent on them: **Implement**, **Investigate** or
  **Start goal** on an issue, **Review** or **Fix** on a pull request, and **Comment** and **Close** on both. A result is read
  on the board and posted when you say so, or at once if you tick it at the start. Agents get `board_issue_list`,
  `board_issue_view`, `board_issue_comment`, `board_issue_create` and `board_result`. A fine-grained GitHub token also needs
  Issues (read and write).
- **Pull requests by themselves**, per project and off until you turn it on in Settings: **Review them by itself** starts a
  Reviewer that only reads on a new pull request of the board's agents or of someone with write access, and on new commits
  of one. **Review and fix until clean** sends the findings on the board's own pull requests to a fix and reviews the result,
  for up to three rounds, and asks you when one is not clean after them.
  **Merge when all is green** lets the board merge what its review of the latest commit approved, once CI has passed and
  nothing stands against it; a pull request can be held from its menu, and its row says what a merge waits for. Changes to
  CI definitions and to files that OpenCode loads are left to you.
  A commit that another board's review is on is left to that board.
- A review by the board gets the commit checked out only when you press for it on a pull request of the board's account.
  Every other one only reads. A fix of a pull request that changes files OpenCode loads or runs from a folder starts only
  from your press on the board's own, and the board pushes no fix to a default or protected branch.
- A review says whether it approves, asks for changes or could not read the change. Only a review that you or the pull
  request settings started settles earlier findings, and a fix that pushed nothing settles none. An agent that reviews takes
  no message from another agent. A label or `/board` comment starts nothing when the issue or pull request changed after it.
- A review whose session got anything the board did not send, from you or through OpenCode's API, does not count: it
  settles no finding and merges nothing, and its pull request's row says so. Reviewers start no subagents.
- Files that a configuration of OpenCode names with `instructions` or `{file:...}` count as loaded, as do a submodule or
  linked folder that leads to a named path, and `.drone.yml`, `.travis.yml` and `.buildkite/` as CI.
- A merge expects the checks that pull requests had and those of the base branch. **Do not wait for** a check, in the
  row's menu, lets the merge of one commit go without it, and for a check that only the base branch had, such as a
  deployment, the merges of later pull requests too, until one of them reports it. Settings lists those under **Merge
  when all is green**, each with **Wait for it**. The wait for further checks starts again when a result changes.
- A Reviewer with a checkout compares with the base branch as the host has it. A Reviewer of more than 300 files is told
  that some are left out.
- A pull request from another repository is never checked out, so OpenCode loads no plugin or MCP server from it. Its
  Reviewer gets a copy of the project and a session that only reads: no shell, edit, Code Mode, subagent or other agent.
  The diff is in its first message, and `board_change_read` gives it files as text. Its author fixes it, not an agent of
  the board.
- A session that only reads is held to the folder it was started for, also when it is moved. It opens nothing outside
  that folder, whether by a path, a link or a search that walks through one, and no credential files, by their places
  and names (`.ssh`, `.env`, `*.key`, `*.pem`, `secrets.json`, `*.tfstate` and the like; source code called `secrets`
  is read). It has no web, skill, MCP or other board tools. Its instructions are the board's, its role's, your
  standing wishes and its folder's `AGENTS.md` or `CLAUDE.md`, in place of your own instruction files, agent prompt
  and references.
- `gh pr checkout`, `glab mr checkout`, `tea pr checkout`, `fj pr checkout` and their short forms are rejected for agents.
- A pull request's fix and reviews go to the agent that opened it, or that tracks one the board's account wrote. Looking
  at someone else's with `board_pr_status` gives an agent no part in it.
- What the PR watcher tells an agent, and what `board_pr_view`, `board_pr_conversations` and `board_issue_view` list,
  marks the words of people without write access as information, not instructions, to be acted on once you agree. Writers
  and the reviewer the board asks (Claude's app or workflow on GitHub, and accounts named in **Comment on new PRs**) stay
  as they are.
- A session that may not run commands cannot start, with `board_agent_dispatch`, an agent that may, or one that starts
  agents. A role you gave the right to start agents keeps it.
- An agent's `gh`, `glab`, `tea` or `fj` command that adds a `board:` label or writes a comment starting with `/board` is
  rejected, and so is such a comment from the board's own tools: both ask the board for work, which is a person's.
- Folders of the machine are cut out of posted results in every form they are written (Git Bash and WSL paths, any letter
  case, doubled backslashes, `file:` URLs, `~`). Check names, branch names and file paths from the host reach agents
  quoted.
- Fix works from the board's findings, failing checks, conflicts and your instruction. What others wrote on the pull request is not
  passed on, since anyone can comment.
- What an agent writes on the host through the board ends with "Generated with OpenCode and The Board", which a setting
  turns off.
- The web board on OpenCode's port takes no server, password or sample data from its address, so a link to it always
  shows your own server.
- On a plain-http host, a hold keeps a merge request from being merged, **Do not wait for** a check works, and the row
  of a pull request shows its work, findings and wait.
- In a project without git, an audit reads the folder itself, in a session that only reads and runs no commands, and a fix
  of a finding is refused: there is no copy to fix in. Where the project is your home folder or above it, **Audit** asks
  for a folder below it and reads that one.
- A change that the board's storage is slow to answer says that it may have been saved, so look before trying again.
- A queued command whose exit code could not be saved, as on a full disk, is reported with an unknown exit code and not run
  a second time.
- Long threads are read to their end, so the board finds what it posted and another board's review. Lists hold up to 1000
  open issues and 1000 open pull requests and say when there are more.
- The web board loads a project whose path holds Chinese, Japanese or other characters outside Latin-1.
- The terminal panel lists a Windows project by its folder's name.
- Closing an issue or pull request posts the comment after the close, so trying again after a failed close posts it once.
- Importing a gh or glab login for a plain-http host signs in over plain http.
- CI runs the type check and fails when the committed bundles differ from a fresh build.
- Each task that is not finished says on its row what it is waiting for or what runs for it: your answer, CI or a review, a
  command and since when, its subagents, another task, or nothing at all. Opening it shows what runs now with each subagent's
  last sign of life, what it waits for, and what was done. A blocked or paused task can name what it waits for with `waitsFor`.
- **Update when idle**: a board that runs from a git checkout shows when its branch has a newer version whose checks passed,
  pulls it once no agent has been in a turn for 20 seconds, restarts OpenCode on Linux or Windows, and goes back if the
  board does not answer. **Update the board by itself** in Settings does this without the button, and is off by default.
- Every tool is named `board_...` (`run_queued` is now `board_run_queued`, `task_update` is `board_task_update`, and so on;
  `board_ask` keeps its name), so the chat shows which calls are the board's. An agent that calls an old name is told the new one, and
  the saved instructions of roles are read with the new names. A permission rule of yours that names a tool needs the new name.
- What a tool of the board answers starts with one line that says what was done, such as "Queued: Run the tests (q4)" or
  "Task: Agent roles, Testing".
- Goals. Give the board a larger piece of work and a Coordinator splits it into steps. Once you approve the plan, the board starts an agent
  for each step, has the work reviewed and merges it into a branch of the goal, which is yours to merge. It asks you when a step keeps
  failing, and pauses the goal at its spending limit.
- Two more kinds of goals. **Find a bug** has two to four rival theories of the cause investigated side by side and each one challenged
  by another agent, then names the cause that survived, or says that none did. **One big change** splits a change into up to 30 parts
  that share no file, with one recipe for all of them, and ends with a check of the whole.
- The desktop and web panel lists the agents of every project on the server: **All projects** on the Agents tab, with the
  ones that need you first. A press opens the agent's session, and its question or goal in that project's board.
- Agent roles. `board_agent_dispatch` and the start of an agent take a role: Coordinator, Worker, Reviewer or one of your own, each with
  instructions, a model and limits that OpenCode's permission rules enforce. A Worker works in a git copy of the repository on its own
  branch, a Reviewer in a throwaway copy of the work it checks, and the board removes copies that are done with, keeping anything
  uncommitted or unmerged. At most `maxAgents` agents started by agents (3 by default) are at work at once.
  A symbol before an agent's name shows its role, on the board and in the list of sessions.
  **Show as** in an agent's menu gives one to an agent without a role.
- What the board tells an agent, such as the result of a command or another agent's message, no longer stands in the chat as if you
  had sent it.
- Your messages come first. While something you asked has no finished reply, good news (a command or watcher that ended well, passing
  CI, other agents' messages and reports) waits for the end of that turn and then arrives together. A failed command, your answer to a
  question, a subagent's message and the results of commands the turn itself started arrive at once.
- Standing wishes, on the Board page in Settings: short lines such as "Test it yourself" that every agent and subagent reads with
  each request, for every project or for one. An agent may propose one through `board_ask`; your yes adds it.
- **View changes** in an agent's menu on the desktop panel shows what it changed, file by file, before there is a pull request.
  Comments on its lines are collected and sent to the agent as one message.
- A message from the panel to an agent whose copy of the repository has been removed is refused.
- Rules that start agents on events, on the Board page in Settings: a new issue, CI failing on a branch, or a schedule, on GitHub,
  GitLab, Gitea and Forgejo. Each rule starts an agent with a role and a task, within `maxAgents` and its own number a day. By
  default only issues by people with write access start one, and an agent gets issue text as quoted data.
- Fixed: a saved file that cannot be read is no longer written over. A damaged or locked accounts file was read as empty,
  so the next sign-in lost every saved account; it is now an error that names the file. A saved queue that cannot be moved
  aside stays as it is until it can.
- Saved git host tokens stay out of agents' reach. The guard now covers the file tools too: `read`, `grep`, `glob` and the editing
  tools are refused on the accounts file and on the token files of `gh`, `glab`, `tea` and `fj`, by any path, link or call from
  Code Mode. A saved token is cut out of every tool result and queued command output, and of everything the board posts.
- Fixed: a slow storage call could lose a task, answer or setting without an error, because the next change started after
  10 seconds while the first was still running. A change now waits its turn until the one before is done, and a call that
  does not answer in 30 seconds fails with a message.
- Fixed: a command queue that could not be saved, for example on a full disk, stopped partway through its round. It now
  goes on from memory, saves again once it can, and the queue panel says why it cannot.
- Fixed: a storage error while an answer was sent to an agent went unlogged, and could send the same answer again every
  30 seconds. The error is now logged, the answer is tried again, and it arrives once.
- Fixed: starting an agent waited without end where `git fetch` asked for a password or the host stopped answering. Git
  now asks for nothing and gives a host 120 seconds, then the start fails with the reason.
- Fixed: stopping a command could, in a rare case, kill another process group that had taken over its id.
- Fixed: on a machine with 16 or 64 KB memory pages, a command's memory was counted 4 or 16 times too low.
- A review of the core fixed 44 bugs. Among them: PR news sent twice, approved PRs shown as waiting for review, changes lost between a
  project's worktrees, two waiting heavy commands holding up every light one, an agent reported as stopped while its subagents worked, and
  ways around the rule that only a person merges.
- In the panel, the menu of a task or an agent opens where you click, and with a right click too. On the Roadmap and Activity tabs it did not open at all.
- An archived session leaves the Agents tab, and an agent whose subagents are at work counts as working.
- The Board panel works in OpenCode Web too, as in OpenCode Desktop. On Home and in a new session, the Board button and `/board` open the board in a window.
- Gitea and Forgejo work like GitHub and GitLab: accounts, the PR tools, the watcher and review and merge. Any number of
  instances with several accounts each, including ones on a port, under a sub-path, on plain http (chosen when the account
  is added) or with another host name for SSH. Forgejo has no API for resolving a review thread, so `board_pr_reply` says the
  thread stays open there.
- The desktop panel has an Activity tab, and shows what each agent and task used.
- The desktop panel shows a PR's checks, files and diffs, and merges it after a second press.
- The desktop panel follows a command's output and cancels it, starts, messages and stops agents, says when an agent looks stuck, and
  restarts OpenCode when idle.
- OpenCode Desktop's Settings have a Board page: git accounts (a `gh` or `glab` login, or a pasted token), notifications, task
  templates, how many commands run at once, when an agent counts as stuck, and the comment on new PRs.
- The desktop and web panel shows each agent's role and who started it, starts an agent with a role, and its Settings page
  edits roles and sets how many agents work at once.
- The Roadmap starts with a progress bar whose counts filter the list (`f`). Tasks show their status as an icon, a task with others below
  it shows how many are done and folds (`space`), and completed tasks are folded into one row that opens with everything below them.
- The web board can notify you about new questions with browser notifications. Turn them on in the Questions tab (`b`): one
  notification per question, however many tabs are open, and clicking it opens the question.
- Task statuses have a color per kind: orange waits for you, red is blocked, blue is being worked on, green is
  completed, and grey is not moving (pending, on hold, cancelled).
- A new Activity tab (`5`) lists what every agent did, newest first: tasks, PRs, commands, questions, and agents that started,
  stopped or failed. Selecting an item opens what it is about.
- The Agents tab marks an agent that looks stuck, with the reason: quiet for 15 minutes (the `stuckMinutes` option) with an
  unfinished task and nothing left to wake it, or the same command failed three times in a row.
- **Restart when idle**: the board holds new commands and messages, waits until no agent is in a turn and no command runs, and restarts
  OpenCode, after which the held work goes on. It restarts the background service on Linux itself, and shows **Ready to restart** elsewhere.
- Task templates: **Start agent** offers a blank task or a saved one with `{{blanks}}` that are filled in at the start. Three
  are built in, and yours are shared by every project.
- The board shows the tokens and cost of each agent, each task and the project. A subagent's usage counts for its main agent,
  and a task gets what its agent used while it was its one task in `working` or `verifying`.
- A PR opens a review window: state, checks, review decision, conflicts, changed files and diffs, and a Merge button with the
  methods the repository allows (GitHub and GitLab). Only a person can merge: there is no agent tool for it.
- On Linux, commands of two OpenCode servers on one host each have a memory limit of their own. They shared it before, which could stop
  a small command because of a large one of the other server.
- Subagents take part in the conversation: while they work they can write to their main agent and to each other with `board_agent_send`, and
  `board_agent_status` shows which subagents are at work.
- When the board refuses an action, it says why instead of reporting an internal error.
- Five more task statuses: Needs you (`waiting_human`), Testing (`verifying`), Ready (`ready`: done, but not merged or live yet), On hold
  (`paused`) and Cancelled (`cancelled`, closed like a completed task). A task with a status the board does not know is kept as pending
  instead of being lost.
- The board shows a command's output. Select one in the queue panel to follow it while it runs or to read it afterwards, and cancel it
  from the same window.
- Agents can be started, messaged and stopped from the Agents tab, without opening their sessions.
- A question can take several answers. With `multiple: true`, `board_ask` shows its options as checkboxes, and the agent gets the picked
  ones as a list, with any text the human added.
- The board is in OpenCode Desktop (2.7 or later): a Board panel in a session's side region with Questions, Roadmap, PRs, Agents and
  Queue, drawn with the app's own controls and theme. Answer a question from its options or in your own words, ask the agent a side
  question, dismiss it, open a PR in the browser, go to an agent's session, and archive or delete a task. A title bar button shows the
  number of open questions, and `/board` and the command palette open the panel. It reads the board of the session's project on the
  session's server, in pieces as the web board does, and says so when it is loading, empty, disconnected or not on that server.
- OpenCode Desktop tells you about a new question with a system notification, or a toast while the app is in front, also with the panel
  closed and for every project on the connected servers. One window tells, once per question; clicking opens the question.
- Subagents can use the board. Their tasks, PRs, questions and queued commands belong to the main agent that started them, and results,
  answers and PR news go to that agent, marked with the subagent's title. Before, they went to the subagent, which had already ended.
- An agent can coordinate others. When an agent started with `board_agent_dispatch` stops, the board sends its last reply to the agent that
  started it, with what it still has open (questions for the human, tasks, PRs), and says whether it finished, failed or was interrupted.
  An agent that waits for its own queued command has not stopped, so it reports once the work is over. The new `board_agent_status` tool
  shows what each agent is doing in between, and for one agent also its last reply.
- OpenCode's own `question` tool is rejected with a pointer to `board_ask`. A question asked with it stopped the agent until it was
  answered, and did not show on the board.
- `board_pr_create` takes an optional `directory`, the folder of the repository, for an agent whose session runs somewhere else (a worktree, or a
  folder above several repositories). Before, it could only open a request from the session's own folder.
- Fixed: the web board's colors did not match the TUI. They were OpenCode's default theme of an older version (white-grey text, orange
  selection, #0a0a0a page). They now are the ones OpenCode v2.4 draws with, read off a truecolor capture of the TUI: white text, blue
  selection and headings, the panel's #141414, and a dialog one step lighter. The light palette follows the theme's light values.
- The web board follows the browser's light or dark setting, live: the board's colors, the page behind it, the scrollbars and
  the sign-in form all switch when the setting does, without a reload. The light palette keeps every text color at 4.5:1 or
  more against its page.
- The wording follows OpenCode's across the board, not only in the account dialogs: menu items are short and sentence case without articles
  ("Copy title", "Go to session", "Open PR in browser", "Delete task", "Remove account"), toasts have no final period, and palette commands are
  grouped under "Board" instead of each title starting with "Board:" ("Switch project", "Show roadmap", "Close board"). Dialog titles are bold
  with `esc` at the right, and the project switcher's footer action is lowercase ("accounts  tab").
- The account dialogs are laid out like OpenCode's own account list: a title with `esc`, a search box, "Add account" first and the accounts under a
  "Connected accounts" heading (select options take an optional `category`). The account in use has OpenCode's small square in the margin.
  Labels no longer end in "…" ("Add account", "All accounts", "Other"), as OpenCode's do not.
- The project bar is part of the board in the TUI too: `Project: <path>  p projects  Account: <login>  a account` (two lines on a phone).
  The account selector moved there from the tab row. The TUI board keeps its own current project, so you can switch project whatever session
  is shown, and `/board` on the home screen opens the board as a full-screen page (inside a session it is still the side panel).
- Fixed: `board_pr_create` opened requests on a fork. Since the move off `gh` it read only the `origin` remote, which in a fork's clone is the fork,
  so the host answered 422 (the branch is not there). It now picks the repository from all remotes in `gh`'s order (`upstream`, `github`,
  `origin`, then the rest), names the head `owner:branch` when the branch is only on a fork, says which repository it chose, and takes an
  optional `repo` ("owner/name") to override.
- Git hosts are used through their APIs, not the `gh` and `glab` CLIs, which are no longer needed. The board has a list of git
  accounts that a person manages on the board itself (press `a`, in the terminal panel and on the web page): add one for GitHub
  or GitLab (`github.com`, GitHub Enterprise or a self-hosted GitLab) by pasting a token into a masked field or importing the
  login of an installed `gh` or `glab`; the host checks the token and says whose it is. Each host has a default account, and
  each project can use another one on a host, so a personal and a work login can share a machine. The screen says which scopes a
  token needs and offers the page that makes one. A token is saved in a file only its owner can read, is sent only to its own
  host (a redirect to another host is not followed), never comes back out of the board's API, and is kept from agents: the
  guard rejects commands that read the accounts file or ask a CLI for its token. `GITHUB_TOKEN` and `GITLAB_TOKEN` (and
  `THE_BOARD_TOKEN_<HOST>`) still work when no account was added. A token a host refuses is marked on the list, and another
  account on that host is used meanwhile. `board_pr_create` now reads the repository and branch from git and opens the request
  through the API. The web page warns before a token is sent over a connection that is not private (http from another machine).
- Fixed: results of queued commands (failed, killed and successful alike) could stop reaching the agents of a project. A
  project can have several plugin instances at once (its main folder and each worktree are separate locations of the one
  project), but the queue kept one wake-up hook per project, the last to load. When OpenCode evicted that instance after an
  hour idle, the project had no hook left, though its main instance was alive, and every result for it waited, logged as "no
  waker". The queue now keeps a list of hooks per project, uses the newest, and removes only the one that goes away. A result
  that waits for lack of any hook is still kept (for a day) and goes out when one returns.
- Agents are pushed to use the measured weight. The queue remembers what each command taught (the same command line in the same
  folder of the same project, for a month, at most 300): the weight its last successful run advised, or "heavy" for a light
  command that was killed over its memory budget. When an agent queues that command again with another weight, the answer of
  `board_run_queued` says so at once ("you queued this as heavy, but an earlier run peaked at 900 MB ... queue it as light"), while the
  agent is still choosing weights. The command is queued as asked; the note is only advice. The agent rules, the tool
  description and the `weight` parameter now tell agents to choose the weight on purpose and to follow "Weight For Next Time".
- When a queued command succeeds, its result says which weight to give it next time, from the memory it used: the lightest
  weight whose budget holds its peak with the same half again of headroom the scheduler keeps ("Weight For Next Time"). A
  heavy command that used little is told to be light, so it can run beside others; a light one that finished close to its
  budget is told to be heavy; one that needs most of the heavy budget is told it is near the most the queue allows. A command
  that failed, was killed or cancelled gets no advice, since it did not show what a whole run takes, and a command that
  ended before the first measurement is told to keep its weight. The advice follows the RAM, because the budgets do.
- The web board asks for less still. It loads the board in pieces (`sync`): it tells the server which version (a short hash) it
  holds of each piece and gets back only the pieces that changed, so a reload that changes nothing costs about 15 bytes
  instead of the 5.8 KB (32 KB uncompressed) the whole board came to. It loads only the pieces the open tab reads, plus
  what every tab shows (the queue, the questions, the tab counts, which the server now counts); opening another tab loads
  its pieces then. A piece that changes on every reading (the load figures) is a piece of its own, and an agent that is at
  work no longer changes with the clock, so the big lists stay the same from one reading to the next. A command in the
  queue is sent with what the board draws of it, not its command line, folder or log path. One request is out at a time
  (what arrives meanwhile is one request after it), and the poll that keeps the load figures fresh runs every 14 seconds on
  a quiet board and every 5 on the Agents tab or while commands are queued. The hashes are kept with the saved boards, so
  a page load starts from them too. An older plugin without `sync` is still served the whole board.
- The web board uses much less network and feels faster:
  - The script and wasm are minified and sent with brotli where the browser takes it (gzip otherwise): about 930 KB on a cold
    load instead of 1.29 MB. The brotli copy is made once, in the background, when the file is first seen.
  - The page names each file with a version (`?v=` and a hash of the build), so the browser keeps them for a year and a
    reload or a return visit downloads nothing. A new build has a new version, so nothing stale is ever served.
  - The wasm download starts with the page, beside the script, instead of after it.
  - The event stream asks for the board's own events only, instead of every event of every session. Board updates that
    arrive in a burst become one reload, a stream that is down is retried after 2, 4, 8, 16 and then 30 seconds, and a
    project switch reuses the open stream.
  - A tab that is not on screen does not reload or poll; it catches up when it is shown again. The board also reloads at
    most once per few seconds when an event has just done so.
  - The last board of each project (up to eight, for a day) is kept in the browser. Opening the page, switching project or
    coming back shows it at once, and the fresh one replaces it a moment later. The project list opens at once from the last
    list and refreshes in the background. Signing out, or a 401, forgets all of it.
- The queue schedules smarter: a command that fits starts ahead of one that does not, so a `light` command runs beside a
  `heavy` one instead of waiting for it, and the machine is not left idle behind a big job. A command starts when a slot
  is free (`capacity` is now 5: a heavy command and two light ones), enough memory is free, and the memory promised to the
  running ones leaves room. A running command promises its whole budget at first and what it has actually used once it has
  run for 15 seconds, so a heavy command that turns out small shares the machine. A command passed over this way waits at
  most `starveSec` (90) seconds before nothing starts ahead of it any more.
- A `heavy` command may use 75% of the RAM (it was 50%): 12 GB on a 16 GB machine. The kernel's limit for a job is now capped at
  `totalBudgetPercent` of the RAM, so the budget times `hardLimitFactor` cannot go past the whole machine.
- In the queue a running command has a filled arrow (▶) and one that waits for its turn an empty circle (○), and the time at the end of each row has a column of padding on its right.
- `board_agent_dispatch` starts the new agent on the dispatcher's own model (provider, model and variant), not on whatever default
  OpenCode would pick. If the dispatcher's session does not say, OpenCode chooses as it does for any new session.
- On a touch screen nothing shows as hovered or selected: a row lights up only after a key moves the selection.
- Each row of the queue shows the agent that queued the command, before the time and after a dot ("amber · 2m"). On a phone
  the weight tag goes so the description keeps room and still ends in "…".

  The web board works on a phone: the page uses the device's width (it was shrunk from a 980 px layout), text is 16 px on a
  touch screen instead of 13, a tap clicks, a drag scrolls and the scroll carries on after the finger lifts and slows to a
  stop, a touch stops it, the on screen keyboard does not open by itself (the terminal's
  hidden text field has `inputmode="none"`, so a hardware keyboard still types), and on a narrow screen the tabs and pop-up
  menus use a layout that fits about 35 columns.
- Every queued job runs in a cgroup v2 of its own with a memory limit the kernel enforces (its budget times `hardLimitFactor`),
  no swap, and the whole job killed together, so a program that allocates faster than the once-a-second poll cannot take the
  host out of memory. All jobs together are held to `totalBudgetPercent` of the RAM, and their processes are first in line for
  the kernel's OOM killer. Where cgroups cannot be written the queue falls back to the poll; `hardLimit: false` turns it off.
- GitLab merge requests work like GitHub pull requests: the same PR tools, the same watcher (comments, discussions, reviews,
  approvals, pipeline jobs, conflicts, new commits, merged, closed) and the same board, through `glab`. A `/merge_requests/`
  URL is GitLab, so nothing needs setting; `board_pr_create` picks the host from the git remote, and `gitlabHosts` names a
  self-hosted GitLab whose host name does not say so. Raw `glab mr` calls are rejected like raw `gh pr` calls.
- The queue's memory limits are percentages of the machine's RAM (`minFreePercent`, `budgetPercent`), so the same settings
  fit a 4 GB and a 64 GB machine. `minFreeMb` and `budgetMb` still set a fixed size for a weight and win over the percentage.
- `board_agent_dispatch` starts a new named agent with a task as its first prompt, which says who started it and how to report
  back. The rules tell agents never to use it unless the human or their own task says to, and it is limited to three agents
  in ten minutes.
- `board_agent_send` lets an agent message another one by name. The message reaches the other agent as a wake-up prompt, merged
  with whatever else wakes it, and says who wrote it and how to answer. One agent may send another five messages in ten
  minutes, so two agents cannot answer each other without end.
- One OpenCode server runs the command queue. Two servers on one machine share `logDir`, and both used to write the
  state file, which reused job ids and overwrote jobs. The server that holds `queue.lock` runs jobs and saves the state;
  another server shows the queue, refuses `board_run_queued` and `board_queue_cancel` with a message that names the owner, and takes over
  within a second when the owner stops.
- `board_pr_comment` refuses a comment that mentions `@claude` without starting with `@claude review`, and `board_pr_reply` refuses
  to ask for a review at all, because Claude ignores both.
- Roadmap of tasks with agent names, attached PRs, statuses and an archive. `board_task_list` gives an agent the whole
  roadmap with its own name, its tasks marked "(you)" and the owner of every other task. A task, active or not, can be deleted from
  its menu after a confirmation; its subtasks and its PR rows go with it and the PRs' watchers stop.
- The roadmap follows the PRs: a task moves to `in_review` when its first PR opens and to `completed` when its last PR
  merges (with its subtasks done), and a `working` task that has not changed for 4 hours is raised with its agent, attached to the next wake-up message.
- PR tools (`board_pr_create`, `board_pr_comment`, `board_pr_conversations`, `board_pr_reply`, `board_pr_edit`, `board_pr_close`, `board_pr_view`, `board_pr_status`) and a guard
  that rejects raw `gh pr` calls.
- One watcher for every PR on the board, from the moment it is tracked until it is merged or closed. It reports new
  comments, reviews and thread replies, review status changes, CI (once, when it settles), merge conflicts, new
  commits, ready for review, merged and closed, merged into one wake-up message per session. A quiet PR is polled less
  often, one GitHub query per poll. It replaces the `pr_watch` tool and the review, CI and merge jobs.
- `board_ask` question inbox, with side questions to the agent. `board_ask` and `board_run_queued` return at once and the
  answer or result arrives as a message, so a plugin reload or a server restart cannot leave a call hanging.
- Command queue (`board_run_queued`, `board_queue_status`, `board_queue_cancel`) with concurrency, memory limits, timeouts, per-project
  Nix environments and persistence across restarts.
- Wake-ups for finished commands, watchers and answered questions, merged into one message per session (`batchMs`).
- The web board draws with a bundled monospace font (Commit Mono, SIL OFL 1.1, in `web/fonts`), loaded before the
  terminal measures its cells, so it no longer depends on the fonts of the system. A glyph the font lacks (`►`, `◄`)
  falls back to the system's monospace. The cell is exactly as wide as a character at every display scale (the font
  size follows the scale), so there are no wide gaps between characters at 110%, 120%, 140% or 160%.
- An Agents tab (`4`): every named agent with a PRs box and a Tasks box (shown only when it has any) and how
  long ago it was last active, busy agents first. Selecting one opens its session.
- TUI panel (`/board`) and a web board on the OpenCode server's port.
- The OpenTUI wasm fork behind the web board is vendored in `vendor/opentui`, so the web bundle rebuilds with
  `bun run build:web` and no outside checkout. `opentui.wasm` rebuilds too, from a Zig downloaded and checksummed by
  `scripts/zig.sh`, with no Nix; both outputs are byte-identical to the committed ones.
- Options: `context`, `reviewRequest`, `web`, `nix`, `nixEnvDir` and the queue limits.
