/** A patron's loans by our loan id (L-…), each with its Bindloom loan id. */
export function createLoanStore(loans = []) {
  const byId = new Map(loans.map((loan) => [loan.id, { ...loan }]))
  return {
    all() {
      return [...byId.values()]
    },
    get(id) {
      return byId.get(id)
    },
    update(id, changes) {
      const loan = byId.get(id)
      if (!loan) throw new Error(`no loan ${id}`)
      return Object.assign(loan, changes)
    },
  }
}
