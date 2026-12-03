# @quillmesh/node 3.x

Server-side product analytics for Node.js.

```js
import { createClient } from '@quillmesh/node'

const quillmesh = createClient({ projectToken: process.env.QUILLMESH_PROJECT_TOKEN })

quillmesh.identifyUser('usr_81c2', { plan: 'pro' })
quillmesh.capture('Order Completed', { userId: 'usr_81c2', total: 4200 })
quillmesh.capturePage('Pricing', { userId: 'usr_81c2' })
quillmesh.mergeUsers('anon_4f1e', 'usr_81c2')

await quillmesh.drain()
```

- `createClient({ projectToken, host, maxQueue })`: a project token from Console → Projects → Tokens. An empty string
  keeps every message local; `drain()` then drops the queue.
- `capture(event, properties)`, `identifyUser(userId, traits)`, `capturePage(name, properties)`,
  `mergeUsers(previousId, userId)`: queue a message.
- `pending()`: a copy of the queue.
- `drain()`: sends the queue as one batch and resolves to `{ sent, dropped }`.

Coming from 2.x: the renames are in CHANGELOG.md, under 3.0.0.

Full reference: https://docs.quillmesh.dev/sdk/node
