/** Our bank accounts by their id (hl-current, …), each with its Purseloam account id, currency and locale. */
export function createAccountStore(accounts = []) {
  const byId = new Map(accounts.map((account) => [account.id, { ...account }]))
  return {
    get(id) {
      return byId.get(id)
    },
  }
}
