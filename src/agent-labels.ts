import { JsonStore } from "./json-store.js"

/**
 * The role the human shows an agent as, by session. It is a name and a symbol only: the agent gets no instructions, limits or
 * copy from it, unlike the role it was started with (see AgentRoleStore).
 */
export class AgentLabelStore extends JsonStore<Record<string, string>> {
  private async read() {
    const stored = await this.readRaw()
    return stored && typeof stored === "object" ? { ...stored } : {}
  }

  all() {
    return this.exclusive(() => this.read())
  }

  /** Sets or takes away a label, and forgets those of agents that have no name any more. */
  set(sessionID: string, label: string | undefined, names: Record<string, string>) {
    return this.exclusive(async () => {
      const kept = Object.fromEntries(Object.entries(await this.read()).filter(([id]) => names[id] && id !== sessionID))
      await this.persist(label ? { ...kept, [sessionID]: label } : kept)
    })
  }
}
