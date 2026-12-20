import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchBrowser } from './platform.mjs'
import { preview } from './dev.mjs'
import { commit } from '../host/upstream.js'
import { source, advancedSave } from '../tests/source.mjs'

assert.ok(source, 'Place the full pinned Web checkout in kittens/')
const dir = mkdtempSync(join(tmpdir(), 'dsh-kittens-game-browser-'))
const host = await preview({dir})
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
  const directory = join(dir, 'kittens')
  const upstream = 'https://github.com/nuclear-unicorn/kittensgame'
  await page.route('**/api/kittens/run', route => route.fulfill({json:{
    result:{ok:false, error:{message:'从 GitHub 下载原版游戏失败', setup:{directory,commit}}}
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
  for (let i=0; i<14; i++) await click(action('gather'))
  await find(action('buildings:field')+'[aria-disabled=false]').waitFor()
  await find(action('buildings:field')).hover()
  await find('[role=tooltip] .kg-pair').first().waitFor()
  await click(action('buildings:field'))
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
  await find('.kg-settings select').nth(1).selectOption('classic')
  await find('.kg-root[data-theme=classic]').waitFor()
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('dsh-kittens-game.theme'))),'classic')
  await find('.kg-modal .kg-standard').first().click()
  const start = await find('textarea[aria-label=export]').inputValue()
  assert.ok(start.length>100)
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
  await importText(advancedSave())
  await find('.kg-modal').waitFor({state:'hidden'})
  await find('.kg-tabs button').nth(10).waitFor()
  async function censusVisibility(open, trigger, sort) {
    const response = page.waitForResponse(r => {
      if (r.request().method() !== 'POST') return false
      const { payload } = r.request().postDataJSON()
      return payload?.op === 'census' && payload.open === open && (!sort || payload.view.sort === sort)
    })
    await trigger()
    const reply = await response
    assert.ok((await reply.json()).result.ok)
    return reply.request().postDataJSON().payload.censusPanel
  }
  const censusHeading = '[data-section=census] .kg-heading'
  const censusPanel = await censusVisibility(true,() => click('[data-tab=Village]'))
  assert.ok(censusPanel)
  assert.equal(await censusVisibility(true,() => find('.kg-census [data-filter=sort]').selectOption('favorite'),'favorite'),censusPanel)
  assert.equal(await censusVisibility(false,() => click(censusHeading)),censusPanel)
  assert.equal(await find('.kg-census').count(),0)
  assert.equal(await censusVisibility(true,() => click(censusHeading),'favorite'),censusPanel)
  assert.equal(await censusVisibility(false,() => click('[data-tab=Bonfire]')),censusPanel)
  await find('[data-tab=Bonfire][aria-pressed=true]').waitFor()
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
    await find('.kg-root[lang='+lang+']').waitFor()
    await page.keyboard.press('Escape')
  }
  await switchLanguage('en')
  assert.equal(await find('.kg-menu').getByRole('button',{name:/Chat/}).count(),0)
  await checkLayout(680,502,'en')
  await checkLayout(902,532,'en')
  await checkLayout(1201,720,'en')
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
    assert.equal(await find('.kg-root').getAttribute('data-theme'),'classic')
    await gather.focus()
    assert.equal(await keydown(gather,event),false)
    await find('.kg-root').waitFor({state:'detached'})
  }
  assert.deepEqual(errors,[])
  console.log('React and Worker verified · build, undo, pause, queue, proposal, import/export, 11 tabs, compact Chinese/English layouts, tooltips, restore, reset cancellation and Chinese/English chat shortcuts')
} finally {
  await browser?.close()
  await host.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:5})
}
