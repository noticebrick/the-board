import { describe, expect, test } from "bun:test"
import { asksOffBoard, callsGoal, COMMENT_MESSAGE, GOAL_MESSAGE, PANEL_MESSAGE, personsCall, QUESTION_MESSAGE, rawPrCommand, readsToken, refusalFor } from "../src/guard.ts"

describe("the board's calls that are a person's", () => {
  const methods = ["startGoal", "approveGoal", "changeGoal", "pauseGoal", "limitGoal", "cancelGoal", "decideStep", "openGoalPr", "answer"]

  test("are refused to an agent's shell and scripts", () => {
    for (const method of methods)
      for (const command of [
        `curl -u opencode:x -X POST http://127.0.0.1:4096/api/rpc/the-board/${method} -d '{"input":{}}'`,
        `M=${method}; curl $BASE/api/rpc/the-board/$M`,
        `curl "$BASE/api/rpc%2Fthe-board%2F${method}"`,
        `bun -e "await client.rpc(TheBoard).${method}({ id })"`,
      ]) {
        expect([command, personsCall(command)]).toEqual([command, GOAL_MESSAGE])
        expect(refusalFor("execute", { code: command })).toBe(GOAL_MESSAGE)
        expect(refusalFor("shell", { command })).toBe(GOAL_MESSAGE)
      }
  })

  test("may be read about, and their reading neighbours may be called", () => {
    for (const command of [
      "git grep approveGoal",
      "rg decideStep src/rpc.ts",
      "grep -rn answer src/",
      "rg startGoal C:/Users/me/the-board/src",
      "curl $BASE/api/rpc/the-board/goals",
      "cat the-board/src/view/answer.ts",
    ])
      expect([command, callsGoal(command)]).toEqual([command, false])
  })
})

test("roles, settings and the panel's agent buttons are the human's too, and reading the board is not", () => {
  const call = (method: string) => `curl -X POST http://127.0.0.1:4096/api/rpc/the-board/${method} -d '{"input":{}}'`
  for (const method of ["saveRole", "removeRole", "hideRole", "saveWish", "removeWish", "saveSettings", "startAgent", "messageAgent", "stopAgent", "resumeAgent", "update", "saveTask", "unarchive", "rerunJob", "archiveAgent"]) {
    expect([method, personsCall(call(method))]).toEqual([method, PANEL_MESSAGE])
    expect(refusalFor("execute", { code: `await client.rpc(TheBoard).${method}({ id })` })).toBeDefined()
  }
  expect(personsCall(call("commentAgent"))).toBe(COMMENT_MESSAGE)
  for (const method of ["list", "roles", "settings", "goals", "agentChanges", "jobLog"]) expect(personsCall(call(method))).toBeUndefined()
})
test("OpenCode's question tool is refused with a pointer to board_ask, and board_ask is not", () => {
  expect(asksOffBoard("question")).toBe(true)
  expect(asksOffBoard("board_ask")).toBe(false)
  expect(QUESTION_MESSAGE).toContain("board_ask")
})

describe("a command that only carries the words", () => {
  const harmless = [
    'git commit -m "docs: say when gh pr create is refused"',
    "git commit -m 'gh pr merge is for a person'",
    `git commit -m "$(cat <<'EOF'\nfix: guard\n\nDon't run gh pr create here (use board_pr_create).\nEOF\n)"`,
    `cat > notes.md <<'EOF'\nNever run gh pr merge yourself.\ngh api repos/a/b/pulls\nEOF`,
    "git commit -F - <<-END\n\tglab mr create is wrapped now\n\tEND",
    `grep -rn "run gh pr view" src/`,
    `rg -c "gh auth token" src/`,
    `echo "use gh pr create" # not gh pr merge`,
    "ls # gh pr create",
    `git commit -m "say \\"gh pr create\\" is refused"`,
    "git commit -m @'\nfix: it's gh pr create that is refused\n'@",
    `git commit -m "call gh api repos/a/b/pulls/1 no more"`,
  ]
  test("is let through", () => {
    for (const command of harmless) expect([command, rawPrCommand(command), readsToken(command)]).toEqual([command, false, false])
  })

  test("is refused where the words are run", () => {
    for (const command of [
      "gh pr create --fill",
      "gh pr new --fill",
      "gh -R o/r pr merge 1",
      "gh --repo o/r pr create",
      `gh -R "o/r" pr merge 1`,
      "gh pr -R o/r merge 1",
      "cat <<EOF | bash\ngh pr merge 1\nEOF",
      `cd "C:\\dir\\"; gh pr merge 1; echo "x"`,
      `gh "pr" merge 1`,
      `bash -c "gh pr merge 1"`,
      `bash -lc 'cd x && gh pr create'`,
      `pwsh -NoProfile -Command "gh pr merge 1"`,
      `ssh host "cd repo && gh pr merge 1"`,
      `echo "$(gh pr view 1)"`,
      'echo "`gh pr view 1`"',
      `git commit -m "x" && gh pr create`,
      `echo "a\nb"\ngh pr merge 1`,
      "bash <<EOF\ngh pr merge 1\nEOF",
      "cat <<EOF\n$(gh pr view 1)\nEOF",
      "cat <<EOF > x\ntext\nEOF\ngh pr merge 1",
      "gh api graphql -f query='\nmutation {\n  resolveReviewThread(input: {threadId: \"x\"}) { thread { id } }\n}'",
      `gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "x"}) { clientMutationId } }'`,
      "gh api -X PUT \\\n  repos/o/r/pulls/1/merge",
      // An unfinished quote is not understood, so the whole text counts.
      `echo "oops && gh pr merge 1`,
    ])
      expect([command, rawPrCommand(command)]).toEqual([command, true])
    for (const command of [`bash -c "gh auth token"`, `TOKEN="$(gh auth token)"`]) expect([command, readsToken(command)]).toEqual([command, true])
  })
})

describe("the guard on Windows spellings", () => {
  test("the accounts file is refused with either slash", () => {
    for (const file of ["~/.local/share/opencode/the-board/accounts.json", "C:\\Users\\me\\.local\\share\\opencode\\the-board\\accounts.json", "C:\\\\the-board\\\\accounts.json"])
      expect(readsToken(`cat ${file}`)).toBe(true)
    expect(readsToken("cat other/accounts.json")).toBe(false)
  })

  test("the CLIs are recognised as .exe and by full path", () => {
    for (const command of ["gh auth token", "gh.exe auth token", `& "C:\\Program Files\\GitHub CLI\\gh.exe" auth token`, "glab.exe config get token"]) expect(readsToken(command)).toBe(true)
    for (const command of ["gh pr merge 1", "gh.exe pr merge 1", `& "C:\\Program Files\\GitHub CLI\\gh.exe" pr merge 1`, "glab.exe mr merge 1"]) expect(rawPrCommand(command)).toBe(true)
    for (const command of ["gh pr list", "gh.exe pr diff 1", "gh.exe repo view"]) expect(rawPrCommand(command)).toBe(false)
  })
})
