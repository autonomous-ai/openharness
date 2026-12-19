export const pounds = (amount) => `£${Number(amount).toFixed(2)}`

// What `quantity` of something costs, to the penny.
export const priceOf = (price, quantity) => Math.round(price * quantity * 100) / 100
