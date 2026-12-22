import { existsSync, realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { source, advancedSave } from './source.mjs'
import { Session } from '../engine/session.js'

// The reference game lives only inside an ephemeral, offline browser context.
export async function reference(browser, copy, errors) {
  const origin = 'https://offline.invalid'
  const page = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block' })
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || !url.pathname.startsWith('/web/')) return route.abort()
    const path = join(source.root, url.pathname.slice(5))
    if (!existsSync(path) || !realpathSync(path).startsWith(source.root + sep) || !statSync(path).isFile()) {
      return route.fulfill({ status: 404 })
    }
    return route.fulfill({ path })
  })
  await page.addInitScript(save => {
    if (!localStorage.getItem('com.nuclearunicorn.kittengame.savedata')) {
      if (save != null) localStorage.setItem('com.nuclearunicorn.kittengame.savedata', save)
      localStorage.setItem('com.nuclearunicorn.kittengame.language', 'zh')
    }
  }, copy)
  await page.goto(origin + '/web/index.html')
  return page
}

export async function freezeGame(page) {
  await page.waitForFunction(() => window.game?.worker || window.game?._mainTimer)
  return await page.evaluate(() => {
    game.worker?.terminate()
    clearInterval(game._mainTimer)
    if (!game.ticks) game.tick()
    return game.ticks
  })
}

export function visualRecord(late) {
  const s = new Session(source, late ? { save:advancedSave() } : {})
  try {
    const { g } = s.runtime
    if (!late) {
      for (let i=0; i<12; i++) s.execute({op:'act', id:'gather', generation:s.generation})
    }
    s.tick()
    g.colorScheme = 'default'
    if (late) {
      Object.assign(g.calendar, { day:10, season:0, weather:null })
      const titanium = g.resPool.get('titanium')
      titanium.value = titanium.maxValue * .8
    }
    return s.record()
  } finally { s.runtime.dispose() }
}
