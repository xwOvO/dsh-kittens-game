import { createContext, runInContext } from 'node:vm'
import { managers } from './source.js'
import { createAdapter } from './adapter.js'

const saveKey = 'com.nuclearunicorn.kittengame.savedata'
const noop = () => {}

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

export function boot(source, { save, language = 'zh' } = {}) {
  if (!['zh', 'en'].includes(language)) throw new Error('不支持此语言')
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
    console: { log: noop, info: noop, trace: noop, warn: noop, error: (...args) => { signals.lastError = String(args.join(' ')) } }
  }, { name: 'local-kittens', codeGeneration: { strings: true, wasm: false } })
  const run = file => runInContext(source.contents.get(file), ctx, { filename: file })
  run('test/declare.js')
  runInContext(`(${installPrimitives.toString()})()`, ctx)
  for (const file of ['lib/lz-string.js', 'config.js', 'i18n.js']) run(file)
  const lang = ctx.i18nLang
  lang.updateLanguage(language)
  const messages = file => JSON.parse(source.contents.get('res/i18n/' + file + '.json') || '{}')
  lang.messages = Object.assign(messages('en'), messages(language), messages('crowdin/' + language))
  // Web's native confirm ignores the title. Both dictionaries leave it empty.
  lang.messages['sell.all.confirmation.title'] ||= language === 'en' ? 'Sell all' : '全部出售'
  for (const file of ['core.js', ...managers, 'game.js']) run(file)

  const g = ctx.game = ctx.gamePage = new ctx.com.nuclearunicorn.game.ui.GamePage()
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
  const ui = {
    defaultSchemes: [...config.defaultSchemes], allSchemes: config.schemes,
    setGame(game) { this.game = game },
    confirm: dialog,
    prompt: (title, text, ok) => dialog(title, text, ok, null, true),
    resetConsole() { g.console.resetState() },
    save() { signals.saved = true },
    unlockScheme(name) { if (!g.unlockedSchemes.includes(name)) g.unlockedSchemes.push(name) },
    formatStackRow(label, value) {
      if (!signals.stack) return label + ' ' + value + '\n'
      signals.stack(label,value)
      return '\n' // A nonempty result tells the engine that this stack was shown.
    },
    isEffectMultiplierEnabled: () => !!signals.totals,
    render() { censusPanel.needsRefresh = true },
    update: noop, load: noop, updateOptions: noop, renderFilters: noop,
    notifyLogEvent: noop, renderConsoleLog: noop, displayAutosave: noop, observeCallback: noop,
    observeClear: noop, checkForUpdates: noop, pulse: noop, updateCalendar: noop
  }
  g.setUI(ui)
  g.telemetry.version = source.version.version
  if (save !== undefined) {
    if (typeof save !== 'string' || !save.trim() || save.length > 16_000_000) throw new Error('存档为空或过大')
    const raw = save.trimStart().startsWith('{') ? save.trim() : save.replace(/[\r\n\t]/g, '')
    let parsed
    try { parsed = g._parseLSSaveData(raw) } catch { throw new Error('无法解码原版存档') }
    if (!parsed?.game || !Array.isArray(parsed.resources) || !parsed.calendar || !parsed.village ||
        parsed.saveVersion > g.saveVersion) throw new Error('存档结构不完整或来自更新的引擎')
    storage[saveKey] = raw
  }
  if (g.load() === false || g.currentSaveIsBroken) throw new Error('原版引擎无法载入存档 · ' + (signals.lastError ?? ''))
  g.updateKarma()
  g.render()
  const adapter = createAdapter(ctx, g, config)
  adapter.tabs()
  g._publish('game/start')
  g.checkEldermass?.()
  censusPanel.needsRefresh = false
  return {
    g, ctx, signals, language, source, adapter, t: ctx.$I, messages: lang.messages,
    consumeCensusRefresh() {
      const refresh = censusPanel.needsRefresh
      censusPanel.needsRefresh = false
      return refresh
    },
    readSave: () => storage[saveKey],
    serialize() {
      if (g.currentSaveIsBroken) throw new Error('存档损坏，已停止写入')
      g.save()
      return storage[saveKey]
    },
    exportSave() { return g.compressLZData(JSON.stringify(g.save())) },
    dispose() { for (const id of timers) stop(id) }
  }
}
