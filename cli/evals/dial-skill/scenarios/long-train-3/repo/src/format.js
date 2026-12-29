export const thousands = (number) => number.toLocaleString('en-GB')

export const pounds = (pence) => `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
