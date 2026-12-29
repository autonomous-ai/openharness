// The marshals' list: one line a person and point, in the order they were put down.
export function marshalList(marshals) {
  return marshals.map((m) => `${m.name.padEnd(16)}${m.point.padEnd(16)}${m.from} to ${m.to}`).join('\n')
}
