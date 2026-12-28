import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchBrowser } from './platform.mjs'
import { preview } from './dev.mjs'
import { Session } from '../engine/session.js'
import { testConfig } from '../tests/cloud-fixture.mjs'
import { source } from '../tests/source.mjs'

assert.ok(source, 'Place the full pinned Web checkout in kittens/')
const dir = mkdtempSync(join(tmpdir(),'dsh-kittens-cloud-'))
writeFileSync(join(dir,'supabase.json'),JSON.stringify(testConfig))
const host = await preview({dir,source:source.root})
let browser, page
try {
  browser = await launchBrowser()
  const context = await browser.newContext({locale:'zh-CN',viewport:{width:1280,height:720}})
  page = await context.newPage()
  const errors = []
  page.on('pageerror',e => errors.push(e.message))
  page.setDefaultTimeout(8_000)
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin === host.origin) return route.continue()
    if (url.origin === testConfig.url && url.pathname === '/auth/v1/authorize') {
      // Complete the redirect locally without visiting any OAuth provider.
      const target = new URL(url.searchParams.get('redirect_to'))
      assert.equal(target.origin,'http://127.0.0.1:47821')
      target.searchParams.set('code','mock-code')
      const response = await fetch(target,{redirect:'error'})
      assert.ok(response.ok)
      return route.fulfill({body:await response.text()})
    }
    return route.abort()
  })
  await page.goto(host.origin)
  const panel = page.locator('.kg-cloud')
  const click = name => panel.getByRole('button',{name,exact:true}).click()
  const save = name => readFileSync(join(dir,name+'.json'),'utf8')
  const open = () => page.locator('.kg-cloud-button').click()
  const catnip = async () => (await host.agent.inspect('Bonfire')).resources.find(r => r.id === 'catnip').value
  mkdirSync('.local',{recursive:true})
  const shot = name => page.screenshot({path:'.local/cloud-'+name+'.png',clip:{x:0,y:0,width:1280,height:250}})
  await page.locator('[data-action=gather]').click()
  await open()
  await shot('login')
  await click('使用 GitHub 登录')
  await panel.getByText('Player',{exact:false}).first().waitFor()
  await click('创建存档')
  await panel.locator('input:not([type=checkbox])').fill('Main')
  await click('确定')
  await panel.getByText('Main [当前]').waitFor()
  assert.equal(await catnip(),1)
  await panel.getByRole('checkbox').click()
  await panel.locator('input:checked').waitFor()
  // Delay a real refresh reply until a later local action has rendered.
  // The cloud result must neither block that click nor replay the older game.
  const held = Promise.withResolvers()
  const refresh = page.waitForResponse(r => r.url().endsWith('/api/kittens/run') &&
    r.request().postDataJSON().payload.action === 'refresh')
  await page.route('**/api/kittens/run',async route=>{
    if (route.request().postDataJSON().payload.action !== 'refresh') return route.fallback()
    const response=await route.fetch()
    await held.promise
    await route.fulfill({response})
  })
  const stock = page.locator('[data-resource=catnip] .kg-res-name button')
  try {
    await click('同步云存档')
    await panel.locator('fieldset:disabled').waitFor()
    await page.keyboard.press('Escape')
    await panel.waitFor({state:'hidden'})
    await page.locator('[data-action=gather]').click()
    await page.waitForFunction(()=>document.querySelector('[data-resource=catnip] .kg-res-name button')?.title.includes('2 /'))
    assert.equal(await catnip(),2)
  } finally { held.resolve() }
  await refresh
  await open()
  await panel.locator('fieldset:enabled').waitFor()
  assert.match(await stock.getAttribute('title'),/2 \//)
  await click('↑ 保存')
  await click('取消')
  await click('↑ 保存')
  await click('确定')
  await click('..')
  await panel.getByText('v2',{exact:true}).waitFor()
  assert.equal(await catnip(),2)
  await panel.locator('input').fill('Winter')
  await click('改名')
  await panel.getByText('Winter [当前]').waitFor()
  assert.equal(await panel.getByRole('checkbox').isChecked(),true)
  await click('创建存档')
  await panel.locator('input:not([type=checkbox])').fill('Main')
  await click('确定')
  await panel.getByText('Main [当前]').waitFor()
  assert.equal(await panel.getByRole('checkbox').isChecked(),false)
  await shot('online')
  await panel.screenshot({path:'.local/cloud-panel.png'})
  await page.setViewportSize({width:480,height:580})
  await panel.screenshot({path:'.local/cloud-compact.png'})
  assert.ok(await panel.evaluate(p => p.scrollWidth <= p.clientWidth && p.getBoundingClientRect().right <= innerWidth))
  await page.setViewportSize({width:1280,height:720})
  const manage = () => panel.getByRole('button',{name:'..',exact:true}).first().click()
  await manage()
  await click('归档')
  await panel.getByText('Winter [归档]').waitFor()
  await manage()
  await click('取消归档')
  await panel.getByText('Winter',{exact:true}).waitFor()
  await manage()
  await shot('history')
  await panel.locator('tr').filter({hasText:'v1'}).getByRole('button',{name:'↓ 加载'}).click()
  // Prevent the pre-load backup from being committed on disk. The game
  // must remain playable and the same history version must still load.
  const blocker = join(dir,'before-change.json')
  mkdirSync(blocker)
  await click('确定')
  await panel.getByRole('alert').filter({hasText:'已取消加载'}).waitFor()
  assert.equal(await catnip(),2)
  rmdirSync(blocker)
  await click('确定')
  await panel.getByText('创建存档').waitFor()
  assert.equal(await catnip(),1)
  assert.equal(await panel.getByRole('checkbox').count(),0)
  const restoredStock = key => {
    const copy = new Session(source,JSON.parse(save(key)))
    try { return copy.runtime.g.resPool.get('catnip').value }
    finally { copy.runtime.dispose() }
  }
  assert.equal(restoredStock('before-change'),2)
  assert.equal(restoredStock('current'),1)
  await panel.getByRole('button',{name:'↓ 加载'}).first().click()
  await click('确定')
  await panel.getByText('Winter [当前]').waitFor()
  assert.equal(await catnip(),2)
  assert.equal(restoredStock('before-change'),1)
  assert.equal(restoredStock('current'),2)
  await click('登出')
  await panel.getByText('使用 GitHub 登录').waitFor()
  for (const key of ['before-change','current']) assert.doesNotMatch(save(key),/fixture-access|fixture-refresh|test-saves/)
  assert.deepEqual(errors,[])
  console.log('Cloud browser checks passed · local OAuth callback, two slots, history, rename, archive, backup and restore')
} catch (error) {
  if (page) console.error((await page.locator('.kg-cloud, .kg-error, .kg-connect').allTextContents()).join(' ').slice(0,400))
  throw error
} finally {
  await browser?.close()
  await host.close()
  rmSync(dir,{recursive:true,force:true})
}
