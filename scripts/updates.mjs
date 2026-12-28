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
let browser, host, held, loseAck = false, slowHover = false, slowBatchReply = false, sent = 0
function holdNext(match, {served = false, late = false} = {}) {
  let arrive, release
  const ready = new Promise(resolve=>{arrive=resolve})
  held = {match,served,late,arrive,wait:new Promise(resolve=>{release=resolve})}
  return {arrived:()=>Promise.race([ready,delay(2000).then(()=>{throw new Error('Did not intercept action')})]),release}
}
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
      if (held?.match(payload,page)) {
        const gate = held
        held = null
        const response = gate.served ? await route.fetch() : null
        // The browser can time out before the request reaches the Worker.
        // Later deliver that exact envelope once to the isolated HTTP host.
        const deliver = () => fetch(req.url(),{method:'POST',body:req.postData(),
          headers:{'content-type':'application/json',origin:host.origin}})
        gate.arrive(gate.late ? deliver : response)
        await gate.wait
        if (gate.late) return route.abort().catch(()=>{})
        if (response) {
          try { await route.fulfill({response}) }
          catch { /* A timed-out browser may already have canceled its route. */ }
          return
        }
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
  const display = (page,expected) => page.waitForFunction(({stock,expected}) =>
    Number(document.querySelector(stock)?.innerText) === expected,{stock,expected})
  const resume = async () => {
    await a.clock.fastForward(8500)
    await a.clock.runFor(500)
  }
  await a.clock.install()
  // Let the Worker serve a state read, but keep that obsolete frame in
  // transit while another pane updates the game.
  const stalledRead = holdNext((cmd,p) => p === a && cmd.op === 'state',{served:true})
  assert.ok((await (await stalledRead.arrived()).json()).result.ok)
  await b.locator(gather).click()
  await display(b,102)
  assert.equal(Number(await a.locator(stock).innerText()),101)
  await resume()
  await display(a,102)
  stalledRead.release()
  // Same for a successful write: the first pane must recover without a
  // reload and without ever submitting the uncertain action a second time.
  const stalledWrite = holdNext((cmd,p) => p === a && cmd.op === 'act' && cmd.id === 'gather',{served:true})
  await a.locator(gather).click()
  assert.ok((await (await stalledWrite.arrived()).json()).result.ok)
  await display(b,103)
  assert.equal(Number(await a.locator(stock).innerText()),102)
  await resume()
  await display(a,103)
  const uncertain = a.locator('.kg-error').filter({hasText:'不会自动重发'})
  await uncertain.waitFor({state:'visible'})
  stalledWrite.release()
  await a.locator(gather).click()
  await verify(pages,104,104)
  await Promise.all(pages.map(page => page.close()))
  await host.close()
  const saved = new Session(source, JSON.parse(readFileSync(join(dir,'current.json'),'utf8')))
  try { assert.equal(saved.runtime.g.stats.getStat('totalClicks').val,104) }
  finally { saved.runtime.dispose() }
  host = await preview({dir, source: source.root})
  const page = await open()
  await verify([page],104,0)
  console.log('Verified 104 gathers and exactly 104 recorded clicks · three concurrent panels, stalled state and post-commit ACK recover without reload/replay, restart')

  const other = await open()
  const late = new Session(source,{save:advancedSave()})
  let lateSave, pastureLabel, solarLabel
  try {
    // Keep the late-game rows, with a modest field count so two different
    // windows can still make identical purchases for the Undo test below.
    Object.assign(late.runtime.g.bld.get('field'),{val:7,on:7})
    const {g}=late.runtime,pasture=g.bld.get('pasture')
    Object.assign(pasture,{val:0,on:0,stage:0,unlocked:true})
    pasture.stages[1].stageUnlocked=true
    ;[pastureLabel,solarLabel]=pasture.stages.map(s=>s.label)
    g.opts.noConfirm=true
    for (const name of ['catnip','wood','titanium']) {
      const resource=g.resPool.get(name)
      resource.value=Math.max(resource.value,1000)
    }
    Object.assign(g.diplomacy.get('zebras'),{pinned:false,embassyLevel:1})
    lateSave = late.record().save
  } finally { late.runtime.dispose() }
  // A confirmation in one pane belongs to the save shown in that pane.
  // Keep its draft, but don't let an old approval overwrite an imported save.
  await other.locator('.kg-menu button').nth(1).click()
  await other.locator('.kg-modal .kg-standard').nth(1).click()
  const draft = other.locator('textarea[aria-label=import]')
  await draft.fill('unsubmitted draft')
  const approved = other.locator('.kg-modal input[type=checkbox]')
  await approved.check()
  const file = other.locator('.kg-modal input[type=file]')
  await file.evaluate(input => {
    const files = new DataTransfer()
    const unreadable = new File([''],'unavailable.txt')
    unreadable.text = async () => { throw new DOMException('unavailable','NotReadableError') }
    files.items.add(unreadable)
    input.files = files.files
    input.dispatchEvent(new Event('change',{bubbles:true}))
  })
  await other.locator('.kg-modal [role=alert]').waitFor()
  assert.equal(await draft.inputValue(),'unsubmitted draft')
  assert.equal(await approved.isChecked(),false)
  await file.evaluate(input => {
    const files = new DataTransfer()
    const slow = new File([''],'slow.txt')
    slow.text = () => new Promise(resolve => { input.finish = () => resolve('obsolete') })
    files.items.add(slow)
    input.files = files.files
    input.dispatchEvent(new Event('change',{bubbles:true}))
  })
  assert.equal(await approved.isDisabled(),true)
  await draft.fill('newer draft')
  await file.evaluate(input => input.finish())
  await approved.check()
  await page.locator('.kg-menu button').nth(1).click()
  await page.locator('.kg-modal .kg-standard').nth(1).click()
  await page.locator('.kg-modal input[type=file]').setInputFiles({
    name:'late.txt', mimeType:'text/plain', buffer:Buffer.from(lateSave)
  })
  await page.locator('.kg-modal input[type=checkbox]').check()
  await page.locator('.kg-modal .kg-standard').click()
  await Promise.all([page,other].map(p => p.locator('.kg-tabs button').nth(10).waitFor()))
  assert.equal(await draft.inputValue(),'newer draft')
  assert.equal(await approved.isChecked(),false)
  assert.equal(await other.locator('.kg-modal .kg-standard').isDisabled(),true)
  await other.keyboard.press('Escape')
  await other.locator('.kg-flags').first().waitFor()
  await other.keyboard.press('Escape')
  await other.locator('.kg-modal').waitFor({state:'detached'})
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
  const drop = holdNext(c=>c.op==='queue' && c.change==='drop')
  try {
    await slot(page).nth(2).locator('[data-change=drop]').click()
    await drop.arrived()
    await slot(other).nth(2).locator('[data-change=up]').click()
    await waitOrder(other,[first,second,separator,tail])
    await slot(other).nth(1).locator('[data-change=up]').click()
    await waitOrder(other,[second,first,separator,tail])
    await slot(other).nth(1).locator('[data-change=down]').click()
    await waitOrder(other,[second,separator,first,tail])
  } finally { drop.release() }
  await page.locator('.kg-error').filter({hasText:'过期'}).waitFor()
  await waitOrder(page,[second,separator,first,tail])
  await waitOrder(other,[second,separator,first,tail])
  await page.locator('.kg-error button').click()
  await slot(page).first().locator('[data-change=drop]').click()
  await waitOrder(other,[separator,first,tail])
  console.log('Verified a delayed queue click cannot delete a different identical group after cross-window reordering')

  const sort = p=>p.locator('.kg-queue input[type=checkbox]')
  const sorted = await sort(page).isChecked()
  assert.equal(await sort(other).isChecked(),sorted)
  const sorting = holdNext(c=>c.op==='queue' && c.change==='sort')
  try {
    await sort(page).click();await sorting.arrived()
    await sort(other).click()
    await other.waitForFunction(checked=>document.querySelector('.kg-queue input[type=checkbox]').checked===checked,!sorted)
  } finally { sorting.release() }
  await page.waitForFunction(checked=>document.querySelector('.kg-queue input[type=checkbox]').checked===checked,!sorted)
  console.log('Verified two delayed same-intent checkbox clicks do not undo each other')

  const panels=[page,other]
  for (const p of panels) {
    await p.locator('.kg-log nav button').first().click()
    await p.locator('[data-tab=Bonfire]').click()
  }
  const button=(p,id)=>p.locator('[data-action="'+id+'"]')
  const textIs=(p,id,text,negate=false)=>p.waitForFunction(({id,text,negate})=>{
    const label=document.querySelector('[data-action="'+id+'"]')?.innerText
    return label && (label===text)!==negate
  },{id,text,negate})
  const undoButton=p=>p.locator('.kg-log-links small button').nth(1)
  const fieldBefore=await button(other,'buildings:field').innerText()
  await button(other,'buildings:field').click()
  await textIs(page,'buildings:field',fieldBefore,true)
  const fieldAfter=await button(page,'buildings:field').innerText()
  const undo = holdNext(c=>c.op==='undo')
  try {
    await undoButton(page).click();await undo.arrived()
    // A second identical purchase issues a new undo with the same text.
    await button(other,'buildings:field').click()
    await textIs(other,'buildings:field',fieldAfter,true)
  } finally { undo.release() }
  await page.locator('.kg-error').filter({hasText:'可撤销操作已变化'}).waitFor()
  await textIs(page,'buildings:field',fieldAfter,true)
  await undoButton(other).click()
  await textIs(page,'buildings:field',fieldAfter)
  console.log('Verified an old Undo cannot revert another pane’s newer purchase; the fresh Undo works')
  await page.locator('.kg-error button').click()

  for (const p of panels) await p.locator('[data-tab=Challenges]').click()
  const pick=(p,id,checked)=>p.locator('[data-action="challenge:'+id+'"][aria-pressed='+checked+']')
  const apply=p=>button(p,'challenge:apply')
  await pick(other,'anarchy',false).click()
  await pick(page,'anarchy',true).waitFor()
  const challenge = holdNext(c=>c.op==='act' && c.id==='challenge:apply')
  try {
    await apply(page).click();await challenge.arrived()
    await pick(other,'anarchy',true).click()
    await pick(other,'winterIsComing',false).click()
    await pick(other,'winterIsComing',true).waitFor()
  } finally { challenge.release() }
  await page.locator('.kg-error').filter({hasText:'待开启的挑战已变化'}).waitFor()
  assert.equal(await page.locator('.kg-modal').count(),0)
  await pick(page,'winterIsComing',true).waitFor()
  await apply(page).click()
  await page.locator('.kg-modal .kg-standard').first().click()
  await page.locator('.kg-modal').waitFor({state:'detached'})
  console.log('Verified that changing Anarchy to Winter at the same pending count invalidates a delayed Apply; a fresh request can confirm or cancel')

  for (const p of panels) await p.locator('[data-tab=Trade]').click()
  const pin=p=>p.locator('[data-link="embassyButton:zebras/pin"]')
  const pinning=holdNext(c=>c.id==='embassyButton:zebras/pin')
  try {
    await pin(page).click();await pinning.arrived()
    await pin(other).click()
    await pin(other).filter({hasText:'[v]'}).waitFor()
  } finally { pinning.release() }
  await pin(page).filter({hasText:'[v]'}).waitFor()
  await page.locator('[data-pin="pinned:zebras"]').waitFor()
  console.log('Verified both windows pinning a trade keeps that trade pinned')

  for (const p of panels) await p.locator('[data-tab=Bonfire]').click()
  const staged=p=>p.locator('[data-action="buildings:pasture"]')
  const stage=(p,dir)=>p.locator('[data-link^="buildings:pasture/stageLinks/'+dir+'/"]')
  const changed=()=>page.locator('.kg-error').filter({hasText:'已切换阶段'}).waitFor()
  const purchase=holdNext(c=>c.id==='buildings:pasture')
  try {
    await staged(page).filter({hasText:pastureLabel}).click();await purchase.arrived()
    await stage(other,'upgrade').click()
    await staged(other).filter({hasText:solarLabel}).waitFor()
  } finally { purchase.release() }
  await changed()
  assert.doesNotMatch(await staged(other).innerText(),/\(1\)/)
  await staged(other).filter({hasText:solarLabel}).click()
  await staged(page).filter({hasText:'(1)'}).waitFor()
  await page.locator('.kg-error button').click()
  const sale=holdNext(c=>c.id==='buildings:pasture/sell')
  try {
    await page.locator('[data-link="buildings:pasture/sell"]').click();await sale.arrived()
    await stage(other,'downgrade').click()
    await staged(other).filter({hasText:pastureLabel}).click()
    await staged(other).filter({hasText:'(1)'}).waitFor()
  } finally { sale.release() }
  await changed()
  await staged(page).filter({hasText:pastureLabel}).filter({hasText:'(1)'}).waitFor()
  await page.locator('.kg-error button').click()
  await page.locator('.kg-log nav button').nth(1).click()
  const queueSelect=page.locator('.kg-enqueue select').nth(1)
  await queueSelect.selectOption({label:pastureLabel})
  const beforeAdd=await order(page)
  const add=holdNext(c=>c.op==='queue' && c.change==='add')
  try {
    await page.locator('.kg-enqueue button').click();await add.arrived()
    await stage(other,'upgrade').click()
    await staged(other).filter({hasText:solarLabel}).waitFor()
  } finally { add.release() }
  await changed()
  await waitOrder(page,beforeAdd)
  await queueSelect.selectOption({label:solarLabel})
  await page.locator('.kg-enqueue button').click()
  await slot(page).last().locator('span').filter({hasText:solarLabel}).waitFor()
  console.log('Verified old staged purchase, sale and enqueue do not target the new building; current actions work')

  const refinery=new Session(source,{save:advancedSave()})
  let refinerySave
  try {
    const {g}=refinery.runtime
    g.opts.enableRedshift=false
    g.opts.showNonApplicableButtons=false
    g.resPool.get('tears').value=g.resPool.get('sorrow').value=0
    g.resPool.get('unicorns').value=1250000
    g.resPool.get('manpower').value=1000
    refinerySave=refinery.record().save
  } finally { refinery.runtime.dispose() }
  const selectTab=async (p,id)=>{
    await p.locator('[data-tab='+id+']').click()
    await p.locator('[data-tab='+id+'][aria-pressed=true]').waitFor()
  }
  const refine='religion:refineBtn/fiveLink0'
  const clickBatch=async expected=>{
    const responding=page.waitForResponse(res=>res.request().method()==='POST' &&
      res.request().postDataJSON()?.payload?.id===refine)
    await page.locator('[data-link="'+refine+'"]').click()
    const result=await responding
    assert.equal(result.request().postDataJSON().payload.selection,expected)
    assert.ok((await result.json()).result.ok)
  }
  const tears=async()=> (await host.agent.inspect('Religion')).resources.find(r=>r.id==='tears').value
  await page.locator('.kg-log nav button').first().click()
  await page.clock.install()
  for (const kind of ['act','view']) {
    await page.locator('.kg-menu button').nth(1).click()
    await page.locator('.kg-modal .kg-standard').nth(1).click()
    await page.locator('textarea[aria-label=import]').fill(refinerySave)
    await page.locator('.kg-modal input[type=checkbox]').check()
    await page.locator('.kg-modal .kg-standard').click()
    await page.locator('.kg-modal').waitFor({state:'detached'})
    await pause.filter({hasText:'恢复'}).waitFor()
    await selectTab(page,kind==='act'?'Time':'Bonfire')
    const older=holdNext((cmd,p)=>p===page && cmd.op===kind &&
      (kind==='act'?cmd.id==='hunt':cmd.view.tab==='Time'),{late:true})
    try {
      await page.locator(kind==='act'?'[data-pin=hunt]':'[data-tab=Time]').click()
      const deliver=await older.arrived()
      await page.clock.fastForward(8500)
      await page.locator('.kg-error').filter({hasText:'不会自动重发'}).waitFor()
      await selectTab(page,'Religion')
      await selectTab(other,'Religion')
      assert.ok((await (await deliver()).json()).result.ok)
      if (kind==='act') {
        const huntResult=await host.agent.inspect('Religion')
        assert.ok(huntResult.resources.find(r=>r.id==='manpower').value<100,'the delayed Sidebar hunt still executes')
      }
      await other.locator('[data-link="religion:sacrificeBtn/allLink0"]').click()
      await page.locator('[data-link="'+refine+'"]').waitFor()
      const before=await tears()
      assert.equal(before,50000)
      await clickBatch(false)
      assert.equal(await tears(),before)
      await selectTab(page,'Bonfire')
      await selectTab(page,'Religion')
      await clickBatch(true)
      assert.equal(await tears(),before-50000)
    } finally { older.release() }
  }
  console.log('Verified overdue actions and navigation cannot replace the newer pane’s rendered batch; a fresh reopen still works')

  for (const p of [page,other]) assert.equal(await p.locator('.kg-error').count(),0)
  assert.deepEqual(errors,[])
  console.log('Verified late save · live import across panels, 55 rapid hovers with delayed responses, independent tabs and reload')
} finally {
  await browser?.close()
  await host?.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:5})
}
