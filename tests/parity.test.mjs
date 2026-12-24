// Adapter parity checks: the real engine remains the source of truth for game
// rules; these tests only verify that the plugin reads, maps and displays it.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createAdapter } from '../engine/adapter.js'
import { Session } from '../engine/session.js'
import { modifiers } from '../client/useSession.js'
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
  const act = id => {
    const view = { tab:'Challenges' }
    const item = s.state(view).sections.flatMap(section => section.items).find(item => item.id === id)
    return send('act',{view,id,checked:item?.checked === undefined ? undefined : !item.checked, selection:item?.selection})
  }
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

test('fractured names advance on paused Village updates and reserve ranks reroll on tab renders', integration, t => {
  const {s,g,send,adapter} = fixture(t)
  g.religion.getPact('fractured').val = 1
  g.isPaused = true
  send('view',{view:{tab:'Village'}})
  const kitten = g.village.sim.kittens.slice(-10).find(k => !k.isLeader)
  kitten.randTimer = 1
  const before = g.ticks
  s.tick()
  assert.equal(kitten.randTimer,0)
  s.tick()
  assert.ok(kitten.randTimer >= 10)
  assert.equal(g.ticks,before)
  const timer = kitten.randTimer
  s.state({tab:'Village'})
  s.state({tab:'Village',sort:'color'})
  assert.equal(kitten.randTimer,timer)

  g.prestige.getPerk('ascoh').researched = true
  g.challenges.reserves.reserveKittens = [kitten]
  g.rand = () => 0
  send('view',{view:{tab:'Challenges'}})
  assert.equal(adapter.reserveRank(kitten),1)
  g.rand = n => n-1
  assert.equal(adapter.reserveRank(kitten),1)
  send('view',{view:{tab:'Bonfire'}})
  send('view',{view:{tab:'Challenges'}})
  assert.equal(adapter.reserveRank(kitten),6)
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
  assert.match(badges().note, /\d+ \/ 20/)
  assert.equal(badges().rows.length, 20)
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
  assert.equal(send('queue',{view,change:'sort',checked:!sorted}).queue.sorted,!sorted)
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

test('pending confirmations freeze ticks until answered, then catch up the missed ticks', integration, t => {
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
  assert.equal(g.ticks, frozen.ticks + 20)
  assert.equal(undo.ttl, frozen.ttl - 20)
  s.tick()
  assert.equal(g.ticks, frozen.ticks + 21)
  assert.equal(undo.ttl, frozen.ttl - 21)
})

test('transcendence checks tier-gated unlocks after the confirmation completes', integration, t => {
  for (const [from, name] of [[0,'blackObelisk'], [2,'blackNexus'], [4,'blackCore']]) {
    const { s, g, send } = fixture(t)
    const r = g.religion
    g.science.get('cryptotheology').researched = true
    r.transcendenceTier = from
    r.tcratio = r._getTranscendTotalPrice(from)
    r.faithRatio = r._getTranscendNextPrice() + 10
    Object.assign(r.getRU('transcendence'), { on:1, val:1 })
    for (const upgrade of r.transcendenceUpgrades) {
      Object.assign(upgrade, { val:0, on:0, unlocked:upgrade.tier <= from })
    }
    const view = { tab:'Religion' }
    const transcend = () => send('act',{view,id:'religion:transcendBtn'}).prompt
    const initialFaith = r.faithRatio
    send('answer',{id:transcend().id,accept:false})
    assert.equal(r.transcendenceTier,from)
    assert.equal(r.faithRatio,initialFaith)
    assert.equal(r.getTU(name).unlocked,false)
    const state = send('answer',{id:transcend().id,accept:true,view})
    assert.equal(r.transcendenceTier,from+1)
    assert.equal(r.getTU(name).unlocked,true)
    assert.ok(state.sections.flatMap(section => section.items).some(item => item.id === 'transcendenceUpgrades:'+name))
    const order = s.state(view).sections.find(section => section.id === 'faith').items.map(item => item.id)
    assert.equal(order.indexOf('religion:transcendBtn'),order.indexOf('religion:transcendence')+1)
  }
})

test('confirmed purchases and sales do not save their previous state or postpone autosave', integration, t => {
  const { s, g, send, writes } = fixture(t)
  const view = { tab:'Bonfire' }
  const sell = () => send('act',{id:'buildings:mine/sell',view,shift:true}).prompt
  const initial = g.bld.get('mine').val
  assert.ok(initial > 0)
  g.ticksBeforeSave = 7
  const saved = s.state().lastSaved
  const count = writes.length
  send('answer',{id:sell().id,accept:false})
  assert.equal(g.ticksBeforeSave,7)
  send('answer',{id:sell().id,accept:true})
  assert.equal(g.bld.get('mine').val,0)
  assert.equal(g.ticksBeforeSave,7)
  assert.equal(s.state().lastSaved,saved)
  assert.equal(writes.length,count)
  for (let i=0;i<7;i++) s.tick()
  assert.equal(writes.length,count+1)
  const data = g._parseLSSaveData(writes.at(-1).current.save)
  assert.equal(data.buildings.find(b => b.name === 'mine')?.val ?? 0,0)
  assert.equal(s.state().saveKind,'auto')
  send('save')
  assert.equal(s.state().saveKind,'manual')
})

test('Mac Command and Ctrl are forwarded separately to the real controllers', integration, t => {
  const { g, send } = fixture(t)
  g.opts.batchSize = 10
  g.religion.getZU('blackPyramid').unlocked = true
  for (const [keys,count] of [[{metaKey:true},1],[{ctrlKey:true},10],[{},1]]) {
    const tears = g.resPool.get('tears')
    const sorrow = g.resPool.get('sorrow')
    tears.value = 1e6
    sorrow.value = 0
    send('act',{id:'religion:refineBtn',view:{tab:'Religion'},...modifiers(keys)})
    assert.equal(tears.value,1e6-count*10000)
    assert.equal(sorrow.value,count)
  }
})

test('ambassador status, government visibility and engineer hint follow the game state', integration, t => {
  const { s, g, panel, t:msg } = fixture(t)
  const job = g.village.getJob('ambassador')
  job.unlocked = true
  job.value = 1
  for (const [lack, status] of [[false,'active'],[true,'blocked']]) {
    job.lackResConvert = lack
    assert.equal(panel('Village','jobs').items.find(i=>i.id==='job:ambassador').activity,status)
  }
  g.challenges.getChallenge('anarchy').active = true
  g.village.removeLeader()
  const census = panel('Village','census')
  assert.equal(census.census.government,false)
  assert.equal(census.note,'')
  assert.equal(census.census.leader.length,0)
  const craft = panel('Workshop','craft')
  assert.ok(craft.noteTip.includes(msg('workshop.craftPanel.header.tooltip').split('<br>')[0]))
  assert.ok(s.state({tab:'Village'}).sections.some(section=>section.census))
})

test('special quantities, Iron Will observation and April 1 are exposed only when applicable', integration, t => {
  const { s, g, send, t:msg } = fixture(t, {})
  const res = g.resPool.get('catnip')
  res.unlocked = true
  res.visible = true
  const row = () => s.state().main.find(r => r.id === 'catnip')
  for (const [value, style] of [[42,'cosmic'],[69,'nice'],[404,'notfound'],[420,'blaze'],[666,'hail'],
    [777,'pray'],[7777,'pray'],[888,'lucky'],[8888,'lucky'],[1337,'leet'],[41,undefined]]) {
    res.value = value
    assert.equal(row().special,style)
  }
  g.ironWill = true
  g.calendar.observeRemainingTime = 15
  assert.equal(s.state().calendar.ironWillEvent,true)
  g.ironWill = false
  assert.equal(s.state().calendar.ironWillEvent,false)
  g.ironWill = true
  send('act',{id:'observe'})
  assert.equal(s.state().calendar.ironWillEvent,false)
  const gold = g.resPool.get('gold')
  gold.unlocked = true
  assert.equal(s.state({focus:'resource:gold'}).detail,undefined)
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,3,1,12)})
  try {
    assert.equal(s.state().aprilFools,msg('console.intro.zebra'))
    t.mock.timers.setTime(new Date(2026,3,2,12).getTime())
    assert.equal(s.state().aprilFools,undefined)
  } finally { t.mock.timers.reset() }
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
    send('undo',{token:s.state().undo})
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
  const pin = checked => send('act', {view:{tab:'Trade'}, id:'embassyButton:zebras/pin',checked})
  const trade = state => state.pins.find(p => p.id === 'pinned:zebras')
  const resources = trade(pin(true)).trade
  assert.deepEqual(resources.map(r => r.id), ['slab','iron'])
  assert.deepEqual(resources.map(r => r.label), ['slab','iron'].map(id => g.resPool.get(id).title))
  assert.deepEqual(trade(pin(true)).trade,resources,'repeated pin requests leave it pinned')
  assert.equal(trade(pin(false)),undefined)
  pin(true)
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
  send('save')
  send('language',{language:'en'})
  assert.deepEqual(Array.from(loadouts(),i => i.label),['Team A','> Team B <'])
  assert.deepEqual(pinned().map(p => [p.label,p.selected]),[['Set loadout Team A',false],['Set loadout Team B',true]])
  assert.deepEqual(trade(s.state()).trade.map(r => r.id),['slab','iron'])
})

test('quick actions remain available with carried-over exploration, worship and pinned entries', integration, t => {
  const {s,g,ctx,send} = fixture(t)
  g.challenges.getChallenge('atheism').active = true
  g.religion.faith = 100
  g.resPool.get('faith').value = 10
  const map = g.village.map
  map.lastBiome = map.biomes[0].name
  map.currentBiome = null
  map.squad.hp = map.getMaxHP()
  const race = g.diplomacy.get('zebras')
  Object.assign(race,{unlocked:false,pinned:true})
  g.prestige.getPerk('engeneering').researched = false
  const loadout = new ctx.com.nuclearunicorn.game.village.Loadout(g)
  Object.assign(loadout,{title:'Saved loadout',pinned:true})
  g.village.loadoutController.loadouts.push(loadout)
  const pins = s.state().pins
  assert.ok(pins.some(p=>p.id === 'pinned:zebras'))
  assert.ok(pins.some(p=>p.id.startsWith('pinned:loadout:')))
  send('act',{id:'praise'})
  assert.ok(g.religion.faith > 100)
  send('act',{id:'explore:last'})
  assert.equal(map.currentBiome,map.lastBiome)
  assert.ok(!s.state().pins.some(p=>p.id === 'explore:last'))
})

test('solar revolution tooltip uses current worship even before the next UI update', integration, t => {
  const {s,g,send} = fixture(t)
  const sr = g.religion.getRU('solarRevolution')
  Object.assign(sr,{val:1,on:1,unlocked:true})
  g.religion.faith = 11
  g.religion.faithRatio = 0
  g.resPool.get('faith').value = 100
  sr.calculateEffects(sr,g)
  const view = {tab:'Religion',focus:'religion:solarRevolution'}
  const effects = () => s.state(view).sections.flatMap(p=>p.items).find(i=>i.id===view.focus).effects
  const before = effects()
  send('act',{view,id:'religion:praiseBtn'})
  const rate = g.religion.getSolarRevolutionRatio()
  const actual = g.getEffectDisplayParams('solarRevolutionRatio',rate,false)
  assert.notDeepEqual(effects(),before)
  assert.ok(effects().some(([label,value])=> label === actual.displayEffectName && Number.parseFloat(value) === Number.parseFloat(actual.displayEffectValue)))
  g.ui.update()
  assert.equal(sr.effects.solarRevolutionRatio,rate)
})

test('building automation links work before the first copy is built', integration, t => {
  const { s, g, send } = fixture(t)
  const cfu = g.time.getCFU('temporalPress')
  assert.equal(cfu.val, 0)
  const item = s.state({ tab:'Time' }).sections.flatMap(section => section.items).find(i => i.id === 'chronoforge:temporalPress')
  const link = item.links.find(l => l.id.includes('toggleAutomationLink'))
  assert.ok(link)
  assert.equal(link.disabled, false)
  send('act', { view:{tab:'Time'}, id:link.id, checked:!link.checked })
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
  const sort = key => s.execute({op:'view', generation:s.generation, view:{tab:'Village',sort:key}})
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

test('census refresh follows the last selected game tab even when its client stops polling', integration, t => {
  const { s, g, send } = fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  g.isPaused = true
  const sim = g.village.sim
  const favorite = sim.kittens[5]
  favorite.favorite = true
  const visit = (sort, tab = 'Village') => send('view', {view:{tab,sort}})
  const add = () => { sim.addKitten(); return sim.kittens.at(-1) }

  visit('favorite')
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

  visit('exp')
  assert.notEqual(sim.kittens.at(-1), favorite)
  visit('favorite')
  now += 60_000
  add()
  s.tick()
  assert.ok(sim.kittens.at(-1).favorite, 'a background Village still processes population refreshes')
  s.state({ tab:'Bonfire' })
  add()
  s.tick()
  assert.ok(sim.kittens.at(-1).favorite, 'a passive view in another window does not select a tab')
  visit('favorite','Bonfire')
  const afterClose = add()
  s.tick()
  assert.equal(sim.kittens.at(-1), afterClose, 'switching to Bonfire stops Village rebuilds')
})

test('census row promotion reorders real cats but the government shortcut only updates its display', integration, t => {
  const { s, g, send, panel } = fixture(t)
  const view = {tab:'Village',sort:'exp'}
  send('view',{view})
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
  assert.equal(sim.kittens.at(-1-index),kitten, 'a row refresh waits for the UI update')
  g.ui.update()
  assert.equal(kitten.rank,rank+2)
  assert.equal(sim.kittens.at(-1),kitten, 'row promotion triggers the original census sort')
})

test('the filtered census keeps its rendered rows until the original refresh event', integration, t => {
  const {s,g,send} = fixture(t)
  g.village.clearJobs(true)
  g.village.updateResourceProduction()
  g.village.assignJob(g.village.getJob('woodcutter'),1)
  const view = {tab:'Village',sort:'exp',job:'woodcutter'}
  const rows = () => s.state(view).sections.find(p=>p.census).rows
  send('view',{view})
  assert.equal(rows().length,1)
  const first = rows()[0].id
  send('act',{view,id:'job:woodcutter'})
  g.ui.update()
  assert.equal(g.village.getWorkerKittens('woodcutter'),2)
  assert.deepEqual(Array.from(rows(),k=>k.id),[first])
  g.villageTab.requestCensusRefresh()
  g.ui.update()
  assert.equal(rows().length,2)
})

test('viewing statistics updates the upstream values that will be saved', integration, t => {
  const {s,g,send} = fixture(t)
  const stat = g.stats.getStat('transcendenceTier')
  stat.val = 0
  s.state({tab:'Stats'})
  assert.equal(stat.val,0)
  send('view',{view:{tab:'Stats'}})
  assert.equal(stat.val,g.religion.transcendenceTier)
  g.religion.transcendenceTier++
  g.ui.update()
  assert.equal(stat.val,g.religion.transcendenceTier)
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
  send('undo',{token:s.state().undo})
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
  send('undo',{token:view.undo})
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
  s.execute({ op:'act', generation:s.generation, view:{ tab:'Trade' }, id:zebras.collapseAction, checked:true })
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
  s.execute({ op:'act', generation:s.generation, view:{ tab:'Trade' }, id:trade()[0].collapseAction, checked:false })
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

test('an Iron Will build confirmation suspends the redshift queue loop until answered', integration, t => {
  const s = new Session(source)
  t.after(() => s.runtime.dispose())
  const g = s.runtime.g
  g.science.get('archery').researched = true
  g.ironWill = true
  g.resPool.get('wood').value = 100
  g.resPool.get('catnip').value = 100
  g.time.queue.addToQueue('hut', 'buildings', 'Hut')
  g.time.queue.addToQueue('field', 'buildings', 'Field')
  g.isPaused = false
  g.opts.enableRedshift = true
  g.time.timestamp -= 1250 * 2000
  s.tick()
  assert.ok(s.runtime.signals.prompt)
  assert.equal(g.bld.get('hut').val, 0)
  assert.equal(g.time.queue.queueItems.length, 2)
  s.execute({ op:'answer', generation:s.generation, id:s.runtime.signals.prompt.id, accept:true })
  assert.equal(g.bld.get('hut').val, 2)
  assert.equal(g.bld.get('field').val, 1)
  assert.equal(g.time.queue.queueItems.length, 0)
  assert.equal(g.resPool.get('catnip').value, 90)
  assert.equal(g.ironWill, false)
  for (let i = 0; i < 25; i++) s.tick()
  assert.equal(g.resPool.get('catnip').value, 94.6875)
})

test('a government promotion plus a view reopen re-sorts the live census and the leader flag is an action', integration, t => {
  const { s, g, send, panel } = fixture(t)
  const view = { tab:'Village', sort:'exp' }
  send('view', { view })
  const sim = g.village.sim
  const census = () => panel('Village', 'census', view)
  const row = census().rows[1]
  send('act', { view, id:row.controls.find(control => control.id.endsWith('/leader')).id })
  const leader = g.village.leader
  assert.equal(leader, sim.kittens.at(-2))
  const promoteLeader = census().census.leader.find(control => control.id.endsWith('/promoteLeader'))
  send('act', { view, id:promoteLeader.id })
  assert.equal(leader.rank, 16)
  const before = sim.kittens.slice()
  send('view', { view, reopen:true })
  assert.equal(sim.kittens.at(-1), leader)
  assert.ok(before.some((kitten, i) => kitten !== sim.kittens[i]))
  sim.kittens.reverse()
  const flag = census().rows.find(row => row.leader).controls.find(control => control.id.endsWith('/leader'))
  assert.ok(flag)
  send('act', { view, id:flag.id })
  assert.equal(sim.kittens.at(-1), leader)
})

test('importing a save that hides the Village returns the engine view to Bonfire', integration, t => {
  const { s, send } = fixture(t)
  send('view', { view:{ tab:'Village', sort:'favorite' } })
  assert.equal(s.runtime.activeView.tab, 'Village')
  const early = new Session(source)
  t.after(() => early.runtime.dispose())
  const earlySave = early.execute({ op:'export', generation:early.generation })
  send('import', { confirmed:true, save:earlySave })
  assert.equal(s.runtime.activeView.tab, 'Bonfire')
  assert.equal(s.runtime.g.villageTab.visible, false)
  const late = new Session(source, { save:advancedSave() })
  t.after(() => late.runtime.dispose())
  const lateSave = late.execute({ op:'export', generation:late.generation })
  send('import', { confirmed:true, save:lateSave })
  assert.equal(s.runtime.activeView.tab, 'Bonfire')
  assert.equal(s.runtime.g.village.sim.kittens.at(-1).name, late.runtime.g.village.sim.kittens.at(-1).name)
  assert.equal(s.runtime.g.village.sim.kittens.at(-1).favorite, false)
})

test('fractured Village renders advance aliases with the hidden map refresh counts', integration, t => {
  const { s, g } = fixture(t)
  g.religion.getPact('fractured').val = 1
  g.isPaused = true
  s.execute({ op:'view', generation:s.generation, view:{ tab:'Village' } })
  const leader = g.village.leader
  let leaderCalls = 0
  let kittenCalls = 0
  const original = g.village.getStyledName
  g.village.getStyledName = function (kitten, ...args) {
    if (kitten === leader) leaderCalls++
    else kittenCalls++
    return original.call(this, kitten, ...args)
  }
  const count = fn => { leaderCalls = 0; kittenCalls = 0; fn(); return [leaderCalls, kittenCalls] }
  assert.deepEqual(count(() => g.ui.render()), [6, 30])
  assert.deepEqual(count(() => g.ui.update()), [2, 10])
  g.villageTab.requestCensusRefresh()
  assert.deepEqual(count(() => g.ui.update()), [4, 20])
  assert.deepEqual(count(() => s.execute({ op:'view', generation:s.generation, view:{ tab:'Village', sort:'color' } })), [2, 10])
  assert.deepEqual(count(() => s.tick()), [2, 10])
})

test('a village refresh updates squad stats from the last exploration', integration, t => {
  const { s, g } = fixture(t)
  g.isPaused = true
  const map = g.village.map
  map.squad.atk = 2
  map.squad.def = 1
  s.execute({ op:'view', generation:s.generation, view:{ tab:'Village' } })
  assert.equal(map.squad.atk, 39)
  assert.equal(map.squad.def, 38)
  assert.equal(map.squad.atk, map.getLeaderCombatStats(g.village.leader).atk + g.getEffect('explorerAtk'))
})

test('building filter membership stays frozen until the building tab renders again', integration, t => {
  const { s, g } = fixture(t)
  g.opts.highlightUnavailable = true
  const view = { tab:'Bonfire' }
  const items = () => s.state(view).sections.find(section => section.id === 'buildings').items
  const item = items().find(item => item.filters?.allEnabled)
  assert.ok(item)
  for (const price of g.bld.getBuildingExt(item.id.slice('buildings:'.length)).meta.prices) {
    g.resPool.get(price.name).value = 0
  }
  const stale = items().find(row => row.id === item.id)
  assert.equal(stale.enabled, false)
  assert.equal(stale.filters.allEnabled, true)
  s.execute({ op:'view', generation:s.generation, view, reopen:true })
  assert.equal(items().find(row => row.id === item.id).filters.allEnabled, false)
})

test('challenge actions and tooltips live outside the collapsible challenge list', integration, t => {
  const { s, g } = fixture(t)
  g.challenges.challenges.find(challenge => challenge.unlocked).pending = true
  g.challenges.reserves.reserveResources = { wood:1 }
  const page = s.state({ tab:'Challenges' })
  assert.ok(!page.sections.find(section => section.id === 'challenges').items.some(item => item.id === 'challenge:apply'))
  const apply = page.sections.find(section => section.id === 'challenge-actions').items[0]
  assert.equal(apply.id, 'challenge:apply')
  assert.ok(apply.description)
  const claim = page.sections.flatMap(section => section.items).find(item => item.id === 'reserve:claim')
  assert.ok(claim.description)
  const effects = page.sections.find(section => section.id === 'details').items[0]
  assert.equal(effects.description, s.runtime.t('challendge.effects.toggle.desc'))
  assert.ok(effects.description.length > 0)
})

test('a blocked policy click only logs the upstream message', integration, t => {
  const { s, g } = fixture(t)
  const policy = g.science.policies.find(policy => policy.requiredLeaderJob)
  assert.ok(policy)
  g.village.leader.job = 'engineer'
  const before = g.console.messages.length
  s.execute({ op:'act', generation:s.generation, view:{ tab:'Science' }, id:'policies:' + policy.name })
  assert.equal(g.console.messages.length, before + 1)
  assert.ok(g.console.messages.at(-1).text.includes(policy.label))
  assert.equal(policy.researched, false)
})

test('a manual save stores the click count from before the click then counts the click', integration, t => {
  const { s, g, writes } = fixture(t)
  const clicks = g.stats.getStat('totalClicks')
  clicks.val = 0
  s.execute({ op:'save', generation:s.generation, clicks:1 })
  assert.equal(clicks.val, 1)
  const saved = g._parseLSSaveData(writes.at(-1).current.save)
  assert.equal(saved.stats.find(stat => stat.name === 'totalClicks').val, 0)
})

test('UI-only clicks preceding Save in the same poll are already in the saved file', integration, t => {
  const { s, g, writes } = fixture(t)
  const stat = g.stats.getStat('totalClicks')
  stat.val = 0
  for (const clicksBefore of [-1, 3, 1.5]) {
    assert.throws(() => s.execute({op:'save', generation:s.generation, clicks:2, clicksBefore}))
    assert.equal(stat.val, 0)
  }
  s.execute({op:'save', generation:s.generation, clicks:2, clicksBefore:1})
  assert.equal(stat.val, 2)
  const saved = g._parseLSSaveData(writes.at(-1).current.save)
  assert.equal(saved.stats.find(entry => entry.name === 'totalClicks').val, 1)
})

test('Time preserves raw Web reset reward and flux-cap values without changing the reward', integration, t => {
  const {g, panel} = fixture(t)
  const reset = g.getResetPrestige.bind(g)
  g.getResetPrestige = () => ({...reset(), paragonPoints:12473})
  g.resPool.get('temporalFlux').maxValue = 12345
  assert.match(panel('Time','time').meters[0].value, / \/ 12345$/)
  assert.match(panel('Time','reset').note, /: 12473 \(/)
  assert.equal(g.getResetPrestige().paragonPoints, 12473)
})

test('importing with Village rendered clears an obsolete trait, but not a locked job filter', integration, t => {
  const {s,send,panel} = fixture(t)
  const early = new Session(source)
  t.after(()=>early.runtime.dispose())
  const g = early.runtime.g
  Object.assign(g.bld.get('hut'),{val:3,on:3,unlocked:true})
  g.ironWill = false
  // Modern saves reconstruct a kitten from its seed, not its mutable trait.
  g.village.sim.generateKittenSeed=()=>0
  g.village.sim.addKitten()
  assert.notEqual(g.village.sim.kittens[0].trait.name,'scientist')
  const earlySave = early.runtime.exportSave()
  const view={tab:'Village',trait:'scientist',job:'engineer'}
  send('view',{view})
  assert.equal(s.runtime.activeView.trait,'scientist')
  assert.equal(panel('Village','census',view).census.selected.job,'engineer')
  const imported=send('import',{confirmed:true,save:earlySave,view})
  assert.equal(imported.tab,'Village')
  assert.equal(imported.sections.some(section=>section.census),false)
  assert.deepEqual(imported.viewPatch,{trait:''})
  assert.equal(s.runtime.activeView.trait,'')
  assert.equal(s.runtime.activeView.job,'engineer')
  const retained={...view,...imported.viewPatch}
  s.runtime.g.science.get('civil').researched=true
  const small=panel('Village','census',retained)
  assert.equal(small.census.selected.job,'')
  assert.equal(small.census.total,0)
  assert.ok(small.census.emptyMessage)
  assert.equal(s.runtime.g.village.sim.kittens.length,1)
  send('import',{confirmed:true,save:advancedSave(),view:retained})
  const restored=panel('Village','census',retained)
  assert.equal(restored.census.selected.trait,'')
  assert.equal(restored.census.selected.job,'engineer')
  assert.ok(restored.census.total>10)
})
