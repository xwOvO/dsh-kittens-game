import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { readSource } from '../engine/source.js'
import { Session } from '../engine/session.js'
import { root, source, integration, advancedSave } from './source.mjs'

function game(t, record, persist) {
  const s = new Session(source, record, persist)
  t.after(() => s.runtime.dispose())
  const send = (op, fields) => {
    s.execute({ op, generation:s.generation, ...fields })
    return s.state(fields?.view)
  }
  const tick = n => { for (let i = 0; i < n; i++) s.tick() }
  return { s, send, tick, gather(n) { for (let i = 0; i < n; i++) send('act', {id:'gather'}) } }
}

function checkout(t) {
  const dir = mkdtempSync(join(tmpdir(),'游戏 & test (100%) !-'))
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:4}))
  return dir
}

// These tests cover the plugin boundary: source binding, engine startup,
// action forwarding, save management and the host-only agent API. Game rules
// such as offline production, year limits and challenge effects are covered
// only where the plugin has to read or display their results (parity tests).

test('only selected upstream files are read and changes reject the pin', integration, () => {
  assert.match(source.digest, /^[0-9a-f]{64}$/)
  assert.throws(() => readSource(root, '0'.repeat(64)), /变化/)
  assert.equal(readSource(root, source.digest).version.version, source.version.version)
  for (const file of ['index.html', 'js/ui.js', 'js/toolbar.js', 'test/res/save.js']) {
    assert.equal(source.contents.has(file), false)
  }
})

test('upstream engine starts from a CRLF checkout with a space and Unicode in its path', integration, t => {
  const dir = checkout(t)
  for (const [file,text] of source.contents) {
    const path = join(dir,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,text.replaceAll('\n','\r\n'))
  }
  const other = readSource(dir,source.digest)
  const first = new Session(other)
  t.after(() => first.runtime.dispose())
  first.execute({op:'act',id:'gather',generation:first.generation})
  first.tick()
  const copy = new Session(source,first.record())
  t.after(() => copy.runtime.dispose())
  assert.equal(copy.runtime.g.resPool.get('catnip').value,1)
  assert.equal(copy.source.digest,other.digest)
})

test('native snapshots, prices, construction, production, undo and pause', integration, t => {
  const {s, tick, gather, send} = game(t)
  const {g, ctx} = s.runtime
  assert.equal(ctx.document.createElement, undefined)
  assert.equal(ctx.React, undefined)
  assert.equal(s.state().tab, 'Bonfire')
  assert.throws(() => send('act', {id:'buildings:field'}))
  gather(15)
  tick(12)
  const current = s.state({focus:'buildings:field'})
  const field = current.sections[0].items.find(i => i.id === 'buildings:field')
  assert.ok(field.enabled && field.prices.length)
  const before = g.resPool.get('catnip').value
  const built = send('act', {id:field.id})
  assert.ok(built.undo)
  assert.doesNotMatch(built.labels['ui.undo'], /\{\d+\}/)
  assert.equal(g.bld.get('field').val, 1)
  assert.equal(g.resPool.get('catnip').value, before - field.prices[0].amount)
  send('undo')
  assert.equal(g.bld.get('field').val, 0)
  send('act', {id:field.id})
  tick(30)
  const stock = g.resPool.get('catnip').value
  assert.ok(stock > before - field.prices[0].amount)
  assert.ok(send('pause').paused)
  tick(10)
  assert.equal(g.resPool.get('catnip').value, stock)
  assert.equal(send('pause').paused, false)
  tick(1000)
  assert.ok(g.resPool.get('catnip').value > stock)
})

test('queue validates target and count before removal', integration, t => {
  const {s, tick, gather, send} = game(t)
  gather(5)
  tick(12)
  const view = {queue:true}
  const q = s.state(view).queue
  const id = q.options[0].id
  const result = send('queue', {view, change:'add', type:q.source, id})
  assert.equal(result.queue.length, 1)
  const remove = {view, change:'remove', index:0, ...result.queue.items[0]}
  assert.throws(() => send('queue', {...remove,count:22}))
  assert.equal(send('queue', remove).queue.length, 0)
})

test('imports are validated in isolation, backups keep the previous save and stale actions fail', integration, t => {
  const writes = []
  const {s, tick, gather, send} = game(t, undefined, (...args) => writes.push(args))
  gather(7)
  tick(3)
  const generation = s.generation
  const exported = s.execute({op:'export',generation})
  const before = writes.length
  gather(2)
  assert.throws(() => send('import', {confirmed:true, save:'{}'}), /存档/)
  assert.throws(() => send('import', {confirmed:true, save:'$badcode!'}), /存档/)
  assert.throws(() => send('import', {save:exported}))
  assert.equal(s.generation, generation)
  assert.equal(writes.length, before)
  assert.equal(s.runtime.g.resPool.get('catnip').value, 9)
  send('import', {confirmed:true, save:exported})
  assert.notEqual(s.generation, generation)
  assert.equal(s.runtime.g.resPool.get('catnip').value, 7)
  const previous = game(t, writes.at(-1)[1])
  assert.equal(previous.s.runtime.g.resPool.get('catnip').value, 9)
  assert.throws(() => send('act', {id:'gather', generation}), /过期/)
  const en = send('language', {language:'en', view:{options:true}})
  assert.equal(en.language, 'en')
  assert.equal(en.labels['menu.save'], 'Save')
  assert.ok(en.options.flags.length)
  assert.equal(s.runtime.g.resPool.get('catnip').value, 7)
})

test('reset and wipe require explicit answers and keep recoverable backups', integration, t => {
  for (const op of ['reset', 'wipe']) {
    let backup
    const {s, tick, gather, send} = game(t, undefined, (_, previous) => { if (previous) backup = previous })
    gather(5)
    tick(3)
    const generation = s.generation
    let response = send(op)
    assert.ok(response.prompt)
    assert.throws(() => send('act', {id:'gather'}))
    send('answer', {id:response.prompt.id, accept:false})
    assert.equal(s.generation, generation)
    response = send(op)
    for (let i = 0; response.prompt && i < 3; i++) {
      response = send('answer', {id:response.prompt.id, accept:true})
    }
    assert.notEqual(s.generation, generation)
    assert.equal(s.runtime.g.resPool.get('catnip').value, 0)
    assert.equal(game(t, backup).s.runtime.g.resPool.get('catnip').value, 5)
  }
})

test('agent inventory and prices agree with the panel without sharing presentation data', integration, t => {
  const {s, gather, tick} = game(t)
  gather(15)
  tick(12)
  const id = 'buildings:field'
  const panel = s.state({focus:id})
  const agent = s.inspect('Bonfire')
  const cost = prices => Array.from(prices.filter(p => !p.indent), p => [p.id,p.amount])
  const item = panel.sections.flatMap(s => s.items).find(i => i.id === id)
  assert.deepEqual(cost(agent.choices.find(i => i.id === id).prices), cost(item.prices))
  assert.equal(agent.tick,s.runtime.g.ticks)
  assert.equal(agent.resources.find(r => r.id === 'catnip').value,15)
  assert.equal(panel.tick,undefined)
  assert.equal(panel.main[0].value,undefined)
  assert.equal(agent.messages,undefined)
  assert.equal(agent.queue,undefined)
})

test('agent proposals require approval, reject dangerous or stale actions, and expire', integration, t => {
  const {s, send, tick} = game(t)
  const propose = id => s.propose({...s.inspect('Bonfire'), id, reason:'test'})
  const old = s.inspect('Bonfire')
  assert.throws(() => propose('wipe'))
  assert.throws(() => propose('buildings:field/sell'))
  assert.equal(propose('gather').pending, true)
  assert.equal(s.runtime.g.resPool.get('catnip').value, 0)
  const {token} = s.state().proposal
  assert.throws(() => send('review', {token:'wrong',accept:true}))
  send('review', {token,accept:true})
  assert.equal(s.runtime.g.resPool.get('catnip').value, 1)
  assert.throws(() => send('review', {token,accept:true}))
  assert.throws(() => s.propose({...old, id:'gather'}))
  propose('gather')
  s.proposal.expires = Date.now() - 1
  tick(1)
  assert.equal(s.state().proposal, null)
})

test('advanced save exposes every tab as a serializable model with unique action ids', integration, t => {
  const {s,tick} = game(t, {save:advancedSave()})
  tick(11)
  const tabs = s.state().tabs.map(tab => tab.id)
  assert.equal(tabs.length, 11)
  for (const tab of tabs) {
    const state = structuredClone(s.state({tab,queue:true,options:true}))
    assert.equal(state.tab, tab)
    assert.ok(state.sections.length)
    const ids = state.sections.flatMap(section => section.items.map(i => i.id))
    assert.equal(new Set(ids).size, ids.length)
  }
  assert.ok(s.state().crafts.some(item => item.shortcuts.length))
})

test('both compressed local saves and exported saves restore advanced progress', integration, t => {
  const {s,send,tick} = game(t,{save:advancedSave()})
  tick(1)
  for (const id of ['forceLZ','compressSaveFile']) {
    const state = send('option',{id,value:true,view:{options:true}})
    assert.ok(state.options.flags.find(f => f.id === id).checked)
  }
  const expected = s.runtime.g.village.getKittens()
  for (const record of [s.record(), {save:s.execute({op:'export',generation:s.generation})}]) {
    const copy = game(t,record)
    assert.equal(copy.s.runtime.g.village.getKittens(),expected)
  }
})
