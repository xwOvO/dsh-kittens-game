// Two disposable browser pages: the complete pinned Web UI, and the actual
// React panel wired to a frozen Worker-compatible session. Neither opens
// a player save. The browser bridge and fixtures stay entirely in memory.
import assert from 'node:assert/strict'
import { runInContext } from 'node:vm'
import { build } from 'esbuild'
import { launchBrowser } from './platform.mjs'
import { createUpdates } from '../host/updates.js'
import { Session } from '../engine/session.js'
import { reference, freezeGame } from '../tests/reference.mjs'
import { source, advancedSave } from '../tests/source.mjs'

assert.ok(source, 'A full pinned Web checkout is required')
const bundle = (await build({stdin:{contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {GamePanel} from './client/GamePanel.jsx';
  import css from './client/style.css';
  const root = createRoot(document.querySelector('main'))
  let mount = 0
  window.remount = () => root.render(React.createElement(GamePanel,{key:++mount,request:window.bridge,css}))
  window.remount()
`,resolveDir:process.cwd()},loader:{'.css':'text'},write:false,bundle:true,platform:'browser',define:{'process.env.NODE_ENV':'"production"'}})).outputFiles[0].text
const browser = await launchBrowser()
const errors = []
const tick = ms => new Promise(resolve => setTimeout(resolve,ms))
async function until(test) {
  for (let i=0; i<120; i++) { if (await test()) return; await tick(25) }
  assert.fail('Timed out waiting for the panel/engine to settle')
}
const plain = value => JSON.parse(JSON.stringify(value))

async function tap(page, control) {
  await control.scrollIntoViewIfNeeded()
  const box = await control.boundingBox()
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1})
    const point = {x:box.x+box.width/2,y:box.y+box.height/2}
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]})
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  } finally { await cdp.detach() }
}

async function pair(save, test, {fresh = false} = {}) {
  const s = new Session(source, save && {save})
  const referenceErrors = [], referenceStacks = []
  const web = await reference(browser,fresh ? undefined : save || s.record().save,referenceErrors)
  web.on('pageerror',e=>referenceStacks.push(e.stack))
  const ui = await browser.newPage({locale:'zh-CN',viewport:{width:1360,height:760},serviceWorkers:'block'})
  const frames = createUpdates(s), commands = []
  let beforeAction
  const delayAct = (id, mutate) => new Promise(resolve => { beforeAction = {id,mutate,resolve} })
  try {
    const ticks = await freezeGame(web)
    for (let i=0; i<ticks; i++) s.tick()
    ui.setDefaultTimeout(4000)
    ui.on('pageerror',e => errors.push(e.message))
    await ui.exposeFunction('bridge',async command => {
      commands.push(command)
      if (command.op !== 'act' || beforeAction?.id !== command.id) return frames.request(command)
      const {mutate,resolve} = beforeAction
      beforeAction = null
      try { await mutate(); return frames.request(command) }
      finally { resolve() }
    })
    await ui.route('**/*',r => r.request().url() === 'https://panel.invalid/'
      ? r.fulfill({contentType:'text/html',body:'<!doctype html><main style="height:720px;width:1300px"></main>'}) : r.abort())
    await ui.goto('https://panel.invalid/')
    await ui.addScriptTag({content:bundle})
    await until(() => commands.some(c => c.op === 'view'))
    const both = async (fn,...args) => {
      const expr = '('+fn.toString()+')(game,...'+JSON.stringify(args)+')'
      const a = await web.evaluate(expr), b = plain(runInContext(expr,s.runtime.ctx))
      frames.advance()
      return [a,b]
    }
    const same = async (fn,...args) => { const [a,b] = await both(fn,...args); assert.deepEqual(b,a); return a }
    const tab = async id => {
      await web.evaluate(id => {game.ui.activeTabId=id; game.ui.render()},id)
      await ui.locator('[data-tab='+id+']').click()
      await ui.locator('[data-tab='+id+'][aria-pressed=true]').waitFor()
    }
    await test({s,g:s.runtime.g,web,ui,both,same,tab,commands,frames,delayAct})
    // r3's Space tooltip hotkey forgets an event inside UIUtils.attachTooltip
    // (also when Space bubbles from a side link). Don't copy the Web UI typo
    // into the plugin, but don't suppress errors from any other location.
    assert.equal(referenceErrors.length,referenceStacks.length)
    for (const stack of referenceStacks) assert.match(stack,/reading 'stopPropagation'.*\n\s+at showTooltip \(https:\/\/offline\.invalid\/web\/core\.js[^\n]*\n[^\n]*core\.js[^\n]*:2851:/)
  } finally { await ui.context().close(); await web.context().close(); s.runtime.dispose() }
}

async function firstVillage({s,g,web,ui,same,commands}) {
  // Use the same random stream and real ticks, not injected stock, unlocks or cats.
  await same(()=>{
    let seed=117
    Math.random=()=>((seed=Math.imul(seed,1664525)+1013904223|0)>>>0)/4294967296
    return true
  })
  const progress = g => ({
    resources:['catnip','wood','science'].map(id=>g.resPool.get(id).value),
    buildings:g.bld.buildingsData.filter(b=>b.val).map(b=>[b.name,b.val]),
    jobs:g.village.jobs.filter(j=>j.value).map(j=>[j.name,j.value]),
    kittens:g.village.getKittens(), free:g.village.getFreeKittens(),
    deaths:g.deadKittens, studied:g.science.techs.filter(t=>t.researched).map(t=>t.name),
    tabs:g.tabs.filter(t=>t.visible).map(t=>t.tabId), clicks:g.stats.getStat('totalClicks').val
  })
  const tick = count => same((g,count)=>{for(let i=0;i<count;i++)g.tick();return g.ticks},count)
  const grow = async (ready,max = 50) => {
    for (let i=0;i<max && !ready();i++) await tick(200)
    assert.ok(ready(),'the next step must be reachable through production and the game clock')
    return same(progress)
  }
  const stock = (name,amount) => grow(()=>g.resPool.get(name).value>=amount)
  const select = async id => {
    await web.locator('a.tab.'+id).click()
    await ui.locator('[data-tab='+id+']').click()
    await ui.locator('[data-tab='+id+'][aria-pressed=true]').waitFor()
  }
  async function action(id,modifiers = []) {
    const enabled = await web.evaluate(id=>{
      const [type,arg]=id.split(':')
      const button = type==='refine' ? game.bldTab.children[1] :
        type==='buildings' ? game.bldTab.children.find(b=>b.opts.building===arg) :
        type==='job' ? game.villageTab.buttons.find(b=>b.opts.job===arg) :
        game.libraryTab.buttons.find(b=>b.opts.id===arg)
      button.domNode.dataset.openingAction=id
      return button.model.enabled
    },id)
    assert.ok(enabled,'Web must be able to perform '+id)
    const count=()=>commands.filter(c=>c.op==='act' && c.id===id).length
    const before=count()
    await web.locator('[data-opening-action="'+id+'"]').click({modifiers})
    await ui.locator('[data-action="'+id+'"]').click({modifiers})
    await until(()=>count()===before+1)
    await web.evaluate(()=>document.querySelectorAll('[data-opening-action]').forEach(el=>delete el.dataset.openingAction))
    await tick(1)
    return same(progress)
  }
  assert.deepEqual((await same(progress)).tabs,['Bonfire'])
  // Opening and closing the plugin's own task panel must add no game clicks.
  await ui.locator('footer').getByRole('button',{name:/Agent/}).click()
  await ui.locator('dialog[open] .kg-modal-heading .kg-close').click()
  await ui.locator('dialog[open]').waitFor({state:'hidden'})
  await web.evaluate(()=>{for(let i=0;i<130;i++)game.bldTab.children[0].domNode.click()})
  await ui.locator('[data-action=gather]').evaluate(el=>{for(let i=0;i<130;i++)el.click()})
  await until(()=>commands.filter(c=>c.op==='act' && c.id==='gather').length===130)
  await same(progress)
  await tick(1)
  // The original tests Control/Command modifiers; Command also produces a
  // normal primary click on macOS rather than opening its context menu.
  await action('buildings:field',['Meta'])
  await stock('catnip',760);await action('buildings:field',['Meta'])
  await stock('catnip',1700);await action('buildings:field',['Meta'])
  await stock('catnip',1910)
  for (let i=0;i<18;i++) await action('refine')
  await action('buildings:hut')
  assert.ok((await action('buildings:hut')).tabs.includes('Village'))
  await grow(()=>g.village.getFreeKittens()>=2)
  await select('Village');await action('job:woodcutter');await action('job:woodcutter')
  await stock('wood',54);await select('Bonfire')
  assert.ok((await action('buildings:library')).tabs.includes('Science'))
  await action('buildings:library')
  await grow(()=>g.village.getFreeKittens()>=2)
  await select('Village');await action('job:scholar');await action('job:scholar')
  await stock('science',30);await select('Science')
  assert.ok((await action('tech:calendar')).tabs.includes('Time'))
  await stock('science',100)
  assert.ok((await action('tech:agriculture')).studied.includes('agriculture'))
  await grow(()=>g.village.getFreeKittens()>0)
  await select('Village')
  assert.ok((await action('job:farmer')).jobs.some(([id,n])=>id==='farmer' && n===1))
  await web.locator('#save-link').click();await ui.locator('.kg-menu button').first().click()
  await until(()=>commands.some(c=>c.op==='save'))
  const saved = await web.evaluate(()=>LCstorage['com.nuclearunicorn.kittengame.savedata'])
  assert.ok(saved && s.runtime.readSave())
  const restored=[new Session(source,{save:saved}),new Session(source,{save:s.runtime.readSave()})]
  try { assert.deepEqual(plain(progress(restored[0].runtime.g)),plain(progress(restored[1].runtime.g))) }
  finally { for (const copy of restored) copy.runtime.dispose() }
  console.log('Fresh Web and React agree through gathering, production, first births, jobs, Science, Calendar, Agriculture, and saved progress.')
}

async function lateQuantities({g,web,ui,same,tab,delayAct}) {
  const numbers = g => [g.calendar.year,g.time.getCFU('blastFurnace').heat,g.resPool.get('timeCrystal').value]
  for (const [role,field,initial,late,years] of [
    [1,'useAllLink',250,550,2], [0,'custom',250,550,5], [1,'custom',550,2550,5]
  ]) {
    await same((g,initial)=>{
      g.isPaused=true;g.timeTab.visible=true;g.time.testShatter=0
      g.workshop.get('chronoforge').researched=true;g.workshop.get('tachyonModerator').researched=true
      Object.assign(g.resPool.get('timeCrystal'),{value:1e6,unlocked:true})
      Object.assign(g.calendar,{year:110,day:0,season:0});g.time.heat=0
      Object.assign(g.time.getCFU('blastFurnace'),{val:1,on:1,heat:initial,isAutomationEnabled:false})
      Object.assign(g.time.getCFU('temporalPress'),{val:1,on:1,isAutomationEnabled:false})
      g.challenges.getChallenge('1000Years').on=2
      g.upgrade({chronoforge:['blastFurnace','temporalPress']})
      g.opts.showNonApplicableButtons=false
      return g.getEffect('shatterYearBoost')
    },initial)
    await tab('Time')
    const uiLink='chronoforge:'+role+'/'+(field==='custom'?'customLink0':'useAllLink0')
    const link=ui.locator('[data-link="'+uiLink+'"]')
    await link.filter({hasText:'x'+years}).waitFor()
    const beforeText=await web.evaluate(([role,field])=>{
      const link=game.timeTab.cfPanel.children[0].children[role][field].link
      link.dataset.lateQuantity=field
      return link.textContent
    },[role,field])
    assert.equal(beforeText,'x'+years)
    const clicked=delayAct(uiLink,async()=>{
      await same((g,late,custom)=>{
        g.time.getCFU('blastFurnace').heat=late
        if (custom) {
          g.time.getCFU('temporalPress').isAutomationEnabled=true
          g.upgrade({chronoforge:['temporalPress']})
        }
        return g.getEffect('shatterYearBoost')
      },late,field==='custom')
      await web.locator('[data-late-quantity='+field+']').click()
    })
    await link.click();await clicked
    assert.equal((await same(numbers))[0],110+years)
  }
  console.log('Web and React agree: a delayed furnace-all or custom shatter uses exactly the shown years, including after Temporal Press changes.')

  for (const [ratio,initial,late,spent] of [[50,10,20,5],[50,10,8,5],[50,10,3,0],[20,10,30,2]]) {
    const refill=(g,count,render)=>{
      let seed=177
      Math.random=()=>((seed=Math.imul(seed,1664525)+1013904223|0)>>>0)/4294967296
      g.opts.showNonApplicableButtons=true;g.opts.usePercentageConsumptionValues=false
      const race=g.diplomacy.get('zebras'),obj=race.buys[0]
      Object.assign(race,{unlocked:true,collapsed:false})
      g.resPool.get('gold').value=count*g.diplomacy.getGoldCost()
      g.resPool.get('manpower').value=100*g.diplomacy.getManpowerCost()
      g.resPool.get(obj.name).value=100*obj.val*g.diplomacy.getTradeVolume()
      if (render) g.ui.update()
      return g.diplomacy.getMaxTradeAmt(race)
    }
    assert.equal(await same(refill,initial,true),initial)
    await tab('Trade')
    const id='tradeBtn:zebras/'+ratio
    const shown='x'+Math.floor(initial*ratio/100)
    const link=ui.locator('[data-link="'+id+'"]').filter({hasText:shown})
    await link.waitFor()
    assert.equal(await web.evaluate(ratio=>{
      const btn=game.diplomacyTab.racePanels.find(p=>p.race.name==='zebras').tradeBtn
      const link=btn[ratio===20?'tradeFifthHref':'tradeHalfHref'].link
      link.dataset.testTradeQuote='zebras'
      return link.textContent
    },ratio),shown)
    const clicked=delayAct(id,async()=>{
      assert.equal(await same(refill,late,false),late)
      await web.locator('[data-test-trade-quote=zebras]').click()
    })
    await link.click();await clicked
    const [gold,price]=await same(g=>[g.resPool.get('gold').value,g.diplomacy.getGoldCost()])
    assert.equal(gold,(late-spent)*price)
  }
  console.log('Web and React agree: a delayed 20/50% caravan uses the shown count, or trades nothing when that count is no longer affordable.')
}

async function retainedLinks({g,web,ui,same,both,tab,commands}, mode, disabledClick) {
  const religion = mode==='tears'
  const heat = mode==='heat'
  const frame = religion?'Religion':'Time'
  const id= religion?'religion:refineBtn/fiveLink0':heat?'chronoforge:1/useAllLink0':'chronoforge:0/nextCycleLink0'
  const link=ui.locator('[data-link="'+id+'"]')
  const inventory=g=>[g.calendar.year,g.time.getCFU('blastFurnace').heat,g.time.heat,
    ...['timeCrystal','tears','sorrow','unobtainium'].map(n=>g.resPool.get(n).value)]
  await same((g,mode)=>{
    let seed=44583
    Math.random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
    g.opts.enableRedshift=false;g.opts.showNonApplicableButtons=false
    g.isPaused=mode!=='heat'
    g.timeTab.visible=true;g.time.testShatter=0;g.time.queue.queueItems=[];g.time.isAccelerated=false
    g.workshop.get('chronoforge').researched=true;g.workshop.get('tachyonModerator').researched=true
    g.calendar.day=1;g.time.heat=mode==='heat'?200:0
    Object.assign(g.time.getCFU('blastFurnace'),{val:50,on:50,heat:mode==='heat'?94:0,isAutomationEnabled:false})
    Object.assign(g.resPool.get('timeCrystal'),{value:0,unlocked:true})
    g.resPool.get('unicorns').value=1250000
    g.resPool.get('tears').value=g.resPool.get('sorrow').value=0
    for (const race of g.diplomacy.races) race.pinned=false
    Object.assign(g.diplomacy.get('leviathans'),{pinned:true,unlocked:true})
    g.resPool.get('manpower').value=g.resPool.get('gold').value=5000
    g.resPool.get('unobtainium').value=500000
    g.calculateAllEffects();g.updateCaches();g.render()
    return true
  },mode)
  await tab(frame)
  const webLink=async () => {
    const enabled=await web.evaluate(mode=>{
      const [button,key]=mode==='tears'?[game.religionTab.refineBtn,'five']:
        mode==='heat'?[game.timeTab.cfPanel.children[0].children[1],'useAllLink']:
        [game.timeTab.cfPanel.children[0].children[0],'nextCycle']
      button[key].link.id='parity-batch'
      return button.model.enabled
    },mode)
    return {enabled,control:web.locator('#parity-batch')}
  }
  assert.equal((await webLink()).enabled,false)
  if (heat) {
    await same(g=>{let n=0;while(g.time.getCFU('blastFurnace').heat<200 && n++<150)g.tick();return n})
  } else {
    if (religion) {
      await web.evaluate(()=>game.religionTab.sacrificeBtn.all.link.id='parity-sacrifice')
      await web.locator('#parity-sacrifice').click()
      await ui.locator('[data-link="religion:sacrificeBtn/allLink0"]').click()
      await until(()=>g.resPool.get('tears').value>=50000)
    } else {
      const title=await same(g=>g.diplomacy.get('leviathans').title)
      await web.locator('.pin-link:has(.trade-icons) a').filter({hasText:title}).click()
      await ui.locator('[data-pin="pinned:leviathans"]').click()
      await until(()=>g.resPool.get('timeCrystal').value>=5)
    }
    await same(g=>{g.tick();return true})
  }
  const before=await same(inventory)
  const click=async () => {
    const previous=commands.length
    await (await webLink()).control.click()
    await link.click()
    await until(()=>commands.slice(previous).some(cmd=>cmd.id===id))
    return same(inventory)
  }
  assert.equal((await webLink()).enabled,true,'current main control can afford one')
  assert.deepEqual(await click(),before,'retained old link does nothing even though it is visible')
  assert.equal(commands.findLast(cmd=>cmd.id===id).selection,false)
  if (disabledClick) {
    const name=await web.evaluate(religion=>{
      const group= religion ? game.religionTab.zgUpgradeButtons : game.timeTab.cfPanel.children[0].children
      const b=group.find(b=>b.opts.id && b.model.visible && !b.model.enabled && b.domNode.getBoundingClientRect().height)
      b.domNode.id='unaffordable'
      return (religion?'zigguratUpgrades:':'chronoforge:')+b.opts.id
    },religion)
    await web.locator('#unaffordable .btnTitle').click()
    const previous=commands.length
    // Players can click a greyed-out stackable button. Playwright normally
    // waits for an aria-disabled control to become enabled first.
    await ui.locator('[data-action="'+name+'"][aria-disabled=true]').click({force:true})
    await until(()=>commands.slice(previous).some(c=>c.op==='view' && c.reopen))
  } else await tab(frame)
  const fresh=await click()
  assert.equal(commands.findLast(cmd=>cmd.id===id).selection,true)
  if (religion) {
    assert.equal(fresh[4],before[4]-50000)
    assert.equal(fresh[5],before[5]+5)
    await same(g=>{const r=g.resPool.get('sorrow');r.value=r.maxValue;g.resPool.get('tears').value=100000;g.ui.update();return true})
    const capped = g=>[...['tears','sorrow'].map(n=>g.resPool.get(n).value),
      g.stats.getStat('totalClicks').val,g.console.messages.at(-1).text]
    const beforeCap=await both(capped)
    await web.evaluate(()=>game.religionTab.refineBtn.domNode.id='parity-capped')
    await web.locator('#parity-capped').click()
    await ui.locator('[data-action="religion:refineBtn"]').click()
    await until(()=>g.stats.getStat('totalClicks').val>beforeCap[1][2])
    const after=await both(capped)
    for (const [i,stock] of after.entries()) {
      assert.deepEqual(stock.slice(0,3),[...beforeCap[i].slice(0,2),beforeCap[i][2]+1])
      assert.notEqual(stock[3],beforeCap[i][3])
    }
    assert.equal(after[0][3],after[1][3])
    assert.equal(await ui.locator('.kg-error').count(),0)
  } else assert.equal(fresh[0],before[0]+(heat?2:5))
  console.log('Web and React agree on '+mode+' batch eligibility after '+(disabledClick?'a disabled click.':'reopening the tab.'))
}

async function carriedCoins({g,web,ui,same,tab}) {
  await same(g=>{
    g.isPaused=true
    g.science.get('blackchain').researched=false
    g.opts.hodl=false
    g.calendar.cryptoPrice=1000
    g.resPool.get('blackcoin').value=3
    g.resPool.get('relic').value=0
    Object.assign(g.diplomacy.get('leviathans'),{unlocked:true,collapsed:false})
    return true
  })
  const trade=async (key,amount)=>{
    await web.evaluate(key=>game.diplomacyTab.racePanels.find(p=>p.feedBtn)[key].domNode.click(),key)
    await ui.locator('[data-action="'+key+':leviathans"]').click()
    await until(()=>g.resPool.get('blackcoin').value===amount)
    await same(g=>[g.resPool.get('blackcoin').value,g.resPool.get('relic').value])
  }
  await tab('Trade')
  await trade('sellBcoin',0)
  await same(g=>{g.tick();return true})
  await tab('Bonfire')
  await tab('Trade')
  await trade('buyBcoin',3)
  console.log('Web and React retain the buyback controls after selling the last carried blackcoin.')
}

async function hodlMarket({g,web,ui,same,tab}) {
  // Use the same cached quote in both offline pages and click the rendered
  // controls without contacting the price provider.
  await same(g => {
    g.calendar.cryptoPrice = 975
    g.server.bcoinPrice = 3210.12345
    g.resPool.get('blackcoin').value = 2
    g.resPool.get('relic').value = 7
    g.science.get('antimatter').researched = true
    return g.opts.hodl
  })
  const balances = g => [g.opts.hodl,g.calendar.getCryptoPrice(),g.resPool.get('blackcoin').value,g.resPool.get('relic').value]
  const toggle = async value => {
    await web.locator('#options-link').click()
    if (!await web.locator('#hodlL').isVisible()) await web.locator('#optionMore').click()
    await ui.getByRole('button',{name:'选项',exact:true}).click()
    await ui.locator('.kg-modal summary').click()
    const original = web.locator('#booleanOptionsExtra #hodlI')
    const extra = ui.locator('.kg-modal details .kg-flags')
    const label = await web.locator('#hodlL').innerText()
    const checkbox = extra.getByRole('checkbox',{name:label,exact:true})
    assert.equal(await checkbox.isChecked(),await original.isChecked())
    assert.equal(await checkbox.isChecked(),!value)
    assert.equal(await extra.locator('label').last().innerText(),label)
    assert.equal((await extra.locator('.kg-help').innerText()).trim(),(await web.locator('#hodlL + span').innerText()).trim())
    assert.ok(await extra.evaluate(el=>!!el.nextElementSibling.querySelector('input[type=number]')))
    await web.locator('#hodlL + span').hover()
    await extra.locator('.kg-help').hover()
    assert.equal(await extra.getByRole('tooltip').innerText(),await web.locator('#tooltip .option-tooltip').innerText())
    await web.locator('#hodlL').click()
    await extra.getByText(label,{exact:true}).click()
    await until(()=>g.opts.hodl===value)
    await web.keyboard.press('Escape')
    await ui.keyboard.press('Escape')
    await ui.locator('dialog[open]').waitFor({state:'hidden'})
    return same(balances)
  }
  assert.deepEqual(await toggle(true),[true,3210.12345,0,1957])
  await tab('Trade')
  const quote = await web.evaluate(()=>{
    game.ui.update()
    const price = game.diplomacyTab.leviathansInfo.querySelector('span[title]')
    return [price.title,price.textContent]
  })
  const row = ui.locator('[data-section=leviathans] .kg-terms [title]')
  assert.equal(await row.getAttribute('title'),quote[0])
  assert.ok((await row.innerText()).endsWith(quote[1]))
  await web.evaluate(()=>game.diplomacyTab.racePanels.find(p=>p.feedBtn).buyBcoin.domNode.click())
  await ui.locator('[data-action="buyBcoin:leviathans"]').click()
  await until(()=>g.resPool.get('relic').value===0)
  await same(balances)
  const result = await toggle(false)
  assert.equal(result[1],975)
  assert.equal(result[2],0)
  assert.ok(Math.abs(result[3]-1957)<1e-9)
  console.log('Web and React agree on HODL option placement, blackcoin quote, purchase and both switch settlements.')
}

async function remountVillage(ui,commands) {
  const start=commands.length
  await ui.evaluate(()=>window.remount())
  await until(()=>commands.slice(start).some(c=>c.op==='view'))
  await ui.locator('[data-tab=Village][aria-pressed=true]').waitFor()
}

async function optionKeys({g,web,ui,same,tab,commands}) {
  const options=()=>ui.getByRole('button',{name:'选项',exact:true}).click()
  const read=g=>[g.village.sim.kittens.at(-1).name,g.village.leader?.name,g.village.leader?.rank]
  await tab('Village')
  await web.locator('.census-block').nth(1).locator('.leaderHref').click()
  await ui.locator('.kg-kitten').nth(1).locator('[data-control$="/leader"]').click()
  await until(()=>g.village.leader?.name==='Oscar')
  await web.evaluate(()=>game.villageTab.censusPanel.census.promoteLeaderHref.click())
  await ui.locator('[data-control$="/promoteLeader"]').click()
  await until(()=>g.village.leader.rank===16)
  assert.deepEqual(await same(read),['Micha','Oscar',16])
  await remountVillage(ui,commands)
  assert.deepEqual(await same(read),['Micha','Oscar',16],'returning from chat must not sort the live herd')
  await web.locator('#options-link').click();await options()
  await ui.locator('dialog[open]').waitFor()
  await web.keyboard.press('Digit2');await ui.keyboard.press('Digit2')
  await until(()=>g.village.sim.kittens.at(-1).name==='Oscar')
  assert.deepEqual(await same(read),['Oscar','Oscar',16])
  await web.keyboard.press('Escape');await ui.keyboard.press('Escape')
  await ui.locator('dialog[open]').waitFor({state:'hidden'})
  const famine=await same(g=>{
    const leader=g.village.leader
    g.village.clearJobs(true);g.village.updateResourceProduction()
    Object.assign(g.bld.get('field'),{on:0,val:0});g.calculateAllEffects();g.updateResources()
    g.resPool.get('catnip').value=0;g.village.deathTimeout=0;g.tick()
    return [g.village.sim.kittens.includes(leader),g.village.leader===leader,g.village.sim.kittens.length]
  })
  assert.deepEqual(famine,[false,false,901])
  console.log('Web and React agree on Options navigation and the subsequent famine victim.')
}

async function optionRng({g,web,ui,same,tab,commands}) {
  const options=()=>ui.getByRole('button',{name:'选项',exact:true}).click()
  for (const close of [true,false]) {
    await same(g=>{
      let seed=27869
      globalThis.optionDraws=0
      Math.random=()=>{optionDraws++;return ((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)}
      g.isPaused=true;g.religion.getPact('fractured').on=g.religion.getPact('fractured').val=1
      g.resPool.get('manpower').value=1000;g.resPool.get('furs').value=g.resPool.get('ivory').value=0
      return true
    })
    await tab('Village')
    await remountVillage(ui,commands)
    await same(g=>[optionDraws,g.village.leader?.randTimer??null])
    await web.locator('#options-link').click();await options()
    await ui.locator('dialog[open]').waitFor()
    await same(g=>{for(let i=0;i<3;i++)g.tick();return true})
    const start=commands.length
    if (close) {
      await web.locator('#optionsDiv .close').click();await ui.locator('dialog[open] .kg-modal-heading button').click()
      await until(()=>commands.slice(start).some(cmd=>cmd.reopen==='options'))
    } else { await web.keyboard.press('Escape');await ui.keyboard.press('Escape') }
    await ui.locator('dialog[open]').waitFor({state:'hidden'})
    await same(g=>[optionDraws,g.village.leader?.randTimer??null,g.village.sim.kittens.at(-1)?.randTimer??null])
    await same(g=>{for(let i=0;i<17;i++)g.tick();return optionDraws})
    await web.locator('#fastHuntContainer a').click();await ui.locator('[data-pin="hunt"]').click()
    await until(()=>g.resPool.get('manpower').value<100)
    await same(g=>[optionDraws,g.resPool.get('furs').value,g.resPool.get('ivory').value])
  }
  console.log('Web and React agree on Fractured Pact randomness after Options Close or Escape.')
}

async function queueConfirm({s,g,web,ui,same,frames}, mode, answers) {
  const nested=mode==='nested'
  const read = g=>[g.ironWill,g.bld.get('hut').val,g.calendar.day,g.calendar.observeRemainingTime,
    g.resPool.get('unicorns').value,g.resPool.get('zebras').value,g.resPool.get('temporalFlux').value,
    g.time.queue.queueLength(),g.ticks,g.timer.handlers.at(-1).phase,g.calendar.year,
    g.resPool.get('wood').value,g.resPool.get('catnip').value,...g.time.queue.queueItems.map(item=>item.name)]
  await same((g,mode)=>{
    g.isPaused=false;g.ironWill=true;g.opts.noConfirm=false
    g.opts.enableRedshift=mode==='redshift'||mode==='nested'
    g.calendar.year=1;g.calendar.season=0;g.calendar.day=0.9;g.ticks=100
    for (const n of ['archery','calendar','astronomy']) g.science.get(n).researched=true
    for (const name of ['hut','field']) g.bld.get(name).unlocked=true
    for (const [n,v] of [['wood',100],['catnip',100],['zebras',0],['unicorns',0],['temporalFlux',50]]) g.resPool.get(n).value=v
    g.workshop.get('seti').researched=false
    g.time.isAccelerated=mode==='accelerated' || mode==='accelerated2'
    if (mode==='furnace'||mode==='nested') {
      Object.assign(g.time.getCFU('blastFurnace'),{val:1,on:1,heat:mode==='nested'?99.5:100,isAutomationEnabled:true})
    }
    if (mode==='nested') {
      g.workshop.get('chronoforge').researched=true
      g.time.heat=10
      g.calculateAllEffects()
      g.updateCaches()
    }
    Math.random=()=>0.0001
    g.timer.handlers.at(-1).phase=mode==='normal'||mode==='accelerated'?1:mode==='accelerated2'?2:6
    g.ui.update()
    return true
  },mode)
  await web.locator('#queueLink').click();await ui.locator('.kg-log nav button').nth(1).click()
  for (const [index,id] of (nested ? ['hut','field'] : ['hut']).entries()) {
    const name=await same((g,id)=>g.bld.get(id).label,id)
    for (const select of [web.locator('.queue-container select').nth(1),ui.locator('.kg-enqueue select').nth(1)]) {
      await select.selectOption({label:name})
    }
    await web.locator('.queue-container button').first().click();await ui.locator('.kg-enqueue button').click()
    await until(()=>g.time.queue.queueLength()===index+1)
  }
  const draft = mode==='normal' && !answers[0] ? s.runtime.checkpoint() : ''
  if (draft) {
    await ui.getByRole('button',{name:'选项',exact:true}).click()
    await ui.locator('.kg-modal .kg-standard').nth(1).click()
    await ui.locator('textarea[aria-label=import]').fill(draft)
  }
  if (mode==='redshift'||nested) await same(g=>{g.time.timestamp=Date.now()-5*2000;return true})
  await web.evaluate(source=>{
    const read = Function('return '+source)()
    const confirm = game.ui.confirm.bind(game.ui)
    game.beforeQueueConfirm=[]
    game.ui.confirm = (...args)=>{
      game.beforeQueueConfirm.push(read(game))
      return confirm(...args)
    }
  },read.toString())
  const native=[], held = []
  web.on('dialog',dialog=>native.push(dialog))
  const webTick=web.evaluate(()=>{game.tick(); return game.beforeQueueConfirm})
  await until(()=>native.length)
  s.tick();frames.advance()
  const dialog=ui.locator('.kg-modal').filter({has:ui.getByRole('button',{name:'取消',exact:true})})
  for (const [i,accept] of answers.entries()) {
    await until(()=>native.length>i)
    const prompt = s.runtime.signals.prompt
    assert.ok(prompt,'the plugin must not skip a blocking confirmation')
    held.push(plain(read(g)))
    if (accept) await native[i].accept();else await native[i].dismiss()
    await dialog.waitFor()
    await dialog.locator('.kg-actions button').nth(Number(accept)).click()
    await until(()=>s.runtime.signals.prompt!==prompt)
  }
  await dialog.waitFor({state:'hidden'})
  if (draft) {
    const field=ui.locator('textarea[aria-label=import]')
    assert.equal(await field.inputValue(),draft)
    assert.equal(await ui.locator('.kg-modal .kg-standard').isDisabled(),true)
  }
  assert.deepEqual(held,await webTick,'each pending state must stop at the same mid-tick boundary')
  const outcome=await same(read)
  const huts=nested && answers[0] ? 2 : Number(answers.includes(true))
  assert.equal(outcome[0],!huts);assert.equal(outcome[1],huts)
  if (nested && huts) await same(g=>{for(let i=0;i<25;i++)g.tick();return g.resPool.get('catnip').value})
  console.log('Web and React agree: '+mode+' Iron Will queue confirmation ('+answers.map(a=>a?'accept':'cancel')+') resumes the same tick.')
}

try {
  await pair(null,async ({g,web,ui,same}) => {
    const save = advancedSave()
    await web.evaluate(save => game._loadSaveJson(save,()=>{}),save)
    await ui.locator('.kg-menu button').nth(1).click()
    await ui.locator('.kg-modal .kg-standard').nth(1).click()
    await ui.locator('textarea[aria-label=import]').fill(save)
    await ui.locator('.kg-modal input[type=checkbox]').check()
    await ui.locator('.kg-modal .kg-standard').click()
    await ui.locator('.kg-tabs button').nth(10).waitFor()
    assert.deepEqual(await same(g=>g.ui.defaultSchemes.filter(k=>!g.unlockedSchemes.includes(k))),[])
    await same(g=>{
      g.isPaused=true
      g.time.queue.queueItems=[]
      g.time.queue.alphabeticalSort=false
      g.ui.update()
      return true
    })
    await web.locator('#queueLink').click()
    await ui.locator('.kg-log nav button').nth(1).click()
    // No round trip between choosing a type and pressing Add.
    const enqueue = root => {
      const type = root.querySelector('select')
      type.value='chronoforge'
      type.dispatchEvent(new Event('change',{bubbles:true}))
      root.querySelector('button').click()
    }
    await web.locator('.queue-container').evaluate(enqueue)
    await ui.locator('.kg-enqueue').evaluate(enqueue)
    await until(()=>g.time.queue.queueLength()===1)
    assert.deepEqual(await same(g=>g.time.queue.queueItems.map(i=>[i.type,i.name])),[['chronoforge','temporalBattery']])
    console.log('Web and React agree on default themes after live import and immediate queue type change + Add.')
  })
  await pair(advancedSave(),lateQuantities)
  for (const mode of ['heat','crystals','tears']) for (const disabled of [false,true]) {
    await pair(advancedSave(),pages=>retainedLinks(pages,mode,disabled))
  }
  await pair(advancedSave(),carriedCoins)
  await pair(advancedSave(),hodlMarket)
  await pair(advancedSave(),optionKeys)
  await pair(advancedSave(),optionRng)
  for (const [mode,answers] of [['normal',[true]],['normal',[false]],['accelerated',[true]],['accelerated2',[true]],
    ['redshift',[true]],['furnace',[true]],['nested',[true]],['nested',[false,true]],['nested',[false,false]]]) {
    await pair(null,pages=>queueConfirm(pages,mode,answers))
  }
  await pair(null,firstVillage,{fresh:true})
  await pair(null,async ({g,web,ui,same}) => {
    const library = ui.locator('[data-action="buildings:library"]')
    const unlocked = g => g.bld.get('library').unlocked
    assert.equal(await same(unlocked),false)
    assert.equal(await library.count(),0)
    const wood = async value => same((g,value) => {
      g.resPool.get('wood').value = value
      g.bld.update()
      return g.bld.get('library').unlocked
    },value)
    assert.equal(await wood(7.49),false)
    assert.equal(await wood(7.5),true)
    await library.waitFor()
    await until(() => library.getAttribute('aria-disabled').then(v => v === 'true'))
    assert.equal(await wood(25),true)
    const filter = await web.evaluate(() => {
      game.bldTab.activeGroup='allEnabled'
      game.render()
      return $I('ui.filter.enabled')
    })
    await ui.locator('.kg-groups button').getByText(filter,{exact:true}).click()
    await until(() => library.getAttribute('aria-disabled').then(v => v !== 'true'))
    // Click the original row by its controller id, independent of Web locale.
    await web.evaluate(() => game.bldTab.children.find(b => b.opts.building==='library').domNode.click())
    await library.click()
    await until(() => g.bld.get('library').val === 1)
    assert.deepEqual(await same(g => [g.bld.get('library').val,g.resPool.get('wood').value,g.libraryTab.visible]),[1,0,true])
    console.log('Web and React agree: the first library appears at 7.5 wood, costs 25 wood and opens Science.')
  })
  await pair(null,async ({g,web,ui,same}) => {
    // Cached stage metadata stays on stage 0 through every unlock here.
    const available = await web.evaluate(() => {
      game.bldTab.activeGroup='available';game.render();return $I('ui.filter.available')
    })
    await ui.locator('.kg-groups button').getByText(available,{exact:true}).click()
    for (const id of ['pasture','aqueduct','warehouse','amphitheatre']) {
      const stock = (part, short = false) => same((g,id,part,short) => {
        const b=g.bld.get(id), meta=g.bld.getBuildingExt(id).getMeta()
        g.unlock({buildings:[id]})
        for (const [i,p] of meta.prices.entries()) {
          const r=g.resPool.get(p.name)
          r.value=Math.max(0,p.val*part-(short && i===0 ? .01 : 0))
          r.maxValue=Math.max(r.maxValue,p.val*2)
        }
        if (part >= 0) g.bld.update()
        g.ui.update()
        return [b.unlocked,meta.unlockRatio ?? null]
      },id,part,short)
      const row = ui.locator('[data-action="buildings:'+id+'"]')
      const [initial,ratio] = await stock(-1)
      assert.equal(initial,false)
      if (ratio !== null) assert.equal((await stock(ratio,true))[0],false)
      assert.equal(await row.count(),0)
      assert.equal((await stock(ratio ?? 0))[0],true)
      await until(() => row.getAttribute('aria-disabled').then(v => v==='true'))
      const core = () => web.evaluate(id=>{
        const b=game.bldTab.children.find(b=>b.opts.building===id)
        return [b.buttonTitle.textContent,b.model.enabled]
      },id)
      assert.deepEqual(await core(),[await row.innerText(),false])
      await stock(1)
      await until(() => row.getAttribute('aria-disabled').then(v => v==='false'))
      assert.deepEqual(await core(),[await row.innerText(),true])
    }
    await same(g=>{g.time.queue.alphabeticalSort=false;return true})
    await web.locator('#queueLink').click();await ui.locator('.kg-log nav button').nth(1).click()
    const webItems = web.locator('.queue-container select').nth(1)
    const uiItems = ui.locator('.kg-enqueue select').nth(1)
    await uiItems.waitFor()
    assert.deepEqual(await uiItems.locator('option').allTextContents(),await webItems.locator('option').allTextContents())
    const name = await same(g=>g.bld.get('library').stages[0].label)
    for (const select of [webItems,uiItems]) await select.selectOption({label:name})
    await web.locator('.queue-container button').first().click();await ui.locator('.kg-enqueue button').click()
    await until(()=>g.time.queue.queueLength()===1)
    await same(g=>{g.unlock({stages:[{bld:'library',stage:1}]});g.render();return true})
    await web.evaluate(()=>game.bldTab.children.find(b=>b.opts.building==='library').stageLinks[0].link.click())
    await ui.locator('[data-link="buildings:library/stageLinks/upgrade/0"]').click()
    await until(()=>g.bld.get('library').stage===1)
    const newName = await same(g=>g.time.queue.queueItems[0].label)
    await ui.locator('.kg-slot > span').filter({hasText:newName}).waitFor()
    assert.equal(newName,await same(g=>g.bld.get('library').stages[1].label))
    console.log('Web and React agree: all other staged buildings unlock in Available at the live thresholds; the queue follows unlocked and upgraded models.')
  })
  await pair(null,async ({web,ui,same}) => {
    const webTab = id => web.locator('a.tab.'+id)
    const uiTab = id => ui.locator('[data-tab="'+id+'"]')
    for (const id of ['Trade','Achievements','Religion']) {
      assert.equal(await webTab(id).count(),0)
      assert.equal(await uiTab(id).count(),0)
    }
    const trade = year => same((g,year)=>{
      const rand=g.rand
      g.calendar.year=year;g.rand=()=>0
      try { g.diplomacy.update() } finally { g.rand=rand }
      return g.diplomacyTab.visible
    },year)
    assert.equal(await trade(19),false)
    assert.equal(await uiTab('Trade').count(),0)
    assert.equal(await trade(20),true)
    await webTab('Trade').waitFor();await uiTab('Trade').waitFor()
    assert.equal(await same(g=>{
      g.resPool.get('faith').value=.01;g.religion.update();return g.religionTab.visible
    }),true)
    await webTab('Religion').waitFor();await uiTab('Religion').waitFor()
    assert.equal(await same(g=>{
      g.resPool.get('unicorns').value=1;g.achievements.update()
      return g.achievements.get('unicornConspiracy').unlocked && g.achievementTab.visible
    }),true)
    // The legacy DOM adds the tab on its next render; the plugin can publish
    // the live engine's flag immediately instead of missing the new tab.
    await uiTab('Achievements').waitFor()
    await web.evaluate(()=>game.render())
    await webTab('Achievements').waitFor()
    await webTab('Achievements').click();await uiTab('Achievements').click()
    const title=await same(g=>g.achievements.get('unicornConspiracy').title)
    await ui.locator('.kg-award').filter({hasText:title}).waitFor()
    console.log('First trade emissary, faith and achievement emerge from the original engine gates; React does not require a reload.')
  })
  await pair(null,async ({g,web,ui,same,tab}) => {
    await same(g=>{
      g.isPaused=true;g.ironWill=false;g.villageTab.visible=true
      g.village.getJob('woodcutter').unlocked=true
      while (g.village.getKittens()<6) g.village.sim.addKitten()
      return g.village.getFreeKittens()
    })
    await tab('Village')
    await web.evaluate(()=>{
      const b=game.villageTab.buttons.find(b=>b.opts.job==='woodcutter')
      b.domNode.dataset.testJob='woodcutter'
      b.assignLinks.assign.link.dataset.jobSide='plus'
      b.unassignLinks.unassign.link.dataset.jobSide='minus'
    })
    const plus = [web.locator('[data-job-side=plus]'),ui.locator('[data-link="job:woodcutter/assignLinks/assign"]')]
    const minus = [web.locator('[data-job-side=minus]'),ui.locator('[data-link="job:woodcutter/unassignLinks/unassign"]')]
    const menus = [
      [web.locator('[data-test-job=woodcutter] .linkContent').nth(1),plus[1].locator('xpath=following-sibling::div')],
      [web.locator('[data-test-job=woodcutter] .linkContent').nth(0),minus[1].locator('xpath=following-sibling::div')]
    ]
    const away = () => Promise.all([web.mouse.move(5,5),ui.mouse.move(5,5)])
    const visible = (group,expected) => until(async () =>
      (await Promise.all(menus[group].map(m=>m.isVisible()))).every(v=>v===expected))
    const read = g => [g.village.getJob('woodcutter').value,g.village.getFreeKittens()]
    const count = async expected => {
      await until(()=>read(g)[0]===expected)
      assert.deepEqual(await same(read),[expected,6-expected])
    }
    await away();await visible(0,false);await visible(1,false)
    for (const link of plus) await link.hover()
    await visible(0,true);await visible(1,false)
    for (const link of plus) await link.click()
    await count(1)
    await away();await visible(0,false)
    assert.equal(await plus[1].evaluate(el=>el===document.activeElement),true)
    for (const link of plus) await link.hover()
    for (const menu of menus[0]) await menu.locator('a,button').last().hover()
    await visible(0,true)
    for (const menu of menus[0]) await menu.locator('a,button').last().click()
    await count(6)
    await away();await visible(0,false)
    for (const link of minus) await link.click()
    await count(5);await away();await visible(1,false)
    for (const link of minus) await link.hover()
    for (const menu of menus[1]) await menu.locator('a,button').last().click()
    await count(0);await away();await visible(1,false)
    for (const link of plus) await link.press('Enter')
    await count(1);await visible(0,false)
    for (const link of minus) await link.press('Space')
    await count(1);await visible(1,false)
    for (const link of minus) await link.press('Enter')
    await count(0);await visible(1,false)
    await tap(web,plus[0]);await tap(ui,plus[1])
    await count(1);await visible(0,false)
    await tap(web,minus[0]);await tap(ui,minus[1])
    await count(0);await visible(1,false)
    console.log('Web and React agree: job +/- only opens its real All list on hover. Moving through the menu works; leaving closes it despite retained focus. Click, Enter and touch still move one kitten.')
  })
  await pair(null,async ({web,ui,same,tab}) => {
    await same(g=>{
      g.isPaused=true;g.ironWill=false;g.villageTab.visible=true
      g.village.getJob('woodcutter').unlocked=true
      while (g.village.getKittens()<9) g.village.sim.addKitten()
      return g.village.getFreeKittens()
    })
    await tab('Village')
    const uiGroup=ui.locator('[data-link="job:woodcutter/assignLinks/assign"]').locator('xpath=following-sibling::div')
    const webLinks=()=>web.evaluate(()=>[
      ...game.villageTab.buttons.find(b=>b.opts.job==='woodcutter').assignLinks.assign.link.parentNode.querySelectorAll('.dropdown-link')
    ].map(l=>l.textContent))
    const initial=await webLinks()
    assert.equal(initial.length,1)
    await same(g=>{g.village.sim.maxKittens=10;g.village.sim.update(1);g.ui.update();return g.village.getKittens()})
    await until(()=>ui.locator('[data-tab=Village]').innerText().then(t=>t.includes('(10)')))
    assert.deepEqual(await uiGroup.locator('button').allTextContents(),initial)
    assert.deepEqual(await webLinks(),initial)
    await tab('Village')
    await until(()=>uiGroup.locator('button').count().then(n=>n===2))
    const options=await webLinks()
    assert.deepEqual(options,['[+5]',...initial])
    assert.deepEqual(await uiGroup.locator('button').allTextContents(),options)
    console.log('Web and React agree: a tenth kitten does not replace the rendered All link; the next real Village render adds +5.')
  })
  await pair(advancedSave(),async ({g,web,ui,same,tab})=>{
    await same(g=>{
      g.isPaused=true
      const v=g.village,j=v.getJob('engineer')
      v.sim.removeJob(j.name,j.value)
      v.assignJob(j,5)
      return v.getFreeEngineers()
    })
    await tab('Workshop')
    await web.evaluate(()=>{
      const b=game.workshopTab.craftBtns.find(b=>b.craftName==='beam')
      b.assignCraftLinks.assign.link.dataset.testEngineer='assign'
    })
    const webPlus=web.locator('[data-test-engineer=assign]')
    const uiPlus=ui.locator('[data-link="craft:beam/assignCraftLinks/assign"]')
    const webMenu=webPlus.locator('xpath=preceding-sibling::div')
    const uiMenu=uiPlus.locator('xpath=following-sibling::div')
    await webPlus.hover();await uiPlus.hover()
    await webMenu.getByText('[+5]',{exact:true}).waitFor()
    await uiMenu.getByText('[+5]',{exact:true}).waitFor()
    await webPlus.click();await uiPlus.click()
    await until(()=>g.workshop.getCraft('beam').value===1)
    assert.equal(await same(g=>g.workshop.getCraft('beam').value),1)
    await web.mouse.move(5,5);await ui.mouse.move(5,5)
    await webMenu.waitFor({state:'hidden'});await uiMenu.waitFor({state:'hidden'})
    await same(g=>{g.village.sim.removeJob('engineer',1);g.ui.update();return g.village.getWorkerKittens('engineer')})
    await webPlus.hover();await uiPlus.hover()
    await webMenu.getByText('[+5]',{exact:true}).waitFor()
    await uiMenu.getByText('[+5]',{exact:true}).waitFor()
    await web.locator('.tabInner.Workshop #toggleResearched').click()
    await ui.locator('.kg-frame .kg-before .kg-toggles input[type=checkbox]').click()
    await until(()=>uiMenu.count().then(n=>n===0))
    assert.equal(await web.evaluate(()=>Object.hasOwn(
      game.workshopTab.craftBtns.find(b=>b.craftName==='beam').assignCraftLinks,'assign5'
    )),false)
    console.log('Web and React agree: engineer +/- hover and click behavior; the batch list rebuilds on Hide researched, not on worker-count polling.')
  })
  for (const government of [false,true]) {
    await pair(null,async ({g,web,ui,same,tab})=>{
      await same(g=>{
        g.isPaused=true;g.ironWill=false;g.villageTab.visible=true
        g.science.get('civil').researched=true
        const job=g.village.getJob('woodcutter')
        job.unlocked=true
        const sim=g.village.sim
        while (sim.kittens.length<9) sim.addKitten()
        g.village.assignJob(job,1)
        const leader=sim.kittens.find(k=>k.job==='woodcutter')
        leader.exp=1800
        g.village.makeLeader(leader)
        return g.village.getKittens()
      })
      await tab('Village')
      const current=()=>web.evaluate(()=>Object.keys(
        game.villageTab.buttons.find(b=>b.opts.job==='woodcutter').assignLinks
      ))
      const menu=ui.locator('[data-link="job:woodcutter/assignLinks/assign"]').locator('xpath=following-sibling::div')
      assert.deepEqual(await current(),['assign','assignall'])
      assert.equal(await menu.locator('button').count(),1)
      await same(g=>{g.village.sim.addKitten();g.village.sim.addKitten();g.ui.update();return g.village.getKittens()})
      await until(()=>ui.locator('[data-tab=Village]').innerText().then(t=>t.includes('(10)')))
      assert.deepEqual(await current(),['assign','assignall'])
      assert.equal(await menu.locator('button').count(),1)
      if (government) {
        await web.evaluate(()=>{
          game.villageTab.censusPanel.census.unassignLeaderJobHref.dataset.testUnassign='leader'
        })
        await web.locator('[data-test-unassign=leader]').click()
        await ui.locator('.kg-government [data-control$="/unassignLeader"]').click()
      } else {
        await web.locator('.census-block.simLeader .unassignHref').click()
        await ui.locator('.kg-kitten [data-control$="/unassign"]').click()
      }
      await until(()=>g.village.getJob('woodcutter').value===0)
      assert.deepEqual(await same(g=>[g.village.leader.job,g.village.getFreeKittens()]),[null,11])
      const expected=government?['assign','assign5','assignall']:['assign','assignall']
      assert.deepEqual(await current(),expected)
      await until(()=>menu.locator('button').count().then(n=>n===expected.length-1))
      console.log('Web and React agree: leader unassign from '+(government?'Government rebuilds the whole village.':'the census row only refreshes the census.'))
    })
  }
  await pair(null,async ({g,web,ui,same,commands}) => {
    const original = web.locator('#game .btn').first()
    const gather = ui.locator('[data-action=gather]')
    await same(g => [g.stats.getStat('totalClicks').val,g.resPool.get('catnip').value])
    const initial = g.stats.getStat('totalClicks').val
    const catnip = () => g.resPool.get('catnip').value
    const count = catnip()
    for (const key of ['Enter','Space']) {
      await original.press(key); await gather.press(key)
      await until(() => catnip() === count+1)
      await same(g => [g.stats.getStat('totalClicks').val,g.resPool.get('catnip').value])
      assert.equal(g.stats.getStat('totalClicks').val,initial)
    }
    await original.click(); await gather.click()
    await until(() => catnip() === count+2)
    await same(g => [g.stats.getStat('totalClicks').val,g.resPool.get('catnip').value])
    assert.equal(commands.filter(c => c.op === 'act').length,2)
    await same(g => {g.isPaused=true;g.bld.get('field').unlocked=true;g.resPool.get('catnip').value=11;return true})
    const filter = await web.evaluate(() => {game.bldTab.activeGroup='allEnabled';game.render();return $I('ui.filter.enabled')})
    await ui.locator('.kg-groups button').getByText(filter,{exact:true}).click()
    const field = ui.locator('[data-action="buildings:field"]')
    const originalField = web.locator('.tabInner.Bonfire .btn').filter({hasText:'猫薄荷田'})
    await originalField.hover()
    await web.locator('#tooltip:visible').waitFor()
    await field.hover()
    await ui.locator('.kg-tooltip').waitFor()
    await originalField.click()
    await field.click()
    await field.waitFor({state:'detached'})
    await web.locator('#tooltip:visible').waitFor({state:'detached'})
    await ui.locator('.kg-tooltip').waitFor({state:'detached'})
    assert.equal(await web.evaluate(() => game.bldTab.children.filter(b => b.opts.building==='field').length),0)
    assert.deepEqual(await same(g => [g.resPool.get('catnip').value,g.bld.get('field').val]),[1,1])
    // A passive threshold crossing does not redraw the filter, but an attempted
    // purchase on the already-rendered, now-disabled row must rebuild it.
    const repaint = async () => {
      await web.evaluate(()=>game.render())
      await ui.locator('.kg-groups button').getByText(filter,{exact:true}).click()
      await field.waitFor()
    }
    await same(g=>{g.resPool.get('catnip').value=30;return true})
    await repaint()
    await same(g=>{g.resPool.get('catnip').value=1;g.ui.update();return true})
    await until(()=>field.getAttribute('aria-disabled').then(v=>v==='true'))
    await web.evaluate(()=>game.bldTab.children.find(b=>b.opts.building==='field').domNode.click())
    await field.dispatchEvent('click') // aria-disabled is intentional: the Web div receives this event.
    await field.waitFor({state:'detached'})
    assert.equal(await web.evaluate(()=>game.bldTab.children.filter(b=>b.opts.building==='field').length),0)
    assert.deepEqual(await same(g=>[g.resPool.get('catnip').value,g.bld.get('field').val]),[1,1])
    // Cancel and accept the blocking/Web vs async/React buy-all prompts. The
    // project must not redraw until the outcome or charge for a cancellation.
    for (const accept of [false,true]) {
      await same(g=>{g.resPool.get('catnip').value=40;g.opts.noConfirm=false;return true})
      await repaint()
      web.once('dialog',d=>accept?d.accept():d.dismiss())
      await web.evaluate(()=>game.bldTab.children.find(b=>b.opts.building==='field').domNode
        .dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true})))
      await field.click({modifiers:['Shift']})
      await ui.locator('.kg-modal .kg-standard').nth(accept?1:0).click()
      await ui.locator('.kg-modal').waitFor({state:'detached'})
      const [stocks,fields] = await same(g=>[g.resPool.get('catnip').value,g.bld.get('field').val])
      assert.ok(accept ? fields>1 && stocks<40 : fields===1 && stocks===40)
      assert.equal(await field.count(),await web.evaluate(()=>game.bldTab.children.filter(b=>b.opts.building==='field').length))
    }
    console.log('Web and React agree: Enter, Space, pointer and affordable lists on buy/failed attempt/cancel/bulk buy; no leftover tooltip on a removed row.')
  })
  await pair(advancedSave(), async ({web,ui,same,both,tab}) => {
    await both(g => {g.isPaused=true;g.village.clearJobs(true);g.village.sim.kittens=[];g.village.leader=null;return true})
    await tab('Village')
    assert.deepEqual(await web.locator('.censusFilters select').evaluateAll(xs=>xs.map(x=>x.disabled)),[true,true,true])
    assert.deepEqual(await ui.locator('.kg-census select').evaluateAll(xs=>xs.map(x=>x.disabled)),[true,true,true])
    await same(g => {g.village.sim.addKitten();g.villageTab.requestCensusRefresh();g.ui.update();return g.village.sim.kittens.length})
    await ui.locator('.kg-kitten').waitFor()
    assert.equal(await web.locator('.census-block').count(),1)
    assert.equal(await ui.locator('.kg-census select:disabled').count(),0)
    await ui.locator('[data-filter=job]').selectOption('farmer')
    await ui.locator('.kg-kitten').waitFor({state:'detached'})
    assert.equal(await ui.locator('.kg-census select:disabled').count(),0,'empty filter result is not zero population')
    for (const [key,target] of [['Shift+KeyB','Bonfire'],['Digit1','Bonfire'],['ArrowRight','Science'],['Control+Digit1','Bonfire'],['Alt+ArrowRight','Science']]) {
      await tab('Village')
      await web.locator('.censusFilters select').nth(1).press(key)
      await ui.locator('[data-filter=job]').press(key)
      await ui.locator('[data-tab='+target+'][aria-pressed=true]').waitFor()
      assert.equal(await web.evaluate(()=>game.ui.activeTabId),target)
    }
    console.log('Web and React agree: zero census, first arrival, empty filter and in-game dropdown shortcuts.')
  })
  await pair(advancedSave(),async ({web,ui,both,same,tab,commands}) => {
    await both(g=>{
      g.isPaused=true;g.ironWill=true;g.challenges.getChallenge('blackSky').active=true
      g.opts.showNonApplicableButtons=true
      for (const race of ['griffins','sharks']) Object.assign(g.diplomacy.get(race),{unlocked:true,collapsed:false})
      return true
    })
    await tab('Trade')
    for (const [race,res,ratio] of [['griffins','iron',20],['sharks','science',50]]) {
      const id='tradeBtn:'+race+'/'+ratio
      for (const afford of [false,true]) {
        const visibleGold=await same((g,race,res,afford)=>{
          g.resPool.get(res).value=0;g.resPool.get(res).unlocked=false
          const r=g.diplomacy.get(race),[input]=r.buys
          g.resPool.get('gold').value=afford ? g.diplomacy.getGoldCost() : 0
          g.resPool.get('manpower').value=afford ? g.diplomacy.getManpowerCost() : 0
          g.resPool.get(input.name).value=2*Math.max(1,input.val*g.diplomacy.getTradeVolume())
          g.ui.update()
          return g.getDisplayValueExt(g.resPool.get('gold').value)
        },race,res,afford)
        // The Web labels both an unavailable quote and a rounded-down
        // caravan "x0". Wait for a changed stock cell, not only the label.
        await ui.waitForFunction(value=>document.querySelector('[data-resource=gold] td:nth-child(2)')?.innerText===value,visibleGold)
        const n=commands.filter(c=>c.op==='act' && c.id===id).length
        const [label,title]=await web.evaluate(([race,ratio])=>{
          const button=game.diplomacyTab.racePanels.find(p=>p.race.name===race).tradeBtn
          const link=button[ratio===20?'tradeFifthHref':'tradeHalfHref'].link
          return [link.textContent,link.title]
        },[race,ratio])
        const current=ui.locator('[data-link="'+id+'"]').filter({hasText:label})
        await current.waitFor()
        await until(()=>current.getAttribute('title').then(tip=>tip===title))
        await web.evaluate(([race,ratio])=>{
          const button=game.diplomacyTab.racePanels.find(p=>p.race.name===race).tradeBtn
          button[ratio===20?'tradeFifthHref':'tradeHalfHref'].link.click()
        },[race,ratio])
        await current.click()
        await until(()=>commands.filter(c=>c.op==='act' && c.id===id).length>n)
        assert.equal(commands.findLast(c=>c.op==='act' && c.id===id).quantity,afford ? 0 : null)
        const [unlocked,gold,expectedGold] = await same((g,res,afford)=>[
          g.resPool.get(res).unlocked,g.resPool.get('gold').value,afford ? g.diplomacy.getGoldCost() : 0
        ],res,afford)
        assert.equal(unlocked,afford);assert.equal(gold,expectedGold)
      }
    }
    console.log('Web and React agree: 0%-rounded 20/50% trade links unlock iron/science in Black Sky + Iron Will; unaffordable does not.')
  })
  await pair(advancedSave(),async ({g,web,ui,both,same,tab,commands})=>{
    await tab('Trade')
    await web.evaluate(()=>{game.diplomacyTab.racePanels.find(p=>p.race.name==='zebras').toggle.dataset.testToggle='zebras'})
    const collapse = ui.locator('[data-section=zebras] .kg-heading')
    const before = await both(g=>[!!g.diplomacy.get('zebras').collapsed,g.stats.getStat('totalClicks').val])
    await web.locator('[data-test-toggle=zebras]').press('Enter');await collapse.press('Enter')
    await until(()=>!!g.diplomacy.get('zebras').collapsed!==before[1][0])
    const after = await both(g=>[!!g.diplomacy.get('zebras').collapsed,g.stats.getStat('totalClicks').val])
    assert.deepEqual(after,before.map(([collapsed,clicks])=>[!collapsed,clicks]))
    await tab('Village')
    // Row glyphs in the original are click-only spans. The plugin's explicit
    // buttons also work by keyboard, but run exactly the original action.
    const leader = await same(g=>g.village.leader?.name ?? null)
    await web.evaluate(()=>{const el=game.villageTab.censusPanel.census.records[1].leaderHref
      el.dataset.testLeader='true';el.tabIndex=-1;el.focus()})
    await web.keyboard.press('Enter')
    assert.equal(await web.evaluate(()=>game.village.leader?.name ?? null),leader)
    const clicksBefore = await both(g=>g.stats.getStat('totalClicks').val)
    await web.locator('[data-test-leader]').click()
    await ui.locator('.kg-kitten').nth(1).locator('[data-control$="/leader"]').press('Enter')
    await until(()=>g.village.leader?.name !== leader)
    const appointed = await same(g=>[g.village.leader.name,g.village.leader.surname,g.village.leader.rank,g.village.leader.trait.name])
    assert.notEqual(appointed[0],leader)
    const clicksAfter = await both(g=>g.stats.getStat('totalClicks').val)
    assert.deepEqual(clicksAfter,clicksBefore.map(n=>n+1))
    await tab('Bonfire')
    const on=await same(g=>g.bld.get('mine').on)
    const mine=ui.locator('[data-link="buildings:mine/off"]')
    await web.evaluate(()=>{game.bldTab.children.find(b=>b.opts.building==='mine').remove.off1.link.dataset.testMine='off'})
    const webMine=web.locator('[data-test-mine=off]')
    for (const link of [webMine,mine]) await link.hover()
    const mineMenus = [webMine.locator('xpath=preceding-sibling::div'),mine.locator('xpath=following-sibling::div')]
    for (const menu of mineMenus) await menu.waitFor()
    for (const link of [webMine,mine]) await link.click()
    await until(()=>g.bld.get('mine').on===on-1)
    await web.mouse.move(5,5);await ui.mouse.move(5,5)
    for (const menu of mineMenus) await menu.waitFor({state:'hidden'})
    for (const key of ['Space','Enter']) {
      await webMine.press(key);await mine.press(key)
      assert.equal(await same(g=>g.bld.get('mine').on),on-1-Number(key==='Enter'))
    }
    for (const key of ['Space','Enter']) {
      await web.locator('#pauseBtn').press(key);await ui.locator('.kg-log-links small button').first().press(key)
      assert.equal(await same(g=>g.isPaused),key==='Enter')
    }
    // Queue-add genuinely is a native button, unlike the remove anchor.
    await same(g=>{g.time.queue.queueItems=[];return true})
    await web.locator('#queueLink').click();await ui.locator('.kg-log nav button').nth(1).click()
    await web.locator('.queue-container button').first().press('Space')
    await ui.locator('.kg-enqueue button').press('Space')
    await until(()=>g.time.queue.queueLength()===1)
    assert.equal(await same(g=>g.time.queue.queueLength()),1)
    for (const key of ['Space','Enter']) {
      await web.getByText('[-]',{exact:true}).first().press(key)
      await ui.locator('[data-change=remove]').first().press(key)
      assert.equal(await same(g=>g.time.queue.queueLength()),key==='Space'?1:0)
    }
    // A modified Enter isn't a Web keypress on Chromium; it must not turn
    // into a batch purchase. Sharp guard for the old keydown implementation.
    for (const key of ['Enter','Control+Enter','Alt+Enter','Meta+Enter','Shift+Enter','Control+Shift+Enter','Alt+Shift+Enter','NumpadEnter']) {
      await same(g=>{Object.assign(g.bld.get('field'),{val:7,on:7,unlocked:true})
        g.resPool.get('catnip').value=120;g.opts.noConfirm=true;g.ui.update();return true})
      await web.evaluate(()=>{game.bldTab.children.find(b=>b.opts.building==='field').domNode.dataset.testField='true'})
      const before=commands.filter(c=>c.op==='act' && c.id==='buildings:field').length
      await web.locator('[data-test-field]').press(key)
      await ui.locator('[data-action="buildings:field"]').press(key)
      if (['Enter','Shift+Enter','NumpadEnter'].includes(key)) await until(()=>commands.filter(c=>c.op==='act' && c.id==='buildings:field').length>before)
      const [fields] = await same(g=>[g.bld.get('field').val,g.resPool.get('catnip').value])
      if (key==='Shift+Enter') assert.ok(fields>8) // Late-game price discounts differ from a new game.
      else assert.equal(fields,['Enter','NumpadEnter'].includes(key)?8:7)
    }
    console.log('Web and React agree: mine/pause/queue link Space, native queue-add Space, pointer and modified Enter matrix.')
  })
  for (const [key,sort] of [['Shift+KeyV',false],['Digit2',true],['Shift+Digit2',true]]) {
    await pair(advancedSave(), async ({g,web,ui,same,tab,commands}) => {
      if (key === 'Shift+Digit2') {
        await web.locator('body').press('Shift+ArrowRight')
        await ui.locator('[data-tab=Bonfire]').press('Shift+ArrowRight')
        await ui.locator('[data-tab=Village][aria-pressed=true]').waitFor()
        assert.equal(await web.evaluate(()=>game.ui.activeTabId),'Village')
      } else await tab('Village')
      await web.evaluate(() => game.villageTab.censusPanel.census.records[1].leaderHref.click())
      await ui.locator('.kg-kitten').nth(1).locator('[data-control$="/leader"]').click()
      await until(() => g.village.leader?.name === 'Oscar')
      await web.evaluate(() => game.villageTab.censusPanel.census.promoteLeaderHref.click())
      await ui.locator('[data-control$="/promoteLeader"]').click()
      await until(() => g.village.leader.rank === 16)
      assert.equal(await same(g => g.village.sim.kittens.at(-1).name),'Micha')
      const before = commands.filter(c => c.op==='view').length
      await web.keyboard.press(key)
      await ui.locator('[data-tab=Village]').press(key)
      if (sort) await until(() => commands.filter(c => c.op==='view').length===before+1)
      const outcome = await same(g => {
        const lead=g.village.leader,last=g.village.sim.kittens.at(-1)
        g.village.clearJobs(true);g.village.updateResourceProduction()
        Object.assign(g.bld.get('field'),{on:0,val:0});g.calculateAllEffects();g.updateResources()
        g.resPool.get('catnip').value=0;g.village.deathTimeout=0;g.tick()
        return [last.name,last.surname,!g.village.sim.kittens.includes(last),g.village.leader===lead]
      })
      assert.deepEqual(outcome,sort ? ['Oscar','Tails',true,false] : ['Micha','Fur',true,true])
      assert.equal(commands.filter(c => c.op==='view').length,before+Number(sort))
      console.log('Web and React agree: '+key+' and famine, lost '+outcome.slice(0,2).join(' ')+'.')
    })
  }
  assert.deepEqual(errors,[])
} finally { await browser.close() }
