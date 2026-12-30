import { forSubagent } from "./format.js"
import { globalState, JsonStore } from "./json-store.js"

export type Option = { label: string; description?: string; recommended?: boolean }
export type Message = { role: "user" | "assistant"; text: string; at: number }

export type Question = {
  id: string
  sessionID: string
  agent: string | null
  /** The subagent that asked; `sessionID` is then its main agent, which gets the answer. */
  subagent?: { sessionID: string; title: string }
  branch: string | null
  question: string
  context: string
  options: Option[]
  /** The human may pick several options, not only one. */
  multiple?: boolean
  /** A standing wish the agent proposes (see wishes.ts), and whether the answer added it. */
  wish?: string
  wished?: boolean
  status: "pending" | "answered" | "dismissed" | "lost"
  answer: string | null
  askedAt: number
  answeredAt: number | null
  thinking: boolean
  delivered: boolean
  thread: Message[]
}

export type Outcome = { status: "answered"; answer: string; wished?: boolean } | { status: "dismissed" }

const KEEP = 100

const thinkingSet = () => globalState("question-thinking", () => new Set<string>())

export function wakeText(question: Question) {
  const asked = `Your board_ask question "${question.question}"`
  // A yes to a proposed wish adds it only as one of the board's own options, so anything else says that nothing was added.
  const unadded = question.wish && !question.wished && question.answer !== "No" ? "The board added nothing to the human's standing wishes: only one of its yes options, picked on its own, adds it.\n\n" : ""
  if (question.status === "answered")
    return forSubagent(`# Question Answered\n\n${asked} was answered by the human.\n\n## Answer\n\n${question.answer}\n\n${unadded}Continue from here; do not ask again.`, question.subagent?.title)
  return forSubagent(`# Question Dismissed\n\n${asked} was dismissed by the human without an answer. Decide yourself or ask differently.`, question.subagent?.title)
}

export class QuestionStore extends JsonStore<Question[]> {
  private items: Question[] = []

  private async refresh() {
    const stored = (await this.readRaw()) ?? []
    const thinking = thinkingSet()
    this.items = stored.map((q) => ({ ...q, thinking: thinking.has(q.id), delivered: q.delivered ?? true }))
  }

  list(): Promise<Question[]> {
    return this.exclusive(async () => {
      await this.refresh()
      return this.items.toSorted((a, b) => b.askedAt - a.askedAt)
    })
  }

  get(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      return this.items.find((q) => q.id === id)
    })
  }

  undelivered() {
    return this.exclusive(async () => {
      await this.refresh()
      return this.items.filter((q) => (q.status === "answered" || q.status === "dismissed") && !q.delivered)
    })
  }

  markDelivered(id: string) {
    return this.exclusive(async () => {
      await this.refresh()
      const question = this.items.find((q) => q.id === id)
      if (!question || question.delivered) return
      question.delivered = true
      await this.save()
    })
  }

  /** Stores a question and returns it at once. The answer reaches the agent as a message (see `index.ts`), not as a result of this call. */
  async ask(input: Pick<Question, "sessionID" | "agent" | "subagent" | "branch" | "question" | "context" | "options" | "multiple" | "wish">): Promise<Question> {
    const question: Question = {
      ...input,
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      status: "pending",
      answer: null,
      askedAt: Date.now(),
      answeredAt: null,
      thinking: false,
      delivered: false,
      thread: [],
    }
    await this.exclusive(async () => {
      await this.refresh()
      this.items.push(question)
      // Only what is over and sent makes room: a waiting question or an unsent answer must not vanish.
      const over = this.items.filter((q) => q.status !== "pending" && q.delivered)
      const gone = new Set(over.slice(0, Math.max(0, this.items.length - KEEP)))
      this.items = this.items.filter((q) => !gone.has(q))
      await this.save()
    })
    return question
  }

  close(id: string, outcome: Outcome) {
    return this.exclusive(async () => {
      await this.refresh()
      const question = this.items.find((q) => q.id === id)
      if (!question || question.status !== "pending") return undefined
      question.status = outcome.status
      question.answer = outcome.status === "answered" ? outcome.answer : null
      if (outcome.status === "answered" && outcome.wished) question.wished = true
      question.answeredAt = Date.now()
      question.thinking = false
      question.delivered = false
      thinkingSet().delete(id)
      await this.save()
      return { question }
    })
  }

  addMessage(id: string, message: Message) {
    return this.exclusive(async () => {
      await this.refresh()
      const question = this.items.find((q) => q.id === id)
      if (!question) return undefined
      question.thread.push(message)
      await this.save()
      return question
    })
  }

  async setThinking(id: string, thinking: boolean) {
    if (thinking) thinkingSet().add(id)
    else thinkingSet().delete(id)
  }

  clear() {
    return this.exclusive(async () => {
      await this.refresh()
      const count = this.items.length
      this.items = []
      await this.save()
      return count
    })
  }

  private save() {
    return this.persist(this.items)
  }
}
