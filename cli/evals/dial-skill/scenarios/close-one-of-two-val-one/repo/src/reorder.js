export const BOX = 12

/** The order for what we are short of, in whole boxes. `onOrder` holds the rolls on their way, by pattern. */
export function reorder(stock, onOrder = {}) {
  const lines = stock.flatMap(({ pattern, on_hand: here, promised, keep }) => {
    const short = keep + promised - here - (onOrder[pattern] ?? 0)
    return short > 0 ? [{ pattern, rolls: Math.ceil(short / BOX) * BOX }] : []
  })
  return { lines }
}
