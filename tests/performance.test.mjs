import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { createUpdates } from '../host/updates.js'
import { receiveFrame } from '../client/patch.js'
import { simulatedSession } from './simulated-session.mjs'

const wire = value => JSON.parse(JSON.stringify(value))

// Deterministic budget checks for plugin-owned overhead: snapshot rebuilding,
// delta payload size and the shipped client bundle. Wall-clock timing and
// browser rendering/heap measurements live in scripts/profile.mjs instead.

test('a large simulated view is cached and incremental sync sends a tiny delta', () => {
  const session = simulatedSession({ resources: 600, detailLines: 80, pad: 200 })
  const updates = createUpdates(session)
  const view = {}
  const initial = wire(updates.request({ op:'state', view, after:'' }))
  assert.ok(initial.state)
  const fullBytes = JSON.stringify(initial.state).length
  assert.ok(fullBytes > 20000, 'expected a large simulated snapshot')
  let frame = receiveFrame(null, initial)
  for (let i = 0; i < 100; i++) {
    const reply = updates.request({ op:'state', view, after: frame.cursor })
    assert.equal(reply.cursor, frame.cursor)
    assert.equal(reply.state, undefined)
    assert.equal(reply.delta, undefined)
  }
  assert.equal(session.stateCalls, 1, 'an unchanged cached view is not rebuilt')

  session.tick()
  updates.advance()
  const reply = wire(updates.request({ op:'state', view, after: frame.cursor }))
  assert.ok(reply.delta)
  const deltaBytes = JSON.stringify(reply.delta).length
  assert.ok(deltaBytes < fullBytes / 100, deltaBytes + ' bytes delta for ' + fullBytes + ' bytes state')
  assert.ok(deltaBytes < 512)
  frame = receiveFrame(frame, reply)
  assert.equal(session.stateCalls, 2)
  assert.deepEqual(frame.state, wire(session.state(view)))
  const callsAfterCheck = session.stateCalls
  const after = updates.request({ op:'state', view, after: frame.cursor })
  assert.equal(after.cursor, frame.cursor)
  assert.equal(session.stateCalls, callsAfterCheck, 'receiving a delta stays cached for the next poll')
})

test('a third pane four revisions behind still receives an incremental reply', () => {
  const session = simulatedSession({resources:600,pad:200})
  const updates = createUpdates(session)
  const next = (view,after) => wire(updates.request({op:'state',view,after}))
  const view = {}
  const first = receiveFrame(null,next(view,''))
  for (const current of [view,{focus:'resource-2'},view]) {
    session.tick()
    updates.advance()
    next(current,first.cursor)
  }
  session.tick()
  updates.advance()
  // Two other windows may still have the same cursor, even after the first
  // catch-up writes a newer frame to the shared history.
  for (let i=0; i<2; i++) {
    const reply=next(view,first.cursor)
    assert.ok(reply.delta && !reply.state)
    assert.ok(JSON.stringify(reply).length<512)
    assert.deepEqual(receiveFrame(first,reply).state,wire(session.state(view)))
  }
})

test('opening and closing optional details does not resend the late-game stock and panels', () => {
  const session = simulatedSession({resources:600,detailLines:5,pad:200})
  const updates = createUpdates(session)
  const next=(view,after)=>wire(updates.request({op:'state',view,after}))
  let view={}
  let frame=receiveFrame(null,next(view,''))
  const rows=frame.state.main
  view={options:true,focus:'resource-2'}
  const reply=next(view,frame.cursor)
  assert.ok(!Array.isArray(reply.delta))
  assert.ok(JSON.stringify(reply).length<4096)
  frame=receiveFrame(frame,reply)
  assert.deepEqual(frame.state,wire(session.state(view)))
  assert.equal(frame.state.main,rows)
  const closed=next({},frame.cursor)
  assert.ok(JSON.stringify(closed).length<512)
  frame=receiveFrame(frame,closed)
  assert.deepEqual(frame.state,wire(session.state()))
  assert.equal(frame.state.main,rows)
  assert.ok(!Object.hasOwn(frame.state,'options'))
})

test('the built client bundle stays inside a deterministic size budget', () => {
  const code = readFileSync(new URL('../dist/client.js', import.meta.url))
  const gzip = gzipSync(code)
  assert.ok(code.length < 128 * 1024, 'client bundle is ' + code.length + ' bytes before compression')
  // Both bilingual panels are in JS. Game styles load on first open.
  assert.ok(gzip.length < 37 * 1024, 'client bundle is ' + gzip.length + ' gzip bytes')
  assert.equal(code.includes('sourceMappingURL'), false)
  const css = readFileSync(new URL('../dist/client.css', import.meta.url))
  // Allow the small first-launch ZIP recovery panel within the CSS budget.
  assert.ok(css.includes('.kg-root') && css.length < 46 * 1024)
  assert.ok(gzipSync(css).length < 10.25 * 1024)
})
