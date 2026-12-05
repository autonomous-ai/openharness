/** Members or tools by id, read-only: the desk never changes them. */
export function createDirectory(list = []) {
  const byId = new Map(list.map((entry) => [entry.id, entry]))
  return {
    get(id) {
      return byId.get(id)
    },
  }
}
