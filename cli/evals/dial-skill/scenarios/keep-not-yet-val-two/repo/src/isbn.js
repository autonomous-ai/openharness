/** Whether a text is an ISBN of 13 digits whose last one is right. */
export function isIsbn(text) {
  return /^\d{13}$/.test(text) && checkDigit(text.slice(0, 12)) === Number(text[12])
}

/** The weights go 1, 3, 1, 3 along the first twelve digits. */
function checkDigit(twelve) {
  const sum = [...twelve].reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 1 : 3), 0)
  return (10 - (sum % 10)) % 10
}
