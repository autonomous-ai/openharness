// Frost, by the air temperature of a reading.
const FROST_C = 0

export const isFrost = (row) => row.temp_c !== null && row.temp_c < FROST_C
export const frosts = (rows) => rows.filter(isFrost).length
