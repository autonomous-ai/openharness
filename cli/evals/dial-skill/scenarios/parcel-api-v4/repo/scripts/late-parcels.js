// npm run late-parcels: prints the parcels that missed their delivery date.
import { findLateParcels } from '../src/jobs/late-parcels.js'
import { createParcelbraeClient } from '../src/parcelbrae/client.js'

const parcelbrae = createParcelbraeClient({ apiKey: process.env.PARCELBRAE_API_KEY })
const late = await findLateParcels({ parcelbrae }, new Date().toISOString().slice(0, 10))
if (late.length === 0) console.log('No late parcels.')
for (const parcel of late) console.log(`${parcel.ref}  ${parcel.tracking_no}  due ${parcel.eta}`)
