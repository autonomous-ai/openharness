// A Lanebuoy booking as we keep it. A booking is late when it was paid after its session ended (docs/fees.md).
export function fromLanebuoy(raw) {
  if (raw?.object !== 'booking') throw new Error('not a Lanebuoy booking')
  const endsAt = Date.parse(raw.session.ends_at)
  const paidAt = raw.paid_at === null ? null : Date.parse(raw.paid_at)
  return {
    id: raw.id,
    lane: raw.lane,
    member: raw.member,
    startsAt: Date.parse(raw.session.starts_at),
    endsAt,
    cancelled: raw.status === 'cancelled',
    paidAt,
    late: paidAt !== null && paidAt > endsAt,
  }
}
