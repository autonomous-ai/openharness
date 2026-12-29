import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { monitor } from './chief-live.js'

test('only the local tab can receive the private stream, cancel closes the devices connection', async t => {
  let opened = 0
  let disconnect!: () => void
  const closed = new Promise<void>(resolve => { disconnect = resolve })
  const {server,address,key} = await monitor(async (_dir,message,write,{signal}) => {
    assert.deepEqual(message,{type:'chiefTrace',standby:true})
    opened++
    write(Buffer.from('{"stage":"connected"}\n'))
    await new Promise<void>(done => signal.addEventListener('abort',() => done(),{once:true}))
    disconnect()
    return true
  })
  t.after(() => {server.closeAllConnections();server.close()})
  const page = await fetch(address)
  assert.equal(page.headers.get('cache-control'),'no-store')
  const html = await page.text()
  assert.ok(!html.includes(key))
  assert.doesNotMatch(html, /<details|['"]details['"]|<summary/)
  assert.match(html,/grid-template-columns:\s*repeat\(4,/)
  for (const title of ['Input','Chief','Output','Decisions']) assert.ok(html.includes("'" + title + "'"))
  const authorization = 'Bearer '+key
  for(const headers of [new Headers(),new Headers({authorization,origin:'https://example.org'}),new Headers({authorization:'Bearer other'})]){
    assert.equal((await fetch(address+'live',{method:'POST',headers})).status,403)
  }
  assert.equal(opened,0)
  const stream = await fetch(address+'live',{method:'POST',headers:{authorization}})
  const reader = stream.body!.getReader()
  assert.equal(new TextDecoder().decode((await reader.read()).value),'{"stage":"connected"}\n')
  assert.equal(opened,1)
  await reader.cancel()
  await closed
})
