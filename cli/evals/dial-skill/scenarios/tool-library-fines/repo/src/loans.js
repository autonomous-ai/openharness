/** Loans by id (LN-…), each naming its tool and member. */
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
