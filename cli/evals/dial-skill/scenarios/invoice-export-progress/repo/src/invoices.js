// A Ledgerhaugh invoice as a row of the accountant's export. Ledgerhaugh gives amounts in pence.

export const HEADER = ['number', 'issued', 'customer', 'description', 'net', 'vat', 'gross']

export const pounds = (pence) => (pence / 100).toFixed(2)

export function exportRow({ number, issued, customer, description, net, vat, gross }) {
  return [number, issued, customer, description, pounds(net), pounds(vat), pounds(gross)]
}
