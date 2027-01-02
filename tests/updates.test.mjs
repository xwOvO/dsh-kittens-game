import assert from 'node:assert/strict'
import test from 'node:test'
import { receiveFrame } from '../client/patch.js'
import { Session } from '../engine/session.js'
import { createUpdates } from '../host/updates.js'
import { advancedSave, integration, source } from './source.mjs'

const wire = value => JSON.parse(JSON.stringify(value))

// These integration tests use the real Kittens Game session. Game-free cursor,
// patch and simulated-window protocol tests live in protocol.test.mjs.

function setup(t, save) {
  const s = new Session(source, save ? {save} : undefined)
  const frames = createUpdates(s)
  const tick = () => { s.tick(); frames.advance() }
  t.after(() => s.runtime.dispose())
  tick()
  const window = () => {
    let frame
    return (view = {}, cmd = {}) => {
      const previous = frame?.state
      const reply = wire(frames.request({op:'state', generation:previous?.generation, pageGeneration:previous?.pageGeneration,
        ...cmd, view, after:frame?.cursor || ''}))
      frame = receiveFrame(frame, reply)
      const { state } = frame
      // Compare on the same tick, after serialization like the HTTP client.
      const actualView = previous?.pageGeneration && previous.pageGeneration !== state.pageGeneration ? {} : view
      assert.deepEqual(state,wire(s.state(actualView)))
      return {reply,state,previous}
    }
  }
  return {s,frames,tick,window}
}

test('idle ticks reuse frames but keep the game clock, writes and asynchronous updates live', integration, t => {
  for (const paused of [true,false]) {
    const {s,frames} = setup(t)
    const send = (op,fields) => frames.request({op,generation:s.generation,...fields}).state
    const state = paused ? send('pause',{checked:true}) : send('wipe')
    s.runtime.signals.dirty = false
    const read = t.mock.method(s,'state')
    let frame
    for (let i=0; i<200; i++) {
      frames.tick()
      const reply = wire(frames.request({op:'state',after:frame?.cursor}))
      frame = receiveFrame(frame,reply)
      assert.deepEqual(frame.state,wire(state))
    }
    assert.equal(read.mock.callCount(),40)
    assert.equal(s.backlog,paused ? 0 : 200)
    s.runtime.signals.dirty = true
    frames.tick()
    send('state')
    assert.equal(read.mock.callCount(),41)
    s.availableUpdate = 'new'
    frames.advance()
    assert.equal(send('state').availableUpdate,'new')
    if (paused) {
      s.runtime.g.resPool.get('catnip').value = 100
      s.runtime.g.bld.get('field').unlocked = true
      const build = send('act',{id:'buildings:field'})
      assert.ok(build.undo)
      s.runtime.g.undoChange.ttl = 1
      frames.tick()
      assert.equal(send('state').undo,null)
      s.proposal = {expires:0}
      frames.tick()
      assert.equal(send('state').proposal,null)
      assert.equal(send('pause',{checked:false}).paused,false)
    } else {
      assert.equal(send('answer',{id:state.prompt.id,accept:false}).prompt,null)
      assert.equal(s.backlog,0)
    }
    assert.equal(send('state').revision,s.revision)
  }
})

test('fast changes of focus reconstruct the exact view and preserve unchanged rows', integration, t => {
  const {window,tick} = setup(t,advancedSave())
  const read = window()
  read()
  const first = read({focus:'resource:unobtainium'})
  assert.ok(first.reply.delta)
  assert.equal(first.previous.main,first.state.main)
  assert.ok(first.state.detail.lines.some(line => line.depth > 0))
  const focus = ['','resource:catnip','quick:beam:1','toolbar:happiness','toolbar:energy','toolbar:pollution',
    'buildings:accelerator','buildings:mine','resource:unobtainium','recipe:wood']
  for (let i=0; i<60; i++) {
    if (i%3 === 0) tick()
    const r = read({focus:focus[i % focus.length],totals:i%2===0})
    assert.doesNotMatch(JSON.stringify(r.state.detail ?? {}), /\{\d+\}|<[^>]*>/)
  }
  for (const {id:tab} of first.state.tabs) {
    read({tab,options:true,queue:true})
    tick()
    read({tab,options:true,queue:true})
  }
})

test('multiple cursors share an epoch, catch up after eviction and resync on import', integration, t => {
  const {s,tick,window} = setup(t,advancedSave())
  const a = window(), b = window(), c = window()
  const initial = a()
  assert.equal(b().reply.cursor,initial.reply.cursor)
  assert.equal(c().reply.cursor,initial.reply.cursor)
  assert.deepEqual(a().reply,{cursor:initial.reply.cursor})
  tick()
  const update = a()
  assert.deepEqual(b().reply,update.reply)
  for (const {id:tab} of initial.state.tabs) a({tab})
  assert.ok(c().reply.state)
  const {reply} = a({}, {op:'export'})
  assert.ok(reply.exported.length > 100)
  assert.equal(reply.state?.exported, undefined)
  assert.equal(reply.delta?.exported, undefined)
  assert.equal(window()().reply.exported,undefined)
  const replaced = a({}, {op:'import',confirmed:true,save:reply.exported})
  assert.ok(replaced.reply.state)
  assert.notEqual(initial.state.generation,replaced.state.generation)
  assert.throws(() => b({}, {op:'act',id:'gather'}),/过期/)
  assert.equal(b().reply.cursor,replaced.reply.cursor)
  assert.equal(c().reply.cursor,replaced.reply.cursor)
  assert.equal(s.revision,initial.state.revision + 2) // Only export and import.
})

test('a slow panel catches up by delta across two missed frames without unbounded history', integration, t => {
  const {window,tick} = setup(t,advancedSave())
  const slow = window(), fast = window()
  slow()
  fast()
  for (let i=0; i<3; i++) {
    tick()
    fast({}, {op:'clicks',clicks:1})
  }
  const update = slow()
  assert.ok(update.reply.delta && !update.reply.state)
  assert.ok(JSON.stringify(update.reply).length < JSON.stringify(update.state).length / 5)
  for (let i=0; i<6; i++) fast({}, {op:'clear'})
  assert.ok(slow().reply.state)
})

test('a response lost after commit is recovered by a read, without replaying the action', integration, t => {
  const {s,frames,tick,window} = setup(t)
  const a = window(), b = window()
  a()
  const {reply} = b()
  frames.request({op:'act',id:'gather',generation:s.generation,after:reply.cursor})
  for (let i=0; i<30; i++) {
    if (i%5 === 0) tick()
    const view = {focus:i%2 ? 'gather' : 'buildings:field'}
    const result = (i%3 ? a : b)(view,{op:'act',id:'gather'})
    assert.equal(result.state.revision,i+2)
  }
  tick()
  for (const read of [a,b,window()]) {
    assert.equal(read().state.main.find(r => r.id === 'catnip').display,'31')
  }
  assert.equal(s.runtime.g.resPool.get('catnip').value,31)
})

test('two views drop stale production, market quotes and kitten identities across visibility changes', integration, t => {
  const {s,frames,window} = setup(t,advancedSave())
  const a = window(), b = window()
  const {g} = s.runtime
  const village = {tab:'Village'}, trade = {tab:'Trade'}
  const census = state => state.sections.find(section => section.census).rows[0]
  const quote = state => state.sections.find(section => section.id === 'leviathans').quote
  const rate = state => state.main.find(row => row.id === 'antimatter').rate
  g.calendar.day = 10
  const initial = a(village).state
  assert.notEqual(rate(initial),'???')
  const price = quote(b(trade).state)
  assert.ok(price)
  g.religion.getPact('fractured').val = 1
  g.calendar.day = -1
  g.science.get('antimatter').researched = false
  frames.advance()
  const hidden = a(village)
  const market = b(trade)
  assert.ok(hidden.reply.delta && market.reply.delta)
  assert.equal(rate(hidden.state),'???')
  assert.equal(rate(market.state),'???')
  assert.equal(quote(market.state),undefined)
  assert.notEqual(census(hidden.state).label,census(initial).label)
  assert.equal(census(b(village).state).label,census(hidden.state).label)
  g.religion.getPact('fractured').val = 0
  g.calendar.day = 10
  g.science.get('antimatter').researched = true
  frames.advance()
  assert.equal(census(a(village).state).label,census(initial).label)
  assert.deepEqual(quote(b(trade).state),price)
})

test('queue tooltips, edits in a second window and closing the queue clear old details', integration, t => {
  const { window } = setup(t,advancedSave())
  const a = window(), b = window()
  const view = {queue:true}
  a(view)
  b(view)
  const add = {op:'queue',change:'add',id:'field',type:'buildings'}
  const [first] = a(view,add).state.queue.items
  const focus = {...view,focus:first.focus}
  assert.ok(a(focus).state.queue.tip.prices.length)
  const [combined] = b(view,add).state.queue.items
  assert.equal(a(focus).state.queue.items[0].count,2)
  b(view,{op:'queue',change:'drop',index:0,...combined})
  assert.equal(a(focus).state.queue.tip,undefined)
  assert.equal(a({}).state.queue.items,undefined)
  assert.equal(a(view).state.queue.length,0)
})

test('a page reload resets the shared game view while an import preserves it', integration, t => {
  const { s, window } = setup(t,advancedSave())
  const a = window(), b = window(), view = {tab:'Village',sort:'favorite',queue:true,options:true}
  const first = a(view).state
  b(view)
  const exported = s.runtime.exportSave()
  const imported = a(view,{op:'import',confirmed:true,save:exported}).state
  assert.equal(imported.pageGeneration,first.pageGeneration)
  assert.equal(imported.tab,'Village')
  assert.ok(imported.queue.items)
  const changed = a(view,{op:'language',language:'en',pageGeneration:first.pageGeneration}).state
  assert.notEqual(changed.pageGeneration,first.pageGeneration)
  assert.equal(changed.tab,'Bonfire')
  assert.equal(changed.queue.items,undefined)
  const other = b(view,{op:'state',pageGeneration:first.pageGeneration}).state
  assert.equal(other.tab,'Bonfire')
  assert.equal(other.pageGeneration,changed.pageGeneration)
})

test('rendered Time anchors and their original eligibility are independent in separate panes', integration, t => {
  const {s,frames,window} = setup(t,advancedSave())
  const a=window(), b=window()
  const left={tab:'Time',pane:'left'}, right={tab:'Time',pane:'right'}
  const {g}=s.runtime
  const crystals=g.resPool.get('timeCrystal')
  g.workshop.get('chronoforge').researched=true
  crystals.unlocked=true
  crystals.value=0
  g.time.heat=0
  const id='chronoforge:0/nextCycleLink0'
  const find = ({state}) => state.sections.flatMap(s=>s.items).flatMap(i=>i.links).find(l=>l.id===id)
  a(left)
  a(left,{op:'view',reopen:true})
  crystals.value=1000
  g.ui.update()
  frames.advance()
  const stale=find(a(left))
  assert.equal(stale.selection,false)
  const year=g.calendar.year
  b(right)
  const fresh=find(b(right,{op:'view',reopen:true}))
  assert.equal(fresh.selection,true)
  assert.equal(find(a(left)).selection,false)
  assert.throws(()=>a(left,{op:'act',id,quantity:fresh.quantity,selection:true}),/数量已过期/)
  a(left,{op:'act',id,quantity:stale.quantity,selection:stale.selection})
  assert.equal(g.calendar.year,year)
  b(right,{op:'act',id,quantity:fresh.quantity,selection:fresh.selection})
  assert.equal(g.calendar.year,year+5)
  const reopened=find(a(left,{op:'view',reopen:true}))
  assert.equal(reopened.selection,true)
  a(left,{op:'act',id,quantity:reopened.quantity,selection:reopened.selection})
  assert.equal(g.calendar.year,year+10)
})

test('same-pane late commands cannot activate or reclaim a more recently navigated view', integration, t => {
  const {s,frames,window} = setup(t,advancedSave())
  const a=window(), {g}=s.runtime
  const time={tab:'Time',pane:'A'}, religion={tab:'Religion',pane:'A'}
  g.isPaused=true
  g.opts.showNonApplicableButtons=false
  g.resPool.get('tears').value=g.resPool.get('sorrow').value=0
  g.resPool.get('manpower').value=1000
  a(time)
  a(time,{op:'view',reopen:true,seq:1})
  a(religion,{op:'view',reopen:true,seq:4})
  a(time,{op:'act',id:'hunt',seq:2})
  assert.ok(g.resPool.get('manpower').value<100)
  assert.equal(s.runtime.activeView.tab,'Religion')
  a(time,{op:'view',reopen:true,seq:3})
  assert.equal(s.runtime.activeView.tab,'Religion')
  g.resPool.get('tears').value=50000
  frames.advance()
  const link=a(religion).state.sections.flatMap(section=>section.items)
    .find(item=>item.id==='religion:refineBtn').links.find(link=>link.id.endsWith('fiveLink0'))
  assert.equal(link.selection,false)
  a(religion,{op:'act',id:link.id,quantity:link.quantity,selection:link.selection,seq:5})
  assert.equal(g.resPool.get('tears').value,50000)
})
