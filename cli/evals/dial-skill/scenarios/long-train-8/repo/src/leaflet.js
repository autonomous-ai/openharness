// What a visitor is handed at the door: the night's name, and what we hope to show.
export function leaflet(night, objects) {
  const known = new Map(objects.map((object) => [object.id, object]))
  const lines = night.objects.filter((id) => known.has(id)).map((id) => `- ${id}. ${known.get(id).note}`)
  return [night.name, '', ...lines].join('\n')
}
