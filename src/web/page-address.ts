/**
 * What the board page takes from its address. Served on OpenCode's own port (`base` is set), a link chooses nothing about
 * where the page talks to or what it signs in with, so what is typed there, such as a git host token, reaches that server.
 * The development page may name another server, or show sample data.
 */
export function pageAddress(base: string | undefined, search: string) {
  const query = new URLSearchParams(search)
  const development = (name: string) => (base ? null : query.get(name))
  return {
    sample: !!development("sample"),
    server: development("server"),
    password: development("password") ?? "",
    directory: query.get("directory"),
  }
}
