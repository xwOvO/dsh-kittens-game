// Adapter parity checks: the real engine remains the source of truth for game
// rules; these tests only verify that the plugin reads, maps and displays it.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createAdapter } from '../engine/adapter.js'
import { Session } from '../engine/session.js'
import { source, advancedSave, integration } from './source.mjs'

function fixture(t, record = { save: advancedSave() }) {
  const writes = []
  const s = new Session(source, record, (current, previous) => writes.push({ current, previous }))
  t.after(() => s.runtime.dispose())
  s.tick()
  const panel = (tab, id, view) => s.state({ tab, ...view }).sections.find(section => section.id === id)
  const send = (op, args) => {
    s.execute({ op, generation:s.generation, ...args })
    return s.state(args?.view)
  }
  const act = id => send('act', { view: { tab: 'Challenges' }, id })
  return { s, panel, send, act, writes, ...s.runtime }
}

test('masked census and reserves share stable aliases and do not write to the simulation', integration, t => {
  const { s, g, panel, adapter, t: msg } = fixture(t)
  const census = () => panel('Village', 'census')
  const reserves = () => panel('Challenges', 'reserves')
  const first = census().rows[0]
  const kitten = g.village.sim.kittens.find(k => first.label.endsWith(k.name + ' ' + k.surname) && first.value.includes(k.age + ' ' + msg('village.census.age')))
  assert.ok(kitten)
  const sourceKittens = [...g.village.sim.kittens]
  const stored = g.challenges.reserves
  const perk = g.prestige.getPerk('ascoh')
  stored.reserveResources = { wood: 12345, beam: 12, catnip: 500 }
  stored.reserveKittens = sourceKittens.slice(0, adapter.maxReserved + 2)
  stored.reserveCryochambers = stored.reserveKittens.length
  perk.researched = false
  assert.equal(reserves().rows.length, 1)
  assert.ok(reserves().note.includes(msg('challendge.reserves.resources.lessThan10')))
  perk.researched = true
  const detailed = reserves()
  assert.equal(detailed.rows.length, 3 + 1 + adapter.maxReserved + 1)
  assert.equal(detailed.rows.at(-1).label, '...')
  assert.equal(detailed.rows[0].label, g.resPool.get('catnip').title)
  const realNames = new Set(sourceKittens.map(k => k.name + ' ' + k.surname))
  const oldTimers = sourceKittens.map(k => k.randTimer)
  g.religion.getPact('fractured').val = 1
  const masked = census()
  assert.equal(masked.rows[0].id, first.id)
  assert.ok(!masked.note.includes(g.village.leader.name + ' ' + g.village.leader.surname))
  for (const row of masked.rows) {
    assert.ok(!realNames.has(row.label.replace(/^♛ /, '')))
    assert.ok(row.value.startsWith('??? ' + msg('village.census.age') + ' · ???'))
  }
  const projected = reserves().rows.slice(4, -1)
  assert.ok(projected.every(row => !realNames.has(row.label) && row.value.startsWith('???')))
  for (let i = 0; i < 10; i++) {
    const secondView = s.state({ tab: 'Village', focus: 'job:farmer' })
    assert.equal(secondView.sections.find(s => s.census).rows[0].label, masked.rows[0].label)
    assert.deepEqual(reserves().rows.slice(4, -1), projected)
  }
  assert.deepEqual(sourceKittens.map(k => k.randTimer), oldTimers)
  assert.ok(sourceKittens.every((kitten, i) => g.village.sim.kittens[i] === kitten))
  g.religion.getPact('fractured').val = 0
  assert.equal(census().rows[0].label, first.label)
})

test('paradox masks tick/day/year rates, regular display follows weather and both cap thresholds', integration, t => {
  const { s, g, t: msg } = fixture(t)
  const row = id => s.state().main.find(r => r.id === id)
  g.calendar.day = -1
  for (const id of ['catnip', 'necrocorn', 'antimatter']) {
    assert.equal(row(id).rate, '???')
    assert.equal(row(id).weather, undefined)
    assert.equal(s.state({ focus: 'resource:' + id }).detail.rate, '???')
  }
  g.calendar.day = 10
  g.calendar.season = 0
  const catnip = g.resPool.get('catnip')
  const mod = g.calendar.getWeatherMod(catnip)
  assert.equal(row('catnip').weather, Math.round(100 * (mod - 1)))
  assert.equal(row('antimatter').rate, g.getDisplayValueExt(g.getResourceOnYearProduction('antimatter'), true) + '/' + msg('unit.y'))
  catnip.maxValue = 100
  for (const [stock, warn, full] of [[75,false,false], [76,true,false], [95,true,false], [96,false,true]]) {
    catnip.value = stock
    const r = row('catnip')
    assert.deepEqual([!!r.nearFull, r.full], [warn, full])
  }
  g.opts.usePercentageResourceValues = true
  g.opts.usePerSecondValues = false
  catnip.maxValue = 1e9
  const expected = (g.getResourcePerTick('catnip', true) / catnip.maxValue * 100).toFixed(2)
  assert.equal(row('catnip').rate, g.getDisplayValueExt(expected, true) + '%')
})

test('elder terms respect research, departure, price precision and fractional energy', integration, t => {
  const { g, panel, t: msg } = fixture(t)
  const elders = g.diplomacy.get('leviathans')
  const trade = () => panel('Trade', 'leviathans')
  elders.duration = 567
  elders.energy = 3.5
  const science = g.science.get('antimatter')
  science.researched = true
  const view = trade()
  assert.ok(view.terms.includes(msg('trade.leviathans.energy') + '3.5 / ' + g.diplomacy.getMarkerCap()))
  assert.ok(view.terms.includes(msg('trade.leviathans.timeToLeave') + g.toDisplayDays(567)))
  assert.equal(view.quote.value, String(g.calendar.getCryptoPrice()))
  assert.ok(view.terms[view.quote.line].includes(msg('trade.bcoin.price')))
  science.researched = false
  elders.energy = 0
  assert.equal(trade().quote, undefined)
  assert.ok(trade().terms.every(term => !term.includes(msg('trade.bcoin.price')) && !term.includes(msg('trade.leviathans.energy'))))
  elders.unlocked = false
  assert.equal(trade(), undefined)
})

test('ethical totals, star hints and hidden badges follow the upstream visibility rules', integration, t => {
  const { g, panel } = fixture(t)
  const achievements = () => panel('Achievements','achievements')
  const badges = () => panel('Achievements','badges')
  const hiddenBadge = g.achievements.badges.find(b => b.fullyHidden)
  hiddenBadge.unlocked = true
  assert.ok(!badges().rows.some(row => row.label === hiddenBadge.title))
  const old = achievements()
  const special = g.achievements.achievements.find(row => row.unethical && row.starCondition)
  special.starUnlocked = true
  special.unlocked = true
  const changed = achievements()
  assert.equal(changed.note, old.note)
  assert.equal(changed.stars, old.stars)
  assert.ok(changed.rows.some(r => r.label === special.title && r.star.tip === special.starDescription))
  const normal = g.achievements.achievements.find(row => !row.unethical && row.unlocked && row.starCondition && !row.starUnlocked)
  assert.equal(changed.rows.find(r => r.label === normal.title).star.tip, '???')
  normal.starUnlocked = true
  assert.equal(achievements().stars, old.stars.replace('☆','★'))
  g.achievements.badgesUnlocked = false
  assert.equal(badges(), undefined)
})

test('challenge reset preserves the old save, keeps reserves locked and reclaims them exactly once', integration, t => {
  const { s, g, act, panel, send, writes, t: msg } = fixture(t)
  const population = g.village.getKittens()
  const kept = g.time.getVSU('cryochambers').on
  const generation = s.generation
  assert.equal(panel('Challenges','challenges').note, '')
  act('challenge:anarchy')
  assert.ok(panel('Challenges','challenges').note.includes(msg('challendge.btn.chronosphere.desc').replace(/<[^>]*>/g,'').trim()))
  const cancel = act('challenge:apply').prompt
  send('answer', { id: cancel.id, accept: false })
  assert.equal(s.generation, generation)
  assert.equal(g.village.getKittens(), population)
  assert.equal(writes.length, 0)
  const prompt = act('challenge:apply').prompt
  send('answer', { id: prompt.id, accept: true })
  assert.notEqual(s.generation, generation)
  const { current, previous } = writes.at(-1)
  assert.equal(fixture(t,previous).g.village.getKittens(), population)
  const reloaded = fixture(t,current)
  const next = reloaded.g
  assert.equal(next.challenges.reserves.reserveKittens.length, kept)
  assert.ok(next.challenges.isActive('anarchy'))
  assert.throws(() => reloaded.act('reserve:claim'), /过期/)
  next.challenges.getChallenge('anarchy').active = false
  assert.throws(() => reloaded.act('reserve:claim'), /过期/)
  next.ironWill = false
  next.challenges.getChallenge('ironWill').active = false
  const before = next.village.getKittens()
  reloaded.act('reserve:claim')
  assert.equal(next.village.getKittens(), before + kept)
  assert.ok(!next.challenges.reserves.reservesExist())
  assert.throws(() => reloaded.act('reserve:claim'), /过期/)
  assert.equal(next.village.getKittens(), before + kept)
})

test('multi-challenge callbacks run in the original realm and stale confirmations cannot replay', integration, t => {
  const { s, g, act, send } = fixture(t)
  const generation = s.generation
  const count = g.time.getVSU('cryochambers').val
  g.challenges.getChallenge('postApocalypse').unlocked = true
  const names = ['postApocalypse','anarchy','winterIsComing']
  for (const name of names) act('challenge:' + name)
  const prompt = act('challenge:apply').prompt
  send('answer',{ id:prompt.id, accept:true })
  const next = s.runtime.g
  assert.ok(names.every(name => next.challenges.isActive(name)))
  assert.equal(next.village.getKittens(), count)
  assert.ok(!next.village.leader)
  assert.equal(next.challenges.reserves.reserveKittens.length, 0)
  assert.throws(() => send('answer', { generation, id:prompt.id, accept:true }), /过期/)
})

test('controller identities survive reordering and a missing locked feature is caught before play', integration, t => {
  const { s, ctx, g, send } = fixture(t,{})
  const original = g.bldTab.addCoreBtns
  g.bldTab.addCoreBtns = function () {
    original.call(this)
    this.children.reverse()
  }
  const before = g.resPool.get('catnip').value
  send('act',{ id:'gather' })
  assert.equal(g.resPool.get('catnip').value, before + 1)
  assert.ok(!s.state().tabs.some(tab => tab.id === 'Space'))
  const types = ctx.classes.ui
  const changed = { ...ctx, classes: { ...ctx.classes, ui: { ...types, space: {} } } }
  assert.throws(() => createAdapter(changed,g,{}), /上游接口不兼容.*spaceBuilding/)
  const buttons = g.timeTab.cfPanel.children[0].children
  buttons.push(buttons[0])
  assert.throws(() => s.runtime.adapter.time(), /重复的操作标识/)
})

test('temporary views restore VM bindings on failure and hovering does not change the save', integration, t => {
  const { s, ctx, g } = fixture(t)
  const globals = ['com', 'classes', 'dojo', 'UIUtils']
  const originals = globals.map(key => ctx[key])
  const base = ctx.com.nuclearunicorn.game.ui.Panel.prototype
  const render = base.render
  const trade = g.diplomacyTab.render
  g.diplomacyTab.render = function() {
    assert.equal(base.render, render)
    throw new Error('incompatible trade')
  }
  assert.throws(() => s.state({tab:'Trade'}), /incompatible trade/)
  assert.ok(globals.every((key,i) => ctx[key] === originals[i]))
  delete g.diplomacyTab.render
  assert.equal(g.diplomacyTab.render, trade)
  const capture = () => {
    const saved = JSON.parse(JSON.stringify(g.save()))
    delete saved.time.timestamp
    return saved
  }
  g.religion.getPact('fractured').val = 1
  const before = capture()
  for (const { id: tab } of s.state().tabs) {
    for (const {items} of s.state({tab,queue:true,options:true}).sections) {
      for (const item of items) s.state({tab,focus:item.id})
    }
  }
  assert.deepEqual(capture(),before)
  assert.ok(globals.every((key,i) => ctx[key] === originals[i]))
})

test('queue detail uses the current upstream model, honors highlighting, and never buys on hover', integration, t => {
  const { g, s, send } = fixture(t)
  const view = { queue:true }
  const q = g.time.queue
  const enqueue = id => send('queue',{view,change:'add',type:'buildings',id})
  enqueue('field')
  const { items } = enqueue('hut').queue
  const focus = items[1].focus
  const before = JSON.stringify(q.queueItems)
  const model = q.getQueueElementModel(q.queueItems[1])
  const stock = g.resPool.get('wood').value
  const amounts = Array.from(model.prices,p => [p.name,p.val])
  g.opts.highlightUnavailable = true
  const limited = s.state({ ...view, focus }).queue
  assert.equal(limited.items[1].limited,g.resPool.isStorageLimited(model.prices))
  assert.ok(limited.items[1].limited)
  assert.ok(limited.tip.description)
  assert.deepEqual(Array.from(limited.tip.prices.filter(p => !p.indent),p => [p.id,p.amount]),amounts)
  g.opts.highlightUnavailable = false
  assert.equal(s.state({ ...view, focus }).queue.items[1].limited,false)
  assert.equal(s.state({focus}).queue.items,undefined)
  assert.equal(JSON.stringify(q.queueItems),before)
  assert.equal(g.resPool.get('wood').value,stock)
  const sorted = q.alphabeticalSort
  assert.equal(send('queue',{view,change:'sort'}).queue.sorted,!sorted)
  const moved = send('queue',{view:{...view,focus},change:'up',index:1,...items[1]}).queue
  assert.equal(moved.tip,undefined)
  assert.equal(moved.items[0].id,'hut')
  assert.throws(() => send('queue',{view,change:'drop',index:1,...items[1]}))
})

test('click statistics are scoped to the current generation and do not execute recommendations', integration, t => {
  const { s, g, send } = fixture(t,{})
  const stat = g.stats.getStat('totalClicks')
  const initial = stat.val
  s.propose({...s.inspect('Bonfire'),id:'gather'})
  send('clicks',{clicks:2})
  assert.equal(stat.val,initial+2)
  assert.equal(s.revision,0)
  assert.ok(s.proposal)
  assert.equal(g.resPool.get('catnip').value,0)
  assert.throws(() => send('clicks',{generation:'old',clicks:2}))
  assert.throws(() => send('clicks',{clicks:-1}))
  send('act',{id:'gather',clicks:1})
  assert.equal(stat.val,initial+3)
  assert.equal(g.resPool.get('catnip').value,1)
})

test('sell refunds, embassy chances and leader details remain read-only even on a failed formatter', integration, t => {
  const { s, g, ctx, panel } = fixture(t)
  const original = ctx.dojo
  const sell = () => panel('Bonfire','buildings',{focus:'buildings:field/sell'}).items.find(i => i.sell).sell
  assert.match(sell().description,/%/)
  assert.equal(ctx.dojo,original)
  const trades = g.stats.getStatCurrent('totalTrades')
  const read = () => panel('Trade','zebras',{focus:'embassyButton:zebras'}).items.find(i => i.id === 'embassyButton:zebras')
  trades.val = 49
  assert.equal(read().hints,undefined)
  trades.val = 50
  assert.ok(read().hints.some(line => line.includes('%')))
  assert.equal(ctx.dojo,original)
  const leader = panel('Village','census')
  assert.ok(leader.census.head.name && leader.census.leader.some(c => c.label.includes(String((g.village.leader.rank+1)*25))))
  assert.ok(leader.rows[0].skills.some(skill => skill.active && Number(skill.xp)>0))
  assert.ok(s.state({focus:'toolbar:happiness'}).detail.lines.filter(line => line.depth).length === 2)
  const old = ctx.ButtonModernHelper.getSellTooltip
  ctx.ButtonModernHelper.getSellTooltip = () => { throw new Error('changed formatter') }
  assert.throws(sell,/changed formatter/)
  assert.equal(ctx.dojo,original)
  ctx.ButtonModernHelper.getSellTooltip = old
})
