// Free beds for a stay: a bed is free only if it is free every night of the stay.
export function freeBeds(beds, bookings, nights) {
  const taken = new Set(bookings.filter((booking) => nights.includes(booking.night)).map((booking) => booking.bed))
  return beds.filter((bed) => !taken.has(bed))
}
