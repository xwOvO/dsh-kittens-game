import { randomUUID } from 'node:crypto'
import { boot } from './runtime.js'
import { catalog } from './catalog.js'
import { sortCensus } from './census.js'
import { inventory, settings, snapshot } from './snapshot.js'

const censusLease = 3000

function requireState(ok, reason = '操作已过期或当前不可用') {
  if (!ok) throw new Error(reason)
}

function canPropose(id) {
  return /^(gather|refine|(?:buildings|tech|upgrades|craft|job):[\w-]+)$/.test(id) && id !== 'job:clear'
}

function input(command) {
  return {
    shiftKey: command.shift === true, ctrlKey: command.batch === true,
    metaKey: false, altKey: false, preventDefault() {}, stopPropagation() {}
  }
}

function validatePanels(runtime) {
  for (const { id } of runtime.adapter.tabs()) {
    snapshot(runtime, { tab: id, queue: true, options: true })
  }
}

function queueCommand(g, command) {
  requireState(g.getFeatureFlag('QUEUE'))
  const q = g.time.queue
  if (command.change === 'sort') {
    q.toggleAlphabeticalSort()
    return
  }
  if (command.change === 'add') {
    requireState(q.queueSourcesArr.some(s => s.name === command.type) && q.queueSources[command.type])
    const option = q.getQueueOptions(command.type).find(o => o.name === command.id)
    requireState(option && q.queueLength() < q.cap)
    q.addToQueue(option.name, command.type, option.label, input(command))
    return
  }
  const { index, type, id, count } = command
  const item = q.queueItems[index]
  requireState(Number.isSafeInteger(index) && item?.type === type && item?.name === id && item.value === count)
  switch (command.change) {
    case 'up': return requireState(q.pushFront(index))
    case 'down': return requireState(q.pushBack(index))
    case 'remove': return requireState(q.remove(index, 1))
    case 'drop': return requireState(q.remove(index, item.value))
    default: throw new Error('未知队列操作')
  }
}

function option(runtime, cmd) {
  const { g, adapter } = runtime
  if (cmd.id === 'batchSize') {
    requireState(Number.isInteger(cmd.value) && cmd.value > 0 && cmd.value < 10000)
    g.opts.batchSize = cmd.value
  } else if (cmd.id === 'notation') {
    requireState(adapter.notations.includes(cmd.value))
    g.opts.notation = cmd.value
  } else {
    requireState(typeof cmd.value === 'boolean' && settings(runtime).some(s => s.id === cmd.id))
    g.settings.set(cmd.id, cmd.value)
  }
  g.updateOptionsUI()
}

export class Session {
  constructor(source, record, persist = () => {}) {
    this.source = source
    this.persist = persist
    this.runtime = boot(source, record)
    try {
      validatePanels(this.runtime)
    } catch (error) {
      this.runtime.dispose()
      throw error
    }
    this.lastSaved = record?.timestamp
    this.generation = randomUUID()
    this.revision = 0
    this.censusPanels = new Map()
    this.proposal = null
    this.runtime.signals.saved = false
  }

  record(runtime = this.runtime, data = runtime.serialize()) {
    return {
      timestamp: Date.now(), version: this.source.version.version, digest: this.source.digest,
      language: runtime.language, save: data
    }
  }

  save(data) {
    const record = this.record(this.runtime, data)
    this.persist(record)
    this.lastSaved = record.timestamp
    this.runtime.signals.saved = false
  }

  // Only switch to a replacement after it has loaded, validated and saved.
  replace(save, language, previous) {
    const next = boot(this.source, { save, language })
    try {
      validatePanels(next)
      const record = this.record(next)
      this.persist(record, previous)
      this.lastSaved = record.timestamp
      next.signals.saved = false
    } catch (error) {
      next.dispose()
      throw error
    }
    this.runtime.dispose()
    this.runtime = next
    this.generation = randomUUID()
    this.proposal = null
  }

  sortVisibleCensus(sort) {
    const { g } = this.runtime
    if (!g.villageTab.visible || !g.science.get('civil').researched) return false
    sortCensus(g.village.sim, sort)
    return true
  }

  changeCensus({ censusPanel, open, view }) {
    // A panel ID is local, ephemeral and unrelated to any DSH conversation.
    requireState(typeof censusPanel === 'string' && /^[\w-]{1,64}$/.test(censusPanel) &&
      (open === false || open === true && view.tab === 'Village'))
    this.censusPanels.delete(censusPanel)
    if (!open) return
    const sort = ['favorite','color','variety'].includes(view.sort) ? view.sort : 'exp'
    this.censusPanels.set(censusPanel, { sort, until:Date.now() + censusLease })
    if (this.censusPanels.size > 16) this.censusPanels.delete(this.censusPanels.keys().next().value)
    if (!this.runtime.signals.prompt && this.sortVisibleCensus(sort)) {
      this.revision++
      this.proposal = null
    }
  }

  renewCensus({ censusPanel, view, generation }) {
    if (!censusPanel || view?.tab !== 'Village' || generation !== this.generation) return
    const panel = this.censusPanels.get(censusPanel)
    if (panel) panel.until = Date.now() + censusLease
  }

  refreshCensus() {
    if (!this.runtime.consumeCensusRefresh()) return
    // Reads can renew a lease, but only a real upstream rebuild may change
    // simulation order. The last census explicitly opened or changed wins.
    const now = Date.now()
    let active
    for (const panel of this.censusPanels.values()) if (panel.until > now) active = panel
    if (active) this.sortVisibleCensus(active.sort)
  }

  tick() {
    const rt = this.runtime
    // The Web UI's window.confirm blocks the event loop. A pending prompt
    // therefore freezes production, calendar, scheduled events and undo TTL
    // until it is answered instead of letting ticks run behind the dialog.
    if (rt.signals.prompt) return
    rt.g.tick()
    this.refreshCensus()
    if (rt.signals.reload) this.replace(rt.readSave(), rt.language, this.beforeReset)
    else if (rt.signals.saved) this.save(rt.readSave())
    if (this.proposal && this.proposal.expires <= Date.now()) this.proposal = null
  }

  state(view = {}) {
    const { state } = snapshot(this.runtime, view)
    return { ...state, generation: this.generation, revision: this.revision,
      lastSaved: this.lastSaved, proposal: this.proposal }
  }

  // Host-only API. Automation can recommend one ordinary purchase for manual review.
  inspect(tab) {
    const { g } = this.runtime
    const { page } = catalog(this.runtime, { tab }, canPropose)
    return {
      schema: 1, generation: this.generation, revision: this.revision,
      tab: page.tab, tabs: page.tabs, tick: g.ticks, paused: g.isPaused,
      calendar: { year: g.calendar.year, day: g.calendar.day, season: g.calendar.getCurSeasonTitle() },
      resources: inventory(g),
      choices: page.sections.flatMap(s => s.items).filter(item => canPropose(item.id))
        .map(({ id, label, enabled, prices }) => ({ id, label, enabled, prices }))
    }
  }

  propose(request) {
    const state = this.inspect(request.tab)
    const item = state.choices.find(choice => choice.id === request.id)
    requireState(!this.proposal && !this.runtime.signals.prompt && item?.enabled &&
      state.generation === request.generation && state.revision === request.revision && state.tab === request.tab)
    this.proposal = {
      token: randomUUID(), tab: state.tab, id: item.id, label: item.label, prices: item.prices,
      reason: String(request.reason || '').slice(0, 240), expires: Date.now() + 60_000
    }
    return { pending: true, expires: this.proposal.expires }
  }

  act(cmd, view) {
    const { actions, state } = snapshot(this.runtime, view)
    requireState(state.tab === view.tab || !view.tab)
    const run = actions.get(cmd.id)
    requireState(run)
    const result = run(input(cmd))
    requireState(result?.itemBought !== false || this.runtime.signals.prompt, result?.reason)
  }

  // Mutations are independent of the panel cache. Only an explicit export
  // returns data, which must stay out of all shared snapshots.
  execute(cmd) {
    const { view = {}, op } = cmd
    const rt = this.runtime
    const { g, signals } = rt
    requireState(cmd.generation === this.generation)
    if (cmd.clicks !== undefined) {
      requireState(Number.isSafeInteger(cmd.clicks) && cmd.clicks > 0 && cmd.clicks <= 10000)
      g.stats.getStat('totalClicks').val += cmd.clicks
    }
    // UI-only clicks must not invalidate proposals or execute gameplay.
    if (op === 'clicks') return
    if (op === 'census') return this.changeCensus({ ...cmd, view })
    requireState(!signals.prompt || op === 'answer', '请先处理确认窗口')
    let exported
    switch (op) {
      case 'act': this.act(cmd, view); break
      case 'review': {
        const p = this.proposal
        requireState(p && p.token === cmd.token && p.expires > Date.now())
        this.proposal = null
        if (cmd.accept === true) {
          const item = this.inspect(p.tab).choices.find(c => c.id === p.id)
          requireState(item?.enabled && JSON.stringify(item.prices) === JSON.stringify(p.prices), '价格已变化，请重新生成建议')
          this.act({ id: p.id }, { tab: p.tab })
        }
        break
      }
      case 'pause': g.togglePause(); break
      case 'clear': g.clearLog(); break
      case 'undo': requireState(g.undoChange); g.undo(); break
      case 'save': this.save(); break
      case 'export': exported = rt.exportSave(); break
      case 'import':
        requireState(cmd.confirmed === true && typeof cmd.save === 'string')
        this.replace(cmd.save, rt.language, this.record())
        break
      case 'language':
        requireState(['en', 'zh'].includes(cmd.language))
        this.replace(rt.serialize(), cmd.language)
        break
      case 'filter': {
        const filter = g.console.filters[cmd.id]
        requireState(filter?.unlocked && typeof cmd.enabled === 'boolean')
        filter.enabled = cmd.enabled
        break
      }
      case 'option': option(rt, cmd); break
      case 'queue': queueCommand(g, cmd); break
      case 'reset': g.reset(); break
      case 'wipe': g.wipe(); break
      case 'answer': {
        const prompt = signals.prompt
        requireState(prompt && prompt.id === cmd.id)
        signals.prompt = null
        if (cmd.accept === true) this.beforeReset = this.record()
        prompt.answer(cmd.accept === true, String(cmd.text || '').slice(0, 128))
        break
      }
      default: throw new Error('不支持此操作')
    }
    this.revision++
    if (op !== 'review') this.proposal = null
    if (rt === this.runtime) {
      g.timer.updateScheduledEvents()
      if (!signals.prompt) this.refreshCensus()
      if (signals.reload) this.replace(rt.readSave(), rt.language, this.beforeReset)
      else if (signals.saved) this.save(rt.readSave())
      this.beforeReset = undefined
    }
    return exported
  }

  close() {
    try { this.save() } finally { this.runtime.dispose() }
  }
}
