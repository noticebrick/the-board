/** The error every board method can answer with: its message is written for the person at the board. */
export const REFUSED = "refused"

const noData = { type: "object", properties: {}, additionalProperties: false } as const

type WithRefusal<M> = { readonly [K in keyof M]: M[K] & { readonly errors: { readonly [REFUSED]: typeof noData } } }

/** OpenCode passes on only the errors a method declares, and reports any other one as an internal error without its message. */
export const withRefusal = <const M extends Record<string, object>>(methods: M) =>
  Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, { ...method, errors: { [REFUSED]: noData } }])) as WithRefusal<M>

export const errorText = (error: unknown): string => {
  const text = (error as { message?: unknown } | null | undefined)?.message
  return typeof text === "string" && text ? text : String(error)
}

/** Handlers whose thrown errors reach the caller with their message. */
export function refusing<H extends Record<string, (input: any, context: any) => Promise<any>>>(handlers: H): H {
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      async (input: unknown, context: { error: (type: string, message: string, data: object) => unknown }) => {
        try {
          return await handler(input, context)
        } catch (error) {
          return context.error(REFUSED, errorText(error), {})
        }
      },
    ]),
  ) as H
}

/** What the server wrote for the person, out of the body of a failed call. */
export function refusalIn(body: string): string | undefined {
  try {
    const error = JSON.parse(body) as { type?: unknown; message?: unknown } | null
    return error?.type === REFUSED && typeof error.message === "string" ? error.message : undefined
  } catch {
    return undefined
  }
}
