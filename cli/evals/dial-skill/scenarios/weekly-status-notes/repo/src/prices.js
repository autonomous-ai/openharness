// A stay's price in cents: the nightly rate of each night, plus the city tax per guest per night where the city has one.
export const CITY_TAX = { porto: 300, lisbon: 400, krakow: 0, ljubljana: 313 }

export function stayPrice({ hostel, nights, guests }) {
  const beds = nights.reduce((sum, night) => sum + night.rate, 0) * guests
  const tax = (CITY_TAX[hostel] ?? 0) * nights.length * guests
  return { beds, tax, total: beds + tax }
}
