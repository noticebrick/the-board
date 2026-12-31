/** What the board's screens share with automation.ts, without what that needs to run. */

export type PullSettings = {
  review: boolean
  /** Whether what starts by itself posts its result on the pull request. */
  post: boolean
  /** Review and fix until clean, and how many rounds of fixes it may take. */
  fix: boolean
  rounds: number
  /** Merge by itself what has passed its review, and also what has no CI at all. */
  merge: boolean
  mergeWithoutCI: boolean
  /** Automatic starts a day, in this project. */
  perDay: number
}

/** A merge the board made by itself, to be told about. */
export type Merged = { id: string; at: number; number: number; title: string; url: string }
