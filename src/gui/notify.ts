import type { Merged } from "../automation-text.js"
import type { Question } from "../questions.js"

export type NewQuestion = Pick<Question, "id" | "sessionID" | "agent" | "question">

/**
 * Finds the questions to tell the human about. A question counts once per server, whichever of the project's folders reports it.
 * The first load of a project is what was already open, unless a question was asked after the app started: a project nobody opened
 * is first heard of through the event of its new question.
 */
export function createQuestionWatch(startedAt: number) {
  const seen = new Set<string>()
  const loaded = new Set<string>()
  return {
    /** The questions of this load that are new. Call it with every load of the project's questions. */
    take(server: string, directory: string, questions: Question[]): Question[] {
      const project = `${server}\0${directory}`
      const known = loaded.has(project)
      loaded.add(project)
      const fresh: Question[] = []
      for (const question of questions) {
        const key = `${server}\0${question.id}`
        if (seen.has(key)) continue
        seen.add(key)
        if (question.status === "pending" && (known || question.askedAt >= startedAt)) fresh.push(question)
      }
      return fresh.sort((a, b) => a.askedAt - b.askedAt)
    },
  }
}

/** The merges the board made by itself since the app started, each once. */
export function createMergeWatch(startedAt: number) {
  const seen = new Set<string>()
  return {
    take(server: string, merged: Merged[]): Merged[] {
      const fresh = merged.filter((item) => item.at >= startedAt && !seen.has(`${server}\0${item.id}`))
      for (const item of fresh) seen.add(`${server}\0${item.id}`)
      return fresh
    },
  }
}

/** How a window tells about a new question: not at all when its questions are on screen, in the window when it is in front, else through the system. */
export function howToTell(window: { focused: boolean; showingQuestions: boolean }): "nothing" | "toast" | "system" {
  if (!window.focused) return "system"
  return window.showingQuestions ? "nothing" : "toast"
}

/** Claims kept, so that a second window does not tell about a question the first one already did. */
const KEEP = 100

/** Adds a question to the claims the windows share. Undefined when another window has it. */
export const claim = (claims: string[], key: string): string[] | undefined => (claims.includes(key) ? undefined : [...claims, key].slice(-KEEP))

export const questionTitle = (question: Pick<NewQuestion, "agent">) => `${question.agent ?? "An agent"} has a question`
