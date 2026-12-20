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

test('pending confirmations freeze ticks, production and undo TTL until answered', integration, t => {
  const { s, g, send, panel } = fixture(t)
  const field = g.bld.get('field')
  const undo = g.registerUndoChange()
  undo.ttl = 95
  const sell = panel('Bonfire','buildings').items.find(i => i.id === 'buildings:field').links.find(l => l.id.endsWith('/sell'))
  const state = send('act', { view:{tab:'Bonfire'}, id:sell.id, shift:true })
  assert.ok(state.prompt)
  const frozen = { ticks:g.ticks, catnip:g.resPool.get('catnip').value, day:g.calendar.day, val:field.val, ttl:undo.ttl }
  for (let i = 0; i < 20; i++) s.tick()
  assert.deepEqual({ ticks:g.ticks, catnip:g.resPool.get('catnip').value, day:g.calendar.day, val:field.val, ttl:undo.ttl }, frozen)
  const after = send('answer', { id:state.prompt.id, accept:false })
  assert.equal(after.prompt, null)
  assert.equal(g.undoChange, undo)
  assert.equal(field.val, frozen.val)
  s.tick()
  assert.equal(g.ticks, frozen.ticks + 1)
  assert.equal(undo.ttl, frozen.ttl - 1)
})

test('shift sell confirmations create the original restorable undo for every sell controller', integration, t => {
  const cases = [
    { tab:'Bonfire', id:'buildings:mine', action:'sell', manager:'bld', value:g => g.bld.get('mine').val,
      label:g => g.bld.get('mine').label },
    { tab:'Space', id:'spaceBuilding:spaceElevator', action:'sell', manager:'space',
      value:g => g.space.getBuilding('spaceElevator').val, label:g => g.space.getBuilding('spaceElevator').label },
    { tab:'Religion', id:'religion:solarchant', action:'sellRU', manager:'religion',
      value:g => g.religion.getRU('solarchant').val, label:g => g.religion.getRU('solarchant').label }
  ]
  for (const c of cases) {
    const { s, g, ctx, send } = fixture(t)
    const st = s.state({ tab:c.tab })
    const item = st.sections.flatMap(section => section.items).find(i => i.id === c.id)
    const link = item.links.find(l => l.id.endsWith('/sell'))
    const before = c.value(g)
    const prompt = send('act', { view:{tab:c.tab}, id:link.id, shift:true }).prompt
    assert.equal(prompt.title, '全部出售', c.id)
    assert.equal(prompt.text, ctx.$I('sell.all.confirmation.msg'))
    assert.equal(c.value(g), before)
    send('answer', { id:prompt.id, accept:true })
    const sold = before - c.value(g)
    assert.ok(sold > 0, c.id)
    assert.equal(g.undoChange.events.length, 1)
    const event = g.undoChange.events[0]
    assert.equal(event.managerId, c.manager)
    assert.deepEqual(event.data, { action:c.action, metaId:c.id.split(':')[1], val:sold })
    assert.equal(event.description, ctx.$I('ui.undo.bld.sell', [sold, c.label(g)]))
    send('undo')
    assert.equal(c.value(g), before)
    assert.equal(g.undoChange, null)
  }
})

test('the English sell-all prompt has a title and cancelling keeps the building', integration, t => {
  const { g, send, t:msg } = fixture(t, { save:advancedSave(), language:'en' })
  const mine = g.bld.get('mine')
  const before = mine.val
  const { prompt } = send('act', { view:{tab:'Bonfire'}, id:'buildings:mine/sell', shift:true })
  assert.equal(prompt.title, 'Sell all')
  assert.equal(prompt.text, msg('sell.all.confirmation.msg'))
  send('answer', { id:prompt.id, accept:false })
  assert.equal(mine.val, before)
})

test('empty buildings keep both disabled activation menus without exposing actions', integration, t => {
  const { s, g, send } = fixture(t)
  for (const [tab,id] of [['Bonfire','buildings:brewery'], ['Religion','transcendenceUpgrades:holyGenocide'],
    ['Time','chronoforge:temporalPress']]) {
    const view = {tab}
    const item = s.state(view).sections.flatMap(section => section.items).find(i => i.id === id)
    const controls = item.links.filter(l => l.group === 'off' || l.group === 'on')
    assert.deepEqual(controls.map(l => l.id.slice(id.length+1)), ['off','off25','offAll','on','on25','onAll'])
    assert.ok(controls.every(l => l.disabled))
    for (const link of controls) assert.throws(() => send('act', {view,id:link.id}), /不可用/)
  }
  const brewery = g.bld.get('brewery')
  const links = () => s.state().sections.flatMap(section => section.items)
    .find(i => i.id === 'buildings:brewery').links.filter(l => !l.disabled).map(l => l.group)
  Object.assign(brewery, {val:1,on:0})
  assert.ok(links().includes('on') && !links().includes('off'))
  send('act', {id:'buildings:brewery/on'})
  assert.equal(brewery.on,1)
  assert.ok(!links().includes('on') && links().includes('off'))
})

test('pinned trade resources and loadout selection survive a save and a language change', integration, t => {
  const { s, g, ctx, send } = fixture(t)
  const zebras = g.diplomacy.get('zebras')
  zebras.embassyLevel = 1
  const pin = () => send('act', {view:{tab:'Trade'}, id:'embassyButton:zebras/pin'})
  const trade = state => state.pins.find(p => p.id === 'pinned:zebras')
  const resources = trade(pin()).trade
  assert.deepEqual(resources.map(r => r.id), ['slab','iron'])
  assert.deepEqual(resources.map(r => r.label), ['slab','iron'].map(id => g.resPool.get(id).title))
  assert.equal(trade(pin()),undefined)
  pin()
  for (const title of ['Team A','Team B']) {
    const loadout = new ctx.com.nuclearunicorn.game.village.Loadout(g)
    Object.assign(loadout,{title,pinned:true})
    g.village.loadoutController.loadouts.push(loadout)
  }
  const view = {tab:'Village'}
  const loadouts = () => s.state(view).sections.find(s => s.id === 'loadouts').items.filter(i => i.selected !== undefined)
  const pinned = () => s.state().pins.filter(p => p.id.startsWith('pinned:loadout:'))
  send('act',{view,id:loadouts()[0].id})
  assert.deepEqual(Array.from(loadouts(),i => i.label),['> Team A <','Team B'])
  assert.deepEqual(pinned().map(p => p.selected),[true,false])
  send('act',{id:pinned()[1].id})
  send('language',{language:'en'})
  assert.deepEqual(Array.from(loadouts(),i => i.label),['Team A','> Team B <'])
  assert.deepEqual(pinned().map(p => [p.label,p.selected]),[['Set loadout Team A',false],['Set loadout Team B',true]])
  assert.deepEqual(trade(s.state()).trade.map(r => r.id),['slab','iron'])
})

test('building automation links work before the first copy is built', integration, t => {
  const { s, g, send } = fixture(t)
  const cfu = g.time.getCFU('temporalPress')
  assert.equal(cfu.val, 0)
  const item = s.state({ tab:'Time' }).sections.flatMap(section => section.items).find(i => i.id === 'chronoforge:temporalPress')
  const link = item.links.find(l => l.id.includes('toggleAutomationLink'))
  assert.ok(link)
  assert.equal(link.disabled, false)
  send('act', { view:{tab:'Time'}, id:link.id })
  assert.equal(cfu.isAutomationEnabled, true)
})

test('batch quick links use the same DOM order as the original Web view', integration, t => {
  const { s, g } = fixture(t)
  const groups = (tab, id) => s.state({tab}).sections.flatMap(section => section.items)
    .find(i => i.id === id).links.map(link => link.group)
  assert.deepEqual(groups('Village','village:huntBtn'), ['allLink','halfLink','fifthLink'])
  assert.deepEqual(groups('Village','village:festivalBtn'), ['x100Link','x10Link'])
  assert.deepEqual(groups('Religion','religion:sacrificeBtn'), ['allLink','halfLink','fifthLink'])
  assert.deepEqual(groups('Religion','religion:sacrificeAlicornsBtn'), ['allLink','halfLink','fifthLink'])
  assert.deepEqual(groups('Religion','religion:refineTCBtn'), ['allLink','halfLink','fifthLink'])
  assert.deepEqual(groups('Time','chronoforge:0'), ['tenErasLink','previousCycleLink','nextCycleLink'])
  g.opts.showNonApplicableButtons = true
  assert.deepEqual(groups('Religion','religion:refineBtn'), ['hundredLink','twentyFiveLink','fiveLink'])
})

test('census sorting changes the live kitten order used by later actions', integration, t => {
  const { s, g } = fixture(t)
  const sim = g.village.sim
  const before = sim.kittens.slice()
  assert.equal(before.filter(k => k.favorite).length, 0)
  sim.kittens[5].favorite = true
  const sort = key => s.execute({op:'census', generation:s.generation, censusPanel:'test', open:true, view:{tab:'Village',sort:key}})
  const expected = sim.kittens.slice().sort((a,b) => a.rank - b.rank || a.exp - b.exp)
  expected.sort((a,b) => a.favorite === b.favorite ? 0 : a.favorite ? 1 : -1)
  const page = s.state({ tab:'Village', sort:'favorite' }).sections.find(section => section.census)
  assert.ok(sim.kittens.every((k, i) => k === before[i]))
  sort('favorite')
  assert.ok(sim.kittens.every((k, i) => k === expected[i]))
  assert.ok(sim.kittens.some((k, i) => k !== before[i]))
  assert.ok(page.rows[0].label.includes(expected.at(-1).name))
  s.state({ tab:'Village', sort:'exp' })
  s.inspect('Village')
  assert.ok(sim.kittens.every((k, i) => k === expected[i]))
  const copy = new Session(source, {save:s.runtime.serialize()})
  t.after(() => copy.runtime.dispose())
  assert.equal(copy.runtime.g.village.sim.kittens.findIndex(k => k.favorite), before.length - 1)
  const byExp = expected.slice().sort((a,b) => a.rank-b.rank || a.exp-b.exp)
  sort('exp')
  assert.ok(sim.kittens.every((k, i) => k === byExp[i]))
})

test('census refresh follows real population events only while a census is open', integration, t => {
  const { s, g, send } = fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  g.isPaused = true
  const sim = g.village.sim
  const favorite = sim.kittens[5]
  favorite.favorite = true
  const command = (censusPanel, sort, open = true) => ({ censusPanel, open, view:{tab:'Village', sort} })
  const visit = (...args) => send('census', command(...args))
  const add = () => { sim.addKitten(); return sim.kittens.at(-1) }

  visit('main','favorite')
  assert.equal(sim.kittens.at(-1), favorite)
  const born = add()
  g.villageTab.requestCensusRefresh()
  s.state({tab:'Village',sort:'color'})
  s.inspect('Village')
  assert.equal(sim.kittens.at(-1), born, 'ordinary reads never apply the pending refresh')
  s.tick()
  assert.equal(sim.kittens.at(-1), favorite, 'new arrivals must be sorted by the active census')

  const second = sim.kittens.find(k => k !== favorite && k.rank > 0)
  assert.ok(second)
  second.favorite = true
  const original = sim.kittens.slice()
  for (const { id:tab } of s.state().tabs) s.state({tab})
  s.inspect('Village')
  s.tick()
  assert.ok(original.every((k,i) => k === sim.kittens[i]), 'unrelated reads and ticks do not re-sort')

  visit('another','exp')
  assert.notEqual(sim.kittens.at(-1), favorite)
  visit('another','exp',false)
  now += 2000
  s.renewCensus({...command('main','favorite'),generation:s.generation})
  now += 2000
  add()
  s.tick()
  assert.ok(sim.kittens.at(-1).favorite, 'closing another pane preserves the live favorite sort')

  now += 4000
  const afterDisconnect = add()
  s.tick()
  assert.equal(sim.kittens.at(-1), afterDisconnect, 'stale panes cannot keep sorting after disconnect')
  visit('main','favorite')
  assert.ok(sim.kittens.at(-1).favorite, 'reopening applies the visible sort')
  visit('main','favorite',false)
  const afterClose = add()
  s.tick()
  assert.equal(sim.kittens.at(-1), afterClose, 'closing the final census restores background behavior')
})

test('census row promotion reorders real cats but the government shortcut only updates its display', integration, t => {
  const { s, g, send, panel } = fixture(t)
  const view = {tab:'Village',sort:'exp'}
  send('census',{censusPanel:'main',open:true,view})
  const sim = g.village.sim
  const census = () => panel('Village','census',view)
  const index = census().rows.findIndex((row,i) => i > 0 && row.controls.some(c => c.id.endsWith('/promote')))
  assert.ok(index > 0)
  const kitten = sim.kittens.at(-1-index)
  const rank = kitten.rank
  g.village.makeLeader(kitten)
  const government = census().census.leader.find(c => c.id.endsWith('/promoteLeader'))
  const row = census().rows[index].controls.find(c => c.id.endsWith('/promote'))
  assert.ok(government && row && government.id !== row.id)
  send('act',{id:government.id,view})
  assert.equal(kitten.rank,rank+1)
  assert.equal(sim.kittens.at(-1-index),kitten, 'the government link does not re-sort the real herd')
  // Give the same leader enough XP to make the row action available again.
  kitten.exp = g.village.getRankExp(kitten.rank) + 100
  send('act',{id:row.id,view})
  assert.equal(kitten.rank,rank+2)
  assert.equal(sim.kittens.at(-1),kitten, 'row promotion triggers the original census sort')
})

test('adore confirmation repairs the undo entry with the epiphany gained after the callback', integration, t => {
  const { s, g, send } = fixture(t)
  const ratio = g.religion.faithRatio
  const prompt = send('act', { view:{tab:'Religion'}, id:'religion:adoreBtn' }).prompt
  assert.ok(prompt)
  send('answer', { id:prompt.id, accept:true })
  const gain = g.religion.faithRatio - ratio
  assert.ok(gain > 0)
  const event = g.undoChange.events.find(e => e.managerId === g.religion.id && e.data.action === 'adore')
  assert.equal(event.data.epiphanyGained, gain)
  send('undo')
  assert.ok(Math.abs(g.religion.faithRatio - ratio) <= Math.abs(ratio) * 1e-12)
})

test('waiting in a build-all confirmation does not add resources or buildings', integration, t => {
  const s = new Session(source)
  t.after(() => s.runtime.dispose())
  const g = s.runtime.g
  const send = (op, args = {}) => s.execute({ op, generation:s.generation, ...args })
  for (let i = 0; i < 15; i++) send('act', { id:'gather' })
  for (let i = 0; i < 12; i++) s.tick()
  send('act', { id:'buildings:field' })
  assert.equal(g.bld.get('field').val, 1)
  const field = s.state({ tab:'Bonfire', focus:'buildings:field' }).sections
    .flatMap(section => section.items).find(i => i.id === 'buildings:field')
  g.resPool.get('catnip').value = field.prices[0].amount
  send('act', { view:{tab:'Bonfire'}, id:'buildings:field', shift:true })
  assert.ok(s.state().prompt)
  for (let i = 0; i < 20; i++) s.tick()
  send('answer', { id:s.state().prompt.id, accept:true })
  assert.equal(g.bld.get('field').val, 2)
})

test('there is no calendar tooltip without date details', integration, t => {
  const { s, g, t:msg } = fixture(t, {})
  const date = () => s.state({focus:'calendar:date'}).detail
  assert.equal(date(),undefined)
  g.calendar.year = 100001
  assert.deepEqual(date().lines,[{label:msg('calendar.year.tooltip'),value:g.calendar.year.toLocaleString()}])
})

test('calendar hover details expose the real year, cycle effects, festival effects and cycle color', integration, t => {
  const { s, g, t: msg } = fixture(t)
  const cal = g.calendar
  const date = s.state({ focus:'calendar:date' })
  assert.equal(date.calendar.fullYear, msg('calendar.year.tooltip') + ' ' + cal.year.toLocaleString() + '\n' +
    msg('calendar.trueYear') + ' ' + Math.trunc(cal.trueYear()))
  assert.deepEqual(date.detail.lines, [
    {label:msg('calendar.year.tooltip'), value:cal.year.toLocaleString()},
    {label:msg('calendar.trueYear'), value:String(Math.trunc(cal.trueYear()))},
  ])
  const cycle = cal.cycles[cal.cycle]
  const percent = value => (value > 1 ? '+' : '') + ((value - 1) * 100).toFixed(0) + '%'
  const expected = [
    {label:msg('cycle.effects.title') + ':', value:''},
    ...Object.entries(cycle.effects).map(([effect, value]) =>
      ({label:g.getEffectMeta(effect).title + ':', value:percent(value)})),
    {label:msg('cycle.effects.festival.title'), value:''},
    ...Object.entries(cycle.festivalEffects).map(([effect, value]) =>
      ({label:g.getEffectMeta(effect).title + ':', value:percent(value)})),
  ]
  const cycleDetail = s.state({ focus:'calendar:cycle' }).detail
  assert.equal(cycleDetail.title, s.state().calendar.cycle)
  assert.deepEqual(cycleDetail.lines, expected)
  const oldColor = s.state().calendar.cycleColor
  assert.equal(oldColor, cal.cycleYearColor())
  g.prestige.getPerk('numerology').researched = false
  assert.ok(!s.state({ focus:'calendar:cycle' }).detail.lines.some(line => line.label === msg('cycle.effects.title') + ':'))
  g.prestige.getPerk('numerology').researched = true
  const days = cal.festivalDays
  cal.festivalDays = 0
  assert.ok(!s.state({ focus:'calendar:cycle' }).detail.lines.some(line => line.label === msg('cycle.effects.festival.title')))
  cal.festivalDays = days
  const knowledge = g.science.get('paradoxalKnowledge')
  knowledge.researched = false
  assert.equal(s.state({ focus:'calendar:date' }).detail.lines.length, 1)
  knowledge.researched = true
  cal.cycleYear = (cal.cycleYear + 1) % cal.cycleYearColors.length
  assert.notEqual(s.state().calendar.cycleColor, oldColor)
  assert.equal(s.state().calendar.cycleColor, cal.cycleYearColor())
})

test('craft resource hover includes engineer output, consumption and depletion forecasts', integration, t => {
  const { s, g, t: msg } = fixture(t)
  assert.ok(s.state().crafts.some(row => row.id === 'thorium'))
  const thorium = s.state({ focus:'resource:thorium' }).detail
  const production = thorium.lines.find(line => line.label.includes(msg('res.stack.engineer')))
  assert.ok(production)
  assert.match(production.value, /^\+/)
  assert.ok(thorium.note.includes(msg('res.toZero')))
  const uranium = s.state({ focus:'resource:uranium' }).detail
  const consumption = uranium.lines.find(line => line.label.includes(msg('res.stack.engineer')))
  assert.ok(consumption)
  assert.match(consumption.value, /^-/)
  assert.ok(uranium.note.includes(msg('res.toCap')))
  assert.ok(g.workshop.getConsumptionEngineers().uranium < 0)
})

test('pollution hover uses localized upstream levels, trend and warnings', integration, t => {
  const { s, g, t: msg } = fixture(t)
  const note = () => s.state({ focus:'toolbar:pollution' }).detail.note
  const amount = () => 'CO₂: ' + g.getDisplayValueExt(g.bld.cathPollution / g.bld.getPollutionLevelBase() * 100) + 'ppm'
  assert.equal(note(), [msg('pollution.level0'), msg('pollution.increasing'), amount()].join('\n'))
  assert.ok(!/Pollution is|Polution per tick|Pollution level/.test(note()))
  g.bld.cathPollution = 3e6
  assert.ok(note().includes(msg('pollution.level1.warning')))
  assert.ok(note().includes(msg('pollution.increasing')))
  g.bld.cathPollution = 1e8
  assert.ok(note().includes(msg('pollution.level1')))
  assert.ok(note().includes(msg('pollution.level2')))
  assert.ok(!note().startsWith('Pollution'))
})

test('pollution notice follows localized warning transitions, not every ppm change', integration, t => {
  const {s,g,t:msg} = fixture(t)
  g.science.get('ecology').researched = true
  const tool = () => s.state({focus:'toolbar:pollution'})
  g.bld.cathPollution = 4970000
  const before = tool()
  assert.ok(before.toolbar.pollutionNotice)
  g.bld.cathPollution = 4995000
  assert.equal(tool().toolbar.pollutionNotice,before.toolbar.pollutionNotice)
  assert.notEqual(tool().toolbar.pollution.value,before.toolbar.pollution.value)
  g.bld.cathPollution = 5005000
  const after = tool()
  assert.notEqual(after.toolbar.pollutionNotice,before.toolbar.pollutionNotice)
  assert.ok(after.toolbar.pollutionNotice.includes(msg('pollution.level1')))
  assert.equal(after.detail.note,after.toolbar.pollutionNotice + '\nCO₂: ' + after.toolbar.pollution.value)
  g.opts.disablePollution = true
  assert.equal(tool().toolbar.pollutionNotice,'')
  assert.equal(tool().detail,undefined)
})

test('event history retains its limit, original filter order and live filter semantics', integration, t => {
  const {s,g,send} = fixture(t)
  g.clearLog()
  g.science.get('calendar').researched = true
  g.calendar.year = 42
  for (let i=0; i<g.console.maxMessages+3; i++) {
    g.msg('Event '+i,i===42?'urgent':'notice',['trade','craft','hunt'][i%3],i===42)
  }
  const history = s.state()
  assert.equal(history.logLimit,g.console.maxMessages)
  assert.equal(history.messages.length,g.console.maxMessages)
  assert.deepEqual(Array.from(history.messages,m => [m.text,m.type,m.bullet]).slice(0,2),
    [['Event 42','urgent',false],['Event 41','notice',true]])
  assert.equal(history.messages.at(-1).text,'Event 3')
  assert.ok(history.messages.every(m => m.date === history.messages[0].date))
  assert.ok(history.messages[0].date.includes('42'))
  assert.deepEqual(history.filters.map(f => f.id),history.filters.map(f => f.id).sort())

  send('filter',{id:'trade',enabled:false})
  g.msg('Muted event','important','trade')
  assert.deepEqual(s.state().messages,history.messages,'a filter only suppresses new events')
  send('filter',{id:'trade',enabled:true})
  g.msg('Unmuted event','alert','trade')
  assert.equal(s.state().messages[0].text,'Unmuted event')
  assert.equal(send('clear').messages.length,0)
})

test('undo hover shows the description of the event it will reverse', integration, t => {
  const { s, g, send, t: msg } = fixture(t)
  assert.equal(s.state().undoDescription, '')
  const undo = g.registerUndoChange()
  undo.addEvent(g.bld.id, { action:'sell', metaId:'mine', val:3 }, msg('ui.undo.bld.sell', [3, g.bld.get('mine').label]))
  const view = s.state({ focus:'undo' })
  assert.equal(view.undoDescription, undo.getEventDescription(undo.events[0]))
  assert.equal(view.detail.id, 'undo')
  assert.equal(view.detail.title, view.undoDescription)
  assert.ok(view.undoDescription.includes('3'))
  send('undo')
  assert.equal(s.state().undoDescription, '')
})

test('the leader trait marks exactly the affected tab', integration, t => {
  const { s, g, t: msg } = fixture(t)
  const affected = { engineer:'Workshop', metallurgist:'Workshop', chemist:'Workshop', merchant:'Trade',
    manager:'Village', scientist:'Science', wise:'Religion' }
  for (const [name, tab] of Object.entries(affected)) {
    g.village.leader.trait = g.village.traits.find(trait => trait.name === name)
    const marked = s.state().tabs.filter(tab => tab.leaderTrait)
    assert.equal(marked.length, 1, name)
    assert.equal(marked[0].id, tab, name)
    assert.equal(marked[0].leaderTrait, name)
    assert.ok(marked[0].leaderTip.includes(msg('village.bonus.desc.' + name)))
  }
  g.village.leader.trait = g.village.traits.find(trait => trait.name === 'none')
  assert.equal(s.state().tabs.filter(tab => tab.leaderTrait).length, 0)
})

test('trade panel collapse writes the upstream race.collapsed field and survives reload', integration, t => {
  const { s, g } = fixture(t)
  const trade = () => s.state({ tab:'Trade' }).sections.filter(section => section.collapseAction)
  const zebras = trade().find(section => section.id === 'zebras')
  assert.equal(zebras.collapsed, false)
  s.execute({ op:'act', generation:s.generation, view:{ tab:'Trade' }, id:zebras.collapseAction })
  assert.equal(g.diplomacy.get('zebras').collapsed, true)
  assert.equal(trade().find(section => section.id === 'zebras').collapsed, true)
  const saved = JSON.parse(s.runtime.serialize())
  assert.equal(saved.diplomacy.races.find(race => race.name === 'zebras').collapsed, true)
  const reloaded = new Session(source, { save:s.runtime.serialize() })
  t.after(() => reloaded.runtime.dispose())
  assert.equal(reloaded.state({ tab:'Trade' }).sections.find(section => section.id === 'zebras').collapsed, true)
  s.execute({ op:'act', generation:s.generation, view:{ tab:'Trade' }, id:'trade:expandAll' })
  assert.ok(trade().every(section => !section.collapsed))
  s.execute({ op:'act', generation:s.generation, view:{ tab:'Trade' }, id:'trade:collapseAll' })
  assert.ok(trade().every(section => section.collapsed))
  s.execute({ op:'act', generation:s.generation, view:{ tab:'Trade' }, id:trade()[0].collapseAction })
  assert.equal(g.diplomacy.get(trade()[0].id).collapsed, false)
})

test('toolbar visibility follows the five-kitten boundary and electricity research, not watts', integration, t => {
  const { s, g } = fixture(t)
  const sim = g.village.sim
  sim.kittens.splice(6)
  assert.notEqual(s.state().toolbar.happiness, '')
  sim.kittens.pop()
  assert.equal(s.state().toolbar.happiness, '')
  assert.equal(s.state({focus:'toolbar:happiness'}).detail, undefined)
  const tech = g.science.get('electricity')
  const pool = g.resPool
  tech.researched = false
  Object.assign(pool, {energyProd:2,energyCons:3,energyWinterProd:0})
  assert.equal(s.state().toolbar.energy, '')
  assert.equal(s.state({focus:'toolbar:energy'}).detail, undefined)
  tech.researched = true
  const data = s.state({focus:'toolbar:energy'})
  assert.equal(data.toolbar.energyAlert, 'danger')
  assert.equal(data.detail.lines.at(-1).value, '-' + Math.floor((1-pool.getEnergyDelta())*100) + '%')
  assert.equal(data.detail.lines.length, 3)
  Object.assign(pool, {energyProd:0,energyCons:0,energyWinterProd:0})
  assert.ok(s.state().toolbar.energy.startsWith('0'))
  assert.equal(s.state({focus:'toolbar:energy'}).detail.lines.length, 2)
})
