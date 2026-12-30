/** What the board's screens share with automation.ts, without what that needs to run. */

export type PullSettings = {
  review: boolean
  /** Whether those reviews are posted on the pull request. */
  post: boolean
  /** Automatic starts a day, in this project. */
  perDay: number
}
