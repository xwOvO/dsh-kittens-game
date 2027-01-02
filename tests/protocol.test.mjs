import test from 'node:test'
import assert from 'node:assert/strict'
import { createUpdates } from '../host/updates.js'
import { receiveFrame } from '../client/patch.js'
import { plain } from '../engine/adapter.js'
import { simulatedSession } from './simulated-session.mjs'

const wire = value => JSON.parse(JSON.stringify(value))

// These are plugin protocol tests. They replace the Kittens Game engine with
// a deterministic in-memory session and exercise only the code that builds,
// caches and applies snapshots on the host and in the React client.

function connect(session, updates = createUpdates(session)) {
  let frame = null
  return {
    updates,
    get frame() { return frame },
    read(view = {}, command = { op: 'state' }) {
      const reply = wire(updates.request({ ...command, view, after: frame?.cursor || '' }))
      frame = receiveFrame(frame, reply)
      assert.deepEqual(frame.state, wire(session.state(view)))
      return reply
    }
  }
}

test('engine labels are reduced to plain text before they reach the client', () => {
  assert.equal(plain('<b>Names</b><br>1 &amp; 2<img src=x>'), 'Names\n1 & 2')
  assert.equal(plain('a&nbsp;b &#65; &unknown;'), 'a b A &unknown;')
  assert.equal(plain(null), '')
})

test('simulated clients rebuild exact state from deltas and keep unchanged rows', () => {
  const session = simulatedSession()
  const view = {}
  const updates = createUpdates(session)
  const client = connect(session, updates)
  const initial = client.read()
  assert.ok(initial.state)
  const initialFrame = client.frame
  const unchangedRow = initialFrame.state.main[5]
  const ack = client.read()
  assert.deepEqual(ack, { cursor: initialFrame.cursor })
  assert.equal(client.frame, initialFrame)

  session.tick(2)
  updates.advance()
  const ticked = client.read(view)
  assert.ok(ticked.delta)
  assert.equal(ticked.state, undefined)
  assert.equal(client.frame.state.tick, 2)
  assert.equal(client.frame.state.main[5], unchangedRow)

  const afterTick = client.frame.state
  const acted = client.read(view, { op: 'act' })
  assert.ok(acted.delta)
  assert.equal(client.frame.state.main[0].value, 1)
  assert.equal(client.frame.state.main[5], unchangedRow)
  assert.notEqual(client.frame.state.main[0], afterTick.main[0])

  const focused = client.read({ focus: 'resource-2' })
  assert.ok(focused.delta)
  assert.equal(client.frame.state.detail.focus, 'resource-2')
  const otherFocus = client.read({ focus: 'resource-3' })
  assert.ok(otherFocus.delta)
  assert.equal(client.frame.state.detail.focus, 'resource-3')
  const back = client.read(view)
  assert.equal(back.state, undefined)
  assert.equal(client.frame.state.detail, null)
  assert.equal(client.frame.state.main[0].value, 1)
  assert.equal(JSON.stringify(back).includes('simulated-export'), false)
})

test('view reuse, cursor history and eviction only ever send small valid frames', () => {
  const session = simulatedSession()
  const updates = createUpdates(session)
  const view = {}
  const first = wire(updates.request({ op: 'state', view, after: '' }))
  let frame = receiveFrame(null, first)
  let cursor = frame.cursor
  let previousCursor
  for (let i = 0; i < 8; i++) {
    if (i === 7) previousCursor = cursor
    session.tick()
    updates.advance()
    const reply = wire(updates.request({ op: 'state', view, after: cursor }))
    assert.ok(reply.delta, 'tick ' + i)
    frame = receiveFrame(frame, reply)
    cursor = frame.cursor
  }
  assert.deepEqual(frame.state, wire(session.state(view)))
  const stale = wire(updates.request({ op: 'state', view, after: first.cursor }))
  assert.ok(stale.state, 'a cursor outside the shared history gets a full state')
  assert.equal(stale.delta, undefined)
  const previous = wire(updates.request({ op: 'state', view, after: previousCursor }))
  assert.ok(previous.delta, 'the immediately previous cursor still gets a delta')

  const calls = session.stateCalls
  const views = Array.from({ length: 8 }, (_, i) => ({ focus: 'resource-' + i }))
  for (const focused of views) {
    const reply = wire(updates.request({ op: 'state', view: focused, after: cursor }))
    cursor = reply.cursor
    frame = receiveFrame(frame, reply)
  }
  assert.equal(session.stateCalls, calls + 8, 'each new focus builds its snapshot once')
  const cached = wire(updates.request({ op: 'state', view: views[7], after: cursor }))
  assert.deepEqual(cached, { cursor })
  assert.equal(session.stateCalls, calls + 8, 'a cached view is not rebuilt')
  const evicted = wire(updates.request({ op: 'state', view: views[0], after: cursor }))
  assert.notEqual(evicted.cursor, cursor)
  assert.equal(session.stateCalls, calls + 9, 'an evicted view is rebuilt on demand')
  frame = receiveFrame(frame, evicted)
  assert.deepEqual(frame.state, wire(session.state(views[0])))
  const cachedAgain = wire(updates.request({ op: 'state', view: views[0], after: frame.cursor }))
  assert.deepEqual(cachedAgain, { cursor: frame.cursor })
  assert.equal(session.stateCalls, calls + 10)
})

test('generation replacement clears caches and exports stay out of shared snapshots', () => {
  const session = simulatedSession()
  const updates = createUpdates(session)
  const view = {}
  const a = connect(session, updates)
  const b = connect(session, updates)
  a.read(view)
  b.read(view)
  const exported = a.read(view, { op: 'export' })
  assert.match(exported.exported, /^simulated-export-/)
  assert.equal(exported.state?.exported, undefined)
  assert.equal(exported.delta?.exported, undefined)
  assert.equal(JSON.stringify(exported.state ?? exported.delta).includes('simulated-export'), false)
  assert.equal(b.read(view).exported, undefined)
  assert.equal(JSON.stringify(b.frame).includes('simulated-export'), false)

  const old = a.frame.cursor
  const reset = a.read(view, { op: 'reset' })
  assert.ok(reset.state, 'the new generation always starts with a full snapshot')
  assert.match(a.frame.cursor, /^sim-2\./)
  assert.equal(a.frame.state.tick, 0)
  const stale = b.read(view)
  assert.ok(stale.state)
  assert.notEqual(a.frame.cursor, old)
  assert.deepEqual(a.frame.state, b.frame.state)
})

test('invalid frames, stale cursors and prototype fields cannot poison the client state', () => {
  assert.throws(() => receiveFrame(null, { generation: 'legacy' }), /游标/)
  assert.throws(() => receiveFrame(null, { cursor: '1', delta: {} }), /初始状态/)
  const initial = receiveFrame(null, { cursor: '1', state: { stock: 1 } })
  assert.equal(receiveFrame(initial, { cursor: '1' }), initial)
  assert.throws(() => receiveFrame(initial, { cursor: '2' }), /游标/)
  assert.throws(() => receiveFrame(initial, { cursor: '2' }, true), /out of sync/)
  assert.deepEqual(receiveFrame(initial, { cursor: '2', delta: { stock: [2] } }),
    { cursor: '2', state: { stock: 2 } })
  const deleted = receiveFrame(initial, { cursor: '3', delta: { stock: [] } })
  assert.equal(Object.hasOwn(deleted.state, 'stock'), false)
  const polluted = JSON.parse('{"__proto__":[{"polluted":true}]}')
  assert.throws(() => receiveFrame(initial, { cursor: '4', delta: polluted }), /Invalid snapshot field/)
  assert.equal({}.polluted, undefined)

  const session = simulatedSession()
  const updates = createUpdates(session)
  assert.throws(() => updates.request({ op: 'boom', view: {}, after: '' }), /simulated action failure/)
  const recovered = wire(updates.request({ op: 'state', view: {}, after: '' }))
  assert.ok(recovered.state, 'a failed action is recovered with a full state, not replayed')
})

test('two simulated windows converge after actions, ticks and slow reads', () => {
  const session = simulatedSession({ resources: 96 })
  const updates = createUpdates(session)
  const a = connect(session, updates)
  const b = connect(session, updates)
  a.read()
  b.read()
  for (let i = 0; i < 16; i++) {
    session.tick()
    updates.advance()
    const view = i % 3 === 0 ? { tab: 'Village' } : { focus: 'resource-' + (i % 7) }
    const actor = i % 2 ? a : b
    const actorReply = actor.read(view, { op: 'act' })
    assert.ok(actorReply.delta || actorReply.state)
    if (i % 4 === 0) actor.read({ tab: 'Village' })
    const other = i % 2 ? b : a
    other.read(view)
    actor.read(view)
    assert.deepEqual(a.frame.state, wire(session.state(view)))
    assert.deepEqual(b.frame.state, wire(session.state(view)))
  }
  a.read()
  b.read()
  assert.deepEqual(a.frame.state, b.frame.state)
  assert.equal(a.frame.state.clicks, 16)
})
