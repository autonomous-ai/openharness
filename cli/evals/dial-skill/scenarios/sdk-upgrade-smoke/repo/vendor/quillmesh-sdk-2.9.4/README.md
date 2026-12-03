# @quillmesh/node 2.x

Server-side product analytics for Node.js.

```js
import { createClient } from '@quillmesh/node'

const quillmesh = createClient({ writeKey: process.env.QUILLMESH_WRITE_KEY })

quillmesh.identify('usr_81c2', { plan: 'pro' })
quillmesh.track('Order Completed', { userId: 'usr_81c2', total: 4200 })
quillmesh.page('Pricing', { userId: 'usr_81c2' })
quillmesh.alias('anon_4f1e', 'usr_81c2')

await quillmesh.flush()
```

- `createClient({ writeKey, host, maxQueue })`: `writeKey` from your project's settings in the console. An empty
  string keeps every message local; `flush()` then drops the queue.
- `track(event, properties)`, `identify(userId, traits)`, `page(name, properties)`, `alias(previousId, userId)`: queue
  a message.
- `pending()`: a copy of the queue.
- `flush()`: sends the queue as one batch and resolves to `{ sent, dropped }`.

Full reference: https://docs.quillmesh.dev/sdk/node/v2

2.x gets security fixes until 2027-06-30. Moving to 3.x: see the 3.0.0 notes in the 3.x package's CHANGELOG.
