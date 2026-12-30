// Reference parity test: the original game is the oracle for displayed data
// and for action results. Intercept a private browser context's requests in
// memory. No game files are served, copied into the plugin or sent over the
// network, and neither side opens a user's save directory.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { runInContext } from 'node:vm'
import { reference, freezeGame } from '../tests/reference.mjs'
import { Session } from '../engine/session.js'
import { advancedSave, source } from '../tests/source.mjs'
import { launchBrowser } from './platform.mjs'
import { modifiers } from '../client/useSession.js'

assert.ok(source, 'Place the full pinned Web checkout in kittens/')
const copy = advancedSave()
let browser
const errors = []
const normalize = str => str.replace(/\s/g, '')
const session = new Session(source, { save: copy })
const send = (op, args) => session.execute({ op, generation: session.generation, ...args })
const act = (tab, id, ctrl = false, intent = {}) => send('act', { view: { tab }, id, ctrl, ...intent })
const section = (tab, id) => session.state({ tab }).sections.find(s => s.id === id)

function prepareBirth(game) {
  const hut = game.bld.get('hut')
  hut.val++
  hut.on++
  game.calculateAllEffects()
  game.village.sim.nextKittenProgress = 1
}

function prepareStarvation(game) {
  game.village.clearJobs(true)
  game.village.updateResourceProduction()
  Object.assign(game.bld.get('field'), {on:0,val:0})
  game.calculateAllEffects()
  game.updateResources()
  game.resPool.get('catnip').value = 0
  game.village.deathTimeout = 0
}

async function compareCensusOutcome(change) {
  const plugin = new Session(source,{save:copy})
  const web = await reference(browser,copy,errors)
  const sim = plugin.runtime.g.village.sim
  const view = {tab:'Village',sort:'exp'}
  const doPlugin = cmd => plugin.execute({generation:plugin.generation,view,...cmd})
  const name = k => k.name + ' ' + k.surname
  try {
    const ticks = await freezeGame(web)
    for (let i=0; i<ticks; i++) plugin.tick()
    await web.evaluate(() => { game.ui.activeTabId = 'Village'; game.ui.render(); game.ui.update() })
    doPlugin({op:'view'})
    let newborn
    if (change === 'birth' || change === 'collapsed') {
      if (change === 'collapsed') {
        await web.evaluate(() => game.villageTab.censusPanel.collapse(true))
      }
      await web.evaluate(`(${prepareBirth})(game)`)
      const old = new Set(sim.kittens)
      const webBirths = await web.evaluate(() => {
        const sim = game.village.sim, old = new Set(sim.kittens)
        game.tick()
        window.censusTestNewborn = sim.kittens.find(k => !old.has(k))
        return sim.kittens.length - old.size
      })
      prepareBirth(plugin.runtime.g)
      plugin.tick()
      newborn = sim.kittens.find(k => !old.has(k))
      assert.equal(webBirths,1)
      assert.equal(sim.kittens.length - old.size,1)
      assert.ok(newborn)
    } else {
      const rows = plugin.state(view).sections.find(p => p.census).rows
      const i = rows.findIndex((r,i) => i > 0 && r.controls.some(c => c.id.endsWith('/promote')))
      assert.ok(i > 0)
      await web.locator('.census-block .promoteHref').nth(i).click()
      await web.evaluate(() => game.ui.update())
      doPlugin({op:'act',id:rows[i].controls.find(c => c.id.endsWith('/promote')).id})
      plugin.runtime.g.ui.update()
    }
    const webOutcome = await web.evaluate(`(() => {
      (${prepareStarvation})(game)
      const { kittens } = game.village.sim, k = kittens.at(-1), count = kittens.length
      game.tick()
      return { name:k.name + ' ' + k.surname, lost:count - kittens.length,
        lostLast:!kittens.includes(k), keptNewborn:window.censusTestNewborn ? kittens.includes(window.censusTestNewborn) : null }
    })()`)
    prepareStarvation(plugin.runtime.g)
    const last = sim.kittens.at(-1), count = sim.kittens.length
    plugin.tick()
    const pluginOutcome = {name:name(last),lost:count-sim.kittens.length,lostLast:!sim.kittens.includes(last),
      keptNewborn:newborn ? sim.kittens.includes(newborn) : null}
    assert.equal(webOutcome.lost,1)
    assert.ok(webOutcome.lostLast)
    if (change !== 'promotion') assert.ok(webOutcome.keptNewborn)
    assert.deepEqual(pluginOutcome,webOutcome)
    console.log('Web and plugin agree · ' + change + ' followed by starvation, both lose ' + webOutcome.name)
  } finally { plugin.runtime.dispose(); await web.context().close() }
}

async function compareEarlyVillage() {
  const plugin = new Session(source)
  const web = await reference(browser,plugin.runtime.exportSave(),errors)
  const {g} = plugin.runtime
  function prepare(game) {
    game.ironWill = false
    game.villageTab.visible = true
    Object.assign(game.bld.get('hut'),{val:1,on:1})
    game.calculateAllEffects()
    const sim = game.village.sim
    sim.addKitten()
    sim.addKitten()
    sim.kittens[0].exp = 50
    sim.kittens[0].skills.woodcutter = 50
    sim.kittens[1].exp = 0
    return game.science.get('civil').researched
  }
  try {
    const ticks = await freezeGame(web)
    for (let i=0; i<ticks; i++) plugin.tick()
    assert.equal(prepare(g),false)
    assert.equal(await web.evaluate(`(${prepare})(game)`),false)
    const expected = await web.evaluate(() => {
      game.ui.activeTabId = 'Village'
      game.ui.render()
      game.villageTab.buttons.find(b => b.opts.job === 'woodcutter').domNode.click()
      return game.village.sim.kittens.find(k => k.job).exp
    })
    const view = {tab:'Village'}
    plugin.execute({op:'view',generation:plugin.generation,view})
    assert.ok(!plugin.state(view).sections.some(p => p.census))
    plugin.execute({op:'act',generation:plugin.generation,view,id:'job:woodcutter'})
    assert.equal(g.village.sim.kittens.find(k => k.job).exp,expected)
    assert.equal(expected,50)
    await web.evaluate(`(${prepareStarvation})(game)`)
    prepareStarvation(g)
    await web.evaluate(() => game.tick())
    plugin.tick()
    const survivors = await web.evaluate(() => game.village.sim.kittens.map(k => k.exp))
    assert.deepEqual(Array.from(g.village.sim.kittens,k=>k.exp),survivors)
    assert.deepEqual(survivors,[0])
    console.log('Web and plugin agree · assignment and starvation before Civil Service')
  } finally { plugin.runtime.dispose(); await web.context().close() }
}

// Compare every saved field, including the absence of extra plugin data.
// Give both games the same Web-generated ID, defaults, clock and random stream.
async function compareDelegatedSaves(save) {
  const web = await reference(browser,save,errors)
  const plugin = new Session(source,save && {save})
  const execute = cmd => plugin.execute({...cmd,generation:plugin.generation})
  const sync = async fn => {
    await web.evaluate(fn)
    runInContext('('+fn+')()',plugin.runtime.ctx)
  }
  const webExport = () => web.evaluate(() => {
    game.saveExport()
    return document.querySelector('#exportData').value
  })
  const webImport = data => web.evaluate(data => {
    game.saveImportText(data,error => { if (error) throw error })
    game.timer.updateScheduledEvents()
    if (game.currentSaveIsBroken) throw new Error('Web rejected the save')
  },data)
  const decode = data => JSON.parse(JSON.stringify(plugin.runtime.g._parseLSSaveData(data)))
  const compareData = (original,exported,step) => {
    const expected = decode(original), actual = decode(exported)
    const keys = new Set([...Object.keys(expected),...Object.keys(actual)])
    const differences = [...keys].filter(key => !isDeepStrictEqual(expected[key],actual[key]))
    assert.deepEqual(differences,[],step)
  }
  const compare = async step => {
    const original = await webExport()
    const exported = execute({op:'export'})
    compareData(original,exported,step)
    return {original,exported}
  }
  try {
    const ticks = await freezeGame(web)
    for (let i=0; i<ticks; i++) plugin.tick()
    await sync(() => { Date.now = () => 1796000000000 })
    // Web fills lastBackup and default options on its first import.
    await webImport(await webExport())
    const initial = await webExport()
    await webImport(initial)
    execute({op:'import',save:initial,confirmed:true})
    await compare('Web import')
    await sync(() => {
      // Enemy spawns from the initial, unseeded tick survive import in
      // memory but aren't in Web saves. Start with identical encounters.
      for (const biome of game.village.map.biomes) biome.fauna = []
      let seed = 41
      Math.random = () => ((seed = (Math.imul(1664525,seed)+1013904223) >>> 0)/4294967296)
    })

    const goalId = 'parity-goal', scheduleId = 'parity-schedule', owner = 'parity-owner'
    const delivery = {scheduleId,messageId:'parity-message',time:Date.now()}
    const request = (command,args) => plugin.automation.request({command,owner,args,delivery})
    const play = (id,count = 1) => {
      const {snapshot} = request('inspect',{goalId,target:id})
      return request('act',{goalId,snapshot,id,count})
    }
    const timing = save ? {condition:true} : {everyMinutes:15}
    const spec = request('preview',{strategy:'parity-strategy',...timing})
    request('bind',{goalId,scheduleId,title:'kittensgame · parity-title',spec})
    for (const tab of plugin.runtime.g.tabs.filter(tab => tab.visible)) {
      request('inspect',{goalId,tab:tab.tabId})
    }
    await compare('binding and read-only inspections')
    await sync(() => { game.ticksBeforeSave = 2 })
    if (save) {
      await sync(() => {
        const power = game.resPool.get('manpower')
        power.value = power.maxValue
      })
      plugin.automation.reconcile([{id:goalId,scheduleId,owner,state:'active',messageId:delivery.messageId}])
      request('watch',{goalId,resource:'manpower',when:'full'})
      const hunts = await web.evaluate(() => game.village.getMaxHuntAmt())
      assert.ok(hunts > 0)
      await web.evaluate(() => {
        game.ui.activeTabId = 'Village'
        game.ui.render()
        game.ui.update()
        game.villageTab.huntBtn.huntAllHref.link.click()
      })
      assert.equal(play('village:huntBtn/allLink0').batch,hunts)
    } else {
      await web.evaluate(() => {
        for (let i=0; i<14; i++) game.bldTab.children[0].domNode.click()
        game.tick()
      })
      assert.equal(play('gather',14).count,14)
      plugin.tick()
      await web.evaluate(() => game.bldTab.children.find(b => b.opts.building === 'field').domNode.click())
      assert.equal(play('buildings:field').count,1)
    }
    assert.equal(plugin.runtime.g.ticksBeforeSave,await web.evaluate(() => game.ticksBeforeSave))
    for (let i=0; i<2; i++) {
      await web.evaluate(() => game.tick())
      plugin.tick()
    }
    assert.equal(plugin.saveKind,'auto')
    const local = await web.evaluate(() => localStorage.getItem('com.nuclearunicorn.kittengame.savedata'))
    assert.ok(local && plugin.runtime.readSave())
    compareData(local,plugin.runtime.readSave(),'local autosave')
    const {original,exported} = await compare('delegated actions and autosave')
    await webImport(exported)
    execute({op:'import',save:original,confirmed:true})
    assert.deepEqual(request('list',{}),[])
    await compare('exchanged saves')
    console.log('Web and plugin agree · full save exchange after '+(save ? 'hunting at full catpower' : 'delegated gathering and construction'))
  } finally { plugin.runtime.dispose(); await web.context().close() }
}

async function compareImportTiming() {
  const plugin = new Session(source)
  const copy = plugin.runtime.exportSave()
  const target = new Session(source,{save:copy})
  const web = await reference(browser,copy,errors)
  try {
    const ticks = await freezeGame(web)
    for (let i=0; i<ticks; i++) plugin.tick()
    for (let i=0; i<4; i++) {
      plugin.tick()
      await web.evaluate(()=>game.tick())
    }
    const {g} = target.runtime
    g.resPool.get('catnip').value = 100
    g.time.queue.addToQueue('field','buildings',g.bld.get('field').label,{})
    const save = target.runtime.exportSave()
    const status = game => [game.ticks,game.ticksBeforeSave,game.timer.handlers.at(-1).phase,
      game.bld.get('field').val,game.time.queue.queueLength()]
    await web.evaluate(save => {
      game.saveImportText(save, error => { if (error) throw error })
      game.timer.updateScheduledEvents()
    },save)
    plugin.execute({op:'import',generation:plugin.generation,confirmed:true,save})
    const readWeb = () => web.evaluate(`(${status})(game)`)
    assert.deepEqual(status(plugin.runtime.g), await readWeb())
    for (let i=0; i<11; i++) {
      await web.evaluate(()=>game.tick())
      plugin.tick()
      assert.deepEqual(status(plugin.runtime.g),await readWeb())
    }
    assert.equal(plugin.runtime.g.bld.get('field').val,1)
    console.log('Web and plugin agree · imported queue uses the existing timer phase and autosave deadline')
  } finally {
    target.runtime.dispose()
    plugin.runtime.dispose()
    await web.context().close()
  }
}

// In the reference UI, even its hidden map updates the party. The census
// shares a random stream with the simulation: a different order of alias
// reads can change real loot even when the first few ticks appear identical.
async function compareVillageRngAndExpedition() {
  const plugin = new Session(source,{save:copy})
  const web = await reference(browser,copy,errors)
  const pair = async (fn, label) => {
    const js = '(' + fn.toString() + ')(game)'
    const original = JSON.parse(JSON.stringify(await web.evaluate(js)))
    const actual = JSON.parse(JSON.stringify(runInContext(js,plugin.runtime.ctx)))
    assert.deepEqual(actual,original,label)
    return original
  }
  try {
    const ticks = await freezeGame(web)
    for (let i=0; i<ticks; i++) plugin.tick()
    await pair(g => {
      g.opts.hodl = g.opts.enableRedshift = false
      Object.assign(g.village.map,{lastBiome:'plains',currentBiome:null,energy:50,hqLevel:1})
      for (const biome of g.village.map.biomes) biome.fauna = []
      g.religion.getPact('fractured').val = 1
      for (const k of g.village.sim.kittens) k.randTimer = 0
      g.village.leader.randTimer = 1
      let seed = 5678
      g.testDraws = 0
      Math.random = () => {
        g.testDraws++
        seed = (Math.imul(1664525,seed)+1013904223) >>> 0
        return seed / 4294967296
      }
      g.isPaused = true
      return true
    })
    await web.evaluate(() => { game.ui.activeTabId = 'Village'; game.ui.render() })
    plugin.execute({op:'view',generation:plugin.generation,view:{tab:'Village'}})
    const state = g => [g.testDraws,g.village.leader.randTimer,...g.village.sim.kittens.slice(-10).map(k => k.randTimer),
      g.village.map.squad.atk,g.village.map.squad.def,g.village.map.squad.efficiency]
    const rendered = await pair(state,'full village render')
    assert.equal(rendered.at(-1),50/70)
    await pair(g => { for (let i=0;i<35;i++) g.tick(); return true })
    await pair(state,'35 paused frames including alias expiration')
    await web.evaluate(() => {
      const census = game.villageTab.censusPanel.census
      census.statics.sortKittens = 'color'
      census.render(census.container)
    })
    plugin.execute({op:'view',generation:plugin.generation,view:{tab:'Village',sort:'color'}})
    await pair(state,'census-only render')
    await pair(g => { g.villageTab.requestCensusRefresh(); g.ui.update(); return true })
    await pair(state,'requested census refresh')
    await pair(g => {
      g.isPaused = false
      g.resPool.get('manpower').value = 1000
      g.village.huntAll()
      return [g.resPool.get('furs').value,g.resPool.get('ivory').value]
    },'real hunt drops after paused alias updates')
    await pair(g => {
      const map = g.village.map, plains = g.village.getBiome('plains')
      g.resPool.get('manpower').value = 1000
      map.squad.hp = map.getMaxHP()
      for (let i=0;i<100 && !plains.fauna.length;i++) map.update()
      return plains.fauna.length
    }).then(count => assert.ok(count))
    // The quick-explore control sets the active biome; compare each subsequent
    // real combat tick, including target HP, party HP, XP and exploration.
    await web.evaluate(() => { game.village.map.currentBiome = game.village.map.lastBiome })
    plugin.execute({op:'act',generation:plugin.generation,view:{tab:'Village',sort:'color'},id:'explore:last'})
    const outcome = await pair(g => {
      const values = [], map = g.village.map, plains = g.village.getBiome('plains')
      for (let i=0;i<70;i++) {
        g.tick()
        values.push([map.currentBiome,map.energy,map.squad.hp,plains.cp,plains.fauna[0]?.hp,
          map.squad.efficiency,g.village.leader.combatExp])
      }
      return values
    },'70 exploration and combat ticks')
    assert.ok(outcome.some(frame => frame[3] > 0))
    console.log('Web and plugin agree · village RNG, actual hunt, expedition efficiency and 70 combat ticks')
  } finally { plugin.runtime.dispose(); await web.context().close() }
}

try {
  browser = await launchBrowser()
  const page = await reference(browser, copy, errors)
  async function syncTicks() {
    const ticks = await freezeGame(page)
    for (let i = 0; i < ticks; i++) session.tick()
  }
  await syncTicks()

  const web = await page.evaluate(() => {
    const open = id => {
      game.ui.activeTabId = id
      game.ui.render()
      game.ui.update()
      return game.tabs.find(tab => tab.tabId === id)
    }
    const rates = [...document.querySelectorAll('.res-row')].flatMap(row => {
      const id = [...row.classList].find(c => c.startsWith('resource_'))?.slice(9)
      const cell = row.querySelector('.resPerTick')
      return id && cell ? [[id, cell.textContent]] : []
    })
    const achievements = open('Achievements')
    const headers = [achievements.achievementsPanel.achievementsHeader.innerText, achievements.badgesPanel.badgesHeader.innerText]
    const village = open('Village')
    const management = village.happinessStats.innerText
    const faith = open('Religion').faithCount.innerText
    const trade = open('Trade')
    const offers = trade.racePanels.map(p => ({
      id: p.race.name, lines: [...p.contentDiv.querySelectorAll('.tradeAmount')].map(node => node.parentNode.textContent),
      prices: p.tradeBtn.model.prices.map(price => [price.name, price.val])
    }))
    return { rates, headers, management, faith, offers, elders: trade.leviathansInfo.innerText,
      tabs: game.tabs.filter(tab => tab.visible).map(tab => tab.tabId) }
  })
  const snapshot = session.state()
  assert.deepEqual(Array.from(snapshot.tabs, t => t.id), web.tabs)
  assert.ok(web.rates.length && web.rates.some(([id]) => id === 'antimatter'))
  for (const [id, value] of web.rates) assert.equal(snapshot.main.find(r => r.id === id)?.rate, value, id)
  for (const [i, id] of ['achievements', 'badges'].entries()) {
    const group = section('Achievements', id)
    assert.equal(normalize(group.note + group.stars), normalize(web.headers[i]))
  }
  assert.equal(normalize(section('Village','management').note), normalize(web.management))
  assert.equal(normalize(section('Religion','faith').note), normalize(web.faith))
  for (const { id, lines, prices } of web.offers) {
    assert.ok(lines.length)
    const panel = section('Trade', id)
    const extra = id === 'leviathans' ? web.elders : ''
    assert.equal(normalize(panel.terms.join('')), normalize(extra + lines.join('')), id)
    const focus = 'tradeBtn:' + id
    const trade = session.state({tab:'Trade',focus}).sections.find(s => s.id === id).items.find(i => i.id === focus)
    assert.deepEqual(Array.from(trade.prices.filter(p => !p.indent), p => [p.id, p.amount]), prices)
  }
  console.log('Web and plugin agree · ' + web.tabs.length + ' tabs, ' + web.rates.length + ' rates, ' +
    web.offers.length + ' trade panels, achievements, badges, faith and village')

  // The fixture starts during a paradox. Cover positive days and both
  // percentage and raw rates without advancing either simulation.
  const live = session.runtime.g
  for (const percentage of [false, true]) {
    const rows = await page.evaluate(percentage => {
      const { day, season } = game.calendar
      const old = game.opts.usePercentageResourceValues
      try {
        game.calendar.day = 10
        game.calendar.season = 0
        game.opts.usePercentageResourceValues = percentage
        game.ui.render()
        return [...document.querySelectorAll('.res-row')].flatMap(row => {
          const id = [...row.classList].find(c => c.startsWith('resource_'))?.slice(9)
          const value = row.querySelector('.resPerTick')
          return value && id ? [{ id, rate: value.textContent, weather: value.nextElementSibling.textContent,
            nearFull: !!row.querySelector('.resLimitWarn'), full: !!row.querySelector('.resLimitNotice') }] : []
        })
      } finally {
        game.calendar.day = day
        game.calendar.season = season
        game.opts.usePercentageResourceValues = old
      }
    }, percentage)
    const { day, season } = live.calendar
    const old = live.opts.usePercentageResourceValues
    live.calendar.day = 10
    live.calendar.season = 0
    live.opts.usePercentageResourceValues = percentage
    const current = session.state().main
    live.calendar.day = day
    live.calendar.season = season
    live.opts.usePercentageResourceValues = old
    assert.equal(rows.length, web.rates.length)
    for (const expected of rows) {
      const {id,rate,weather,nearFull,full} = current.find(r => r.id === expected.id)
      const modifier = weather ? '[' + (weather > 0 ? '+' : '') + weather + '%]' : ''
      assert.deepEqual({id,rate,weather:modifier,nearFull:!!nearFull,full}, expected)
    }
  }
  console.log('Web and plugin agree · normal and percentage rates, weather and capacity warnings')

  const mine = await page.evaluate(() => {
    game.ui.activeTabId = 'Bonfire'
    game.ui.render()
    const control = game.bldTab.children.find(b => b.model?.metadata?.name === 'mine')
    const links = [control.remove.off1, control.remove.off1, control.add.add1, control.add.add1,
      control.remove.off25, control.add.add]
    return links.map(({link}, i) => {
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: i % 2 === 0, ctrlKey: i % 2 !== 0 }))
      return game.bld.get('mine').on
    })
  })
  const counts = ['off','off','on','on','off25','onAll'].map((link, i) => {
    send('act', { view:{tab:'Bonfire'}, id:'buildings:mine/' + link, shift:i % 2 === 0, ctrl:i % 2 !== 0 })
    return live.bld.get('mine').on
  })
  assert.deepEqual(counts, mine)
  console.log('Web and plugin agree · building activation with modifiers, 25 and all')

  // Real Web handlers versus the same action IDs the DSH React client sends.
  function totals(g) {
    return [g.diplomacy.get('leviathans').energy, g.calendar.festivalDays, g.religion.faith,
      ...['blackcoin','relic','necrocorn','manpower','parchment','culture','faith'].map(id => g.resPool.get(id).value)]
  }
  for (const [tab, key, id, batch] of [
    ['Trade', 'buyBcoin', 'buyBcoin:leviathans'],
    ['Trade', 'sellBcoin', 'sellBcoin:leviathans'],
    ['Trade', 'feedBtn', 'feedBtn:leviathans', true],
    ['Village', 'festivalBtn', 'village:festivalBtn'],
    ['Religion', 'praiseBtn', 'religion:praiseBtn']
  ]) {
    const before = totals(session.runtime.g)
    await page.evaluate(({tab, key, batch}) => {
      game.ui.activeTabId = tab
      game.ui.render()
      const panel = tab === 'Trade' ? game.diplomacyTab.racePanels.find(p => p.feedBtn)
        : game.tabs.find(t => t.tabId === tab)
      panel[key].domNode.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: batch }))
    }, {tab, key, batch})
    act(tab, id, batch)
    const expected = await page.evaluate(() => [game.diplomacy.get('leviathans').energy, game.calendar.festivalDays,
      game.religion.faith, ...['blackcoin','relic','necrocorn','manpower','parchment','culture','faith'].map(id => game.resPool.get(id).value)])
    assert.notDeepEqual(expected, before, id + ' had no effect')
    assert.deepEqual(totals(session.runtime.g), expected, id)
  }
  console.log('Web and plugin agree · buy/sell blackcoin, batch feeding, festival and praise')

  const challenges = ['winterIsComing', 'anarchy', 'postApocalypse']
  const pending = await page.evaluate(ids => {
    game.challenges.getChallenge('postApocalypse').unlocked = true
    game.ui.activeTabId = 'Challenges'
    game.ui.render()
    const tab = game.tabs.find(t => t.tabId === 'Challenges')
    for (const id of ids) tab.challengesPanel.children.find(b => b.opts.id === id).domNode.click()
    game.ui.update()
    return tab.challengesPanel.resetMessage.innerText
  }, challenges)
  session.runtime.g.challenges.getChallenge('postApocalypse').unlocked = true
  for (const id of challenges) act('Challenges', 'challenge:' + id,false,{checked:true})
  assert.equal(normalize(section('Challenges','challenges').note), normalize(pending))
  for (const accept of [false, true]) {
    const selection = section('Challenges','challenge-actions').items[0].selection
    act('Challenges','challenge:apply',false,{selection})
    const prompt = session.state().prompt
    let message
    page.once('dialog', async dialog => {
      message = dialog.message()
      if (accept) await dialog.accept()
      else await dialog.dismiss()
    })
    await page.evaluate(() => game.tabs.find(t => t.tabId === 'Challenges').applyPendingBtn.domNode.click())
    assert.equal(normalize(prompt.text), normalize(message))
    send('answer', {id:prompt.id, accept})
    if (!accept) {
      assert.equal(session.runtime.g.challenges.getCountPending(), challenges.length)
      continue
    }
    const loaded = page.waitForEvent('load')
    await page.evaluate(() => game.timer.updateScheduledEvents())
    await loaded
    await syncTicks()
  }
  const after = await page.evaluate(() => ({
    active: game.challenges.challenges.filter(c => c.active).map(c => c.name),
    kittens: game.village.getKittens(), leader: !!game.village.leader, cryos: game.challenges.reserves.reserveCryochambers,
    reserves: game.challenges.reserves.reserveResources
  }))
  const { g } = session.runtime
  assert.deepEqual(after.active.sort(), challenges.sort())
  assert.deepEqual(Array.from(g.challenges.challenges.filter(c => c.active), c => c.name).sort(), after.active)
  assert.equal(g.village.getKittens(), after.kittens)
  assert.equal(!!g.village.leader, after.leader)
  assert.equal(g.challenges.reserves.reserveCryochambers, after.cryos)
  assert.deepEqual({...g.challenges.reserves.reserveResources}, after.reserves)

  const ops = new Session(source, { save: advancedSave() })
  const opsPage = await reference(browser, advancedSave(), errors)
  try {
    const ticks = await freezeGame(opsPage)
    for (let i = 0; i < ticks; i++) ops.tick()
    const labels = (tab, id) => ops.state({tab}).sections.flatMap(s => s.items)
      .find(i => i.id === id).links.map(l => l.label.replace(/\s/g,''))
    const webLinks = await opsPage.evaluate(() => {
      const open = id => { game.ui.activeTabId=id; game.ui.render(); game.ui.update(); return game.tabs.find(tab=>tab.tabId===id) }
      const read = button => [...button.domNode.querySelectorAll('a')].map(a=>a.textContent.replace(/\s/g,''))
      const village=open('Village')
      const hunt=read(village.huntBtn), festival=read(village.festivalBtn)
      const religion=open('Religion')
      const sacrifice=read(religion.sacrificeBtn), alicorns=read(religion.sacrificeAlicornsBtn), refineTC=read(religion.refineTCBtn)
      const time=open('Time')
      const shatter=read(time.cfPanel.children[0].children[0])
      return {hunt,festival,sacrifice,alicorns,refineTC,shatter}
    })
    assert.deepEqual(labels('Village','village:huntBtn'), webLinks.hunt)
    assert.deepEqual(labels('Village','village:festivalBtn'), webLinks.festival)
    assert.deepEqual(labels('Religion','religion:sacrificeBtn'), webLinks.sacrifice)
    assert.deepEqual(labels('Religion','religion:sacrificeAlicornsBtn'), webLinks.alicorns)
    assert.deepEqual(labels('Religion','religion:refineTCBtn'), webLinks.refineTC)
    assert.deepEqual(labels('Time','chronoforge:0'), webLinks.shatter)
    console.log('Web and plugin agree · six batch link rows in their original DOM order')

    const automation = await opsPage.evaluate(() => {
      const tab=game.tabs.find(tab=>tab.tabId==='Time')
      let button
      const walk = node => { for (const child of node.children ?? []) { if (child.model?.metadata?.name==='temporalPress') button=child; walk(child) } }
      walk(tab)
      const before=button.model.metadata.isAutomationEnabled
      button.toggleAutomation.link.dispatchEvent(new MouseEvent('click',{bubbles:true}))
      return {before, after:button.model.metadata.isAutomationEnabled}
    })
    const cfu = ops.runtime.g.time.getCFU('temporalPress')
    assert.equal(cfu.isAutomationEnabled, automation.before)
    const automationItem = ops.state({tab:'Time'}).sections.flatMap(s => s.items).find(i=>i.id==='chronoforge:temporalPress')
    const automationLink = automationItem.links.find(l => l.id.includes('toggleAutomationLink'))
    assert.equal(automationLink.disabled, false)
    ops.execute({op:'act', generation:ops.generation, view:{tab:'Time'}, id:automationLink.id, checked:!automationLink.checked})
    assert.equal(cfu.isAutomationEnabled, automation.after)
    assert.equal(automation.after, true)
    console.log('Web and plugin agree · a zero-count automation link stays clickable')

    const initialOrder = Array.from(ops.runtime.g.village.sim.kittens, k=>k.name+' '+k.surname)
    const webOrder = await opsPage.evaluate(() => {
      game.village.sim.kittens[5].favorite=true
      game.ui.activeTabId='Village'; game.ui.render(); game.ui.update()
      const select=[...document.querySelectorAll('.censusFilters select')].find(s=>[...s.options].some(o=>o.value==='favorite'))
      select.value='favorite'
      select.dispatchEvent(new Event('change',{bubbles:true}))
      return game.village.sim.kittens.map(k=>k.name+' '+k.surname)
    })
    ops.runtime.g.village.sim.kittens[5].favorite=true
    ops.execute({op:'view', generation:ops.generation, view:{tab:'Village',sort:'favorite'}})
    const pageCensus = ops.state({tab:'Village', sort:'favorite'}).sections.find(section=>section.census)
    assert.deepEqual(Array.from(ops.runtime.g.village.sim.kittens, k=>k.name+' '+k.surname), webOrder)
    assert.notDeepEqual(webOrder, initialOrder)
    assert.equal(pageCensus.rows.length, 10)
    console.log('Web and plugin agree · census sort reorders the live kitten list')
  } finally {
    ops.runtime.dispose()
    await opsPage.close()
  }

  await compareCensusOutcome('promotion')
  await compareCensusOutcome('birth')
  await compareCensusOutcome('collapsed')
  await compareEarlyVillage()
  await compareDelegatedSaves()
  await compareDelegatedSaves(copy)
  await compareImportTiming()
  await compareVillageRngAndExpedition()

  const ticking = await reference(browser, advancedSave(), errors)
  try {
    await ticking.waitForFunction(() => window.game?.ticks > 0)
    const dialogPromise = new Promise(resolve => ticking.once('dialog', resolve))
    const clicked = ticking.evaluate(() => {
      game.ui.activeTabId='Bonfire'; game.ui.render(); game.ui.update()
      const button = game.bldTab.children.find(b => b.model?.metadata?.name==='mine')
      window.__tickBeforeDialog=game.ticks
      window.__mineBeforeDialog=game.bld.get('mine').val
      button.sellHref.link.dispatchEvent(new MouseEvent('click',{bubbles:true, shiftKey:true}))
      window.__tickAfterDialog=game.ticks
      window.__mineAfterDialog=game.bld.get('mine').val
      window.__undoAfterDialog = game.undoChange ? JSON.parse(JSON.stringify(game.undoChange.events)) : null
    })
    const dialog=await dialogPromise
    const message = dialog.message()
    await new Promise(resolve=>setTimeout(resolve,600))
    await dialog.accept()
    await clicked
    const confirmed=await ticking.evaluate(() => ({
      tickBefore:window.__tickBeforeDialog, tickAfter:window.__tickAfterDialog,
      mineBefore:window.__mineBeforeDialog, mineAfter:window.__mineAfterDialog, undo:window.__undoAfterDialog
    }))
    assert.equal(confirmed.tickAfter, confirmed.tickBefore)
    assert.ok(confirmed.mineBefore > 0 && confirmed.mineAfter === 0)
    assert.equal(confirmed.undo?.[0]?.data?.action, 'sell')
    assert.equal(confirmed.undo?.[0]?.data?.val, confirmed.mineBefore)
    assert.equal(confirmed.undo?.[0]?.data?.metaId, 'mine')
    await ticking.waitForFunction(tick => game.ticks > tick, confirmed.tickAfter)

    const frozen = new Session(source, {save: advancedSave()})
    try {
      const view = {tab:'Bonfire'}
      const mine = frozen.state(view).sections.flatMap(s=>s.items).find(i=>i.id==='buildings:mine')
      const sell = mine.links.find(l=>l.id.endsWith('/sell'))
      frozen.execute({op:'act', generation:frozen.generation, view, id:sell.id, shift:true})
      const prompt = frozen.state().prompt
      assert.equal(prompt.text.replace(/\s/g,''), message.replace(/\s/g,''))
      const beforeTick = frozen.runtime.g.ticks
      const beforeMine = frozen.runtime.g.bld.get('mine').val
      for (let i=0;i<20;i++) frozen.tick()
      assert.equal(frozen.runtime.g.ticks, beforeTick)
      assert.equal(frozen.runtime.g.bld.get('mine').val, beforeMine)
      frozen.execute({op:'answer', generation:frozen.generation, id:prompt.id, accept:true})
      assert.equal(frozen.runtime.g.bld.get('mine').val, confirmed.mineAfter)
      assert.deepEqual(JSON.parse(JSON.stringify(frozen.runtime.g.undoChange.events)), confirmed.undo)
      frozen.execute({op:'undo', generation:frozen.generation, token:frozen.state().undo})
      assert.equal(frozen.runtime.g.bld.get('mine').val, confirmed.mineBefore)
      await ticking.evaluate(() => game.undo())
      assert.equal(await ticking.evaluate(() => game.bld.get('mine').val), confirmed.mineBefore)
    } finally { frozen.runtime.dispose() }
    console.log('Web and plugin agree · confirm blocks ticks and Shift sell has a restorable undo')
  } finally { await ticking.close() }

  const phase2 = new Session(source, { save: advancedSave() })
  const phase2Page = await reference(browser, advancedSave(), errors)
  try {
    const ticks = await freezeGame(phase2Page)
    for (let i = 0; i < ticks; i++) phase2.tick()
    await phase2Page.evaluate(() => { game.ui.activeTabId = 'Bonfire'; game.ui.render(); game.ui.update() })
    const phase2Tip = async selector => {
      await phase2Page.hover(selector)
      await phase2Page.waitForTimeout(80)
      return await phase2Page.locator('#tooltip').innerText()
    }
    const phase2Words = detail => [detail.title, detail.summary, detail.rate,
      ...(detail.lines ?? []).flatMap(line => [line.label, line.value]), detail.note].filter(Boolean).join('\n')
    const phase2Loose = str => str.replace(/[\s:：]/g, '')
    assert.equal(normalize(await phase2Tip('#calendarDiv')),
      normalize(phase2Words(phase2.state({ focus:'calendar:date' }).detail)))
    assert.equal(normalize(await phase2Tip('#calendarSign')),
      normalize(phase2Words(phase2.state({ focus:'calendar:cycle' }).detail)))
    const phase2Color = await phase2Page.evaluate(() =>
      getComputedStyle(document.querySelector('#calendarSign')).color)
    const phase2Hex = '#' + phase2Color.match(/\d+/g).map(n => Number(n).toString(16).padStart(2, '0')).join('')
    assert.equal(phase2Hex.toLowerCase(), phase2.state().calendar.cycleColor.toLowerCase())
    console.log('Web and plugin agree · calendar years, cycle and festival effects, cycle color')
    assert.equal(normalize(await phase2Tip('.pollutionIcon')),
      normalize(phase2Words(phase2.state({ focus:'toolbar:pollution' }).detail)))
    console.log('Web and plugin agree · localized pollution level, trend and warning')
    const toolbarText = detail => detail.lines.map(row => row.label + row.value).join('')
    const toolbarNormalize = text => text.replace(/[\s*：:]/g, '')
    for (const id of ['happiness','energy']) {
      assert.equal(toolbarNormalize(await phase2Tip('.toolbarIcon.' + id)),
        toolbarNormalize(toolbarText(phase2.state({focus:'toolbar:' + id}).detail)), id)
    }
    console.log('Web and plugin agree · happiness breakdown and energy tooltip')
    const thoriumText = await phase2Tip('.res-row.craft.resource_thorium .resource-value')
    const thoriumDetail = phase2.state({ focus:'resource:thorium' }).detail
    assert.equal(phase2Loose(thoriumText), phase2Loose(phase2Words({ ...thoriumDetail, title:'', summary:'', rate:'' })))
    assert.ok(thoriumDetail.lines.some(line => line.label.includes('工程师')))
    console.log('Web and plugin agree · crafted resource hover has engineer output and depletion forecast')
    const traits = ['engineer','metallurgist','chemist','merchant','manager','scientist','wise']
    const webLeader = await phase2Page.evaluate(names => [...document.querySelectorAll('a.tab.traitLeaderBonus')].map(a => ({
      label:a.textContent.trim(), id:[...a.classList].find(cls => /^[A-Z]/.test(cls)),
      trait:[...a.classList].find(cls => names.includes(cls))
    })), traits)
    const pluginLeader = phase2.state().tabs.filter(tab => tab.leaderTrait).map(tab => ({ label:tab.label, id:tab.id, trait:tab.leaderTrait }))
    assert.deepEqual(Array.from(pluginLeader), webLeader)
    assert.deepEqual(Array.from(webLeader), [{ label:'工坊', id:'Workshop', trait:'engineer' }])
    console.log('Web and plugin agree · the leader trait marks the affected tab')
    const undoText = phase2.runtime.t('ui.undo.bld.sell', [3, phase2.runtime.g.bld.get('mine').label])
    await phase2Page.evaluate(desc => {
      const undo = game.registerUndoChange()
      undo.addEvent(game.bld.id, { action:'sell', metaId:'mine', val:3 }, desc)
      game.ui.update()
    }, undoText)
    phase2.runtime.g.registerUndoChange().addEvent(phase2.runtime.g.bld.id,
      { action:'sell', metaId:'mine', val:3 }, undoText)
    assert.equal(normalize(await phase2Tip('#undoBtn')),
      normalize(phase2Words(phase2.state({ focus:'undo' }).detail)))
    assert.equal(phase2.state().undoDescription, undoText)
    console.log('Web and plugin agree · undo hover names the event it will reverse')
    const folded = await phase2Page.evaluate(() => {
      game.ui.activeTabId = 'Trade'; game.ui.render(); game.ui.update()
      const panel = game.diplomacyTab.racePanels.find(p => p.race.name === 'zebras')
      panel.collapse(!panel.race.collapsed); game.ui.update()
      return game.diplomacy.races.filter(race => race.unlocked).map(race => [race.name, !!race.collapsed])
    })
    const trade = phase2.state({ tab:'Trade' }).sections.find(section => section.id === 'zebras')
    assert.equal(trade.collapsed, false)
    phase2.execute({ op:'act', generation:phase2.generation, view:{ tab:'Trade' }, id:trade.collapseAction, checked:!trade.collapsed })
    assert.deepEqual(Array.from(phase2.state({ tab:'Trade' }).sections.filter(section => section.collapseAction),
      section => [section.id, !!section.collapsed]), folded)
    assert.equal(JSON.parse(phase2.runtime.serialize()).diplomacy.races.find(race => race.name === 'zebras').collapsed, true)
    console.log('Web and plugin agree · Trade collapse is stored in the original race.collapsed field')
  } finally {
    phase2.runtime.dispose()
    await phase2Page.close()
  }

  const regressionPage = await reference(browser,copy,errors)
  const regression = new Session(source,{save:copy})
  try {
    regressionPage.on('dialog',dialog => dialog.accept())
    const ticks = await freezeGame(regressionPage)
    for (let i=0;i<ticks;i++) regression.tick()
    const {g} = regression.runtime
    const religion = {tab:'Religion'}
    const command = (op, fields) => regression.execute({op,generation:regression.generation,...fields})
    function prepareTranscend(game, tier) {
      const r = game.religion
      game.science.get('cryptotheology').researched = true
      r.transcendenceTier = tier
      r.tcratio = r._getTranscendTotalPrice(tier)
      r.faithRatio = r._getTranscendNextPrice() + 10
      Object.assign(r.getRU('transcendence'),{val:1,on:1})
      for (const upgrade of r.transcendenceUpgrades) {
        Object.assign(upgrade,{val:0,on:0,unlocked:upgrade.tier<=tier})
      }
    }
    for (const [tier,name] of [[0,'blackObelisk'],[2,'blackNexus'],[4,'blackCore']]) {
      prepareTranscend(g,tier)
      await regressionPage.evaluate(`(${prepareTranscend})(game,${tier})`)
      const webState = await regressionPage.evaluate(name => {
        game.ui.activeTabId='Religion'; game.ui.render(); game.ui.update()
        game.religionTab.transcendBtn.domNode.click()
        game.ui.update()
        return [game.religion.transcendenceTier,game.religion.faithRatio,game.religion.getTU(name).unlocked]
      },name)
      command('act',{view:religion,id:'religion:transcendBtn'})
      command('answer',{id:regression.state().prompt.id,accept:true})
      assert.deepEqual([g.religion.transcendenceTier,g.religion.faithRatio,g.religion.getTU(name).unlocked],webState)
      assert.equal(webState[2],true)
      assert.ok(regression.state(religion).sections.flatMap(s=>s.items).some(i=>i.id==='transcendenceUpgrades:'+name))
    }
    console.log('Web and plugin agree · transcendence immediately unlocks tiers 1, 3 and 5')
    for (const key of ['metaKey','ctrlKey']) {
      const prepare = game => {
        game.opts.batchSize=10
        game.religion.getZU('blackPyramid').unlocked=true
        game.resPool.get('tears').value=1e6
        game.resPool.get('sorrow').value=0
      }
      prepare(g)
      await regressionPage.evaluate(`(${prepare})(game)`)
      const result = await regressionPage.evaluate(key => {
        game.ui.update()
        game.religionTab.refineBtn.domNode.dispatchEvent(new MouseEvent('click',{bubbles:true,[key]:true}))
        return [game.resPool.get('tears').value,game.resPool.get('sorrow').value]
      },key)
      command('act',{view:religion,id:'religion:refineBtn',...modifiers({[key]:true})})
      assert.deepEqual([g.resPool.get('tears').value,g.resPool.get('sorrow').value],result)
      assert.deepEqual(result,key==='metaKey'?[990000,1]:[900000,10])
    }
    console.log('Web and plugin agree · Command and Ctrl consume the same amounts for their own modifier')

    g.ticksBeforeSave=7
    const sale = await regressionPage.evaluate(() => {
      game.ticksBeforeSave=7
      game.ui.activeTabId='Bonfire'; game.ui.render(); game.ui.update()
      game.bldTab.children.find(b=>b.model?.metadata?.name==='mine').sellHref.link
        .dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}))
      return [game.bld.get('mine').val,game.ticksBeforeSave]
    })
    command('act',{view:{tab:'Bonfire'},id:'buildings:mine/sell',shift:true})
    command('answer',{id:regression.state().prompt.id,accept:true})
    assert.deepEqual([g.bld.get('mine').val,g.ticksBeforeSave],sale)
    console.log('Web and plugin agree · a sale confirmation preserves the pending autosave')

    const target = new Session(source)
    let exported
    try {
      target.runtime.g.calendar.year=111
      target.runtime.g.resPool.get('elderBox').value=0
      exported=target.runtime.exportSave()
    } finally { target.runtime.dispose() }
    const pasted=exported.slice(0,33)+' '+exported.slice(33)
    const imported = await regressionPage.evaluate(data => {
      game.msg('Prior event')
      game.togglePause()
      document.querySelector('#importData').value=data
      game.saveImport()
      game.timer.updateScheduledEvents()
      return [game.calendar.year,game.isPaused,game.resPool.get('elderBox').value,
        game.console.messages.some(m=>m.text==='Prior event'),game.console.messages.some(m=>m.text===$I('save.import.msg'))]
    },pasted)
    g.msg('Prior event')
    command('pause',{checked:true})
    command('import',{confirmed:true,save:pasted})
    const next=regression.runtime.g
    assert.deepEqual([next.calendar.year,next.isPaused,next.resPool.get('elderBox').value,
      next.console.messages.some(m=>m.text==='Prior event'),
      next.console.messages.some(m=>m.text===regression.runtime.t('save.import.msg'))],imported)
    assert.deepEqual(imported,[111,true,0,true,true])
    console.log('Web and plugin agree · spaced import preserves pause, logs and gift balance')
  } finally {
    regression.runtime.dispose()
    await regressionPage.close()
  }

  assert.deepEqual(errors, [])
  console.log('Web and plugin agree · cancel, confirm, reload, 3 active challenges, ' + after.kittens +
    ' kittens and ' + Object.keys(after.reserves).length + ' reserved resources')
} finally {
  session.runtime.dispose()
  await browser?.close()
}
