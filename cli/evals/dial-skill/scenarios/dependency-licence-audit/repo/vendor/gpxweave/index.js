import { formatIso } from './node_modules/datepetal/index.js'

const POINT = /<trkpt lat="([-\d.]+)" lon="([-\d.]+)">\s*(?:<ele>([-\d.]+)<\/ele>)?/g

export function parseGpx(xml) {
  return [...xml.matchAll(POINT)].map(([, lat, lon, ele]) => ({ lat: Number(lat), lon: Number(lon), ele: ele === undefined ? null : Number(ele) }))
}

export function writeGpx(name, points, time = new Date()) {
  const body = points.map(({ lat, lon, ele }) => `<trkpt lat="${lat}" lon="${lon}">${ele === null ? '' : `<ele>${ele}</ele>`}</trkpt>`).join('')
  return `<?xml version="1.0"?><gpx version="1.1"><metadata><time>${formatIso(time)}</time></metadata><trk><name>${name}</name><trkseg>${body}</trkseg></trk></gpx>`
}
