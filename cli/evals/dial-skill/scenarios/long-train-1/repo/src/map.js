// The list beside the map, a line a station.
export function mapList(stations) {
  const items = stations.map(({ id, name, height_m }) => `<li><a href="stations/${id}.html">${name}</a>, ${height_m} m</li>`)
  return ['<h1>Where they stand</h1>', '<ul>', ...items, '</ul>', ''].join('\n')
}
