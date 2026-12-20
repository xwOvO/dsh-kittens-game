import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createService, endpoint } from '../host/service.js'
import { storeAt } from '../host/storage.js'
import { integration, source } from './source.mjs'

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-kittens-game-'))
  t.after(() => rmSync(dir, {recursive:true,force:true}))
  return dir
}

async function rpc(service, payload, ok = true) {
  const response = await service.fetch(new Request('http://localhost/api/' + endpoint, {
    method:'POST', headers:{ 'content-type':'application/json' },
    body: JSON.stringify({type:'client-request', rpcId:'1', method:endpoint, payload:{after:'', ...payload}})
  }))
  const body = await response.json()
  assert.equal(body.type, 'server-response')
  assert.equal(body.rpcId, '1')
  assert.equal(body.result.ok, ok, body.result.error?.message)
  if (!ok) return body.result.error.message
  assert.ok(body.result.value.cursor)
  return body.result.value
}

// Worker-level integration: these calls use the real Kittens Game engine and
// the real worker thread. Game-free service, storage and protocol tests live
// in storage.test.mjs, rpc.test.mjs and protocol.test.mjs.

test('Worker retries after binding, serializes concurrent calls and recovers progress on restart', integration, async t => {
  const dir = folder(t)
  const store = storeAt(dir)
  const run = createService({dir})
  try {
    assert.match(await rpc(run,{op:'state'},false), /未连接/)
    store.bind({...source,digest:'0'.repeat(64)})
    assert.match(await rpc(run,{op:'state'},false), /变化/)
    assert.equal(existsSync(join(dir,'current.json')), false)
    store.bind(source)
    const initial = await rpc(run,{op:'state'})
    const {generation} = initial.state
    assert.equal(initial.generation,undefined)
    assert.equal(initial.state.tick,undefined)
    await Promise.all(Array.from({length:13}, () => rpc(run,{op:'act',id:'gather',generation})))
    const first = await run.agent.inspect('Bonfire')
    assert.equal(first.revision,13)
    assert.equal(first.save,undefined)
    const other = createService({dir})
    try { assert.match(await rpc(other,{op:'state'},false), /另一实例/) }
    finally { await other.close() }
    await run.agent.propose({...first,id:'gather'})
    const {proposal} = (await rpc(run,{op:'state'})).state
    await rpc(run,{op:'review',token:proposal.token,accept:true,generation})
  } finally { await run.close() }
  assert.equal(existsSync(join(dir,'writer.lock')), false)
  const next = createService({dir})
  try {
    // The engine unlocks new resource rows in its first unpaused tick.
    let current = await next.agent.inspect('Bonfire')
    for (let i=0; i<20 && !current.resources.some(r => r.id === 'catnip'); i++) {
      await delay(50)
      current = await next.agent.inspect('Bonfire')
    }
    assert.equal(current.resources.find(r => r.id === 'catnip')?.value,14)
    assert.equal(current.revision,0)
  } finally { await next.close() }
})
