// The shop's Quillmesh client. Without QUILLMESH_WRITE_KEY (unit tests, local runs) the SDK keeps events in memory and
// sends nothing.
import { createClient } from '../../vendor/quillmesh-sdk-2.9.4/index.js'

export function connect(key) {
  return createClient({ writeKey: key })
}

export const qm = connect(process.env.QUILLMESH_WRITE_KEY ?? '')
