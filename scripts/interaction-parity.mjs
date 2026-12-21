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
  createRoot(document.querySelector('main')).render(React.createElement(GamePanel,{request:window.bridge}));
`,resolveDir:process.cwd()},loader:{'.css':'text'},write:false,bundle:true,platform:'browser',define:{'process.env.NODE_ENV':'"production"'}})).outputFiles[0].text
const browser = await launchBrowser()
const errors = []
const tick = ms => new Promise(resolve => setTimeout(resolve,ms))
async function until(test) {
  for (let i=0; i<120; i++) { if (await test()) return; await tick(25) }
  assert.fail('Timed out waiting for the panel/engine to settle')
}
const plain = value => JSON.parse(JSON.stringify(value))

async function pair(save, test) {
  const s = new Session(source, save && {save})
  const referenceErrors = [], referenceStacks = []
  const web = await reference(browser,save || s.record().save,referenceErrors)
  web.on('pageerror',e=>referenceStacks.push(e.stack))
  const ui = await browser.newPage({locale:'zh-CN',viewport:{width:1360,height:760},serviceWorkers:'block'})
  const frames = createUpdates(s), commands = []
  try {
    const ticks = await freezeGame(web)
    for (let i=0; i<ticks; i++) s.tick()
    ui.setDefaultTimeout(4000)
    ui.on('pageerror',e => errors.push(e.message))
    await ui.exposeFunction('bridge',command => { commands.push(command); return frames.request(command) })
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
    await test({s,g:s.runtime.g,web,ui,both,same,tab,commands})
    // r3's Space tooltip hotkey forgets an event inside UIUtils.attachTooltip
    // (also when Space bubbles from a side link). Don't copy the Web UI typo
    // into the plugin, but don't suppress errors from any other location.
    assert.equal(referenceErrors.length,referenceStacks.length)
    for (const stack of referenceStacks) assert.match(stack,/reading 'stopPropagation'.*\n\s+at showTooltip \(https:\/\/offline\.invalid\/web\/core\.js[^\n]*\n[^\n]*core\.js[^\n]*:2851:/)
  } finally { await ui.context().close(); await web.context().close(); s.runtime.dispose() }
}

try {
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
    await field.waitFor()
    await web.evaluate(() => game.bldTab.children.find(b => b.opts.building==='field').domNode.click())
    await field.click()
    await field.waitFor({state:'detached'})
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
    console.log('Web and React agree: Enter, Space, pointer and affordable lists on buy/failed attempt/cancel/bulk buy.')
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
        await same((g,race,res,afford)=>{
          g.resPool.get(res).value=0;g.resPool.get(res).unlocked=false
          const r=g.diplomacy.get(race),[input]=r.buys
          g.resPool.get('gold').value=afford ? g.diplomacy.getGoldCost() : 0
          g.resPool.get('manpower').value=afford ? g.diplomacy.getManpowerCost() : 0
          g.resPool.get(input.name).value=2*Math.max(1,input.val*g.diplomacy.getTradeVolume())
          g.ui.update()
          return g.diplomacy.getMaxTradeAmt(r) ?? null
        },race,res,afford)
        const n=commands.filter(c=>c.op==='act' && c.id===id).length
        await web.evaluate(([race,ratio])=>{
          const button=game.diplomacyTab.racePanels.find(p=>p.race.name===race).tradeBtn
          button[ratio===20?'tradeFifthHref':'tradeHalfHref'].link.click()
        },[race,ratio])
        await ui.locator('[data-link="'+id+'"]').click()
        await until(()=>commands.filter(c=>c.op==='act' && c.id===id).length>n)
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
    // Row glyphs in the original are click-only spans; unlike the separate
    // government/unassign anchors, Enter must not silently appoint a leader.
    const leader = await same(g=>g.village.leader?.name ?? null)
    await web.evaluate(()=>{const el=game.villageTab.censusPanel.census.records[1].leaderHref
      el.tabIndex=-1;el.focus()})
    await web.keyboard.press('Enter')
    await ui.locator('.kg-kitten').nth(1).locator('[data-control$="/leader"]').press('Enter')
    assert.equal(await same(g=>g.village.leader?.name ?? null),leader)
    await tab('Bonfire')
    const on=await same(g=>g.bld.get('mine').on)
    const mine=ui.locator('[data-link="buildings:mine/off"]')
    await web.evaluate(()=>{game.bldTab.children.find(b=>b.opts.building==='mine').remove.off1.link.dataset.testMine='off'})
    for (const key of ['Space','Enter']) {
      await web.locator('[data-test-mine=off]').press(key);await mine.press(key)
      assert.equal(await same(g=>g.bld.get('mine').on),on-Number(key==='Enter'))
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
