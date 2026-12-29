// Visual/layout test: compare plugin presentation, states and interactions
// against the original UI using copies of one local save. All output is ignored.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { advancedSave, source } from '../tests/source.mjs'
import { Session } from '../engine/session.js'
import { createUpdates } from '../host/updates.js'
import { reference, freezeGame, visualRecord } from '../tests/reference.mjs'
import { launchBrowser } from './platform.mjs'
import { preview } from './dev.mjs'

assert.ok(source, 'Place the full pinned Web checkout in kittens/')
const version = JSON.parse(readFileSync('package.json','utf8')).version.replaceAll('.','')
const output = join('.local','verified-'+version)
for (const side of ['web','react']) mkdirSync(join(output,side),{recursive:true})
const desktop = { width:1360, height:760 }
const compact = { width:902, height:532 }
const errors = []
const browser = await launchBrowser()
const normalize = s => s.replace(/\s/g,'')
async function checkBonfire(web, ui, late) {
  const original = await web.evaluate(() => game.bldTab.children.map(b => {
    const node = b.domNode
    const {x,y,width,height} = node.getBoundingClientRect()
    return { label:node.querySelector('.btnTitle').textContent, disabled:node.classList.contains('disabled'),
      limited:node.classList.contains('limited'), box:[x,y,width,height] }
  }))
  const rendered = await ui.locator('.kg-action').evaluateAll(nodes => nodes.map(node => {
    const {x,y,width,height} = node.getBoundingClientRect()
    return { label:node.querySelector('.kg-buy').textContent, disabled:node.classList.contains('kg-disabled'),
      limited:node.classList.contains('kg-limited'), box:[x,y,width,height] }
  }))
  assert.equal(rendered.length,original.length)
  let difference = 0
  let worst = null
  for (const [i, expected] of original.entries()) {
    const actual = rendered[i]
    assert.equal(normalize(actual.label),normalize(expected.label))
    assert.equal(actual.disabled,expected.disabled,actual.label)
    assert.equal(actual.limited,expected.limited,actual.label)
    if (expected.box[1] < desktop.height) {
      const delta = Math.max(...expected.box.map((v,j) => Math.abs(v-actual.box[j])))
      if (delta > difference) { difference = delta; worst = { label:actual.label, expected:expected.box, actual:actual.box } }
    }
  }
  // Measure the visible controls, not antialiased glyphs, at standard width.
  // Linux font fallbacks shrink the line box a little on every row, so allow
  // for that cumulative drift while width, labels and states remain exact.
  assert.ok(difference <= 20, 'Visible button position/size differs by '+difference+'px '+JSON.stringify(worst))
  console.log(rendered.length+' Bonfire labels and states · maximum visible box difference '+difference+'px')
  const resource = async (side,selector) => side.locator(selector).first().evaluate(n => {
    const cells = Array.from(n.children)
    return { label:cells[0].textContent, color:getComputedStyle(cells[1]).color,
      opacity:getComputedStyle(cells[1]).opacity, weather:cells[4].textContent, rate:cells[3].textContent }
  })
  for (const id of late ? ['catnip','titanium','antimatter'] : ['catnip']) {
    assert.deepEqual(await resource(ui,'[data-resource='+id+']'),await resource(web,'.resource_'+id),id)
  }
}

async function compare(late) {
  const dir = mkdtempSync(join(tmpdir(),'kg-ui-'))
  const record = visualRecord(late)
  writeFileSync(join(dir,'current.json'),JSON.stringify(record))
  const host = await preview({dir, source: source.root})
  const web = await reference(browser,record.save,errors)
  const ui = await browser.newPage({ locale:'zh-CN', viewport:desktop })
  ui.setDefaultTimeout(5000)
  ui.on('pageerror',e => errors.push(e.message))
  await ui.route('**/*',r => r.request().url().startsWith(host.origin+'/') ? r.continue() : r.abort())
  await ui.addInitScript(() => localStorage.setItem('dsh-kittens-game.hostTheme', JSON.stringify(false)))
  const find = selector => ui.locator(selector)
  const both = fn => Promise.all([web,ui].map(fn))
  const photo = async (name,move=true) => {
    await both(async p => {
      if (move) await p.mouse.move(1,1)
      await p.waitForTimeout(100)
      await p.screenshot({path:join(output,p===web?'web':'react',name+'.png')})
    })
  }
  const tab = async (key, expected) => {
    // Chromium maps a physical Numpad1 to End with NumLock off. Send
    // the numeric form explicitly, including the legacy code the Web UI reads.
    if (key === 'Numpad1') await both(p => p.evaluate(() => document.body.dispatchEvent(
      new KeyboardEvent('keyup',{key:'1',code:'Numpad1',keyCode:97,bubbles:true}))))
    else await both(p => p.keyboard.press(key))
    await find('[data-tab="'+expected+'"][aria-pressed=true]').waitFor()
    assert.equal(await web.evaluate(() => game.ui.activeTabId),expected,key)
    await web.evaluate(() => {
      for(const n of document.querySelectorAll('#midColumn,.tabInner')) n.scrollTop=0
      window.scrollTo(0,0)
    })
  }
  try {
    await web.setViewportSize(desktop)
    const start = await freezeGame(web)
    await ui.goto(host.origin)
    await find('[data-action="buildings:field"]').waitFor()
    // A single tick can change energy production and several storage limits.
    // Never compare two independent runs by sleeping for the same duration.
    for (let i=0; i<80; i++) {
      if ((await host.agent.inspect('Bonfire')).tick >= start) break
      await ui.waitForTimeout(40)
    }
    await find('.kg-log-links small button').first().click()
    await find('.kg-log-links small button').first().filter({hasNotText:'暂停'}).waitFor()
    const paused = await host.agent.inspect('Bonfire')
    assert.ok(paused.paused && paused.tick >= start)
    const tick = await web.evaluate(target => {
      for (let i=game.ticks; i<target; i++) game.tick()
      game.ui.render()
      game.ui.update()
      return game.ticks
    },paused.tick)
    assert.equal(tick,paused.tick)
    await web.locator('#pauseBtn').click()
    const phase = late ? 'late' : 'early'
    await photo(phase)
    await checkBonfire(web,ui,late)
    await both(p => p.setViewportSize(compact))
    await photo(phase+'-small')
    await both(p => p.setViewportSize(desktop))
    const dateFrame = ui.waitForResponse(r => r.request().method() === 'POST' &&
      r.request().postDataJSON().payload?.view?.focus === 'calendar:date')
    await both(p => p === web ? p.locator('#calendarDiv').hover() : find('.kg-date span').last().hover())
    await dateFrame
    if (late) {
      await find('.kg-tooltip .kg-pair').first().waitFor()
      assert.equal(normalize(await find('.kg-tooltip').innerText()), normalize(await web.locator('#tooltip').innerText()))
    } else {
      // Wait for the hover reply and React paint before checking an absence.
      await ui.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      assert.equal(await find('.kg-tooltip').count(),0)
      assert.equal(await web.locator('#tooltip').isVisible(),false)
    }
    await both(p => p.mouse.move(1,1))
    if (!late) {
      await tab('Digit2','Bonfire')
      await tab('ArrowRight','Bonfire')
      await tab('Shift+KeyV','Bonfire')
      const field = find('[data-action="buildings:field"]')
      await field.focus()
      await ui.keyboard.press('Space')
      await find('.kg-tooltip .kg-pair').first().waitFor()
      assert.equal((await host.agent.inspect('Bonfire')).resources[0].value,12)
      await ui.keyboard.press('Enter')
      await field.filter({hasText:'(1)'}).waitFor()
      console.log('Initial save · same locked slots and arrow boundaries')
      return
    }
    await find('[data-link="buildings:field/sell"]').hover()
    await find('.kg-tooltip').filter({hasText:/50%/}).waitFor()
    await ui.mouse.move(1,1)
    await find('.kg-stock-tools button[aria-expanded]').first().click()
    await find('[data-resource=catnip]').waitFor({state:'detached'})
    await find('.kg-stock-tools button[aria-expanded]').first().click()
    const center = find('.kg-center')
    await center.click()
    assert.equal(await center.getAttribute('aria-pressed'),'true')
    await center.click()
    await web.locator('#options-link').click()
    await find('.kg-menu button').nth(1).click()
    await find('.kg-flags').first().waitFor()
    await ui.keyboard.press('Shift+KeyA')
    assert.equal(await find('.kg-tabs [aria-pressed=true]').getAttribute('data-tab'),'Bonfire')
    await photo('options')
    await both(p => p.keyboard.press('Escape'))
    await find('.kg-modal').waitFor({state:'hidden'})
    for (const [name,key] of Object.entries({Village:'V',Science:'S',Workshop:'W',Trade:'T',Religion:'R',Space:'P',
      Time:'I',Challenges:'C',Achievements:'M',Stats:'A',Bonfire:'B'})) {
      await tab('Shift+Key'+key,name)
      await photo(name.toLowerCase())
      if(name==='Village') {
        await web.evaluate(() => {
          const node=game.villageTab.censusPanel.panelDiv
          node.scrollIntoView({block:'start'})
          window.scrollTo(0,0)
        })
        await find('[data-section=census]').evaluate(n => n.scrollIntoView({block:'start'}))
        await photo('census')
        const list = async loc => (await loc.allTextContents()).map(normalize)
        assert.deepEqual(await list(find('.kg-kitten > div[title]')), await list(web.locator('.census-block .info')))
        assert.deepEqual(await list(find('.kg-skills > div')), await list(web.locator('.census-block .skill')))
        await find('.kg-pager button').last().click()
        await ui.waitForFunction(() => document.querySelector('.kg-pager button:first-child')?.disabled === false)
        await find('.kg-pager button').first().click()
        await ui.waitForFunction(() => document.querySelector('.kg-pager button:first-child')?.disabled === true)
      } else if(name==='Trade') {
        const buttons = find('.kg-expand button')
        await find('[data-action="embassyButton:zebras"]').hover()
        await find('.kg-tooltip').filter({hasText:'交易获得资源概率'}).waitFor()
        await buttons.last().click()
        await web.getByText('全部收起',{exact:true}).click()
        // The settings command returns asynchronously from the shared host.
        await find('.kg-terms').first().waitFor({state:'detached'})
        assert.equal(await find('.kg-terms').count(),0)
        assert.equal(await web.locator('.tradeAmount:visible').count(),0)
        await buttons.first().click()
        await web.getByText('全部展开',{exact:true}).click()
        await find('.kg-terms').first().waitFor()
        await web.locator('.tradeAmount:visible').first().waitFor()
        assert.equal(await find('.kg-terms small').count(),await web.locator('.tradeAmount:visible').count())
      } else if(name==='Achievements') {
        const desc = loc => loc.evaluateAll(ns => ns.map(n => n.title || '???'))
        assert.deepEqual(await desc(find('.kg-award')), await desc(web.locator('.achievement')))
        await find('.kg-award').first().hover()
        await web.locator('.achievement').first().hover()
        await photo('achievement-hover',false)
      } else if(name==='Stats') {
        const cells = async loc => (await loc.allTextContents()).map(normalize)
        assert.deepEqual(await cells(find('.kg-statistics td')),await cells(web.locator('.statTable td')))
      }
    }
    await tab('Digit0','Achievements')
    await tab('ArrowRight','Stats')
    await tab('ArrowRight','Stats')
    await tab('ArrowLeft','Achievements')
    await tab('Numpad1','Bonfire')
    await web.locator('#queueLink').click()
    await find('.kg-log nav button').nth(1).click()
    await find('.kg-enqueue').waitFor()
    await web.locator('.queue-container button').first().click()
    await find('.kg-enqueue button').click()
    await find('.kg-slot').first().waitFor()
    await photo('queue')
    async function queueLabels() {
      const expected = await web.evaluate(() => {
        // The Web queue repaints moves on the next UI update even when paused.
        game.ui.update()
        return game.time.queue.queueItems.map(item => item.label)
      })
      assert.deepEqual(await find('.kg-slot > span').allTextContents(),expected)
      assert.deepEqual(await web.locator('.queue-label').allTextContents(),expected)
    }
    await queueLabels()
    await web.locator('.queue-label').first().hover()
    await find('.kg-slot > span').first().hover()
    await find('.kg-tooltip .kg-pair').first().waitFor()
    await web.locator('#tooltip:visible').waitFor()
    await photo('queue-hover',false)
    await find('.kg-enqueue select').nth(1).selectOption({index:1})
    await web.locator('.queue-container select').nth(1).selectOption({index:1})
    await find('.kg-enqueue button').click()
    await web.locator('.queue-container button').first().click()
    await find('.kg-slot').nth(1).waitFor()
    await queueLabels()
    await web.getByText('[↓]',{exact:true}).click()
    await find('[data-change=down]').click()
    await find('.kg-slot > span').nth(1).filter({hasText:'猫薄荷田'}).waitFor()
    await queueLabels()
    await find('.kg-slot [data-change=drop]').first().click()
    await web.getByText('[x]',{exact:true}).first().click()
    await find('.kg-slot').nth(1).waitFor({state:'detached'})
    await queueLabels()
    await web.locator('.queue-container input').click()
    await web.evaluate(()=>game.ui.update())
    const sorting = ui.waitForResponse(r => {
      const p = r.request().method() === 'POST' && r.request().postDataJSON().payload
      return p?.op === 'queue' && p.change === 'sort'
    })
    await find('.kg-queue input').click()
    await sorting
    await web.locator('#logLink').click()
    await find('.kg-log nav button').first().click()
    await find('.kg-enqueue').waitFor({state:'detached'})
    await web.locator('#queueLink').click()
    await find('.kg-log nav button').nth(1).click()
    await find('.kg-enqueue').waitFor()
    const queueAdd = ui.waitForResponse(r => {
      const p = r.request().method() === 'POST' && r.request().postDataJSON().payload
      return p?.op === 'queue' && p.change === 'add'
    })
    await web.locator('.queue-container button').first().click()
    await find('.kg-enqueue button').click()
    await queueAdd
    await ui.waitForTimeout(200)
    await queueLabels()
    // A DOM-order check alone misses flex/float reversal. Compare by actual
    // screen coordinates, then exercise all three links on disposable saves.
    await tab('Shift+KeyI','Time')
    const uiButtons = find('[data-link^="chronoforge:0/"]')
    const webButtons = web.locator('.btn').filter({hasText:'x500'}).locator('a').filter({hasText:/^x(5|45|500)$/})
    const onScreen = loc => loc.evaluateAll(nodes => nodes.filter(n => n.getBoundingClientRect().width)
      .sort((a,b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)
      .map(n => n.textContent.trim()))
    for (const viewport of [desktop, compact]) {
      await both(p => p.setViewportSize(viewport))
      assert.deepEqual(await onScreen(webButtons), ['x5','x45','x500'])
      assert.deepEqual(await onScreen(uiButtons), await onScreen(webButtons))
    }
    for (const step of [5,45,500]) {
      const label = new RegExp('^x' + step + '$')
      const beforeWeb = await web.evaluate(() => game.calendar.year)
      const beforePlugin = (await host.agent.inspect('Time')).calendar.year
      await webButtons.filter({hasText:label}).click()
      await uiButtons.filter({hasText:label}).click()
      for (let n=0; n<40 && (await host.agent.inspect('Time')).calendar.year === beforePlugin; n++) {
        await ui.waitForTimeout(50)
      }
      assert.equal(await web.evaluate(() => game.calendar.year) - beforeWeb, step)
      assert.equal((await host.agent.inspect('Time')).calendar.year - beforePlugin, step)
    }
    console.log('Time crystal buttons · actual left-to-right ×5/×45/×500 at both widths; all three advance matching years')
    assert.equal(await find('.kg-error').count(),0)
    console.log('Late save · keyboard navigation, refund and embassy details, census identities and skills, achievement descriptions, stats cells, trade collapse and queue add/reorder/remove')
  } finally {
    await both(p => p.context().close())
    await host.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
}
async function comparePollutionAlert() {
  const dir = mkdtempSync(join(tmpdir(),'kg-pollution-ui-'))
  const seed = new Session(source,{save:advancedSave()})
  const { g } = seed.runtime
  g.workshop.get('carbonSequestration').researched = true
  Object.assign(g.bld.get('factory'),{on:1200,val:1200,isAutomationEnabled:false})
  g.bld.cathPollution = 5350000
  g.bld.calculatePollutionEffects()
  g.calculateAllEffects()
  const record = seed.record()
  seed.runtime.dispose()
  writeFileSync(join(dir,'current.json'),JSON.stringify(record))
  const host = await preview({dir, source: source.root})
  const [web,ui] = await Promise.all([reference(browser,record.save,errors),
    browser.newPage({locale:'zh-CN',viewport:{width:960,height:608}})])
  ui.setDefaultTimeout(8000)
  ui.on('pageerror',e => errors.push(e.message))
  try {
    await web.setViewportSize({width:960,height:608})
    await ui.route('**/*',r => r.request().url().startsWith(host.origin+'/') ? r.continue() : r.abort())
    await ui.goto(host.origin)
    const points = [web.locator('.pollutionIcon'),ui.locator('[data-pollution]')]
    await Promise.all(points.map(p => p.waitFor()))
    await web.evaluate(() => { game.ui.activeTabId = 'Bonfire'; game.ui.render() })
    const webSwitch = () => web.evaluate(() =>
      game.bldTab.children.find(b => b.model?.metadata?.name === 'factory').toggleAutomation.link.click())
    const uiSwitch = ui.locator('[data-link^="buildings:factory/toggleAutomationLink"]')
    const warnings = [web.locator('.pollutionIcon.warning'),ui.locator('[data-pollution][data-alert=danger]')]
    assert.deepEqual(await Promise.all(warnings.map(p => p.count())),[0,0],'opening an existing save does not create a new warning')
    for (let i=0; i<2; i++) {
      await Promise.all([webSwitch(),uiSwitch.click()])
      await Promise.all(warnings.map(w => w.waitFor()))
      await Promise.all(points.map(p => p.hover()))
      await Promise.all(warnings.map(w => w.waitFor({state:'detached'})))
      await ui.locator('.kg-tooltip').filter({hasText:'CO₂:'}).waitFor()
      assert.equal(normalize((await ui.locator('.kg-tooltip').innerText()).split('CO₂:')[0]),
        normalize((await web.locator('#tooltip').innerText()).split('CO₂:')[0]))
      await Promise.all([web,ui].map(p => p.mouse.move(1,1)))
      const ppm = await points[1].innerText()
      await ui.waitForFunction(old => document.querySelector('[data-pollution]')?.innerText !== old,ppm)
      assert.deepEqual(await Promise.all(warnings.map(p => p.count())),[0,0],'a ppm-only change stays read')
    }
    console.log('Pollution · new warning, hover clears, stable wording stays read, changed warning re-arms in both browsers')
  } finally {
    await Promise.all([web,ui].map(p => p.context().close()))
    await host.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
}

function stageLog(game) {
  game.clearLog()
  game.science.get('calendar').researched = true
  for (let i=0; i<38; i++) {
    game.calendar.year = 6347 + Math.floor(i/12)
    game.msg(i === 37 ? '这是一则跨行的测试日志。要验证换行、项目符号和尾部渐隐。' : '公开测试日志 '+(i+1),
      [null,'notice','important','alert','urgent'][i%5],
      ['trade','hunt','craft','meteor','festival','undo'][i%6],i%6 === 5)
  }
}

async function compareFixture(stage, check) {
  const record = visualRecord(true)
  const dir = mkdtempSync(join(tmpdir(),'kg-fixture-ui-'))
  const testSession = new Session(source,record)
  stage(testSession.runtime.g, testSession.runtime.ctx.com)
  const frames = createUpdates(testSession)
  const host = await preview({dir, source: source.root})
  const web = await reference(browser,record.save,errors)
  const ui = await browser.newPage({locale:'zh-CN',viewport:compact})
  ui.setDefaultTimeout(8000)
  ui.on('pageerror',e => errors.push(e.message))
  try {
    await freezeGame(web)
    await web.setViewportSize(desktop)
    await web.evaluate(`(${stage})(game,com)`)
    await ui.addInitScript(() => localStorage.setItem('dsh-kittens-game.hostTheme',JSON.stringify(false)))
    // Use the real engine and cursor protocol with deterministic synthetic events.
    // No debug injection API is added to the production Worker.
    await ui.route('**/*',r => {
      const request = r.request()
      if (!request.url().startsWith(host.origin+'/')) return r.abort()
      if (request.method() !== 'POST') return r.continue()
      const { payload } = request.postDataJSON()
      if (payload.op === 'stylesheet') return r.continue()
      return r.fulfill({json:{result:{ok:true,value:frames.request(payload)}}})
    })
    await ui.goto(host.origin)
    await check(web,ui,testSession,frames)
  } finally {
    testSession.runtime.dispose()
    await Promise.all([web,ui].map(p => p.context().close()))
    await host.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
}

function stagePins(game, com) {
  for (const race of game.diplomacy.races) Object.assign(race,{unlocked:true,pinned:true,embassyLevel:1})
  for (const title of ['矿工','工匠']) {
    const loadout = new com.nuclearunicorn.game.village.Loadout(game)
    Object.assign(loadout,{title,pinned:true,lastSelected:title === '矿工'})
    game.village.loadoutController.loadouts.push(loadout)
  }
  game.render()
}

async function compareSideControls(web,ui,session) {
  const g = session.runtime.g
  const clicks = () => g.stats.getStat('totalClicks').val
  const initial = clicks()
  const webInitial = await web.evaluate(() => game.stats.getStat('totalClicks').val)
  const mine = key => ui.locator('[data-link="buildings:mine/'+key+'"]')
  await mine('off').click()
  await mine('on').click()
  await ui.locator('[data-link="buildings:mine/on"]:disabled').waitFor()
  web.once('dialog', d => d.dismiss())
  const expected = await web.evaluate(() => {
    const mine = game.bldTab.children.find(b => b.model?.metadata?.name === 'mine')
    mine.remove.off1.link.click()
    mine.add.add1.link.click()
    mine.sellHref.link.dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}))
    return [game.bld.get('mine').on,game.stats.getStat('totalClicks').val]
  })
  await mine('sell').click({modifiers:['Shift']})
  const dialog = ui.getByRole('dialog',{name:'全部出售'})
  await dialog.waitFor()
  await ui.screenshot({path:join(output,'react','sell-confirm.png')})
  await dialog.getByRole('button',{name:'取消'}).click()
  await dialog.waitFor({state:'detached'})
  assert.deepEqual([g.bld.get('mine').on,clicks()-initial],[expected[0],expected[1]-webInitial])
  assert.equal(clicks(),initial)
  const gathered = ui.waitForResponse(r => r.request().method() === 'POST' &&
    r.request().postDataJSON().payload.id === 'gather')
  await ui.locator('[data-action=gather]').click()
  await gathered
  assert.equal(clicks(),initial+1)

  const tab = async id => {
    await web.evaluate(id => { game.ui.activeTabId=id; game.ui.render(); game.ui.update() },id)
    await ui.locator('[data-tab="'+id+'"]').click()
    await ui.locator('[data-tab="'+id+'"][aria-pressed=true]').waitFor()
  }
  const plusMinus = loc => loc.evaluateAll(nodes => nodes.filter(n => /^[+−-]$/.test(n.textContent.trim()))
    .sort((a,b) => a.getBoundingClientRect().x-b.getBoundingClientRect().x)
    .map(n => [n.textContent.trim().replace('−','-'),getComputedStyle(n).color]))
  for (const [page,id] of [['Bonfire','buildings:brewery'], ['Religion','transcendenceUpgrades:holyGenocide'],
    ['Time','chronoforge:temporalPress']]) {
    await tab(page)
    const title = await ui.locator('[data-action="'+id+'"]').textContent()
    const native = await plusMinus(web.locator('.btn:visible').filter({hasText:title}).locator('a:visible'))
    assert.equal(native.length,2,title)
    assert.deepEqual(await plusMinus(ui.locator('[data-link^="'+id+'/"]:visible:disabled')),native,title)
  }
  await tab('Village')
  const trades = ui.locator('[data-pin^="pinned:"]:not([data-pin^="pinned:loadout:"])')
  const webTrades = web.locator('.pin-link:has(.trade-icons)')
  await webTrades.nth(7).waitFor()
  const mapping = await webTrades.evaluateAll(nodes => nodes.map(n => [n.textContent,
    [...n.querySelectorAll('.res-icon')].map(i => i.style.maskImage.match(/(\w+)\.svg/)[1])]))
  assert.equal(mapping.length,8)
  assert.deepEqual(await trades.evaluateAll(nodes => nodes.map(n => [n.textContent,
    [...n.querySelectorAll('svg')].filter(i => i.getBoundingClientRect().width).map(i => i.dataset.icon)])),mapping)
  const selected = ui.locator('.kg-loadouts .kg-buy[aria-pressed=true]')
  const selectedWeb = web.locator('.loadout .btnTitle').filter({hasText:/^> .* <$/})
  assert.equal(await selected.textContent(),await selectedWeb.textContent())
  const pin = ui.locator('[data-pin^="pinned:loadout:"]').last()
  const nativePin = web.locator('.pin-link a').filter({hasText:'工匠'})
  assert.equal(await pin.textContent(),await nativePin.textContent())
  await nativePin.click()
  await pin.click()
  await selected.filter({hasText:'工匠'}).waitFor()
  assert.equal(await selected.textContent(),await selectedWeb.textContent())
  assert.equal(await pin.getAttribute('aria-pressed'),'true')
  await ui.locator('.kg-pin').first().evaluate(n => n.scrollIntoView({block:'start'}))
  await ui.locator('.kg-loadouts').evaluate(n => n.scrollIntoView({block:'start'}))
  await ui.mouse.move(1,1)
  await ui.screenshot({path:join(output,'react','pins-small.png')})
  console.log('Side controls · click statistics, sell prompt, three empty buildings, eight trade pins and loadout selection')
}

async function compareLogHistory(web,ui,testSession,frames) {
  const feed = ui.locator('.kg-entries')
  const rows = feed.locator('.kg-log-row')
  await rows.first().waitFor()
  await ui.mouse.move(1,1)
  const ww = await web.locator('#gameLog > .msg').evaluateAll(nodes => nodes.map(n => {
    const st = getComputedStyle(n)
    const stamp = n.classList.contains('type_date')
    return [n.textContent,stamp,!stamp && !n.classList.contains('noBullet'),st.color,+st.opacity]
  }))
  const uu = await rows.evaluateAll(nodes => nodes.map(n => {
    const st = getComputedStyle(n)
    const stamp = n.classList.contains('kg-stamp')
    return [n.textContent,stamp,n.dataset.bullet === 'true',st.color,+st.opacity]
  }))
  assert.equal(ww.length,40)
  assert.equal(uu.length,40,'date headers count toward the visible history limit')
  assert.deepEqual(uu,ww)
  assert.equal(uu[24][4],1)
  assert.equal(uu[25][4],.9375)
  assert.equal(uu[39][4],.0625)
  const bullet = feed.locator('.kg-msg[data-bullet=true]').first()
  assert.notEqual(await bullet.evaluate(n => getComputedStyle(n,'::before').content),'none')
  assert.equal(await feed.locator('.kg-msg[data-bullet=false]').first().evaluate(n => getComputedStyle(n,'::before').content),'none')
  const firstStamp = await rows.first().boundingBox()
  const secondStamp = await feed.locator('.kg-stamp').nth(1).boundingBox()
  assert.ok(secondStamp.y > firstStamp.y)
  assert.equal(await feed.locator('.kg-stamp').nth(1).evaluate(n => getComputedStyle(n).marginBlockStart),'9px')

  const old = rows.nth(39)
  const dim = () => old.evaluate(n => +getComputedStyle(n).opacity)
  const verifyFit = async () => {
    const over = await ui.locator('.kg-root,.kg-board,.kg-frame,.kg-log,.kg-entries,.kg-filter-list').evaluateAll(ns =>
      ns.filter(n => n.scrollWidth > n.clientWidth+1).map(n => n.className))
    assert.deepEqual(over,[])
  }
  for (const width of [1360,960,902,680]) {
    await ui.setViewportSize({width,height:width === 1360 ? 760 : 532})
    await verifyFit()
  }
  await ui.setViewportSize(compact)
  const intro = ui.locator('.kg-intro')
  const head = await intro.boundingBox()
  await feed.evaluate(n => { n.scrollTop = n.scrollHeight })
  assert.ok(await feed.evaluate(n => n.scrollTop > 0 && n.scrollHeight > n.clientHeight))
  assert.equal((await intro.boundingBox()).y,head.y,'scrolling the log must not move its controls')
  await ui.screenshot({path:join(output,'react','log-tail-small.png')})
  await feed.hover()
  assert.equal(await dim(),1,'old entries remain readable on hover')
  await ui.mouse.move(1,1)
  assert.equal(await dim(),.0625)
  await ui.emulateMedia({contrast:'more'})
  assert.equal(await dim(),1)
  await ui.emulateMedia({contrast:'no-preference'})
  assert.equal(await dim(),.0625)
  await feed.evaluate(n => { n.scrollTop = 0 })
  await ui.screenshot({path:join(output,'react','log-small.png')})
  await web.screenshot({path:join(output,'web','log.png')})

  const filters = ui.locator('.kg-log-links > button').nth(1)
  await filters.click()
  assert.equal(await filters.getAttribute('aria-expanded'),'true')
  await web.locator('#logFiltersBlockText').click()
  const words = async (page,sel) => (await page.locator(sel).allTextContents()).map(normalize)
  assert.deepEqual(await words(ui,'.kg-filter-list label'),await words(web,'#logFilters label'))
  await verifyFit()
  await ui.screenshot({path:join(output,'react','log-filters-small.png')})
  const tag = testSession.runtime.g.console.filters.trade.title
  const trade = ui.locator('.kg-filter-list label').filter({hasText:tag}).locator('input')
  const toggleTrade = async enabled => {
    const reply = ui.waitForResponse(r => {
      if (r.request().method() !== 'POST') return false
      const {payload} = r.request().postDataJSON()
      return payload.op === 'filter' && payload.id === 'trade' && payload.enabled === enabled
    })
    // React is controlled by the asynchronous host reply.
    await trade.click()
    assert.ok((await (await reply).json()).result.ok)
    await ui.waitForFunction(([label,checked]) =>
      [...document.querySelectorAll('.kg-filter-list label')].find(n => n.textContent.trim() === label)
        ?.querySelector('input').checked === checked,[tag,enabled])
    assert.equal(testSession.runtime.g.console.filters.trade.enabled,enabled)
  }
  await toggleTrade(false)
  testSession.runtime.g.msg('Muted test event','alert','trade')
  frames.advance()
  assert.equal(testSession.runtime.g.console.messages.some(m => m.text === 'Muted test event'),false)
  await toggleTrade(true)
  testSession.runtime.g.msg('Unmuted test event','notice','trade')
  frames.advance()
  await feed.getByText('Unmuted test event').waitFor()
  await filters.click()
  assert.equal(await filters.getAttribute('aria-expanded'),'false')
  await ui.locator('.kg-filter-list').waitFor({state:'detached'})
  await ui.locator('.kg-log-links > button').first().click()
  await rows.first().waitFor({state:'detached'})
  assert.equal(testSession.runtime.g.console.messages.length,0)
  console.log('Log · original four tones, date breaks, bullets, 15 fade steps, independent scroll and working filters/clear')

  const {g} = testSession.runtime
  g.resPool.get('catnip').value=420
  g.ironWill=true
  g.calendar.observeRemainingTime=30
  testSession.availableUpdate={version:'1.6.1.13',revision:1}
  frames.advance()
  const special=ui.locator('[data-resource=catnip] [data-special=blaze]')
  await special.waitFor()
  assert.notEqual(await special.evaluate(el=>getComputedStyle(el).animationName),'none')
  await ui.emulateMedia({reducedMotion:'reduce'})
  assert.equal(await special.evaluate(el=>getComputedStyle(el).animationName),'none')
  await ui.emulateMedia({reducedMotion:'no-preference'})
  await ui.locator('[data-event-alert]').waitFor()
  const observe=ui.locator('.kg-observe button[data-iron-will=true]')
  await observe.click()
  await ui.locator('[data-event-alert]').waitFor({state:'detached'})
  const update=ui.locator('.kg-update')
  await update.waitFor()
  assert.match(await update.innerText(),/1\.6\.1\.13/)
  await verifyFit()
  testSession.availableUpdate=null
  frames.advance()
  await update.waitFor({state:'detached'})
  console.log('Visual notices · special stock animation, reduced motion, Iron Will event and verified-version reminder')
}

try {
  await compare(false)
  await compare(true)
  await comparePollutionAlert()
  await compareFixture(stagePins,compareSideControls)
  await compareFixture(stageLog,compareLogHistory)
  assert.deepEqual(errors,[])
  console.log('Visual pairs · '+output+' · '+source.version.version+' · '+source.digest.slice(0,12))
} finally { await browser.close() }
