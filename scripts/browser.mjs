import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchBrowser } from './platform.mjs'
import { preview } from './dev.mjs'
import { commit, sourceDirectory } from '../host/upstream.js'
import { Session } from '../engine/session.js'
import { source, advancedSave } from '../tests/source.mjs'

assert.ok(source, 'Place the full pinned Web checkout in kittens/')
const dir = mkdtempSync(join(tmpdir(), 'dsh-kittens-game-browser-'))
const host = await preview({dir, source: source.root})
let browser
try {
  browser = await launchBrowser()
  const page = await browser.newPage({locale:'zh-CN', viewport:{width:1360,height:760}})
  const errors = []
  page.setDefaultTimeout(5000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('404')) errors.push(message.text().slice(0,260)) })
  await page.route('**/*', r => r.request().url().startsWith(host.origin + '/') ? r.continue() : r.abort())
  const find = selector => page.locator(selector)
  const click = selector => find(selector).click()
  const options = () => find('.kg-menu button').nth(1).click()
  const action = id => '[data-action="' + id + '"]'
  const keydown = (target, init) => target.evaluate((element, init) =>
    element.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true, cancelable:true, ...init})), init)
  // Chinese IMEs may expose the punctuation or report the physical key as Process.
  const imeKeys = [
    { key:'·' },
    { key:'·', code:'Backquote', keyCode:229 },
    { key:'Process', code:'Backquote', keyCode:229, isComposing:true }
  ]
  const importText = async text => {
    await find('textarea[aria-label=import]').fill(text)
    await find('.kg-modal input[type=checkbox]').check()
    await click('.kg-modal .kg-standard')
  }
  mkdirSync('.local',{recursive:true})
  const directory = sourceDirectory(dir)
  const upstream = 'https://github.com/nuclear-unicorn/kittensgame'
  await page.route('**/api/kittens/run', route => route.fulfill({json:{
    result:{ok:false, error:{code:'kittens/request', message:'从 GitHub 下载原版游戏失败',
      details:{setup:{directory,commit}}}}
  }}), {times:1})
  await page.goto(host.origin)
  await find('.kg-connect [role=alert]').waitFor()
  assert.equal(await find('.kg-directory').textContent(), directory)
  assert.equal(await page.getByRole('link',{name:'下载原版 ZIP'}).getAttribute('href'), upstream+'/archive/'+commit+'.zip')
  assert.equal(await page.getByRole('link',{name:upstream}).getAttribute('href'), upstream)
  await page.getByRole('button',{name:'重试'}).click()
  await find(action('gather')).waitFor()
  assert.equal(await find('.kg-connect, .kg-error').count(),0)
  assert.equal(await find('iframe').count(),0)
  assert.equal(await find('.kg-menu').getByRole('button',{name:/对话/}).count(),0)
  // Dispatch in one browser task so a poll cannot flush the first, UI-only
  // click between it and Save. The save handler runs before its own click
  // bubbles to the document counter, but after the first click has bubbled.
  const savedClicks = page.waitForResponse(r => r.url().endsWith('/api/kittens/run') &&
    r.request().postDataJSON()?.payload?.op === 'save')
  await page.evaluate(() => {
    document.querySelector('.kg-root').click()
    document.querySelector('.kg-menu button').click()
  })
  const saved = await savedClicks
  const clickCommand = saved.request().postDataJSON().payload
  assert.equal(clickCommand.clicks,2)
  assert.equal(clickCommand.clicksBefore,1)
  assert.equal((await saved.json()).result.ok,true)
  for (let i=0; i<14; i++) await click(action('gather'))
  await find(action('buildings:field')+'[aria-disabled=false]').waitFor()
  await find(action('buildings:field')).hover()
  await find('[role=tooltip] .kg-pair').first().waitFor()
  await find(action('buildings:field')).press('Space')
  assert.equal(await find('.kg-modal').count(),0)
  await find(action('buildings:field')).press('Enter')
  await page.mouse.move(4,100)
  await find('.kg-log-links small button').nth(1).waitFor()
  const undo = find('.kg-log-links small button').nth(1)
  assert.doesNotMatch(await undo.innerText(), /\{\d+\}/)
  await page.screenshot({path:'.local/preview.png'})
  await undo.click()
  await undo.waitFor({state:'hidden'})
  await click('.kg-log-links small button')
  await page.waitForFunction(() => !document.querySelector('.kg-log-links small')?.innerText.includes('暂停'))
  await click('.kg-log-links small button')
  await find('.kg-log nav button').nth(1).click()
  await find('.kg-queue select').first().waitFor()
  await find('.kg-log nav button').first().click()
  await find('.kg-menu button').first().click()
  await find('.kg-summary [role=status]').filter({hasText:/./}).waitFor()
  const state = await host.agent.inspect('Bonfire')
  await host.agent.propose({...state, id:'gather',reason:'test'})
  await find('.kg-proposal button').last().click()
  await find('.kg-proposal').waitFor({state:'hidden'})
  const next = await host.agent.inspect('Bonfire')
  assert.equal(next.resources[0].value, state.resources[0].value+1)
  await options()
  await find('.kg-settings select').first().waitFor()
  assert.equal(await find('.kg-settings select').first().locator('option').count(),19)
  assert.equal(await find('.kg-scheme option').count(),29)
  assert.ok(await find('.kg-scheme option:disabled').count())
  await find('.kg-settings select').nth(1).selectOption('default')
  await find('.kg-root[data-theme=default]').waitFor()
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('dsh-kittens-game.hostTheme'))),false)
  await find('.kg-modal .kg-standard').first().click()
  const start = await find('textarea[aria-label=export]').inputValue()
  assert.ok(start.length>100)
  const filenames = await find('.kg-modal a[download]').evaluateAll(links=>links.map(link=>link.download))
  assert.equal(filenames[0],'Kittens Game.txt')
  assert.match(filenames[1],/^Kittens Game - Run \d+ - .+\.txt$/)
  assert.doesNotMatch(filenames[1],/[<>:"/\\|?*]/)
  await page.waitForTimeout(500)
  const download = page.waitForEvent('download')
  await find('.kg-modal a[download]').last().click()
  const downloaded = await download
  const sample = new Session(source)
  try {
    const read = text => sample.runtime.g._parseLSSaveData(text).calendar
    const date = cal => ((cal.year * 4 + cal.season) * 100 + cal.day)
    assert.ok(date(read(readFileSync(await downloaded.path(),'utf8'))) > date(read(start)))
  } finally { sample.runtime.dispose() }
  assert.match(downloaded.suggestedFilename(),/^Kittens Game - Run \d+ - .+\.txt$/)
  await page.keyboard.press('Escape')
  await find('.kg-modal .kg-standard').nth(1).click()
  const importField = find('textarea[aria-label=import]')
  await importField.focus()
  await page.keyboard.press('Backquote')
  assert.equal(await importField.inputValue(),'`')
  for (const event of imeKeys) assert.equal(await keydown(importField,event),true)
  assert.ok(await find('.kg-modal').isVisible())
  await importText('{}')
  await find('.kg-modal [role=alert]').waitFor()
  const pinnedSave = new Session(source,{save:advancedSave()})
  try {
    pinnedSave.runtime.g.diplomacy.get('zebras').pinned=true
    await importText(pinnedSave.runtime.exportSave())
  } finally { pinnedSave.runtime.dispose() }
  await find('.kg-modal').waitFor({state:'hidden'})
  await find('.kg-tabs button').nth(10).waitFor()
  await find('.kg-root[data-theme=dark]').waitFor()
  assert.equal(await find('.kg-root').evaluate(el=>getComputedStyle(el).colorScheme),'dark')
  await options()
  await find('.kg-settings select').nth(1).selectOption('grassy')
  await find('.kg-root[data-theme=grassy]').waitFor()
  const background = () => find('.kg-root').evaluate(el=>getComputedStyle(el).backgroundImage)
  assert.notEqual(await background(),'none')
  const hideBackground = find('.kg-flags label').filter({hasText:/隐藏背景图片/}).locator('input')
  await hideBackground.click()
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.kg-root')).backgroundImage==='none')
  await hideBackground.click()
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.kg-root')).backgroundImage!=='none')
  // Exercise the host's inherited dark color scheme and check the new
  // foregrounds against its actual background using sRGB canvas values.
  await page.evaluate(()=>{
    const style=document.documentElement.style
    style.colorScheme='dark'
    style.setProperty('--dsw-alias-bg-base','#151517')
    style.setProperty('--dsw-alias-label-primary','#f9fafb')
  })
  await find('.kg-settings select').nth(1).selectOption('host')
  await find('.kg-root[data-theme=host]').waitFor()
  await page.keyboard.press('Escape')
  const contrast = await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=1
    const ctx=canvas.getContext('2d')
    const sample=color=>{
      ctx.clearRect(0,0,1,1); ctx.fillStyle=color;ctx.fillRect(0,0,1,1)
      const pixels=ctx.getImageData(0,0,1,1).data
      const [r,g,b]=[...pixels].slice(0,3).map(value=>{
        const v=value/255
        return v<=.04045?v/12.92:((v+.055)/1.055)**2.4
      })
      return .2126*r+.7152*g+.0722*b
    }
    const bg=sample(getComputedStyle(document.querySelector('.kg-root')).backgroundColor)
    return ['[data-resource=unobtainium] .kg-res-name','[data-resource=antimatter] .kg-res-name',
      '.kg-action.kg-limited .kg-buy','.kg-tabs button[aria-pressed=true]'].map(selector=>{
        const el=document.querySelector(selector)
        if (!el) return 0
        const foreground=sample(getComputedStyle(el).color)
        return (Math.max(foreground,bg)+.05)/(Math.min(foreground,bg)+.05)
      })
  })
  assert.ok(contrast.every(ratio=>ratio>=4.5),'Host dark text contrast: '+contrast.join(', '))
  await page.evaluate(()=>document.documentElement.removeAttribute('style'))
  await options()
  await find('.kg-settings select').nth(1).selectOption('default')
  await find('.kg-root[data-theme=default]').waitFor()
  await page.keyboard.press('Escape')
  const pin = find('[data-pin="pinned:zebras"]')
  await pin.waitFor()
  await click('.kg-pins-toggle')
  await pin.waitFor({state:'detached'})
  await click('.kg-pins-toggle')
  await pin.waitFor()
  for (const tool of await find('.kg-stock-tools button[aria-pressed]').all()) await tool.click()
  const fontSizes = () => find('.kg-stock table').evaluateAll(tables=>tables.map(table=>parseFloat(getComputedStyle(table).fontSize)))
  // The table inherits its containing left column's size.
  const sizes = await fontSizes()
  await find('.kg-stock .kg-font button').first().click()
  assert.ok((await fontSizes()).every((size,i)=>size>sizes[i]))
  await find('.kg-stock .kg-font button').last().click()
  assert.deepEqual(await fontSizes(),sizes)
  for (const tool of await find('.kg-stock-tools button[aria-pressed]').all()) await tool.click()
  async function selectView(tab, trigger, sort) {
    const response = page.waitForResponse(r => {
      if (r.request().method() !== 'POST') return false
      const { payload } = r.request().postDataJSON()
      return payload?.op === 'view' && payload.view.tab === tab && (!sort || payload.view.sort === sort)
    })
    await trigger()
    const reply = await response
    assert.ok((await reply.json()).result.ok)
  }
  const censusHeading = '[data-section=census] .kg-heading'
  await selectView('Village',() => click('[data-tab=Village]'))
  await selectView('Village',() => find('.kg-census [data-filter=sort]').selectOption('favorite'),'favorite')
  const viewChanges = []
  const recordView = req => {
    if (req.method() === 'POST' && req.postDataJSON()?.payload?.op === 'view') viewChanges.push(req)
  }
  page.on('request',recordView)
  await click(censusHeading)
  assert.equal(await find('.kg-census').count(),0)
  await click(censusHeading)
  await find('.kg-census').waitFor()
  await page.waitForTimeout(250)
  page.off('request',recordView)
  assert.equal(viewChanges.length,0,'collapsing a census does not leave the Village tab')
  const favoriteId = await find('.kg-kitten button[data-control$="/favorite"]').first().getAttribute('data-control')
  const favorite = find('[data-control="'+favoriteId+'"]')
  const picked = await favorite.getAttribute('aria-pressed')
  await favorite.press('Space')
  await favorite.and(find('[aria-pressed="'+(picked==='true'?'false':'true')+'"]')).waitFor()
  await favorite.press('Enter')
  await favorite.and(find('[aria-pressed="'+picked+'"]')).waitFor()
  await selectView('Bonfire',() => click('[data-tab=Bonfire]'))
  await find('[data-tab=Bonfire][aria-pressed=true]').waitFor()
  const mine = p => p.locator(action('buildings:mine'))
  const side = (p,id) => p.locator('[data-link="buildings:mine/'+id+'"]')
  const more = (p,id) => side(p,id).locator('..').locator('.kg-more-toggle')
  const mineFull = await mine(page).innerText()
  const mines = Number(mineFull.match(/\((\d+)\)/)?.[1])
  assert.ok(mines > 50)
  await side(page,'off').press('Space')
  assert.equal(await mine(page).innerText(),mineFull)
  await more(page,'off').press('Space')
  await side(page,'off25').waitFor()
  await page.keyboard.press('Escape')
  await side(page,'off25').waitFor({state:'hidden'})
  assert.equal(await more(page,'off').evaluate(el=>el===document.activeElement),true)
  await side(page,'off').press('ArrowDown')
  assert.equal(await side(page,'off25').evaluate(el=>el===document.activeElement),true)
  await page.keyboard.press('Enter')
  await mine(page).filter({hasText:(mines-25)+'/'+mines}).waitFor()
  const touch = await browser.newPage({hasTouch:true,viewport:{width:680,height:420},locale:'zh-CN'})
  touch.on('pageerror',e=>errors.push(e.message))
  await touch.route('**/*',r=>r.request().url().startsWith(host.origin+'/') ? r.continue() : r.abort())
  try {
    await touch.goto(host.origin)
    await mine(touch).filter({hasText:(mines-25)+'/'+mines}).waitFor()
    assert.equal(await touch.evaluate(()=>matchMedia('(any-hover: none)').matches),true)
    await side(touch,'off').tap()
    await mine(touch).filter({hasText:(mines-26)+'/'+mines}).waitFor()
    await side(touch,'off25').waitFor({state:'hidden'})
    await more(touch,'on').tap()
    await side(touch,'onAll').tap()
    await mine(touch).filter({hasText:mineFull}).waitFor()
    await side(touch,'onAll').waitFor({state:'hidden'})
    const touchDialog = touch.getByRole('dialog',{name:'完整说明'})
    await mine(touch).locator('..').locator('.kg-action-detail').tap()
    await touchDialog.locator('.kg-effects').waitFor()
    await touchDialog.locator('.kg-modal-heading button').tap()
    await mine(touch).filter({hasText:mineFull}).waitFor()
    await touch.locator('[data-resource=uranium] .kg-res-name button').tap()
    await touchDialog.locator('.kg-pair').first().waitFor()
    await touchDialog.locator('.kg-modal-heading button').tap()
    assert.equal(await touchDialog.count(),0)
  } finally { await touch.close() }
  await mine(page).filter({hasText:mineFull}).waitFor()
  const stock = find('[data-resource=catnip] .kg-res-name button')
  const edit = find('.kg-stock-tools button[aria-pressed]').first()
  const mac = process.platform === 'darwin'
  // macOS maps native Ctrl-click to a context menu. Exercise the platform's
  // actual gesture, then dispatch the other platform's browser click event.
  for (const native of [true, false]) {
    if (native) await stock.click({ modifiers: [mac ? 'Meta' : 'Control'] })
    else await stock.dispatchEvent('click', { ctrlKey: mac, metaKey: !mac })
    await stock.waitFor({state:'detached'})
    await edit.click()
    await stock.click()
    await find('[data-resource=catnip] input:checked').waitFor()
    await edit.click()
    await stock.waitFor()
  }
  for (let i=0; i<11; i++) {
    const tab = find('.kg-tabs button').nth(i)
    await tab.click()
    await page.waitForFunction(i => document.querySelectorAll('.kg-tabs button')[i]?.getAttribute('aria-pressed') === 'true', i)
    assert.ok(await find('.kg-frame section').count(), 'Empty tab ' + i)
    assert.equal(await find('.kg-error').count(),0)
    if (i===0 || i===1) await page.screenshot({path:i===0?'.local/late.png':'.local/village.png'})
  }
  // Model both the icon rail and a wider dock beside a 960×608 DSH conversation.
  async function checkLayout(width, height, lang = 'zh') {
    await page.setViewportSize({width,height})
    for (let i=0; i<11; i++) {
      await find('.kg-tabs button').nth(i).click()
      await page.waitForFunction(i => document.querySelectorAll('.kg-tabs button')[i]?.getAttribute('aria-pressed') === 'true', i)
      const overflow = await page.locator('.kg-root, .kg-header, .kg-board, .kg-resources, .kg-stock, .kg-frame, .kg-action, .kg-log, .kg-entries')
        .evaluateAll(nodes => nodes.filter(n => n.scrollWidth > n.clientWidth + 1)
          .map(n => [n.className,n.clientWidth,n.scrollWidth,n.textContent.slice(0,18)]))
      if (!i) {
        await page.screenshot({path:'.local/game-'+width+'-'+lang+'.png'})
        const accelerator = find(action('buildings:accelerator'))
        await accelerator.scrollIntoViewIfNeeded()
        await accelerator.hover()
        await find('.kg-tooltip .kg-pair').nth(10).waitFor()
        const tip = await find('.kg-tooltip').boundingBox()
        const target = await accelerator.boundingBox()
        assert.ok(tip.x >= 0 && tip.y >= 0 && tip.y + tip.height <= height && tip.x + tip.width <= width)
        assert.ok(tip.x + tip.width <= target.x || tip.x >= target.x + target.width)
        assert.ok(await find('.kg-tooltip').evaluate(n => n.scrollHeight <= n.clientHeight + 1))
        await page.mouse.move(1,10)
      }
      assert.deepEqual(overflow, [], 'Horizontal scroll at '+width+', tab '+i+': '+JSON.stringify(overflow.slice(0,3)))
    }
  }
  await checkLayout(902,532)
  // Reserve space for non-overlay scrollbars as on Windows.
  const gutters = await page.addStyleTag({content:'.kg-root :is(.kg-resources,.kg-frame,.kg-log) { scrollbar-gutter: stable; }'})
  await checkLayout(680,502)
  await checkLayout(960,608)
  await checkLayout(1001,608)
  await checkLayout(1201,720)
  async function switchLanguage(lang) {
    await options()
    await find('.kg-settings select').first().selectOption(lang)
    await find('.kg-settings > label').first().locator('button').click()
    await find('.kg-root[lang='+lang+']').waitFor()
    await find('.kg-modal').waitFor({state:'hidden'})
  }
  await switchLanguage('en')
  assert.equal(await find('.kg-menu').getByRole('button',{name:/Chat/}).count(),0)
  await checkLayout(680,502,'en')
  await checkLayout(902,532,'en')
  await checkLayout(1201,720,'en')
  await find('[data-tab=Bonfire]').click()
  await find('[data-tab=Bonfire][aria-pressed=true]').waitFor()
  await options()
  const right = find('.kg-modal label').filter({hasText:/tooltip.*right/i}).locator('input')
  await right.click()
  await right.and(find(':checked')).waitFor()
  await page.keyboard.press('Escape')
  const calciner = find(action('buildings:calciner'))
  const detail = page.getByRole('dialog',{name:'Full details'})
  const transactions = []
  const recordAction = req => {
    if (req.method() === 'POST' && req.postDataJSON()?.payload?.op === 'act') transactions.push(req)
  }
  page.on('request',recordAction)
  await page.setViewportSize({width:1360,height:760})
  const pause = find('.kg-log-links small button').first()
  if ((await pause.innerText()).trim() === 'pawse') await pause.click()
  await pause.filter({hasText:'unpawse'}).waitFor()
  await find('[data-resource=catnip] .kg-res-name button').focus()
  const tip = find('.kg-tooltip')
  await tip.and(find('[data-tip-for="resource:catnip"]')).waitFor()
  assert.ok((await tip.boundingBox()).x > 700,'right-column tip should start at the wide log')
  await page.setViewportSize({width:680,height:420})
  await page.waitForFunction(()=>{
    const box=document.querySelector('.kg-root')?.getBoundingClientRect()
    const tip=document.querySelector('[data-tip-for="resource:catnip"]')?.getBoundingClientRect()
    return tip && tip.left>=box.left && tip.right<=box.right
  })
  await page.setViewportSize({width:1360,height:760})
  await side(page,'off').press('ArrowDown')
  await side(page,'off25').waitFor()
  await page.setViewportSize({width:680,height:420})
  await side(page,'off25').waitFor({state:'hidden'})
  assert.equal(await more(page,'off').getAttribute('aria-expanded'),'false')
  await page.mouse.move(1,1)
  await calciner.hover()
  await tip.and(find('[data-tip-for="buildings:calciner"]')).waitFor()
  assert.equal(await tip.evaluate(el=>getComputedStyle(el).pointerEvents),'none')
  assert.ok(await calciner.evaluate(el=>{
    const r=el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
  }))
  await find('.kg-frame').evaluate(frame=>{frame.scrollTop=0})
  await tip.and(find('[data-tip-for="buildings:calciner"]')).waitFor({state:'detached'})
  await calciner.dispatchEvent('contextmenu',{button:0,ctrlKey:true,bubbles:true,cancelable:true})
  assert.equal(await detail.count(),0)
  await calciner.click({button:'right'})
  await detail.locator('.kg-effects .kg-pair').first().waitFor()
  await page.keyboard.press('Escape')
  await detail.waitFor({state:'detached'})
  await page.setViewportSize({width:640,height:225})
  await page.mouse.move(1,1)
  await calciner.hover()
  await tip.locator('.kg-tip-hint').waitFor()
  await calciner.press('Space')
  await detail.locator('.kg-effects .kg-pair').first().waitFor()
  await detail.hover()
  await page.mouse.wheel(0,750)
  await page.waitForFunction(()=>document.querySelector('.kg-modal[open]')?.scrollTop > 20)
  await page.keyboard.press('Escape')
  await detail.waitFor({state:'detached'})
  await page.setViewportSize({width:480,height:255})
  const uranium = find('[data-resource=uranium] .kg-res-name button')
  await uranium.focus()
  await uranium.click({button:'right'})
  await detail.locator('.kg-pair b').filter({hasText:/uranium/i}).waitFor()
  assert.ok(await detail.locator('.kg-pair').count() > 8)
  await page.keyboard.press('Escape')
  await detail.waitFor({state:'detached'})
  assert.equal(await uranium.evaluate(el=>el===document.activeElement),true)
  page.off('request',recordAction)
  assert.deepEqual(transactions,[],'viewing full details must not buy or hide anything')
  await options()
  await right.click()
  await right.and(find(':not(:checked)')).waitFor()
  await page.keyboard.press('Escape')
  await switchLanguage('ja')
  assert.notEqual(await find('.kg-menu button').first().innerText(),'Save')
  await switchLanguage('zh')
  await gutters.evaluate(style => style.remove())
  await page.setViewportSize({width:1360,height:760})
  await options()
  await find('.kg-modal .kg-standard').nth(1).click()
  await importText(start)
  await find('.kg-modal').waitFor({state:'hidden'})
  await click(action('gather'))
  await page.waitForFunction(n => Number(document.querySelector('.kg-resources tr td:nth-child(2)')?.innerText) === n, next.resources[0].value+1)
  await find('.kg-menu button').nth(2).click()
  await find('.kg-modal .kg-standard').first().click()
  await find('.kg-modal').waitFor({state:'hidden'})
  assert.equal(await find('[role=alert]').count(), 0)
  const gather = find(action('gather'))
  await gather.focus()
  for (const key of ['Control+Backquote','Meta+Backquote','Shift+Backquote','Alt+Backquote']) {
    await page.keyboard.press(key)
    assert.ok(await find('.kg-root').isVisible(), key)
  }
  for (const event of [
    { key:'Process', code:'KeyA', keyCode:229, isComposing:true },
    { key:'·', repeat:true },
    { key:'·', shiftKey:true }
  ]) assert.equal(await keydown(gather,event),true)
  await page.keyboard.press('Backquote')
  await find('.kg-root').waitFor({state:'detached'})
  for (const event of imeKeys) {
    await page.getByText('kittens',{exact:true}).click()
    await gather.waitFor()
    assert.equal(await find('.kg-root').getAttribute('data-theme'),'default')
    await gather.focus()
    assert.equal(await keydown(gather,event),false)
    await find('.kg-root').waitFor({state:'detached'})
  }
  assert.deepEqual(errors,[])
  console.log('React and Worker verified · build, undo, pause, queue, proposal, import/export filenames, themes, dark contrast, 19 languages, pins, zoom, keyboard/touch batches and census, 11 tabs, compact layouts, full scrollable details without purchases, restore and chat shortcuts')
} finally {
  await browser?.close()
  await host.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:5})
}
