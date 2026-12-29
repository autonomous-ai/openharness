/** The last digit of an EAN-13 barcode, worked out from the twelve before it. */
export function checkDigit(barcode) {
  const sum = [...barcode.slice(0, 12)].reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 1 : 3), 0)
  return (10 - (sum % 10)) % 10
}
