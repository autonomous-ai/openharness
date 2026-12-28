import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { monitor } from './chief-live.js'

test('only the local tab can receive the private stream, cancel closes the devices connection', async t => {
  let opened = 0
  const closed = Promise.withResolvers<void>()
  const {server,address,key} = await monitor(async (_dir,message,write,{signal}) => {
    assert.deepEqual(message,{type:'chiefTrace',standby:true})
    opened++
    write(Buffer.from('{"stage":"connected"}\n'))
    await new Promise<void>(done => signal.addEventListener('abort',() => done(),{once:true}))
    closed.resolve()
    return true
  })
  t.after(() => {server.closeAllConnections();server.close()})
  const page = await fetch(address)
  assert.equal(page.headers.get('cache-control'),'no-store')
  assert.ok(!(await page.text()).includes(key))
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
  await closed.promise
})
