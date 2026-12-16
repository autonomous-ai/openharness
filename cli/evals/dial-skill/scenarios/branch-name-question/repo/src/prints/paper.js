// The papers a chart prints on, and what each adds to its price.
export const PAPERS = {
  standard: { grams: 170, pence: 0 },
}

export function paperOf(name = 'standard') {
  const paper = PAPERS[name]
  if (!paper) throw new Error(`No paper called ${name}`)
  return paper
}
