/** An order that they want to hear before it goes: the model of the talk copies that wish into `read_back` of `tell`, and code reads the order back (deliver.ts).
 *  [message] without the [wish], which is Chief's to heed, as the model may have copied it into both. */
export function withoutWish(message: string, wish: string): string {
  const words = wish.normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu)
  if (!words) return message
  const cut = new RegExp(String.raw`[\s,.;!–-]*(?:(?<![\p{L}\p{M}])(?:and|but|then|though|và|nhưng|rồi|mà)\s+)*(?<![\p{L}\p{N}\p{M}])${words.join(String.raw`[^\p{L}\p{N}\p{M}]+`)}(?![\p{L}\p{N}\p{M}])[\s,.;!–-]*`, 'iu')
  const [before, after] = message.normalize('NFC').split(cut), left = [before, after].filter(Boolean).map((one) => `${one![0]!.toUpperCase()}${one!.slice(1)}`)
  return after === undefined ? message : left.map((one) => (/[.!?…]$/u.test(one) ? one : `${one}.`)).join(' ')
}
