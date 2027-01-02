import { createContext, runInContext } from 'node:vm'
import { playerError } from './errors.js'
import { isLanguage, managers, readLanguage, readLocalBulletin } from './source.js'
import { createAdapter, paneKey } from './adapter.js'
import { sortCensus } from './census.js'

const saveKey = 'com.nuclearunicorn.kittengame.savedata'
const noop = () => {}

// The Web paste box removes whitespace before decoding Base64. Keep the
// payload limit (including on host restarts) without rejecting an otherwise
// valid export merely for excessive paste whitespace. Bound intermediate
// allocation even for a long, invalid or whitespace-only string. Ordinary
// UTF-16 local saves may contain meaningful spaces and take the original path.
const saveLimit = 16_000_000
function boundedSave(text) {
  if (typeof text !== 'string') throw playerError('saveSize')
  if (text.length <= saveLimit) return text
  let count = 0
  const parts = []
  for (let at = 0; at < text.length; at += 64 * 1024) {
    const part = text.slice(at,at+64*1024).replace(/\s/g,'')
    if (!part) continue
    count += part.length
    if (count > saveLimit || /[^A-Za-z0-9+/=]/.test(part)) throw playerError('saveSize')
    parts.push(part)
  }
  return parts.join('')
}

// This runs in the game's realm so array and object prototypes match its managers.
function installPrimitives() {
  const signals = new Map()
  const empty = () => {}
  const copy = value => {
    if (Array.isArray(value)) return value.map(copy)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, copy(child)]))
  }
  globalThis.window = globalThis.self = globalThis
  globalThis.dojo = Object.assign(module.exports(globalThis), {
    version: { minor: 6 }, clone: copy,
    forEach: (list, fn, receiver) => list.forEach(fn, receiver),
    some: (list, fn, receiver) => list.some(fn, receiver),
    hitch: (receiver, method, ...args) => (typeof method === 'string' ? receiver[method] : method).bind(receiver, ...args),
    partial(fn, ...args) { return function (...rest) { return fn.call(this, ...args, ...rest) } },
    subscribe(topic, receiver, method) {
      const fn = method ? this.hitch(receiver, method) : receiver
      if (!signals.has(topic)) signals.set(topic, new Set())
      signals.get(topic).add(fn)
      return () => signals.get(topic).delete(fn)
    },
    unsubscribe(dispose) { dispose?.() },
    publish(topic, args) { for (const fn of signals.get(topic) ?? []) fn(...(args ?? [])) },
    Deferred: class {
      constructor() {
        const promise = new Promise(resolve => { this.callback = resolve })
        this.then = promise.then.bind(promise)
      }
    },
    // Calendar observations and the pause button still write to these handles.
    byId: () => ({}), create: (_, attrs) => ({...attrs}), connect: empty, destroy: empty, empty
  })
  delete globalThis.module
  globalThis.$ = Object.assign(key => i18nLang.msg(key), {
    extend(...args) {
      if (args[0] !== true) return Object.assign(...args)
      const [, target, ...sources] = args
      return Object.assign(target, ...sources.map(copy))
    },
    ajax() {
      const offline = { done: () => offline, fail: () => offline, always: () => offline, then: () => offline }
      return offline
    }
  })
}

// Adapt just the pinned Web request at our jQuery boundary. The original
// timer, fetchBcoinPrice callback, quote cache and save code all run as-is.
function installMarket(ctx, g, readGold, signals) {
  const offline = ctx.$.ajax
  const url = 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd'
  let pending
  ctx.$.ajax = options => {
    if (!readGold || !g.opts.hodl || options?.type !== 'GET' || options.url !== url) return offline()
    if (pending) return pending.request
    const cancel = new AbortController()
    const request = readGold(cancel.signal).then(price => {
      if (cancel.signal.aborted || !g.opts.hodl || price == null) return null
      signals.dirty = true
      return { bitcoin: { usd: price } }
    }).finally(() => {
      if (pending?.cancel === cancel) pending = undefined
    })
    request.done = fn => { request.then(data => { if (data) fn(data) }); return request }
    request.fail = fn => { request.then(data => { if (!data) fn() }); return request }
    pending = { cancel, request }
    return request
  }
  return () => {
    pending?.cancel.abort()
    pending = undefined
  }
}

export function boot(source, { save, language = 'zh', startup = true, bulletins, readGold } = {}) {
  if (!isLanguage(language)) throw playerError('language')
  const timers = new Set()
  const stop = id => { timers.delete(id); clearTimeout(id) }
  const signals = { prompt: null, reload: false, saved: false, serial: 0 }
  const storage = Object.create(null)
  const ctx = createContext({
    module: {}, document: {}, LCstorage: storage, localStorage: storage, KGVersion: source.version,
    location: { hostname: 'offline.invalid', protocol: 'https:', href: '/web/', search: '', reload: () => { signals.reload = true } },
    setTimeout(fn, delay) {
      const id = setTimeout(() => { timers.delete(id); fn() }, delay)
      timers.add(id)
      return id
    },
    clearTimeout: stop,
    console: { log: noop, info: noop, trace: noop, warn: noop, error: noop }
  }, { name: 'local-kittens', codeGeneration: { strings: true, wasm: false } })
  const run = file => runInContext(source.contents.get(file), ctx, { filename: file })
  run('test/declare.js')
  runInContext(`(${installPrimitives.toString()})()`, ctx)
  for (const file of ['lib/lz-string.js', 'config.js', 'i18n.js']) run(file)
  const lang = ctx.i18nLang
  lang.updateLanguage(language)
  const additional = readLanguage(source.root, language)
  const messages = file => {
    const path = 'res/i18n/' + file + '.json'
    return JSON.parse(source.contents.get(path) || additional.get(path) || '{}')
  }
  lang.messages = Object.assign(messages('en'), messages(language), messages('crowdin/' + language))
  // The Japanese hint explicitly names the currency behind the Web feed.
  if (language === 'ja') lang.messages['ui.option.hodl.tip'] = '金のスポット価格（XAU/USD）を使用'
  // Web's native confirm ignores the title. Both dictionaries leave it empty.
  lang.messages['sell.all.confirmation.title'] ||= ['zh', 'zht'].includes(language) ? '全部出售' : 'Sell all'
  for (const file of ['core.js', ...managers, 'game.js']) run(file)

  const g = ctx.game = ctx.gamePage = new ctx.com.nuclearunicorn.game.ui.GamePage()
  const cancelQuote = installMarket(ctx, g, readGold, signals)
  // Refresh on the engine's own clock. A failed fetch is unknown, not an
  // empty bulletin, and preserves the previous successful response.
  let bulletinEpoch = 0
  function applyBulletin(bulletin) {
    if (!bulletin) return
    signals.dirty = true
    const server = g.server
    server.motdTitle = bulletin.title
    server.showMotd = bulletin.show
    server.motdContent = bulletin.content
    if (server.motdContentPrevious !== bulletin.content) {
      server.motdContentPrevious = bulletin.content
      server.motdFreshMessage = true
    }
  }
  g.server.refresh = function () {
    const epoch = ++bulletinEpoch
    if (!bulletins?.online) { applyBulletin(readLocalBulletin(source.root)); return }
    return bulletins.read().then(value => {
      if (epoch === bulletinEpoch && bulletins.online) applyBulletin(value)
    })
  }
  const config = new ctx.classes.KGConfig().statics
  // Web dialogs invoke callbacks with the game window as their receiver.
  // Some reset handlers use both the closed-over game and this.game.
  function dialog(title, text, ok, cancel, input = false) {
    const prompt = signals.prompt = { id: ++signals.serial, title, text, input, after: [],
      answer(accept, value) {
        const result = input ? ok.call(ctx.window, accept ? value : null)
          : (accept ? ok : cancel)?.call(ctx.window)
        // Web confirm() is blocking, so callers continue synchronously after
        // the callback. Run the same continuation hooks once the callback is done.
        for (const hook of prompt.after) hook(accept === true)
        return result
      } }
  }
  // The original Village tab signals real census rebuilds here (e.g. after
  // arrivals and deaths). Let the headless session consume the same signal,
  // without rendering a real panel or replacing an upstream method.
  const censusPanel = g.villageTab.censusPanel = { needsRefresh:false }
  let activeView = { tab:'Bonfire' }
  let adapter, renderingPane
  function refreshView(rebuild = false, censusOnly = false) {
    const refreshed = activeView.tab === 'Village' && (rebuild || censusPanel.needsRefresh)
    if (refreshed) {
      if (activeView.trait && !g.village.traits.some(trait => trait.name === activeView.trait)) activeView.trait = ''
      sortCensus(g.village.sim, activeView.sort)
      censusPanel.needsRefresh = false
    }
    if (activeView.tab === 'Stats') g.statsTab.update()
    if (activeView.tab === 'Religion' && !g.challenges.isActive('atheism')) {
      const sr = g.religion.getRU('solarRevolution')
      sr.calculateEffects(sr, g)
    }
    adapter?.updateView(activeView, rebuild, refreshed, censusOnly)
  }
  const ui = {
    defaultSchemes: ['default', ...config.defaultSchemes], allSchemes: ['default', ...config.schemes],
    setGame(game) { this.game = game },
    confirm: dialog,
    prompt: (title, text, ok) => dialog(title, text, ok, null, true),
    resetConsole() { g.console.resetState() },
    save() { signals.saved = true },
    unlockScheme(name) {
      if (!g.unlockedSchemes.includes(name)) {
        g.unlockedSchemes.push(name)
        g.msg(ctx.$I('opts.theme.unlocked') + ctx.$I('opts.theme.' + name), 'important')
      }
    },
    formatStackRow(label, value) {
      if (!signals.stack) return label + ' ' + value + '\n'
      signals.stack(label,value)
      return '\n' // A nonempty result tells the engine that this stack was shown.
    },
    isEffectMultiplierEnabled: () => !!signals.totals,
    render() { refreshView(true); adapter?.updateBatchAnchors(true,renderingPane) },
    update() { refreshView(); adapter?.updateBatchAnchors(false) },
    // ui.load swaps back to Bonfire when the loaded save hides the current tab.
    load() {
      adapter?.clearRenderedControls()
      if (!g.tabs.some(tab => tab.tabId === activeView.tab && tab.visible)) {
        activeView = { tab: g.tabs[0]?.tabId ?? 'Bonfire' }
      }
    },
    updateOptions() {
      // Both startup and in-page imports rebuild the Web theme selector.
      // Older saves can lack themes that are now available by default.
      if (!g.unlockedSchemes.includes(g.colorScheme) || !ui.allSchemes.includes(g.colorScheme)) g.colorScheme = 'default'
      g.unlockedSchemes = [...new Set([...g.unlockedSchemes, ...ui.defaultSchemes])]
    },
    renderFilters: noop,
    notifyLogEvent: noop, renderConsoleLog: noop, displayAutosave: noop, observeCallback: noop,
    observeClear: noop, checkForUpdates() { signals.checkForUpdates = true }, pulse: noop, updateCalendar: noop
  }
  g.setUI(ui)
  g.telemetry.version = source.version.version
  if (save !== undefined) {
    const candidateText = boundedSave(save)
    if (!candidateText.trim()) throw playerError('saveSize')
    const text = candidateText.replace(/^\uFEFF/, '')
    // Base64 exported by the Web UI may have whitespace inserted during
    // copying. UTF-16 compressed local saves can themselves contain spaces.
    const compact = text.replace(/\s/g, '')
    const candidates = [
      ...(text.trimStart().startsWith('{') ? [text.trim()] : []),
      ...(/^[A-Za-z0-9+/=]+$/.test(compact) ? [compact] : []),
      text, text.replace(/[\r\n\t]/g, '')
    ]
    let decoded = false
    for (const candidate of new Set(candidates)) {
      let parsed
      try { parsed = g._parseLSSaveData(candidate) } catch { continue }
      if (parsed) decoded = true
      if (parsed?.game && Array.isArray(parsed.resources) && parsed.calendar && parsed.village &&
          !(parsed.saveVersion > g.saveVersion)) {
        storage[saveKey] = candidate
        break
      }
    }
    if (!storage[saveKey]) throw playerError(decoded ? 'saveFormat' : 'saveDecode')
  }
  if (g.load() === false || g.currentSaveIsBroken) throw playerError('loadSave')
  if (startup) g.updateKarma()
  g.render()
  const math = runInContext('Math', ctx)
  adapter = createAdapter(ctx, g, config, fn => {
    const random = math.random
    try {
      math.random = Math.random
      return fn()
    } finally { math.random = random }
  })
  adapter.tabs()
  if (startup) {
    g._publish('game/start')
    g.checkEldermass?.()
  }
  // A redshift interval may shatter stored heat, which itself updates the
  // queue and asks for confirmation. Finish that purchase before the *next*
  // explicit queue update, and wait again if that update also opens a prompt.
  let pendingRedshift
  function* redshiftPhases(daysOffset) {
    let events
    if (g.getFeatureFlag('QUEUE_REDSHIFT')) {
      const year = g.calendar.daysPerSeason * g.calendar.seasonsPerYear
      let left = daysOffset
      while (left > 0) {
        const [eta,valid] = g.time.queue.getFirstItemEtaDay()
        const days = valid ? Math.min(left,Math.ceil(Math.max(1,eta)/year)*year) : left
        g.time.applyRedshift(days,true)
        left -= days
        yield
        if (valid) { g.time.queue.update(); yield }
      }
      events = g.calendar.fastForward(daysOffset)
    } else {
      events = g.time.applyRedshift(daysOffset)
      yield
    }
    g.msg(ctx.$I('time.redshift', [daysOffset]) +
      (events ? ' ' + ctx.$I('time.redshift.ext', [g.getDisplayValueExt(events)]) : ''))
  }
  function resumeRedshift() {
    while (pendingRedshift && !signals.prompt) {
      if (pendingRedshift.next().done) pendingRedshift = undefined
    }
  }
  g.time.calculateRedshift = function () {
    const isRedshiftEnabled = this.game.isMobile() ? true : this.game.opts.enableRedshift
    const currentTimestamp = Date.now()
    const delta = isRedshiftEnabled ? currentTimestamp - this.timestamp : 0
    this.timestamp = currentTimestamp
    if (delta <= 0) return
    let daysOffset = Math.round(delta / 2000)
    if (daysOffset < 3) return
    const maxYears = this.game.calendar.year >= 1000 || this.game.resPool.get('paragon').value > 0 ? 40 : 10
    const offset = this.game.calendar.daysPerSeason * this.game.calendar.seasonsPerYear * maxYears
    if (daysOffset > offset) daysOffset = offset
    pendingRedshift = redshiftPhases(daysOffset)
    resumeRedshift()
  }
  // Web confirm blocks its current tick, not just later Worker ticks. The
  // queue can open one either in updateModel's final timer or while Time is
  // shattering/processing offline days. Use the pinned GamePage tick/update
  // order with yields between those phases; all game calculations stay in
  // their original managers. The Web-only FPS timing is not part of the save.
  let pendingTick, timeTail
  const postpone = (owner,key) => {
    const run = owner[key]
    owner[key] = function (...args) {
      if (timeTail && signals.prompt) timeTail.push(() => run.apply(this,args))
      else return run.apply(this,args)
    }
  }
  // Blast Furnace may shatter into a queue prompt in Time.update(), before
  // the remaining forge actions and the redshift call in that same update.
  for (const forge of g.time.chronoforgeUpgrades) if (forge.action) postpone(forge,'action')
  postpone(g.time,'calculateRedshift')

  function* tickPhases() {
    g.timer.updateScheduledEvents()
    if (g.undoChange && --g.undoChange.ttl <= 0) {
      g.undoChange = null
      g._publish('server/undoStateChanged')
    }
    if (g.isPaused) { g.ui.update(); return }
    if (--g.ticksBeforeSave === 0) { g.save(); g.ui.displayAutosave() }
    g.timer.beforeUpdate()
    g.updateModel()
    yield
    if (g.time.isAccelerated && g.ticks % 2 === 0) {
      g.updateModel()
      yield
    }
    const tail = timeTail = []
    try { g.time.update() } finally { timeTail = null }
    yield
    for (const step of tail) { step(); yield }
    g.ui.update()
    g.timer.afterUpdate()
    g.calendar.tick()
    g.ticks++
  }
  function resumeTick() {
    while (pendingTick && !signals.prompt) if (pendingTick.next().done) pendingTick = undefined
  }
  function resumeAfterPrompt() {
    if (signals.prompt) return
    resumeRedshift()
    resumeTick()
  }
  g.tick = () => {
    if (signals.prompt) return
    pendingTick ??= tickPhases()
    resumeTick()
  }
  censusPanel.needsRefresh = false
  return {

    g, ctx, signals, language, source, adapter, cancelQuote, t: ctx.$I, messages: lang.messages,
    get activeView() { return activeView },
    selectView(view, reopen = false, fullRender = false, trackPane = reopen || fullRender) {
      const tab = g.tabs.find(t => t.tabId === view.tab && t.visible)?.tabId ?? 'Bonfire'
      // Only an explicit view event can attach a pane to a different tab.
      if (trackPane) adapter.observePane(view.pane,tab,reopen)
      const next = { tab }
      if (tab === 'Village') {
        next.sort = ['favorite','color','variety'].includes(view.sort) ? view.sort : 'exp'
        next.job = view.job || ''
        next.trait = g.village.traits.some(trait => trait.name === view.trait) ? view.trait : ''
        next.census = view.census || 0
      }
      if (fullRender || reopen || Object.keys(next).some(key => next[key] !== activeView[key])) {
        const censusOnly = !fullRender && !reopen && tab === 'Village' && activeView.tab === tab
        activeView = next
        if (!signals.prompt) {
          if (fullRender) {
            renderingPane = paneKey(view.pane)
            try { g.render() } finally { renderingPane = undefined }
          } else refreshView(true,censusOnly)
        }
        else if (tab === 'Village') censusPanel.needsRefresh = true
        return true
      }
      return false
    },
    importBlob() {
      const data = storage[saveKey]
      return data.startsWith('{') ? g.compressLZData(data) : data
    },
    loadImport(data) {
      cancelQuote()
      let failure
      g._loadSaveJson(data, error => { failure = error })
      if (failure || g.currentSaveIsBroken) throw playerError('importSave')
    },
    readSave: () => storage[saveKey],
    resetCheckpoint() {
      // Reset callbacks change the live game (including reserves and pause)
      // before requesting a reload. Keep a way back if the host can't commit.
      const save = this.checkpoint()
      const previous = storage[saveKey]
      const {isPaused,pauseTimestamp,ticksBeforeSave,undoChange,mobileSaveOnPause} = g
      const {observeBtn,observeRemainingTime} = g.calendar
      const {timestamp,queue} = g.time
      const {alphabeticalSort} = queue
      const furnace = g.time.getCFU('blastFurnace').isAutomationEnabled
      const pending = g.challenges.challenges.filter(c=>c.pending)
      return {save, restore() {
        const reset = signals.saved
        signals.reload = signals.saved = false
        try {
          g.mobileSaveOnPause = mobileSaveOnPause
          if (!reset) return // Wipe only deleted the in-memory storage entry.
          const data = g._parseLSSaveData(save)
          data.time.timestamp = Date.now() // This is not time spent offline.
          storage[saveKey] = JSON.stringify(data)
          if (g.load() === false || g.currentSaveIsBroken) throw playerError('restoreSave')
          Object.assign(g,{isPaused,pauseTimestamp,ticksBeforeSave,undoChange})
          Object.assign(g.calendar,{observeBtn,observeRemainingTime})
          g.time.timestamp = timestamp
          queue.alphabeticalSort = alphabeticalSort
          g.time.getCFU('blastFurnace').isAutomationEnabled = furnace
          for (const challenge of pending) challenge.pending = true
          g.render()
        } finally {
          if (previous === undefined) delete storage[saveKey]
          else storage[saveKey] = previous
        }
      }}
    },
    resumeAfterPrompt,
    finishTickOnClose() {
      // Don't write half of an update or accept an unanswered purchase on
      // shutdown. Finish only the current tick; no blocked ticks run here.
      while (pendingTick && signals.prompt) {
        const prompt = signals.prompt
        signals.prompt = null
        prompt.answer(false,'')
        resumeAfterPrompt()
      }
    },
    serialize({portable = false} = {}) {
      if (g.currentSaveIsBroken) throw playerError('saveDamaged')
      const data = g.save()
      // Web saveExport serializes the full object. Its localStorage writer
      // drops null fields and can use a different compression format.
      return portable ? g.compressLZData(JSON.stringify(data)) : storage[saveKey]
    },
    checkpoint(options) {
      // Backing up a future replacement must neither count as a save nor
      // postpone the next autosave if the replacement is cancelled or fails.
      const { ticksBeforeSave } = g
      const { saved } = signals
      const previous = storage[saveKey]
      try { return this.serialize(options) }
      finally {
        g.ticksBeforeSave = ticksBeforeSave
        signals.saved = saved
        if (previous === undefined) delete storage[saveKey]
        else storage[saveKey] = previous
      }
    },
    exportSave() { return this.serialize({portable:true}) },
    dispose() { bulletinEpoch++; cancelQuote(); for (const id of timers) stop(id) }
  }
}
