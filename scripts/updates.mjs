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
let browser, host, loseAck = false, slowHover = false, sent = 0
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
  for (const p of [page,other]) assert.equal(await p.locator('.kg-error').count(),0)
  assert.deepEqual(errors,[])
  console.log('Verified late save · live import across panels, 55 rapid hovers with delayed responses, independent tabs and reload')
} finally {
  await browser?.close()
  await host?.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:5})
}
