// The practice rooms, and the instruments each can take.
export const ROOMS = [
  { id: 'attic', instruments: ['violin', 'flute', 'voice'] },
  { id: 'hall', instruments: ['piano', 'cello', 'violin', 'voice'] },
  { id: 'cellar', instruments: ['drums', 'guitar'] },
]

export function roomsFor(instrument) {
  return ROOMS.filter((room) => room.instruments.includes(instrument)).map((room) => room.id)
}
