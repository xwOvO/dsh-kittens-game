// Reference parity test: the original game is the oracle for displayed data
// and for action results. Intercept a private browser context's requests in
// memory. No game files are served, copied into the plugin or sent over the
// network, and neither side opens a user's save directory.
import assert from 'node:assert/strict'
import { reference, freezeGame } from '../tests/reference.mjs'
import { Session } from '../engine/session.js'
import { advancedSave, source } from '../tests/source.mjs'
import { launchBrowser } from './platform.mjs'

assert.ok(source, 'Set KITTENS_ROOT to a trusted local Web checkout')
const copy = advancedSave()
let browser
const errors = []
const normalize = str => str.replace(/\s/g, '')
const session = new Session(source, { save: copy })
const send = (op, args) => session.execute({ op, generation: session.generation, ...args })
const act = (tab, id, batch = false) => send('act', { view: { tab }, id, batch })
const section = (tab, id) => session.state({ tab }).sections.find(s => s.id === id)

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
    send('act', { view:{tab:'Bonfire'}, id:'buildings:mine/' + link, shift:i % 2 === 0, batch:i % 2 !== 0 })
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
  for (const id of challenges) act('Challenges', 'challenge:' + id)
  assert.equal(normalize(section('Challenges','challenges').note), normalize(pending))
  for (const accept of [false, true]) {
    act('Challenges','challenge:apply')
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
  assert.deepEqual(errors, [])
  console.log('Web and plugin agree · cancel, confirm, reload, 3 active challenges, ' + after.kittens +
    ' kittens and ' + Object.keys(after.reserves).length + ' reserved resources')
} finally {
  session.runtime.dispose()
  await browser?.close()
}
