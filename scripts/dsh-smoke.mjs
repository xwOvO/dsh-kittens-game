// Exercise the installed tarball through DSH conversations, without touching a
// user's DSH profile, browser profile or game save. Do not log the launch URL.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { launchBrowser, startWeb, stopWeb } from './platform.mjs'
import { advancedSave, source } from '../tests/source.mjs'
import { visualRecord } from '../tests/reference.mjs'
import { sourceDirectory } from '../host/upstream.js'
import { sourceZip } from '../tests/zip-fixture.mjs'
import { Session } from '../engine/session.js'
import { testConfig } from '../tests/cloud-fixture.mjs'
import { assertPaint, expectBodyColor, mixedAliases, setAliases } from './theme-checks.mjs'

async function compact(page, suffix = '') {
  await page.mouse.move(20,300)
  await page.setViewportSize({width:960,height:608})
  await page.waitForTimeout(400)
  const panel = await page.locator('.kg-root').boundingBox()
  assert.ok(panel.width <= 960 && panel.height <= 608)
  console.log('DSH 960×608 · game area',panel.width+'×'+panel.height)
  await checkColumns(page)
  await page.screenshot({path:'.local/dsh-960'+suffix+'.png'})
}

async function checkColumns(page) {
  const sizes = await page.locator('.kg-root, .kg-header, .kg-board, .kg-frame, .kg-resources, .kg-log').evaluateAll(nodes =>
    nodes.map(n => ({name:n.className, overflow:n.scrollWidth - n.clientWidth, height:n.clientHeight})))
  assert.equal(sizes.length,6)
  for (const s of sizes) {
    assert.ok(s.height > 0 && s.overflow <= 1, JSON.stringify(s))
  }
}

async function checkBackground(page) {
  const catnip = '.kg-resources tr td:nth-child(2)'
  const stock = Number(await page.locator(catnip).first().innerText())
  const session = await page.context().newCDPSession(page)
  // Stop client timers altogether. No polling or rendering can drive the engine.
  try {
    await session.send('Page.setWebLifecycleState',{state:'frozen'})
    await delay(10000)
  } finally {
    await session.send('Page.setWebLifecycleState',{state:'active'})
    await session.detach()
  }
  await page.waitForFunction(({catnip,stock}) => Number(document.querySelector(catnip)?.innerText) > stock + 1,
    {catnip,stock}, {timeout:2500})
  console.log('DSH Web renderer frozen 10 s · background catnip',stock+' → '+await page.locator(catnip).first().innerText())
}

// Exercise the installed client and Worker. Only the hosted auth and
// PostgREST transport are substituted, using the real SQL in a disposable DB.
async function cloudBackup(page) {
  const box = page.locator('.kg-cloud')
  const toggle = () => page.locator('.kg-cloud-button').click()
  const click = name => box.getByRole('button',{name,exact:true}).click()
  await page.context().route(testConfig.url + '/auth/v1/authorize**',async route => {
    const url = new URL(route.request().url())
    const callback = new URL(url.searchParams.get('redirect_to'))
    assert.equal(callback.origin,'http://127.0.0.1:47821')
    callback.searchParams.set('code','mock-code')
    const response = await fetch(callback,{redirect:'error'})
    assert.ok(response.ok)
    await route.fulfill({body:await response.text()})
  })
  await toggle()
  await click('使用 GitHub 登录')
  await click('创建存档')
  await click('确定')
  await box.getByText(/\[当前\]/).waitFor()
  await page.keyboard.press('Escape')
  return async () => {
    await toggle()
    await click('↓ 加载')
    await click('确定')
    await box.getByText('创建存档').waitFor()
    await click('登出')
    await box.getByText('使用 GitHub 登录').waitFor()
    await page.keyboard.press('Escape')
  }
}

async function concurrentGather(page) {
  const other = await page.context().newPage()
  const errors = []
  other.on('pageerror',error => errors.push(error.message))
  other.setDefaultTimeout(8000)
  const gather = '[data-action=gather]'
  const resume = async () => {
    const tab = other.getByRole('tab',{name:'kittens',exact:true})
    await tab.waitFor()
    await other.keyboard.press('Escape')
    if (await tab.getAttribute('aria-selected') !== 'true') await tab.click()
    await other.locator(gather).waitFor()
  }
  const collect = async (panel,n) => {
    for (let i=0; i<n; i++) await panel.locator(gather).click()
  }
  const stock = '[data-resource=catnip] td:nth-child(2)'
  const check = async (panel,expected = 14) => {
    await panel.waitForFunction(({stock,expected}) => Number(document.querySelector(stock)?.innerText) === expected,{stock,expected})
    assert.equal(await panel.locator('.kg-error').count(),0)
  }
  try {
    await other.goto(page.url(),{waitUntil:'domcontentloaded'}).catch(() => {throw new Error('Second DSH panel failed to load')})
    await resume()
    await Promise.all([collect(page,8),collect(other,6)])
    await Promise.all([check(page),check(other)])
    await other.reload({waitUntil:'domcontentloaded'})
    await resume()
    await check(other)
    console.log('Verified two DSH clients · 8 + 6 clicks = 14 before and after reload')
    let held, submitted = 0
    const pending = new Set()
    await other.route('**/api/kittens/run', async route => {
      const cmd = route.request().postDataJSON()?.payload
      if (cmd?.op === 'act' && cmd.id === 'gather') submitted++
      if (!held || cmd?.op !== held.op || (held.op === 'act' && cmd.id !== 'gather')) return route.fallback()
      const gate = held
      held = null
      const reply = await route.fetch()
      gate.arrive(reply)
      await gate.wait
      try { await route.fulfill({response:reply}) }
      catch { /* The browser has already aborted this reply. */ }
    })
    function stall(op) {
      let arrive, release
      const intercepted = new Promise(resolve=>{arrive=resolve})
      held={op,arrive,wait:new Promise(resolve=>{release=resolve})}
      pending.add(release)
      return {
        arrives:()=>Promise.race([intercepted,delay(3500).then(()=>{throw new Error('DSH game RPC not intercepted: '+op)})]),
        release:()=>{pending.delete(release);release()}
      }
    }
    await other.clock.install()
    const moveClock = async () => {
      await other.clock.fastForward(8500)
      await other.clock.runFor(500)
    }
    try {
      const staleRead=stall('state')
      assert.ok((await (await staleRead.arrives()).json()).result.ok)
      await collect(page,1)
      await check(page,15)
      assert.equal(Number(await other.locator(stock).innerText()),14)
      await moveClock()
      await check(other,15)
      staleRead.release()
      const noAck=stall('act')
      await collect(other,1)
      assert.ok((await (await noAck.arrives()).json()).result.ok)
      await check(page,16)
      await moveClock()
      await other.waitForFunction(({stock})=>Number(document.querySelector(stock)?.innerText)===16,{stock})
      await other.locator('.kg-error').filter({hasText:'不会自动重发'}).waitFor()
      noAck.release()
      await other.clock.runFor(500)
      assert.equal(Number(await other.locator(stock).innerText()),16)
      assert.equal(submitted,1)
      assert.deepEqual(errors,[])
      console.log('Verified installed DSH client · timed-out RPC read rejoins, lost gather ACK commits once')
    } finally { for (const release of pending) release() }
  } finally { await other.close() }
}

// A fresh DSH profile opens a preview notice and then a sign-in prompt. Both
// can arrive after the page is already interactive, so dismiss them by state
// instead of relying on fixed delays.
async function dismissOnboarding(page) {
  const deadline = Date.now() + 15000
  let quiet = 0
  let seen = false
  while (Date.now() < deadline) {
    const dialog = page.locator('[role=dialog]:visible').first()
    if (await dialog.count()) {
      seen = true
      const label = await dialog.getAttribute('aria-label')
      const fixed = page.getByRole('dialog',{name:label,exact:true})
      if (label === '预览版说明') {
        await fixed.getByRole('button',{name:'继续',exact:true}).click()
      } else {
        await page.keyboard.press('Escape')
      }
      await fixed.waitFor({state:'hidden',timeout:5000})
      quiet = 0
      continue
    }
    if (seen && ++quiet >= 12) return
    await page.waitForTimeout(100)
  }
  throw new Error('DSH startup dialogs did not settle')
}

async function withPanel(dsh,env,browser,exercise) {
  const home = env.DSH_HOME
  const server = startWeb(dsh,['--patch',join(home,'test.yml'),'--no-open'], ['ignore','pipe','pipe'])
  const exit = once(server,'exit')
  let page, context
  try {
    const url = await new Promise((resolve,reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for DSH')),15000)
      const stop = () => { clearTimeout(timeout); reject(new Error('DSH exited before startup')) }
      let output = ''
      function receive(chunk) {
        output += chunk.toString()
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+\S*(?=\s)/)
        if (match) {
          clearTimeout(timeout)
          server.stdout.off('data',receive)
          server.stderr.off('data',receive)
          resolve(match[0])
        }
      }
      server.stdout.on('data',receive)
      server.stderr.on('data',receive)
      server.once('exit',stop)
      server.once('error',stop)
    })
    const ready = join(home,'test-ready')
    for (let i=0; i<100 && !existsSync(ready); i++) await delay(100)
    assert.equal(readFileSync(ready,'utf8'),'ok')
    const origin = new URL(url).origin
    const errors = []
    context = await browser.newContext({locale:'zh-CN',viewport:{width:1560,height:890}})
    page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror',err => errors.push(err.message))
    await page.context().route('**/*',route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
    await page.goto(url,{waitUntil:'domcontentloaded'}).catch(() => { throw new Error('Could not open DSH Web') })
    await dismissOnboarding(page)
    const tab = name => page.getByRole('tab',{name,exact:true})
    const open = async letter => {
      const workspace = page.getByText('kg-project-'+letter,{exact:true}).first()
      const session = page.getByText('KG Test '+letter,{exact:true}).first()
      await workspace.waitFor()
      if (!await session.isVisible()) {
        await workspace.click()
        if (!await session.waitFor({timeout:1000}).then(() => true, () => false)) await workspace.click()
      }
      await session.click()
      await page.locator('[data-conversation-tabs]').getByRole('tab',{name:'kittens'}).waitFor()
      const tabs = await page.locator('[data-conversation-tabs] [role=tab]').allTextContents()
      assert.ok(tabs.indexOf('对话') === 0 && tabs.indexOf('kittens') === (tabs.includes('轨迹') ? tabs.indexOf('轨迹')+1 : 1))
    }
    const game = async () => {
      await tab('kittens').click()
      const recovery = page.locator('.kg-zip-select')
      await page.locator('.kg-zip-select, [data-action=gather]').first().waitFor()
      if (await recovery.isVisible()) {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'),recovery.click()])
        await chooser.setFiles(env.KITTENS_ZIP || {
          name:'kittensgame.zip',mimeType:'application/zip',buffer:sourceZip(source.root)
        })
        console.log('Importing original ZIP through the installed DSH client')
      }
      await page.locator('[data-action=gather]').waitFor()
    }
    await exercise(page,{tab,open,game})
    assert.equal(await page.locator('.kg-error').count(),0)
    assert.equal(errors.length,0,'Unexpected DSH client error')
  } catch (error) {
    await page?.screenshot({path:'.local/dsh-test-failure.png'}).catch(()=>{})
    throw error
  } finally {
    await context?.close()
    writeFileSync(join(home,'test-stop'),'stop')
    const timeout = setTimeout(() => stopWeb(server,'SIGKILL'),8000)
    try { await exit } finally { clearTimeout(timeout) }
  }
}

// Opt in on a host with the native recurrence editor. The live expiry
// check waits for two deliveries at DSH's actual one-minute minimum.
async function recurringTasks(page,home,{open,game,agentButton,tasks,button}) {
  const read = () => JSON.parse(readFileSync(join(home,'dsh-kittens-game/current.json'),'utf8')).automation?.goals ?? []
  const [original] = read()
  const name = 'Kittens · '+original.id.slice(0,8)
  const checkIdentity = () => {
    const [current,...other] = read()
    assert.equal(other.length,0)
    for (const k of ['id','owner','scheduleId']) assert.equal(current[k],original[k])
  }
  const nativeButton = name => page.getByRole('button',{name,exact:true})
  const unit = minutes => minutes === 60 ? '每 N 小时' : '每 N 分钟'
  const interval = page.getByRole('spinbutton',{name:'重复间隔'})
  const save = async () => {
    await button('核对授权').click()
    await button('确认授权并保存').click()
    await button('编辑').waitFor()
    checkIdentity()
  }
  const native = async () => {
    await button('关闭').click()
    await nativeButton('自动化任务').click()
    await nativeButton(name).waitFor()
    if (!await nativeButton('保存修改').isVisible()) await nativeButton(name).click()
    await nativeButton('保存修改').waitFor()
  }
  const back = async () => {
    await page.locator('button:disabled').filter({hasText:'保存修改'}).waitFor()
    await open('B')
    await game()
    await agentButton.click()
    await button('编辑').click()
    checkIdentity()
  }
  const minutes = tasks.getByLabel('执行间隔')
  await button('编辑').click()
  for (const [outgoing,incoming] of [[10,20],[60,5],[20,60],[5,10]]) {
    await minutes.fill(String(outgoing))
    await save()
    await native()
    await nativeButton('重复 '+unit(outgoing)).waitFor()
    assert.equal(await interval.inputValue(),String(outgoing === 60 ? 1 : outgoing))
    if (unit(outgoing) !== unit(incoming)) {
      await nativeButton('重复 '+unit(outgoing)).click()
      await page.getByRole('menuitem',{name:unit(incoming)}).click()
    }
    await interval.fill(String(incoming === 60 ? 1 : incoming))
    await nativeButton('保存修改').click()
    await back()
    assert.equal(await minutes.inputValue(),String(incoming))
  }
  const stamp = ms => new Date(ms).toISOString().slice(0,19).replaceAll(/[-:]/g,'')+'Z'
  const rule = (time,limit) => 'DTSTART:'+stamp(time)+'\nRRULE:FREQ=MINUTELY;INTERVAL=1;'+limit
  const future = Date.now()+3600000
  const count = rule(future,'COUNT=3')
  const until = rule(future,'UNTIL='+stamp(future+120000))
  await tasks.getByLabel('执行方式').selectOption('custom')
  await tasks.getByLabel('DSH 规则').fill(count)
  await save()
  await native()
  const custom = page.getByRole('textbox',{name:'自定义'})
  assert.equal(await custom.inputValue(),count)
  await custom.fill(until)
  await nativeButton('保存修改').click()
  await back()
  assert.equal(await tasks.getByLabel('DSH 规则').inputValue(),until)
  await tasks.getByLabel('执行方式').selectOption('repeat')
  await minutes.fill('10080')
  await save()
  console.log('Verified one DSH task and session across both editors · 5, 10, 20, 60 minutes · COUNT and UNTIL')
}

async function checkDelivery(home,name,timeout = 15000) {
  const file = join(home,'test-'+name)
  const deadline = Date.now()+timeout
  while (!existsSync(file) && Date.now() < deadline) await delay(100)
  assert.ok(existsSync(file),'Missing delivery '+name)
  assert.equal(readFileSync(file,'utf8'),'ok')
}

async function mixedResources(home,page) {
  writeFileSync(join(home,'test-mixed'),'ok')
  await page.locator('.kg-root footer').getByRole('button',{name:'Agent',exact:true}).click()
  const tasks = page.locator('dialog.kg-goal')
  const button = name => tasks.getByRole('button',{name,exact:true})
  await button('新建').click()
  await tasks.getByLabel('内容').fill('喵力达到 1000 时全部出猎，信仰达到 1000 时赞美太阳，木材达到 1000 时合成一次木梁。')
  await tasks.getByLabel('执行方式').selectOption('condition')
  assert.equal(await tasks.locator('input, select, textarea').count(),2)
  await button('核对授权').click()
  await button('确认授权并创建').click()
  await tasks.getByRole('article').getByText(/木材 ≥ 1000/).waitFor()
  await checkDelivery(home,'MIXED-1')
  await tasks.getByText(/操作 3 \/ 200/).waitFor()
  assert.ok(!existsSync(join(home,'test-MIXED-2')))
  await button('删除').click()
  await button('确认删除').click()
  await tasks.getByText('没有已开启的委托').waitFor()
  await page.keyboard.press('Escape')
  console.log('Verified one DSH delivery for catpower, faith and wood · hunt, praise and craft committed once across a retry')
}

async function expireTasks(home,tasks,button) {
  writeFileSync(join(home,'test-timed'),'ok')
  const stamp = ms => new Date(ms).toISOString().slice(0,19).replaceAll(/[-:]/g,'')+'Z'
  const wait = (name,timeout) => checkDelivery(home,name,timeout)
  const create = async (strategy,start,limit) => {
    await button('新建').click()
    await tasks.getByLabel('内容').fill(strategy)
    await tasks.getByLabel('执行方式').selectOption('custom')
    await tasks.getByLabel('DSH 规则').fill('DTSTART:'+stamp(start)+'\nRRULE:FREQ=MINUTELY;INTERVAL=1;'+limit)
    await button('核对授权').click()
    await button('确认授权并创建').click()
    await tasks.getByText(strategy,{exact:true}).waitFor()
  }
  await create('EDIT',Date.now()+5000,'COUNT=3')
  await wait('EDIT-running')
  await button('编辑').click()
  await tasks.getByLabel('内容').fill('修改后的委托')
  await tasks.getByLabel('执行方式').selectOption('repeat')
  await tasks.getByLabel('执行间隔').fill('60')
  await button('核对授权').click()
  await button('确认授权并保存').click()
  // The review dialog still shows the new text while the edit is in flight.
  // Only release the running agent once the saved row has replaced it.
  await tasks.getByRole('article').getByText('修改后的委托',{exact:true}).waitFor()
  writeFileSync(join(home,'test-EDIT-continue'),'ok')
  await wait('EDIT-1')
  await tasks.getByText(/操作 0 \/ 200/).waitFor()
  await button('删除').click()
  await button('确认删除').click()
  await tasks.getByText('没有已开启的委托').waitFor()
  console.log('Verified a concurrent edit revokes the running turn and retains the same task')
  const start = Date.now()+8000
  await create('COUNT',start,'COUNT=2')
  await create('UNTIL',start,'UNTIL='+stamp(start+60000))
  const both = (round,timeout) => Promise.all(['COUNT','UNTIL'].map(tag => wait(tag+'-'+round,timeout)))
  await both(1,18000)
  await tasks.getByText(/操作 1 \/ 200/).nth(1).waitFor()
  await both(2,75000)
  await tasks.getByText('没有已开启的委托').waitFor()
  await button('已结束').click()
  for (const tag of ['COUNT','UNTIL']) {
    const row = tasks.getByRole('article').filter({has:tasks.page().getByText(tag,{exact:true})})
    await row.locator('[data-status=ended]').waitFor()
    await row.getByText(/操作 2 \/ 200/).waitFor()
    assert.equal(await row.getByRole('button',{name:'编辑'}).count(),0)
    await row.getByRole('button',{name:'删除记录'}).click()
    await row.getByRole('button',{name:'确认删除'}).click()
  }
  console.log('Verified concurrent timed deliveries · COUNT=2 and UNTIL each expired after exactly two actions, including retried calls')
}

export async function smoke(dsh,env) {
  const home = env.DSH_HOME
  const fixture = join(home,'profiles/web/node_modules/dsh-kittens-game-test')
  mkdirSync(fixture,{recursive:true})
  copyFileSync('tests/dsh-fixtures.mjs',join(fixture,'index.mjs'))
  copyFileSync('tests/offline-worker.mjs',join(fixture,'offline-worker.mjs'))
  const cloudFixture = new URL('../tests/cloud-fixture.mjs',import.meta.url)
  writeFileSync(join(fixture,'cloud-fixture.mjs'),'export { fakeSupabase } from '+JSON.stringify(cloudFixture.href))
  writeFileSync(join(fixture,'package.json'),JSON.stringify({name:'dsh-kittens-game-test',version:'0.0.0',type:'module',main:'index.mjs'}))
  writeFileSync(join(home,'test.yml'),'- insert:\n    - id: kittens-test\n      name: dsh-kittens-game-test\n')
  dsh.env.KITTENS_TEST_HOME = home
  const browser = await launchBrowser()
  const field = '[data-action="buildings:field"]'
  const bulletinPreference = join(home,'dsh-kittens-game','bulletin-preference.json')
  const bulletinReads = () => readFileSync(join(home,'test-bulletin-reads'),'utf8')
  try {
    await withPanel(dsh,env,browser,async (page,{tab,open,game}) => {
      await tab('kittens').waitFor()
      if (await page.locator('.kg-empty-tabs').count()) {
        const emptyColors=await setAliases(page,{'--dsw-alias-bg-base':'#777','--dsw-alias-label-secondary':'#888'})
        await page.waitForFunction(()=>getComputedStyle(document.querySelector('.kg-empty-tabs')).backgroundColor==='rgb(119, 119, 119)')
        await assertPaint(page.locator('.kg-empty-tabs').getByRole('tab',{name:'kittens'}))
        await setAliases(page,emptyColors)
        await game()
        if (existsSync(join(home,'test-automation'))) {
          await page.locator('.kg-root footer').getByRole('button',{name:'Agent',exact:true}).click()
          const dialog = page.locator('dialog.kg-goal')
          await dialog.getByRole('button',{name:'新建',exact:true}).click()
          await dialog.getByLabel('内容').waitFor()
          await page.keyboard.press('Escape')
          await dialog.waitFor({state:'detached'})
        }
        await page.locator('[data-action=gather]').dispatchEvent('keydown',{key:'·'})
        await page.locator('.kg-root').waitFor({state:'detached'})
      }
      await open('B')
      if (existsSync(join(home,'test-game-turns'))) console.log('Verified no game preset or game tools in ordinary Standard and PTC turns')
      const editor = page.locator('[data-composer-seat] [contenteditable=true]').first()
      await editor.fill('draft for B')
      await game()
      await page.locator('.kg-cloud-button').click()
      await page.locator('.kg-cloud').getByRole('button',{name:'使用 GitHub 登录'}).waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.kg-cloud').waitFor({state:'detached'})
      await concurrentGather(page)
      if (existsSync(join(home,'test-automation'))) {
        const agentButton = page.locator('.kg-root footer').getByRole('button',{name:'Agent',exact:true})
        await agentButton.click()
        const tasks = page.locator('dialog.kg-goal')
        const button = name => tasks.getByRole('button',{name,exact:true})
        const taskName = tasks.getByRole('textbox',{name:'名称',exact:true})
        const request = tasks.getByRole('textbox',{name:'内容',exact:true})
        const active = name => tasks.getByRole('article').filter({hasText:name}).locator('[data-status=active]').waitFor()
        await tasks.getByText('没有已开启的委托').waitFor()
        assert.equal(await tasks.getByRole('textbox').count(),0)
        assert.equal(await tasks.getByRole('searchbox').count(),0)
        assert.equal(await button('关闭').textContent(),'')
        const originalColors = await setAliases(page,{
          '--dsw-alias-bg-base':'#111513','--dsw-alias-bg-layer-1':'#161c19',
          '--dsw-alias-label-primary':'#d9e1dd','--dsw-alias-label-secondary':'#a8b7b0',
          '--dsw-alias-label-tertiary':'#9aaaa2','--dsw-alias-brand-primary':'#9bc8af',
          '--dsw-alias-border-l4':'#5b776a','--dsw-alias-button-ghost-hover':'#1c221f'
        })
        await expectBodyColor(page,'rgb(17, 21, 19)')
        await assertPaint(button('新建'))
        await assertPaint(button('已开启'))
        await tasks.screenshot({path:'.local/dsh-task-list.png'})
        await button('关闭').click()
        await tasks.waitFor({state:'detached'})
        await agentButton.click()
        const strategy = '先看猫咪能不能过冬。\n食物紧张时只采集猫薄荷，库存稳定后再研究火箭科技。'
        const commands = []
        const observe = req => {
          if (req.url().endsWith('/api/kittens/run')) {
            const cmd = req.postDataJSON()?.payload
            if (cmd?.op?.endsWith('Automation')) commands.push(cmd)
          }
        }
        page.on('request',observe)
        await button('新建委托').click()
        assert.equal(await request.inputValue(),'')
        assert.equal(await taskName.count(),0)
        assert.match(await request.getAttribute('placeholder'),/例如：帮我种猫薄荷/)
        assert.ok(!(await tasks.innerText()).includes('kittensgame'))
        await tasks.screenshot({path:'.local/dsh-task-editor.png'})
        await page.setViewportSize({width:390,height:520})
        await tasks.getByLabel('执行方式').selectOption('once')
        await tasks.getByLabel('本地日期和时间').scrollIntoViewIfNeeded()
        assert.ok(await tasks.evaluate(el => {
          const body = el.querySelector('.kg-task-body')
          const footer = el.querySelector('.kg-task-footer').getBoundingClientRect()
          return body.scrollWidth <= body.clientWidth && footer.bottom <= window.innerHeight &&
            el.querySelector('input[type=datetime-local]').getBoundingClientRect().bottom <= footer.top
        }))
        await page.setViewportSize({width:1560,height:890})
        await setAliases(page,originalColors)
        assert.equal(await tasks.getByRole('combobox').count(),1)
        assert.equal(await button('填写表单').count(),0)
        assert.ok(await button('核对授权').isDisabled())
        await request.fill(strategy)
        assert.ok(await button('核对授权').isEnabled())
        await tasks.getByLabel('执行方式').selectOption('once')
        await tasks.getByLabel('本地日期和时间').waitFor()
        assert.deepEqual(commands,[])
        await button('核对授权').click()
        await tasks.getByText(/仅执行一轮/).waitFor()
        assert.equal(await tasks.locator('.kg-strategy-text').textContent(),strategy)
        assert.equal(await tasks.getByText('名称',{exact:true}).count(),0)
        assert.deepEqual(Object.keys(commands[0].draft).sort(),['at','strategy'])
        await button('返回修改').click()
        assert.equal(await request.inputValue(),strategy)
        assert.equal(await taskName.count(),0)
        await tasks.getByLabel('执行方式').selectOption('repeat')
        assert.equal(await tasks.getByLabel('执行间隔').inputValue(),'15')
        await page.screenshot({path:'.local/dsh-task-strategy.png'})
        await tasks.getByLabel('执行间隔').fill('10080')
        await button('核对授权').click()
        await tasks.getByText(/每 10080 分钟/).waitFor()
        assert.deepEqual(commands[1].draft,{strategy,everyMinutes:10080})
        assert.equal(await tasks.getByText('名称',{exact:true}).count(),0)
        assert.deepEqual(commands.map(c => c.op),['previewAutomation','previewAutomation'])
        await page.screenshot({path:'.local/dsh-task-strategy-review.png'})
        await button('确认授权并创建').click()
        await active('先看猫咪能不能过冬')
        assert.ok(!(await tasks.innerText()).includes('kittensgame'))
        page.off('request',observe)
        assert.equal(commands.at(-1).op,'createAutomation')
        assert.equal(commands.at(-1).draft,undefined)
        if (env.KITTENS_DSH_RECURRENCE === '1') await recurringTasks(page,home,{open,game,agentButton,tasks,button})
        writeFileSync(join(home,'test-run'),'ok')
        const receipt = join(home,'test-delivery')
        for (let i=0;i<200 && !existsSync(receipt);i++) await delay(50)
        assert.equal(readFileSync(receipt,'utf8'),'ok')
        await tasks.getByText(/操作 1 \/ 200/).waitFor()
        await tasks.getByText(/queue:add:buildings:field/).waitFor()
        await button('确认执行一次').waitFor()
        await page.screenshot({path:'.local/dsh-task-approval.png'})
        const editSchedule = async action => {
          const done = join(home,'test-'+action+'-done')
          writeFileSync(join(home,'test-'+action),'ok')
          for (let i=0;i<200 && !existsSync(done);i++) await delay(50)
          assert.equal(readFileSync(done,'utf8'),'ok')
        }
        await button('全部').click()
        await editSchedule('pause')
        await tasks.locator('[data-status=paused]').waitFor()
        await button('确认执行一次').waitFor({state:'detached'})
        await button('恢复').waitFor()
        await editSchedule('resume')
        await active('先看猫咪能不能过冬')
        assert.equal(await button('确认执行一次').count(),0)
        await tasks.getByText(/操作 1 \/ 200/).waitFor()
        await button('已开启').click()
        await button('暂停').click()
        await tasks.getByText('没有已开启的委托').waitFor()
        await button('已暂停').click()
        await button('编辑').click()
        assert.equal(await request.inputValue(),strategy)
        await request.fill('先看猫咪能不能过冬，只采集猫薄荷。')
        await tasks.getByLabel('执行间隔').fill('20')
        await button('核对授权').click()
        await button('确认授权并保存').click()
        await tasks.locator('[data-status=paused]').waitFor()
        await tasks.getByText(/每 20 分钟.*操作 1 \/ 200/).waitFor()
        await button('恢复').click()
        await tasks.getByText('没有已暂停的委托').waitFor()
        await button('全部').click()
        await active('先看猫咪能不能过冬')
        await editSchedule('delete')
        await tasks.getByText(/DSH 任务已删除，授权已撤销/).waitFor()
        await button('删除记录').click()
        await button('确认删除').click()
        await tasks.getByText('暂无委托').waitFor()
        await button('新建').click()
        await request.fill(strategy)
        await tasks.getByLabel('执行间隔').fill('10080')
        await button('核对授权').click()
        await button('确认授权并创建').click()
        await active('先看猫咪能不能过冬')
        await editSchedule('rerun')
        await button('此委托不再允许此操作').click()
        await button('确认执行一次').waitFor({state:'detached'})
        assert.ok(!await tasks.getByRole('alert').count())
        await button('删除').click()
        await tasks.getByRole('checkbox',{name:/保留 DSH 任务/}).check()
        await button('取消委托').click()
        await button('已结束').click()
        await tasks.locator('[data-status=cancelled]').waitFor()
        await button('新建').click()
        assert.equal(await request.inputValue(),'')
        assert.equal(await taskName.count(),0)
        assert.ok(await button('核对授权').isDisabled())
        const paused = join(home,'test-paused')
        for (let i=0;i<100 && !existsSync(paused);i++) await delay(25)
        assert.equal(readFileSync(paused,'utf8'),'ok','Only the matching DSH task must pause when cancelled in-game')
        await tasks.getByLabel('执行方式').selectOption('condition')
        assert.equal(await tasks.getByLabel('执行间隔').count(),0)
        const original = '喵力达到 95% 时打猎，降到 70% 后再监测，两次至少间隔 10 分钟。信仰满时赞美太阳。'
        const revised = '每次喵力满时打猎，信仰满时赞美太阳。'
        const pausedText = '每次喵力满时打猎，木材达到 1000 时合成木梁。'
        const textOnly = async () => {
          assert.equal(await tasks.getByLabel('执行方式').inputValue(),'condition')
          assert.equal(await tasks.locator('input, select, textarea').count(),2)
          assert.doesNotMatch(await tasks.innerText(),/手动设置|触发合并|最低冷却/)
        }
        await request.fill(original)
        await textOnly()
        await button('核对授权').click()
        assert.equal(await tasks.getByText('名称',{exact:true}).count(),0)
        await tasks.getByText(/分别监测各项资源/).waitFor()
        assert.doesNotMatch(await tasks.innerText(),/手动设置|触发合并|最低冷却/)
        await button('确认授权并创建').click()
        await active('喵力达到 95%')
        assert.equal(await button('编辑').count(),1)
        await editSchedule('watch')
        await tasks.getByText(/信仰 满仓 · 监测中/).waitFor()
        await tasks.getByText(/喵力 ≥ 95% · 恢复 ≤ 70% · 冷却 10 分钟/).waitFor()
        await page.screenshot({path:'.local/dsh-task-watch.png'})
        await button('编辑').click()
        await textOnly()
        assert.equal(await request.inputValue(),original)
        await request.fill(revised)
        await tasks.screenshot({path:'.local/dsh-multi-rule.png'})
        await button('核对授权').click()
        await button('确认授权并保存').click()
        await active(revised)
        await button('删除').click()
        await button('返回').click()
        await button('暂停').click()
        await tasks.getByText('没有已开启的委托').waitFor()
        await button('已暂停').click()
        await button('编辑').click()
        await textOnly()
        assert.equal(await request.inputValue(),revised)
        await request.fill(pausedText)
        await button('核对授权').click()
        await button('确认授权并保存').click()
        await button('恢复').waitFor()
        await tasks.getByRole('article').filter({hasText:pausedText}).locator('[data-status=paused]').waitFor()
        await button('删除').click()
        await button('确认删除').click()
        await tasks.getByText('没有已暂停的委托').waitFor()
        await button('全部').click()
        assert.equal(await tasks.getByRole('article').filter({hasText:pausedText}).count(),0)
        assert.equal(await tasks.getByRole('alert').count(),0)
        if (env.KITTENS_DSH_RECURRENCE === '1') await expireTasks(home,tasks,button)
        await page.keyboard.press('Escape')
        console.log('Verified text-only resource creation, active and paused edits, recovery, per-resource cooldown and deletion')
        console.log('Verified automatic DSH task and session titles without a name input')
        console.log('Verified free-form strategy, isolated delivery, gather, approval expiry, pause, resume, deletion, re-creation and cancellation without changing the same-title task')
      }
      await page.locator(field+'[aria-disabled=false]').click()
      await page.mouse.move(90,300)
      await page.locator(field).filter({hasText:'(1)'}).waitFor()
      await page.waitForFunction(() => Number(document.querySelector('.kg-resources tr td:nth-child(2)')?.innerText)>4)
      await page.screenshot({path:'.local/dsh.png'})
      await compact(page)
      await checkBackground(page)
      await page.locator('.kg-log-links small button').first().click()
      await page.locator('.kg-log-links small button').first().filter({hasText:'恢复'}).waitFor()
      await page.locator('.kg-log nav button').nth(1).click()
      await page.locator('.kg-queue select').first().waitFor()
      await page.locator('.kg-enqueue button').click()
      await page.locator('.kg-slot > span').first().hover()
      await page.locator('.kg-tooltip .kg-pair').first().waitFor()
      await page.screenshot({path:'.local/dsh-960-queue.png'})
      await page.locator('.kg-slot [data-change=drop]').click()
      await page.locator('.kg-slot').waitFor({state:'detached'})
      await page.locator('.kg-log nav button').first().click()
      await page.locator('.kg-log-links small button').first().click()
      await page.locator('.kg-log-links small button').first().filter({hasText:'暂停'}).waitFor()
      await checkColumns(page)
      await page.locator('[data-action=gather]').dispatchEvent('keydown',{
        key:'Process', code:'Backquote', keyCode:229, isComposing:true
      })
      await editor.waitFor()
      assert.equal(await editor.innerText(),'draft for B')
      assert.equal(await tab('对话').getAttribute('aria-selected'),'true')
      await page.setViewportSize({width:1560,height:890})
      await open('A')
      await game()
      await page.locator(field).filter({hasText:'(1)'}).waitFor()
      await page.locator('.kg-menu button').nth(1).click()
      await page.locator('.kg-modal').waitFor()
      await page.locator('.kg-modal summary').click()
      const bulletin = page.locator('.kg-modal').getByLabel(/同步官网公告.*Silent Hills/)
      assert.equal(await bulletin.isChecked(),true)
      assert.ok(!existsSync(bulletinPreference))
      assert.equal(bulletinReads(),'GET\n')
      await bulletin.click()
      for (let i=0; i<100 && !existsSync(bulletinPreference); i++) await delay(25)
      assert.deepEqual(JSON.parse(readFileSync(bulletinPreference,'utf8')),{online:false})
      await bulletin.and(page.locator('input:not(:checked)')).waitFor()
      await page.keyboard.press('Backquote')
      await page.locator('.kg-root').waitFor({state:'detached'})
      assert.equal(await tab('对话').getAttribute('aria-selected'),'true')
    })
    assert.ok(existsSync(join(env.DSH_HOME,'dsh-kittens-game/current.json')))
    assert.ok(!existsSync(join(env.DSH_HOME,'dsh-kittens-game/writer.lock')))
    assert.ok(existsSync(join(sourceDirectory(join(env.DSH_HOME,'dsh-kittens-game')),'game.js')),
      'the verified source is cached in the user data directory')
    writeFileSync(join(home,'dsh-kittens-game/supabase.json'),JSON.stringify(testConfig))
    await withPanel(dsh,env,browser,async (page,{open,game,tab}) => {
      const find = sel => page.locator(sel)
      await page.getByRole('tab',{name:'kittens'}).waitFor()
      if (await page.getByText('KG Test B',{exact:true}).count()) await open('B')
      await game()
      await find(field).filter({hasText:'(1)'}).waitFor()
      await page.setViewportSize({width:960,height:608})
      await find('.kg-menu button').nth(1).click()
      await find('.kg-flags').first().waitFor()
      await page.screenshot({path:'.local/dsh-960-options.png'})
      await page.keyboard.press('Shift+KeyV')
      assert.equal(await find('[data-tab=Bonfire][aria-pressed=true]').count(),1)
      await find('.kg-modal summary').click()
      const bulletin = find('.kg-modal').getByLabel(/同步官网公告.*Silent Hills/)
      assert.equal(await bulletin.isChecked(),false,'an explicit opt-out survives a host restart')
      const offline = find('.kg-modal').getByLabel('启用离线进度',{exact:true})
      assert.equal(await offline.isChecked(), false)
      await offline.click()
      await find('.kg-modal label:has(:checked)').filter({hasText:'启用离线进度'}).waitFor()
      await find('.kg-modal summary').click()
      await find('.kg-modal .kg-standard').nth(1).click()
      await find('textarea[aria-label=import]').fill(advancedSave())
      await find('.kg-modal input[type=checkbox]').check()
      await find('.kg-modal .kg-standard').click()
      await find('.kg-modal').waitFor({state:'hidden'})
      const gameDir = join(env.DSH_HOME,'dsh-kittens-game')
      const readSave = name => JSON.parse(readFileSync(join(gameDir,name),'utf8'))
      const beforeImport = readSave('before-change.json')
      const afterImport = readSave('current.json')
      assert.ok(beforeImport.save.length > 100 && afterImport.save.length > 100)
      assert.notEqual(beforeImport.save,afterImport.save)
      console.log('Verified import keeps an independent pre-change backup')
      await find('.kg-tabs button').nth(10).waitFor()
      await find('[data-resource=antimatter] td:nth-child(4)').filter({hasText:'???'}).waitFor()
      await page.setViewportSize({width:1560,height:890})
      await page.mouse.move(95,300)
      await page.waitForTimeout(500)
      await page.screenshot({path:'.local/dsh-late.png'})
      await compact(page,'-late')
      await find('.kg-root[data-adaptive-palette]').waitFor()
      const lightCaret=await assertPaint(find('.kg-stock-tools > button').first(),3)
      await page.emulateMedia({colorScheme:'dark'})
      await page.waitForFunction(()=>document.documentElement.style.colorScheme==='dark')
      const darkCaret=await assertPaint(find('.kg-stock-tools > button').first(),3)
      await page.screenshot({path:'.local/dsh-960-dark.png'})
      const previousTheme=await setAliases(page,mixedAliases)
      await expectBodyColor(page,'rgb(37, 52, 74)')
      await assertPaint(find('[data-tab=Bonfire][aria-pressed=true]'))
      await assertPaint(find('.kg-date > span[aria-label]'))
      await assertPaint(find('[data-link="buildings:mine/off"]').first())
      await find('.kg-menu button').nth(1).click()
      await assertPaint(find('.kg-settings label').first())
      const modal=await assertPaint(find('.kg-modal-heading button').first())
      await page.keyboard.press('Escape')
      await setAliases(page,previousTheme)
      await page.emulateMedia({colorScheme:null})
      console.log('DSH host palettes · stock control light/dark',lightCaret.toFixed(2)+' / '+darkCaret.toFixed(2),
        'mixed modal',modal.toFixed(2))
      await find('[data-resource=unobtainium] td:nth-child(2)').hover()
      await find('.kg-tooltip').filter({hasText:'封顶'}).waitFor()
      await page.screenshot({path:'.local/dsh-960-detail.png'})
      await find('[data-action="buildings:mine"]').hover()
      await find('[data-totals=false]').waitFor()
      const incremental = await find('.kg-tooltip .kg-effects').innerText()
      await page.keyboard.down('Shift')
      await find('[data-totals=true]').waitFor()
      assert.notEqual(await find('.kg-tooltip .kg-effects').innerText(),incremental)
      await page.keyboard.up('Shift')
      await find('[data-totals=false]').waitFor()
      const mine = find('[data-action="buildings:mine"]')
      const original = await mine.innerText()
      await find('[data-link="buildings:mine/off"]').hover()
      await find('[data-link="buildings:mine/off25"]').click()
      await mine.filter({hasText:'/'}).waitFor()
      await find('[data-link="buildings:mine/on"]').hover()
      await find('[data-link="buildings:mine/onAll"]').click()
      await mine.filter({hasText:original}).waitFor()
      await find('[data-link="buildings:mine/off"]').press('ArrowDown')
      assert.equal(await find('[data-link="buildings:mine/off25"]').evaluate(el=>el===document.activeElement),true)
      await page.keyboard.press('Enter')
      await mine.filter({hasText:'/'}).waitFor()
      await find('[data-link="buildings:mine/on"]').hover()
      await find('[data-link="buildings:mine/onAll"]').click()
      await mine.filter({hasText:original}).waitFor()
      const reader = page.getByRole('dialog',{name:'完整说明'})
      if (process.platform === 'darwin') {
        const nativeMenu = await mine.evaluate(el => {
          window.kgTestMenu = null
          el.addEventListener('contextmenu',e => { window.kgTestMenu=[e.button,e.ctrlKey] },{once:true})
          return true
        })
        assert.equal(nativeMenu,true)
        await mine.click({modifiers:['Control']})
        assert.deepEqual(await page.evaluate(()=>window.kgTestMenu),[0,true])
        assert.equal(await reader.count(),0)
        assert.equal(await mine.innerText(),original)
      }
      await mine.click({button:'right'})
      await reader.locator('.kg-effects').waitFor()
      await page.keyboard.press('Escape')
      await reader.waitFor({state:'detached'})
      assert.equal(await mine.innerText(),original)
      const touch = await page.context().newCDPSession(page)
      try {
        await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1})
        const tap = async target => {
          await target.scrollIntoViewIfNeeded()
          const {x,y,width,height}=await target.boundingBox()
          await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x+width/2,y:y+height/2}]})
          await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
        }
        const info = mine.locator('..').locator('.kg-action-detail')
        await tap(info)
        await reader.locator('.kg-effects').waitFor()
        await tap(reader.locator('.kg-modal-heading button'))
        await reader.waitFor({state:'detached'})
        await tap(find('[data-resource=uranium] .kg-res-name button'))
        await reader.locator('.kg-pair').first().waitFor()
        await tap(reader.locator('.kg-modal-heading button'))
        await reader.waitFor({state:'detached'})
        assert.equal(await mine.innerText(),original)
        console.log('Verified installed DSH details · keyboard batch, unmodified right click, two touch readers, no purchases')
      } finally {
        await touch.send('Emulation.setTouchEmulationEnabled',{enabled:false})
        await touch.detach()
      }
      await find('[data-link="buildings:mine/sell"]').click({modifiers:['Shift']})
      const sell = page.getByRole('dialog',{name:'全部出售'})
      await sell.getByRole('button',{name:'取消'}).click()
      await sell.waitFor({state:'detached'})
      assert.equal(await mine.innerText(),original)
      await find('.kg-tabs button').nth(8).click()
      await find('[data-action="challenge:effects"]').click()
      await find('[data-section^="effects-"] .kg-data').first().waitFor()
      await find('.kg-tabs button').nth(7).click()
      await find('[data-link="time:0/toggle0"]').click()
      await find('[data-style="fugit-on"]').waitFor()
      await find('[data-link="time:0/toggle0"]').click()
      await find('[data-style="fugit-off"]').waitFor()
      await page.mouse.move(20,300)
      await page.screenshot({path:'.local/dsh-960-time.png'})
      await find('.kg-tabs button').nth(4).click()
      const elders = find('[data-section="leviathans"] .kg-terms')
      await elders.filter({hasText:'距离离开还有'}).waitFor()
      const price = elders.locator('[title]').filter({hasText:'黑币价格'})
      assert.ok(Number(await price.getAttribute('title')) > 0)
      await elders.scrollIntoViewIfNeeded()
      await checkColumns(page)
      await page.screenshot({path:'.local/dsh-960-trade.png'})
      await find('.kg-expand button').last().click()
      await find('.kg-terms').first().waitFor({state:'detached'})
      await find('.kg-expand button').first().click()
      await find('[data-section=nagas] .kg-terms').waitFor()
      await find('[data-action="embassyButton:zebras"]').click()
      const togglePin = find('[data-link="embassyButton:zebras/pin"]')
      const zebraPin = find('[data-pin="pinned:zebras"]')
      await togglePin.click()
      await zebraPin.locator('svg').nth(1).waitFor()
      assert.deepEqual(await zebraPin.locator('svg').evaluateAll(ns => ns.map(n => n.dataset.icon)),['minerals','iron'])
      await togglePin.click()
      await zebraPin.waitFor({state:'detached'})
      await find('[data-action="tradeBtn:nagas"]').click()
      const log = find('.kg-entries')
      await log.locator('.kg-stamp').first().waitFor()
      await log.locator('.kg-msg').filter({hasText:'商队'}).waitFor()
      const logFilters = find('.kg-log-links > button').nth(1)
      await logFilters.click()
      await find('.kg-filter-list label').filter({hasText:'贸易'}).waitFor()
      await checkColumns(page)
      await page.mouse.move(20,300)
      await page.screenshot({path:'.local/dsh-960-log.png'})
      await logFilters.click()
      await find('.kg-filter-list').waitFor({state:'detached'})
      await find('.kg-log-links > button').first().click()
      await log.locator('.kg-log-row').first().waitFor({state:'detached'})
      await page.keyboard.press('Shift+KeyM')
      await find('[data-section=achievements] .kg-note .kg-stars').filter({hasText:'★'}).waitFor()
      await checkColumns(page)
      await page.screenshot({path:'.local/dsh-960-achievements.png'})
      await find('.kg-award').first().hover()
      assert.ok(await find('.kg-award').first().getAttribute('title'))
      await page.keyboard.press('ArrowRight')
      await find('[data-section=stats1] tr').first().waitFor()
      await checkColumns(page)
      await page.screenshot({path:'.local/dsh-960-stats.png'})
      await page.keyboard.press('Digit2')
      const woodcutter = find('[data-action="job:woodcutter"]')
      const minus = find('[data-link="job:woodcutter/unassignLinks/unassign"]')
      const plus = find('[data-link="job:woodcutter/assignLinks/assign"]')
      const assigned = Number((await woodcutter.innerText()).match(/\((\d+)\)/)?.[1])
      assert.ok(assigned>0)
      for (const [link,count] of [[minus,assigned-1],[plus,assigned]]) {
        const menu = link.locator('xpath=following-sibling::div')
        await link.hover()
        await menu.locator('[data-link$="/unassignAll"],[data-link$="/assignall"]').waitFor()
        await link.click()
        await woodcutter.filter({hasText:'('+count+')'}).waitFor()
        await page.mouse.move(20,300)
        await menu.waitFor({state:'hidden'})
      }
      console.log('DSH Village +/- verified · one kitten per click, All follows hover and closes even after click')
      await find('[data-section=jobs] .kg-heading').click()
      await find('[data-section=jobs] .kg-heading[aria-expanded=false]').waitFor()
      await find('.kg-census [data-filter=job]').selectOption('woodcutter')
      await page.waitForFunction(() => document.querySelector('.kg-pager')?.innerText.includes('1 / 1'))
      assert.ok(await find('.kg-data').count())
      const favorite = find('.kg-kitten [data-control$="/favorite"]').first()
      const was = await favorite.innerText()
      await favorite.press('Space')
      await favorite.filter({hasText:was === '★' ? '☆' : '★'}).waitFor()
      await find('[data-section=census]').evaluate(n => n.scrollIntoView({block:'start'}))
      await checkColumns(page)
      await page.screenshot({path:'.local/dsh-960-census.png'})
      // DSH unmounts this view for another conversation tab. Returning should
      // restore Village and the census filter, not reset to Bonfire.
      await tab('对话').click()
      await find('.kg-root').waitFor({state:'detached'})
      await tab('kittens').click()
      await find('[data-tab=Village][aria-pressed=true]').waitFor()
      await find('.kg-census [data-filter=job]').waitFor()
      assert.equal(await find('.kg-census [data-filter=job]').inputValue(),'woodcutter')
      console.log('DSH chat round-trip keeps the Village tab and its census filter')
      await page.setViewportSize({width:1560,height:890})
      // Navigation follows the shared instance into a different conversation.
      await open('B')
      await tab('kittens').click()
      await find('[data-tab=Village][aria-pressed=true]').waitFor()
      assert.equal(await find('.kg-census [data-filter=job]').inputValue(),'woodcutter')
      await open('A')
      await tab('kittens').click()
      await find('[data-tab=Village][aria-pressed=true]').waitFor()
      assert.equal(await find('.kg-census [data-filter=job]').inputValue(),'woodcutter')
      console.log('DSH conversations share the selected tab and census filter')
      await find('.kg-tabs button').nth(4).click()
      await find('.kg-terms').first().waitFor()
      await page.screenshot({path:'.local/dsh-trade.png'})
      // Last action in this disposable DSH profile. Verify the actual React
      // confirmation flow and that stale reserve actions disappear on reset.
      await page.setViewportSize({width:960,height:608})
      await find('.kg-tabs button').nth(8).click()
      for (const id of ['anarchy', 'winterIsComing']) await find('[data-action="challenge:' + id + '"]').click()
      const apply = find('[data-action="challenge:apply"]')
      await apply.filter({hasText:'2'}).click()
      await find('.kg-modal .kg-standard').first().click()
      await apply.click()
      await find('.kg-modal .kg-standard').last().click()
      await apply.waitFor({state:'detached'})
      await find('[data-tab=Bonfire][aria-pressed=true]').waitFor()
      await find('[data-tab=Challenges]').click()
      await find('[data-section=reserves] .kg-data').first().waitFor()
      assert.equal(await find('[data-action="reserve:claim"]').count(), 0)
      assert.equal(await find('.kg-error').count(), 0)
      await checkColumns(page)
      await page.screenshot({path:'.local/dsh-960-reserves.png'})
      // Check the same positive-day comparison save inside the installed plugin.
      await find('.kg-menu button').nth(1).click()
      await find('.kg-modal .kg-standard').nth(1).click()
      await find('textarea[aria-label=import]').fill(visualRecord(true).save)
      await find('.kg-modal input[type=checkbox]').check()
      await find('.kg-modal .kg-standard').click()
      await find('.kg-modal').waitFor({state:'detached'})
      await find('[data-tab=Bonfire]').click()
      await find('[data-tab=Bonfire][aria-pressed=true]').waitFor()
      await find('[data-resource=catnip] .kg-positive').filter({hasText:/\+\d+%/}).waitFor()
      await find('[data-resource=titanium] .kg-near-full').waitFor()
      await find('[data-resource=catnip] .kg-full').waitFor()
      await checkColumns(page)
      await page.mouse.move(20,300)
      await find('.kg-summary [role=status]').filter({hasText:/./}).waitFor({state:'hidden'})
      await find('.kg-summary [data-alert]').waitFor()
      await page.screenshot({path:'.local/dsh-960-weather.png'})

      const time = new Session(source,{save:advancedSave()})
      let timeSave, solarLabel
      try {
        const {g}=time.runtime
        Object.assign(g.calendar,{year:110,season:0,day:0})
        g.opts.enableRedshift=false;g.time.heat=0
        g.workshop.get('tachyonModerator').researched=true
        Object.assign(g.time.getCFU('blastFurnace'),{heat:250,isAutomationEnabled:false})
        g.science.get('ecology').researched=true
        const pasture=g.bld.get('pasture'), titanium=g.resPool.get('titanium')
        Object.assign(pasture,{stage:0,val:0,on:0,unlocked:true})
        titanium.value=Math.max(titanium.value,1000)
        solarLabel=pasture.stages[1].label
        timeSave=time.record().save
      } finally { time.runtime.dispose() }
      const pause=find('.kg-log-links small button').first()
      if ((await pause.innerText()).includes('暂停')) await pause.click()
      await pause.filter({hasText:'恢复'}).waitFor()
      await find('.kg-menu button').nth(1).click()
      await find('.kg-modal .kg-standard').nth(1).click()
      await find('textarea[aria-label=import]').fill(timeSave)
      await find('.kg-modal input[type=checkbox]').check()
      await find('.kg-modal .kg-standard').click()
      await find('.kg-modal').waitFor({state:'detached'})
      await find('[data-tab=Time]').click()
      const date=find('.kg-date')
      await date.filter({hasText:/\b110\b/}).waitFor()
      const restore = await cloudBackup(page)
      await find('[data-link="chronoforge:1/useAllLink0"]').filter({hasText:'x2'}).click()
      await date.filter({hasText:/\b112\b/}).waitFor()
      assert.equal(await find('.kg-error').count(),0)
      console.log('DSH stored heat batch verified · click x2 and advance exactly two calendar years')
      await find('.kg-menu button').nth(1).click()
      await find('.kg-modal[open]').waitFor()
      await page.keyboard.press('Digit2')
      await find('[data-tab=Village][aria-pressed=true]').waitFor()
      assert.equal(await find('.kg-modal[open]').count(),1)
      await page.keyboard.press('Escape')
      await find('.kg-modal').waitFor({state:'hidden'})
      console.log('DSH Options follows the original Village shortcut while the dialog stays open')
      await find('[data-tab=Bonfire]').click()
      await find('[data-link="buildings:pasture/stageLinks/upgrade/0"]').click()
      const solar=find('[data-action="buildings:pasture"]').filter({hasText:solarLabel})
      await solar.click()
      await solar.filter({hasText:'(1)'}).waitFor()
      assert.equal(await find('.kg-error').count(),0)
      console.log('DSH building stage verified · fresh post-upgrade click purchases one Solar Farm')
      await restore()
      await date.filter({hasText:/\b110\b/}).waitFor()
      for (const [file,year,farms] of [['current.json',110,0],['before-change.json',112,1]]) {
        const copy = new Session(source,readSave(file))
        try {
          assert.equal(copy.runtime.g.calendar.year,year)
          assert.equal(copy.runtime.g.village.getKittens(),902)
          assert.equal(copy.runtime.g.bld.get('pasture').val,farms)
        } finally { copy.runtime.dispose() }
      }
      console.log('DSH cloud restore · local SQL and simulated OAuth · year 110 restored, year 112 and Solar Farm recoverable')
      if (existsSync(join(home,'test-automation'))) {
        if ((await pause.innerText()).includes('恢复')) await pause.click()
        await pause.filter({hasText:'暂停'}).waitFor()
        await mixedResources(home,page)
      }
    })
    assert.equal(bulletinReads(),'GET\n','the opt-out prevents later reads across the restart and imports')
    console.log('Verified bulletin sync defaults on · one mocked request · opt-out persists after DSH restart and imports')
    console.log('Verified DSH Web · native tabs, shared progress, draft, boss key, restart, 960×608, frozen client, import, queue details, shortcuts, panels, trade, census, achievements, stats, multi-challenge reset, weather and both stock warnings')
  } finally { await browser.close() }
}
