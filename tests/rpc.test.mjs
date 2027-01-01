import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Worker } from 'node:worker_threads'
import { createService, endpoint } from '../host/service.js'
import { createUpdates } from '../host/updates.js'
import { receiveFrame } from '../client/patch.js'
import { installConnection } from '@deepseek-ai/dsh-client-connection/client'
import { simulatedSession } from './simulated-session.mjs'

// RPC tests use the real service and update protocol with a simulated worker.
// They verify envelope validation, correlation, failure recovery and close
// semantics without loading Kittens Game or writing to a real save directory.

function envelope(payload, rpcId = 'r1') {
  return { type:'client-request', rpcId, method:endpoint, payload: { after:'', ...payload } }
}

function post(service, body, { method='POST', contentType='application/json' } = {}) {
  const init = { method, headers: contentType ? { 'content-type': contentType } : {} }
  if (method !== 'GET') init.body = typeof body === 'string' ? body : JSON.stringify(body)
  return service.fetch(new Request('http://localhost/api/' + endpoint, init))
}

const settle = () => new Promise(resolve => setImmediate(resolve))
async function until(predicate) {
  for (let i = 0; i < 50; i++) { if (predicate()) return; await settle() }
  assert.fail('condition was not reached')
}

// Drive the real DSH Connection RPC caller and its response validator with a
// supplied HTTP fetch. This is the path a browser uses; unit tests must not
// replace it with a weaker check of the raw plugin JSON.
function connectionRpc(doFetch) {
  let connection
  installConnection({ provide(name, value) { assert.equal(name, 'connection'); connection = value } },
    { transport: { fetch: doFetch } })
  return connection.rpc
}
function serviceRpc(service) {
  return connectionRpc(async (input, init) => service.fetch(new Request('http://localhost/' + input, init)))
}

class ManualWorker extends EventEmitter {
  constructor() { super(); this.messages = [] }
  postMessage(message) { this.messages.push(message) }
  reply(index, value) { this.emit('message', { seq:this.messages[index].seq, value }) }
  error(index, message) { this.emit('message', { seq:this.messages[index].seq, error:message }) }
}

class SimulatedUpdatesWorker extends EventEmitter {
  constructor(session) { super(); this.session = session; this.updates = createUpdates(session) }
  postMessage(message) {
    queueMicrotask(() => {
      try {
        let value
        if (message.op === 'close') return this.emit('exit', 0)
        if (message.op === 'request') value = this.updates.request(message.payload)
        else if (message.op === 'inspect') value = { kind:'inspect', tab:message.payload }
        else if (message.op === 'propose') value = { pending:true, id:message.payload.id }
        else throw new Error('未知的宿主操作')
        this.emit('message', { seq:message.seq, value })
      } catch (error) { this.emit('message', { seq:message.seq, error:error.message }) }
    })
  }
}

test('RPC rejects malformed envelopes before waking the worker', async () => {
  let created = 0
  const service = createService({ dir:'simulated', workerFactory: () => { created++; throw new Error('must not spawn') } })
  const valid = envelope({ op:'state' })
  const requests = [
    post(service, undefined, { method:'GET' }),
    post(service, valid, { contentType:'text/plain' }),
    post(service, '{not json'),
    post(service, { ...valid, type:'server-response' }),
    post(service, { ...valid, method:'another' }),
    post(service, { ...valid, rpcId:7 }),
    post(service, { ...valid, payload:{ op:'state' } }),
    post(service, { ...valid, payload:{ op:'state', after:7 } })
  ]
  for (const response of await Promise.all(requests)) assert.equal(response.status, 400)
  assert.equal(created, 0)
  await service.close()
  const closed = await post(service, valid)
  assert.equal(closed.status, 200)
  assert.equal((await closed.json()).result.ok, false)
  assert.match((await post(service, valid).then(r => r.json())).result.error.message, /已关闭/)
  await service.close()
})

test('game Worker starts without host credentials or Node launch arguments', async t => {
  const key = 'KITTENS_TEST_CREDENTIAL_' + process.pid
  process.env[key] = 'synthetic-private-value'
  t.after(() => { delete process.env[key] })
  const service = createService({dir:'simulated', workerFactory:options => {
    assert.ok(Object.keys(options.env).length === 0)
    assert.deepEqual(options.execArgv,[])
    assert.deepEqual(options.workerData,{dir:'simulated',source:undefined})
    return new Worker(`
      const {parentPort} = require('node:worker_threads')
      parentPort.on('message', ({op,seq}) => {
        if (op === 'close') parentPort.close()
        else parentPort.postMessage({seq,value:Object.hasOwn(process.env,'${key}')})
      })
    `,{...options,eval:true})
  }})
  t.after(() => service.close())
  assert.equal(await service.agent.inspect('Bonfire'),false)
})

test('RPC correlates out-of-order replies, surfaces worker errors and keeps rpc ids', async () => {
  let worker
  const service = createService({ dir:'simulated', workerFactory: ({workerData:{dir}}) => {
    assert.equal(dir,'simulated')
    return (worker = new ManualWorker())
  } })
  const first = post(service, envelope({ op:'state' }, 'a'))
  const second = post(service, envelope({ op:'state', after:'old' }, 'b'))
  await until(() => worker?.messages.length === 2)
  assert.deepEqual(worker.messages.map(m => m.seq), [1, 2])
  worker.reply(1, { cursor:'c2', state:{ tab:'Bonfire' } })
  worker.reply(0, { cursor:'c1', state:{ tab:'Bonfire' } })
  const [one, two] = await Promise.all([first, second])
  const [bodyOne, bodyTwo] = await Promise.all([one.json(), two.json()])
  assert.equal(one.headers.get('cache-control'), 'no-store')
  assert.deepEqual(bodyOne, { type:'server-response', rpcId:'a', result:{ ok:true, value:{ cursor:'c1', state:{ tab:'Bonfire' } } } })
  assert.equal(bodyTwo.rpcId, 'b')
  assert.equal(bodyTwo.result.value.cursor, 'c2')

  const failing = post(service, envelope({ op:'state' }, 'c'))
  await until(() => worker?.messages.length === 3)
  worker.error(2, '模拟引擎错误')
  const failed = await (await failing).json()
  assert.equal(failed.rpcId, 'c')
  assert.deepEqual(failed.result, { ok:false, error:{ code:'kittens/request', message:'模拟引擎错误', details:{} } })

  const inspected = service.agent.inspect('Bonfire')
  await until(() => worker?.messages.length === 4)
  assert.deepEqual(worker.messages[3].payload, 'Bonfire')
  worker.reply(3, { schema:1, tab:'Bonfire' })
  assert.deepEqual(await inspected, { schema:1, tab:'Bonfire' })
  const proposed = service.agent.propose({ id:'gather', reason:'test' })
  await until(() => worker?.messages.length === 5)
  assert.equal(worker.messages[4].op, 'propose')
  assert.deepEqual(worker.messages[4].payload, { id:'gather', reason:'test' })
  worker.reply(4, { pending:true })
  assert.deepEqual(await proposed, { pending:true })

  const closing = service.close()
  await until(() => worker?.messages.length === 6)
  assert.deepEqual(worker.messages[5], { op:'close' })
  worker.emit('exit', 0)
  await closing
})

test('a setup failure exposes only the pinned ZIP revision, even with older worker metadata', async () => {
  const worker = new ManualWorker()
  const service = createService({dir:'simulated', workerFactory: () => worker})
  const pending = post(service, envelope({op:'state'}))
  await until(() => worker.messages.length === 1)
  const setup = {directory:'plugin/kittens', commit:'a'.repeat(40)}
  worker.emit('message', {seq:1, error:'GitHub unavailable', setup})
  const body = await (await pending).json()
  assert.equal(body.result.ok, false)
  assert.equal(body.result.error.setup, undefined, 'setup must not be a top-level error field')
  assert.deepEqual(body.result.error.details.setup, {commit:setup.commit})
  const closing = service.close()
  worker.emit('exit', 0)
  await closing
})

test('ZIP recovery bypasses cold initialization and does not forward archive bytes to game requests', async () => {
  const worker = new ManualWorker()
  const service = createService({dir:'simulated',workerFactory:()=>worker,getSchedule:()=>undefined})
  const rpc = serviceRpc(service)
  const malformed = await rpc.call('/api',endpoint,{op:'importSource',after:'',zip:null})
  assert.equal(malformed.ok,false)
  assert.equal(worker.messages.length,0)
  const pending = rpc.call('/api',endpoint,{op:'importSource',after:'',zip:'YWJj',pane:'1-2'})
  await until(() => worker.messages.length === 1)
  assert.equal(worker.messages[0].op,'importSource')
  assert.equal(worker.messages[0].payload,'YWJj')
  worker.reply(0,undefined)
  await until(() => worker.messages.length === 2)
  assert.equal(worker.messages[1].op,'init')
  worker.reply(1,undefined)
  await until(() => worker.messages.length === 3)
  assert.deepEqual(worker.messages[2].payload,{op:'state',after:'',pane:'1-2'})
  worker.reply(2,{cursor:'c1',state:{}})
  assert.equal((await pending).ok,true)
  const closing = service.close()
  worker.emit('exit',0)
  await closing
})

test('the real DSH Connection validator keeps setup details and rejects the old shape', async () => {
  const worker = new ManualWorker()
  const service = createService({ dir:'simulated', workerFactory: () => worker })
  const rpc = serviceRpc(service)
  const pending = rpc.call('/api', endpoint, { op:'state', after:'' })
  await until(() => worker.messages.length === 1)
  const setup = {commit:'a'.repeat(40)}
  worker.emit('message', {seq:worker.messages[0].seq, error:'GitHub unavailable', setup})
  const result = await pending
  assert.deepEqual(result, { ok:false, error:{ code:'kittens/request', message:'GitHub unavailable', details:{ setup } } })
  assert.equal(Object.hasOwn(result.error, 'setup'), false)
  const closing = service.close()
  worker.emit('exit', 0)
  await closing

  // The pre-fix envelope had error.setup but no details. DSH drops it and
  // the browser shows only its generic response-validation failure.
  const oldRpc = connectionRpc(async (_, init) => {
    const request = JSON.parse(init.body)
    return Response.json({ type:'server-response', rpcId:request.rpcId,
      result:{ ok:false, error:{ code:'kittens/request', message:'GitHub unavailable', setup } } })
  })
  await assert.rejects(oldRpc.call('/api', endpoint, { op:'state', after:'' }),
    /connection: invalid server-response failure/)
})

test('worker crashes reject pending RPCs and the next call starts a new worker', async () => {
  const workers = []
  const service = createService({ dir:'simulated', workerFactory: () => { const w = new ManualWorker(); workers.push(w); return w } })
  const one = post(service, envelope({ op:'state' }, '1'))
  await until(() => workers[0]?.messages.length === 1)
  workers[0].emit('error', new Error('worker crashed: synthetic-private-value'))
  const bodyOne = await (await one).json()
  assert.equal(bodyOne.result.ok, false)
  assert.equal(bodyOne.result.error.message, '游戏线程异常退出')
  workers[0].emit('exit', 1)
  await settle()

  const two = post(service, envelope({ op:'state' }, '2'))
  await until(() => workers.length === 2 && workers[1]?.messages.length === 1)
  workers[1].reply(0, { cursor:'c2', state:{} })
  assert.equal((await (await two).json()).result.value.cursor, 'c2')

  const three = post(service, envelope({ op:'state' }, '3'))
  await until(() => workers[1]?.messages.length === 2)
  workers[1].emit('exit', 1)
  const bodyThree = await (await three).json()
  assert.equal(bodyThree.result.ok, false)
  assert.match(bodyThree.result.error.message, /游戏线程已退出/)
  await settle()
  const four = post(service, envelope({ op:'state' }, '4'))
  await until(() => workers.length === 3 && workers[2]?.messages.length === 1)
  workers[2].reply(0, { cursor:'c4', state:{} })
  assert.equal((await (await four).json()).result.value.cursor, 'c4')

  const closing = service.close()
  await until(() => workers[2]?.messages.length === 2)
  workers[2].emit('exit', 0)
  await closing
})

test('a simulated RPC worker drives the real client state protocol end to end', async () => {
  const session = simulatedSession({ resources: 32 })
  const worker = new SimulatedUpdatesWorker(session)
  const service = createService({ dir:'simulated', workerFactory: () => worker })
  let frame = null, seq = 0
  async function call(payload) {
    const response = await post(service, envelope({ after:frame?.cursor || '', ...payload }, String(++seq)))
    const body = await response.json()
    assert.equal(body.result.ok, true, body.result.error?.message)
    frame = receiveFrame(frame, JSON.parse(JSON.stringify(body.result.value)))
    assert.deepEqual(frame.state, JSON.parse(JSON.stringify(session.state(payload.view || {}))))
    return body.result.value
  }
  await call({ op:'state' })
  session.tick()
  worker.updates.advance()
  const ticked = await call({ op:'state' })
  assert.ok(ticked.delta)
  assert.equal(ticked.state, undefined)
  const acted = await call({ op:'act', view:{ focus:'resource-1' } })
  assert.ok(acted.delta || acted.state)
  await call({ op:'state', view:{ focus:'resource-1' } })
  const changedView = await call({ op:'state', view:{ tab:'Village' } })
  assert.ok(changedView.state || changedView.delta)
  assert.equal(frame.state.tab, 'Village')
  assert.equal(frame.state.clicks, 1)
  const closed = service.close()
  await closed
})
