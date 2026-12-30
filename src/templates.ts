/** A saved task that starts an agent. `{{name}}` in its text is a blank, filled in when it is started. */
export type Template = { id: string; name: string; task: string; builtin: boolean; hidden: boolean }

export const BUILTIN_TEMPLATES = [
  {
    id: "builtin:fix-test",
    name: "Fix a failing test",
    task: "Fix the failing test {{test}}. Find the cause, fix it and run the tests.",
  },
  {
    id: "builtin:review-pr",
    name: "Review a pull request",
    task: "Review the pull request {{pull request URL}}. Read the change and its discussion, then report the problems you find with file and line.",
  },
  {
    id: "builtin:update-deps",
    name: "Update dependencies",
    task: "Update these dependencies: {{dependencies, or all}}. Fix what breaks, run the tests and open a pull request.",
  },
] as const

const BLANK = /\{\{\s*([^{}]*?[^{}\s])\s*\}\}/g

/** The names of the blanks, each once, in the order they first appear. */
export const blanksOf = (task: string) => [...new Set([...task.matchAll(BLANK)].map((match) => match[1]!))]

/** The text with every blank that has a value replaced. A value is put in as it is, braces and dollar signs included. */
export const fillBlanks = (task: string, values: Record<string, string>) => task.replace(BLANK, (whole, name: string) => (Object.hasOwn(values, name) ? values[name]! : whole))
