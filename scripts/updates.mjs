// Exercise the shipped React client against the real Worker. The save lives in
// a private temporary directory across the deliberate restart below.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { launchBrowser } from './platform.mjs'
import { preview } from './dev.mjs'
import { Session } from '../engine/session.js'
import { advancedSave, source } from '../tests/source.mjs'

const dir = mkdtempSync(join(tmpdir(),'dsh-kittens-game-race-'))
const gather = '[data-action=gather]'
const stock = '[data-resource=catnip] td:nth-child(2)'
const errors = []
let browser, host, heldDrop, loseAck = false, slowHover = false, slowBatchReply = false, sent = 0
async function open() {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:902,height:532}})
  page.setDefaultTimeout(10000)
  page.on('pageerror',e => errors.push(e.message))
  await page.route('**/*',async route => {
    const req = route.request()
    if (!req.url().startsWith(host.origin + '/')) return route.abort()
    if (req.method() === 'POST') {
      const {payload} = req.postDataJSON()
      if (payload.op === 'act' && payload.id === 'gather') {
        sent++
        if (loseAck) {
          loseAck = false
          // Wait for the server commit and discard exactly one acknowledgement.
          const res = await route.fetch()
          if (!(await res.json()).result.ok) errors.push('Commit failed')
          return route.abort()
        }
      }
      if (slowHover && payload.op === 'state' && payload.view.focus) await delay(75)
      if (slowBatchReply && payload.op === 'option' && payload.id === 'batchSize' && payload.value === 12) {
        const res = await route.fetch()
        await delay(600) // The other window sees 12 while the editor already holds its next draft.
        return route.fulfill({response:res})
      }
      if (heldDrop && payload.op === 'queue' && payload.change === 'drop') {
        const gate = heldDrop
        heldDrop = null
        gate.arrive()
        await gate.wait
      }
    }
    return route.continue()
  })
  await page.goto(host.origin)
  await page.locator(gather).waitFor()
  return page
}
async function burst(page, count) {
  await page.locator(gather).evaluate((button,n) => {
    for (let i=0; i<n; i++) button.click()
  },count)
}
async function verify(pages, expected, revision) {
  for (const page of pages) {
    await page.waitForFunction(({stock,expected}) => Number(document.querySelector(stock)?.innerText) === expected,
      {stock,expected})
    assert.equal(await page.locator('.kg-error').count(),0)
  }
  const snapshot = await host.agent.inspect('Bonfire')
  assert.equal(snapshot.resources.find(r => r.id === 'catnip').value,expected)
  assert.equal(snapshot.revision,revision)
  assert.equal(sent,expected)
}
try {
  host = await preview({dir, source: source.root})
  browser = await launchBrowser()
  const pages = await Promise.all([open(),open(),open()])
  const [a,b,c] = pages
  await Promise.all([burst(a,31),burst(b,27),burst(c,17)])
  await verify(pages,75,75)
  await Promise.all([burst(a,10),burst(b,15),c.reload()])
  await verify(pages,100,100)
  loseAck = true
  await a.locator(gather).click()
  await a.locator('.kg-error').waitFor()
  await a.reload()
  await verify(pages,101,101)
  await Promise.all(pages.map(page => page.close()))
  await host.close()
  const saved = new Session(source, JSON.parse(readFileSync(join(dir,'current.json'),'utf8')))
  try { assert.equal(saved.runtime.g.stats.getStat('totalClicks').val,101) }
  finally { saved.runtime.dispose() }
  host = await preview({dir, source: source.root})
  const page = await open()
  await verify([page],101,0)
  console.log('Verified 101 gathers and exactly 101 recorded clicks · three concurrent panels, reload during writes, lost reply and restart')

  const other = await open()
  await page.locator('.kg-menu button').nth(1).click()
  await page.locator('.kg-modal .kg-standard').nth(1).click()
  await page.locator('textarea[aria-label=import]').fill(advancedSave())
  await page.locator('.kg-modal input[type=checkbox]').check()
  await page.locator('.kg-modal .kg-standard').click()
  await Promise.all([page,other].map(p => p.locator('.kg-tabs button').nth(10).waitFor()))
  await other.locator('.kg-tabs button').nth(7).click()
  await other.locator('[data-action="time:0"]').waitFor()
  const rows = page.locator('.kg-resources tr .kg-res-name button')
  const points = await rows.evaluateAll(nodes => nodes.slice(0,11).map(n => {
    const r = n.getBoundingClientRect()
    return [r.left+5, r.top+r.height/2]
  }))
  slowHover = true
  for (let i=0;i<55;i++) await page.mouse.move(...points[(i*7)%points.length])
  const last = page.locator('[data-resource=unobtainium] td:nth-child(2)')
  await last.hover()
  const top = (await last.boundingBox()).y
  await page.locator('.kg-tooltip b').filter({hasText:'难得素'}).waitFor()
  await delay(300)
  assert.equal((await last.boundingBox()).y,top,'Save feedback must not move the stock row')
  assert.equal(await page.locator('.kg-tooltip b').textContent(),'难得素')
  assert.match(await page.locator('.kg-tooltip').innerText(),/封顶/)
  await page.mouse.move(1,1)
  await page.locator('.kg-tooltip').waitFor({state:'detached'})
  slowHover = false
  assert.equal((await host.agent.inspect('Bonfire')).revision,1)
  assert.equal(await other.locator('[data-action="time:0"]').count(),1)
  await other.reload()
  await other.locator('.kg-tabs button').nth(10).waitFor()
  assert.equal((await host.agent.inspect('Bonfire')).revision,1)
  for (const panel of [page,other]) {
    await panel.locator('.kg-menu button').nth(1).click()
    await panel.locator('.kg-modal summary').click()
  }
  const batch = panel => panel.getByRole('spinbutton')
  const displays = (panel,value) => panel.waitForFunction(value =>
    document.querySelector('.kg-modal input[type=number]')?.value === value,String(value))
  await batch(page).fill('7')
  await displays(other,7)
  slowBatchReply = true
  await batch(page).fill('12')
  await batch(page).fill('123')
  await displays(other,12)
  assert.equal(await batch(page).inputValue(),'123')
  await displays(other,123)
  await batch(page).blur()
  await displays(page,123)
  await batch(other).focus()
  await batch(page).fill('7')
  await displays(other,7) // Merely focusing the shared input must not stale it.
  console.log('Verified shared batch size · updates idle and focused clean panes; delayed replies leave the typing pane intact')
  for (const panel of [page,other]) await panel.locator('.kg-modal-heading button').click()
  const pause=page.locator('.kg-log-links small button').first()
  if ((await pause.innerText()).includes('暂停')) await pause.click()
  await pause.filter({hasText:'恢复'}).waitFor()
  for (const panel of [page,other]) await panel.locator('.kg-log nav button').nth(1).click()
  const slot = panel => panel.locator('[data-queue-slot]')
  const order = panel => slot(panel).evaluateAll(rows=>rows.map(row=>row.dataset.queueSlot))
  const waitOrder = (panel,expected) => panel.waitForFunction(expected =>
    JSON.stringify(Array.from(document.querySelectorAll('[data-queue-slot]'),row=>row.dataset.queueSlot)) === JSON.stringify(expected),expected)
  while (await slot(page).count()) {
    const length=await slot(page).count()
    await slot(page).first().locator('[data-change=drop]').click()
    await page.waitForFunction(n=>document.querySelectorAll('[data-queue-slot]').length===n,length-1)
  }
  for (const index of [0,1,0,2]) {
    const length=await slot(page).count()
    await page.locator('.kg-enqueue select').nth(1).selectOption({index})
    await page.locator('.kg-enqueue button').click()
    await page.waitForFunction(n=>document.querySelectorAll('[data-queue-slot]').length===n,length+1)
  }
  assert.equal(await slot(page).nth(0).locator('span').first().innerText(),
    await slot(page).nth(2).locator('span').first().innerText())
  const [first,separator,second,tail]=await order(page)
  await waitOrder(other,[first,separator,second,tail])
  let arrive,release
  const arrived=new Promise(resolve=>{arrive=resolve})
  heldDrop={arrive,wait:new Promise(resolve=>{release=resolve})}
  try {
    await slot(page).nth(2).locator('[data-change=drop]').click()
    await Promise.race([arrived,delay(2000).then(()=>{throw new Error('Did not intercept queue edit')})])
    await slot(other).nth(2).locator('[data-change=up]').click()
    await waitOrder(other,[first,second,separator,tail])
    await slot(other).nth(1).locator('[data-change=up]').click()
    await waitOrder(other,[second,first,separator,tail])
    await slot(other).nth(1).locator('[data-change=down]').click()
    await waitOrder(other,[second,separator,first,tail])
  } finally { release() }
  await page.locator('.kg-error').filter({hasText:'过期'}).waitFor()
  await waitOrder(page,[second,separator,first,tail])
  await waitOrder(other,[second,separator,first,tail])
  await page.locator('.kg-error button').click()
  await slot(page).first().locator('[data-change=drop]').click()
  await waitOrder(other,[separator,first,tail])
  console.log('Verified a delayed queue click cannot delete a different identical group after cross-window reordering')
  for (const p of [page,other]) assert.equal(await p.locator('.kg-error').count(),0)
  assert.deepEqual(errors,[])
  console.log('Verified late save · live import across panels, 55 rapid hovers with delayed responses, independent tabs and reload')
} finally {
  await browser?.close()
  await host?.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:5})
}
