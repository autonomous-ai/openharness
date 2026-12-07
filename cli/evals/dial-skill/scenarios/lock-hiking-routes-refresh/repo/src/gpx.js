/** The walk a GPX file holds: its name and its track points, each `[lat, lon, ele]`. */
export function parseGpx(xml) {
  const name = /<name>([^<]*)<\/name>/.exec(xml)?.[1]?.trim()
  const points = [...xml.matchAll(/<trkpt lat="([-\d.]+)" lon="([-\d.]+)">\s*<ele>([-\d.]+)<\/ele>/g)]
    .map(([, lat, lon, ele]) => [Number(lat), Number(lon), Number(ele)])
  if (points.length < 2) throw new Error('no track in this file: a walk needs at least two track points')
  return { name: name ?? 'Unnamed walk', points }
}
