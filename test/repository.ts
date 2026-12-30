import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

export const git = (directory: string, ...args: string[]) =>
  execFileSync("git", ["-C", directory, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: "pipe" }).trim()

/** Writes a file and commits it, and returns the commit. */
export const commit = (directory: string, file: string, text = file) => {
  mkdirSync(dirname(join(directory, file)), { recursive: true })
  writeFileSync(join(directory, file), text)
  git(directory, "add", "-A")
  git(directory, "commit", "-qm", file)
  return git(directory, "rev-parse", "HEAD")
}

/** A real repository on `main` with one commit. */
export const repository = () => {
  const directory = join(mkdtempSync(join(tmpdir(), "board-repo-")), "app")
  mkdirSync(directory)
  git(directory, "init", "-q", "-b", "main")
  commit(directory, "src/a.txt")
  return directory
}
