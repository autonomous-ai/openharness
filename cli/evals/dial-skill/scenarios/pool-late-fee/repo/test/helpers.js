// A Lanebuoy booking as the API returns it, with what a test changes.
export function lanebuoyBooking(change = {}) {
  return {
    id: 'lbk_4Hq8Rw2Tn6',
    object: 'booking',
    lane: 3,
    member: 'PH-0291',
    session: { starts_at: '2026-12-10T07:00:00Z', ends_at: '2026-12-10T08:00:00Z' },
    status: 'booked',
    paid_at: '2026-12-09T18:12:40Z',
    ...change,
  }
}
