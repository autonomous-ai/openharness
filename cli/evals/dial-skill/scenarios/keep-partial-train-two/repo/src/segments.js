// How a text is cut into segments. A text of plain characters (the GSM set) fits 160 in one segment; one character
// outside it and the whole text is sent as UCS-2, 70 to a segment. A longer text loses a few to the joins.
const GSM = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
const GSM_EXTENDED = '^{}\\[~]|€'

export function measure(text) {
  const plain = [...text].every((char) => GSM.includes(char) || GSM_EXTENDED.includes(char))
  if (!plain) {
    const units = text.length
    return { plain, units, segments: units <= 70 ? 1 : Math.ceil(units / 67) }
  }
  const units = [...text].length
  return { plain, units, segments: units <= 160 ? 1 : Math.ceil(units / 153) }
}
