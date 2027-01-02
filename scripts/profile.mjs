// Compare the same running engine with and without an attached React client.
// A disposable Web shell keeps the DSH UI, other plugins and user data out.
// Budgets are deliberately loose regression guards; use repeated runs on one
// machine when comparing an optimization.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { launchBrowser } from './platform.mjs'
import { preview } from './dev.mjs'
import { advancedSave, source } from '../tests/source.mjs'
import { receiveFrame } from '../client/patch.js'
import { Session } from '../engine/session.js'
import { storeAt } from '../host/storage.js'
import { createUpdates } from '../host/updates.js'

// The upstream save starts on a negative day. During that interval every
// production rate is hidden and short samples understate normal traffic.
function frames(session,masked) {
  const updates = createUpdates(session)
  let frame
  function read(tab) {
    const view = {tab}
    const json = JSON.stringify(updates.request({op:'state',view,after:frame?.cursor}))
    frame = receiveFrame(frame,JSON.parse(json))
    assert.deepEqual(frame.state,JSON.parse(JSON.stringify(session.state(view))))
    const rate = frame.state.main.find(r => r.id === 'catnip').rate
    assert.ok(masked ? rate === '???' : rate && rate !== '???')
    return Buffer.byteLength(json)
  }
  const initialBytes = read('Bonfire')
  const switchBytes = read('Workshop')
  const sizes = []
  for (let i=0; i<25; i++) {
    updates.tick()
    sizes.push(read('Workshop'))
  }
  const peak = Math.max(...sizes)
  assert.ok(peak < 32_000,'steady updates only')
  console.log(masked ? 'Masked production' : 'Normal production', {
    initialBytes,switchBytes,steadyPeakBytes:peak,steadyMeanBytes:Math.round(sizes.reduce((a,b) => a+b)/sizes.length)
  })
}

function fixture() {
  const s = new Session(source,{save:advancedSave()})
  try {
    s.tick()
    frames(s,true)
    for (let i=0; i<2000 && s.runtime.g.calendar.day<1; i++) s.tick()
    assert.ok(s.runtime.g.calendar.day >= 1)
    const record = s.record()
    frames(s,false)
    return record
  } finally { s.runtime.dispose() }
}

let browser, host
const clients = []
let bytes = 0, requests = 0, peak = 0
async function attach() {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:902,height:532}})
  await page.route('**/*', r => r.request().url().startsWith(host.origin + '/') ? r.continue() : r.abort())
  await page.goto(host.origin)
  await page.locator('[data-action=gather]').waitFor()
  await page.locator('.kg-tabs button').nth(10).waitFor()
  assert.match(await page.locator('[data-resource=catnip] .kg-cap + td').first().innerText(),/\d/)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  await cdp.send('Network.enable')
  cdp.on('Network.loadingFinished', event => {
    bytes += event.encodedDataLength
    peak = Math.max(peak,event.encodedDataLength)
    requests++
  })
  clients.push(cdp)
  return page
}
async function renderer() {
  let ms = 0
  for (const cdp of clients) {
    const {metrics} = await cdp.send('Performance.getMetrics')
    ms += 1000 * metrics.find(m => m.name === 'ScriptDuration').value
  }
  return ms
}
async function frontendHeap() {
  let bytes = 0
  for (const cdp of clients) {
    await cdp.send('HeapProfiler.collectGarbage')
    const {usedSize} = await cdp.send('Runtime.getHeapUsage')
    bytes += usedSize
  }
  return Math.round(bytes/1024)
}
async function sample(name, baseline = 0) {
  await delay(1300)
  bytes = requests = peak = 0
  const init = await renderer()
  const start = performance.now(), cpu = process.cpuUsage()
  await delay(5000)
  const elapsed = (performance.now() - start) / 1000
  const used = process.cpuUsage(cpu)
  const hostMs = (used.user + used.system) / 1000 / elapsed
  const bytesPerSecond = Math.round(bytes / elapsed)
  const frontendScriptMsPerSecond = Math.round((await renderer() - init) / elapsed)
  const rendererHeapKiB = await frontendHeap()
  console.log(name, {
    requests, bytesPerSecond, largestResponseBytes:peak, frontendScriptMsPerSecond,
    // Node CPU includes the local HTTP bridge and Playwright driver. Subtract
    // an idle UI run of the same engine, never attribute this to DSH itself.
    ...(baseline && {hostExtraMsPerSecond: Math.round(hostMs - baseline)}),
    rendererHeapKiB
  })
  if (name.startsWith('Detached')) {
    assert.equal(requests, 0, 'a detached panel must stop polling')
  } else {
    assert.ok(requests > 0, 'an attached panel must poll')
    assert.ok(bytesPerSecond < 100_000, 'polling must stay incremental: ' + bytesPerSecond + ' bytes/s')
    assert.ok(peak < 32_000, 'no snapshot reply may exceed the budget: ' + peak + ' bytes')
    assert.ok(frontendScriptMsPerSecond < 250, 'frontend script time: ' + frontendScriptMsPerSecond + 'ms/s')
    assert.ok(rendererHeapKiB < 100_000, 'renderer heap: ' + rendererHeapKiB + ' KiB')
  }
  return hostMs
}
const record = fixture()
if (!process.argv.includes('--engine-only')) await profileBrowser()

async function profileBrowser() {
  const dir = mkdtempSync(join(tmpdir(),'dsh-kittens-game-profile-'))
  const store = storeAt(dir)
  try {
    store.lock()
    try { store.commit(record) } finally { store.unlock() }
    host = await preview({dir,source:source.root})
    browser = await launchBrowser()
    const page = await attach()
    await page.mouse.move(1,1)
    await page.keyboard.press('Backquote')
    await page.locator('.kg-root').waitFor({state:'detached'})
    const base = await sample('Detached · engine baseline')
    await page.getByText('kittens',{exact:true}).click()
    await page.locator('.kg-tabs button').nth(10).waitFor()
    await sample('One panel', base)
    await Promise.all([attach(),attach()])
    await sample('Three panels', base)
  } finally {
    await browser?.close()
    await host?.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
}
