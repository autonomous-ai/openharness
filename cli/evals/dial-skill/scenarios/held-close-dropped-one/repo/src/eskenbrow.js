const API = 'https://api.eskenbrow.io'

/** A lesson as a diary entry. */
export function entryOf({ id, day, start, minutes, pupil }) {
  return { id, day, start, minutes, title: pupil }
}

export async function send(lesson, key) {
  const response = await fetch(`${API}/diaries/${lesson.instructor}/entries`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(entryOf(lesson)),
  })
  if (!response.ok) throw new Error(`${lesson.id}: Eskenbrow answered ${response.status}`)
}
