// Gives every item a reorder point: lace sells in ones and twos, so it reorders later than the heavier weights.
export function up(db) {
  for (const item of db.items) item.reorder_at ??= item.weight === 'lace' ? 4 : 6
}
