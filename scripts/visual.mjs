// Visual/layout test: compare plugin presentation, states and interactions
// against the original UI using copies of one local save. All output is ignored.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { source, root } from '../tests/source.mjs'
import { reference, freezeGame, visualRecord } from '../tests/reference.mjs'
import { launchBrowser } from './platform.mjs'
import { preview } from './dev.mjs'

assert.ok(source, 'Supply a trusted local game via KITTENS_ROOT')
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
  const host = await preview({ root, dir })
  const web = await reference(browser,record.save,errors)
  const ui = await browser.newPage({ locale:'zh-CN', viewport:desktop })
  ui.setDefaultTimeout(5000)
  ui.on('pageerror',e => errors.push(e.message))
  await ui.route('**/*',r => r.request().url().startsWith(host.origin+'/') ? r.continue() : r.abort())
  await ui.addInitScript(() => localStorage.setItem('dsh-kittens-game.theme', JSON.stringify('classic')))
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
        assert.equal(await find('.kg-terms').count(),0)
        assert.equal(await web.locator('.tradeAmount:visible').count(),0)
        await buttons.first().click()
        await web.getByText('全部展开',{exact:true}).click()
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
    assert.equal(await find('.kg-error').count(),0)
    console.log('Late save · keyboard navigation, refund and embassy details, census identities and skills, achievement descriptions, stats cells, trade collapse and queue add/reorder/remove')
  } finally {
    await both(p => p.context().close())
    await host.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
}
try {
  await compare(false)
  await compare(true)
  assert.deepEqual(errors,[])
  console.log('Visual pairs · '+output+' · '+source.version.version+' · '+source.digest.slice(0,12))
} finally { await browser.close() }
