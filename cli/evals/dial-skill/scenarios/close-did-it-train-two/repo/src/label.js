// A flour's label, line by line as Wexcombrel prints it.
function label(flour) {
  return [
    'THISTLEQUERN MILL',
    flour.name,
    ...(flour.organic ? ['Organic, licence TQM 118'] : []),
    `Ingredients: ${flour.grain.toUpperCase()}`,
    `${flour.grams / 1000} kg`,
  ].join('\n')
}

module.exports = { label }
