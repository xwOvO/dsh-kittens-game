import { randomUUID } from 'node:crypto'
import { playerError } from './errors.js'
import { boot } from './runtime.js'
import { catalog } from './catalog.js'
import { automationPanel, inventory, settings, snapshot } from './snapshot.js'
import { isLanguage } from './source.js'
import { identity } from './census.js'
import { buildingStage, paneKey } from './adapter.js'
import { setChecked } from './definitions.js'
import { Automation } from './automation.js'

function requireState(ok, reason = 'stale') {
  if (!ok) throw playerError(reason)
}

// The Web's rendered side link can show a currently affordable amount yet
// still be bound to its original disabled model. Validate both parts.
const batchIntent = ({quantity,selection}) => JSON.stringify([quantity,selection])

function canPropose(id) {
  return /^(gather|refine|(?:buildings|tech|upgrades|craft|job):[\w-]+)$/.test(id) && id !== 'job:clear'
}

function requireStage(g, name, seen) {
  requireState(buildingStage(g,name) === seen,'stage')
}

function input(command) {
  return {
    shiftKey: command.shift === true,
    ctrlKey: command.ctrl === true,
    metaKey: command.meta === true, altKey: command.alt === true,
    quantity: command.quantity, checked: command.checked, selection: command.selection,
    preventDefault() {}, stopPropagation() {}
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
    setChecked(q.alphabeticalSort,command.checked,() => q.toggleAlphabeticalSort())
    return
  }
  if (command.change === 'add') {
    requireState(q.queueSourcesArr.some(s => s.name === command.type) && q.queueSources[command.type])
    const option = q.getQueueOptions(command.type).find(o => o.name === command.id)
    requireState(option && q.queueLength() < q.cap)
    if (command.type === 'buildings') requireStage(g,option.name,command.stage)
    q.addToQueue(option.name, command.type, option.label, input(command))
    return
  }
  const { index, type, id, count, token } = command
  const item = q.queueItems[index]
  // Distinct groups can have the same name, type and count. Reject a late
  // click if another pane moved the group, rather than editing its neighbor.
  requireState(Number.isSafeInteger(index) && item && typeof item === 'object' &&
    item.type === type && item.name === id && item.value === count && token === identity(item,'queue'))
  switch (command.change) {
    case 'up': return requireState(q.pushFront(index))
    case 'down': return requireState(q.pushBack(index))
    case 'remove': return requireState(q.remove(index, 1))
    case 'drop': return requireState(q.remove(index, item.value))
    default: throw playerError('queue')
  }
}

function option(runtime, cmd) {
  const { g, adapter } = runtime
  if (cmd.id === 'batchSize') {
    requireState(typeof cmd.value === 'number' && Number.isFinite(cmd.value))
    g.opts.batchSize = Math.max(1, Math.min(9999, cmd.value))
  } else if (cmd.id === 'notation') {
    requireState(adapter.notations.includes(cmd.value))
    g.opts.notation = cmd.value
  } else if (cmd.id === 'scheme') {
    requireState(g.ui.allSchemes.includes(cmd.value) && g.unlockedSchemes.includes(cmd.value))
    g.toggleScheme(cmd.value)
    return
  } else if (cmd.id === 'relockSchemes') {
    requireState(cmd.value === true)
    g.unlockedSchemes = [...g.ui.defaultSchemes]
    if (!g.unlockedSchemes.includes(g.colorScheme)) g.colorScheme = 'default'
  } else {
    requireState(typeof cmd.value === 'boolean' && settings(runtime).some(s => s.id === cmd.id))
    g.settings.set(cmd.id, cmd.value)
    if (cmd.id === 'hodl' && !cmd.value) runtime.cancelQuote()
  }
  g.updateOptionsUI()
}

export class Session {
  constructor(source, record, persist = () => {}, bulletins, readGold) {
    this.bulletins = bulletins
    this.readGold = readGold
    this.source = source
    this.persist = persist
    this.runtime = boot(source, {save: record?.save, language: record?.language, bulletins, readGold})
    try {
      validatePanels(this.runtime)
    } catch (error) {
      this.runtime.dispose()
      throw error
    }
    this.lastSaved = record?.timestamp
    this.generation = randomUUID()
    this.pageGeneration = this.generation
    this.revision = 0
    this.proposal = null
    this.backlog = 0
    this.backlogSliceMs = Infinity
    this.quantities = new Map()
    this.navigation = new Map()
    this.automation = new Automation(this,record)
    this.runtime.signals.saved = false
  }

  record(runtime = this.runtime, data = runtime.serialize(), keepGoals = runtime === this.runtime) {
    const automation = keepGoals && this.automation.record()
    return {
      timestamp: Date.now(), version: this.source.version.version, digest: this.source.digest,
      language: runtime.language, save: data, ...(automation && { automation })
    }
  }

  save(data, kind = 'auto') {
    const record = this.record(this.runtime, data)
    this.runtime.signals.saved = false
    try { this.persist(record) }
    catch (error) {
      // A failed local write must not stop the clock or prevent exporting
      // the in-memory game. The next save uses fresh data, never this blob.
      if (!this.saveError) {
        this.saveError = this.runtime.t('save.fail')
        this.runtime.g.msg(this.saveError,'alert')
      }
      if (kind === 'manual' || kind === 'close') throw new Error(this.saveError,{cause:error})
      return
    }
    this.saveError = undefined
    this.lastSaved = record.timestamp
    this.saveKind = kind === 'auto' ? 'auto' : 'manual'
  }

  // Only switch to a replacement after it has loaded, validated and saved.
  replace(save, language, { previous, keepGoals = false } = {}) {
    const next = boot(this.source, { save, language, bulletins:this.bulletins, readGold:this.readGold })
    try {
      validatePanels(next)
      const record = this.record(next, next.readSave() ?? next.serialize(),keepGoals)
      this.persist(record, previous)
      this.saveError = undefined
      this.lastSaved = record.timestamp
      this.saveKind = 'manual'
      next.signals.saved = false
    } catch (error) {
      next.dispose()
      throw error
    }
    this.runtime.dispose()
    this.runtime = next
    if (!keepGoals) this.automation.reset()
    // A Web reload discards the old Worker's queued ticks. Cancelling a
    // prompt or continuing on the same page still drains them as usual.
    this.backlog = 0
    this.generation = randomUUID()
    this.pageGeneration = this.generation
    this.proposal = null
    this.quantities.clear()
  }

  importSave(save) {
    const rt = this.runtime
    const next = boot(this.source, { save, language:rt.language, startup:false, bulletins:this.bulletins, readGold:this.readGold })
    let record
    try {
      validatePanels(next)
      record = this.record(next, next.importBlob())
      this.persist(record, this.record(rt, rt.checkpoint()))
    } catch (error) {
      next.dispose()
      throw error
    }
    // Keep the existing game and its timers when the original importer runs.
    // The isolated load also gives us a recoverable instance if the live
    // page encounters an error after the validated save has been committed.
    const old = rt.g
    const {g} = next
    g.ticks = old.ticks
    g.ticksBeforeSave = old.ticksBeforeSave
    g.isPaused = old.isPaused
    g.pauseTimestamp = old.isPaused ? Date.now() : 0
    for (const [i, handler] of g.timer.handlers.entries()) handler.phase = old.timer.handlers[i].phase
    const messages = structuredClone(old.console.messages)
    const counter = old.console.messageIdCounter
    try {
      rt.loadImport(record.save)
      validatePanels(rt)
      next.dispose()
    } catch {
      for (const message of g.console.messages) {
        message.id = 'consoleMessage_' + (counter + Number(message.id.split('_').at(-1)))
      }
      g.console.messageIdCounter += counter
      g.console.messages.unshift(...messages)
      g.console.messages.splice(0, Math.max(0,g.console.messages.length - g.console.maxMessages))
      g.msg(next.t('save.import.msg'))
      next.selectView(rt.activeView, true)
      rt.dispose()
      this.runtime = next
    }
    this.lastSaved = record.timestamp
    this.saveError = undefined
    this.saveKind = 'manual'
    this.automation.reset()
    this.runtime.signals.saved = false
    this.generation = randomUUID()
    this.proposal = null
    this.quantities.clear()
  }

  tick() {
    // The Web Worker keeps posting ticks while window.confirm blocks the
    // page. New arrivals join the tail while an answer is still catching up.
    if (this.runtime.signals.prompt || this.backlog) { this.backlog++; return }
    this.advance()
  }

  advance() {
    const rt = this.runtime
    rt.g.tick()
    if (rt.signals.reload) this.replace(rt.readSave(), rt.language)
    else if (rt.signals.saved) this.save(rt.readSave())
    if (this.proposal && this.proposal.expires <= Date.now()) this.proposal = null
  }

  get catchingUp() {
    return this.backlog > 0 && !this.runtime.signals.prompt
  }

  drainBacklog(budget = this.backlogSliceMs) {
    if (!this.catchingUp) return
    const end = performance.now() + budget
    // Never yield in the middle of a tick, a save or a prompt callback.
    do {
      this.backlog--
      this.advance()
    } while (this.catchingUp && performance.now() < end)
  }

  state(view = {}) {
    const { state } = snapshot(this.runtime, view)
    if (this.catchingUp) state.catchingUp = this.backlog
    if (state.options && this.bulletins) state.options.onlineBulletin = this.bulletins.online
    if (['Time','Trade','Religion'].includes(state.tab)) {
      // Only a quantity issued to a panel may be used, never an arbitrary batch from
      // a command. Keep a few frames across panes; importing resets them.
      for (const section of state.sections) for (const item of section.items) for (const link of item.links) {
        if (!Object.hasOwn(link,'quantity')) continue
        const key = paneKey(view.pane) + '/' + link.id
        const history = this.quantities.get(key) ?? []
        const token = batchIntent(link)
        const prior = history.indexOf(token)
        if (prior >= 0) history.splice(prior,1)
        history.push(token)
        if (history.length > 12) history.shift()
        this.quantities.delete(key)
        this.quantities.set(key,history)
        if (this.quantities.size > 256) this.quantities.delete(this.quantities.keys().next().value)
      }
    }
    return { ...state, generation: this.generation, pageGeneration:this.pageGeneration, revision: this.revision,
      lastSaved: this.lastSaved, saveKind: this.saveKind, saveError:this.saveError,
      availableUpdate: this.availableUpdate, proposal: this.proposal,
      automation:automationPanel(this.runtime,this.automation) }
  }

  // Host-only API. Automation can recommend one ordinary purchase for manual review.
  inspect(tab, permitted = canPropose, page) {
    const { g } = this.runtime
    page ??= catalog(this.runtime, { tab }, permitted).page
    return {
      schema: 1, generation: this.generation, revision: this.revision,
      tab: page.tab, tabs: page.tabs, tick: g.ticks, paused: g.isPaused,
      calendar: { year: g.calendar.year, day: g.calendar.day, season: g.calendar.getCurSeasonTitle() },
      resources: inventory(g),
      choices: page.sections.flatMap(s => s.items).filter(item => permitted(item.id))
        .map(({ id, label, enabled, prices, stage }) => ({ id, label, enabled, prices, stage }))
    }
  }

  propose(request) {
    requireState(!this.catchingUp,'catchingUp')
    const state = this.inspect(request.tab)
    const item = state.choices.find(choice => choice.id === request.id)
    requireState(!this.proposal && !this.runtime.signals.prompt && item?.enabled &&
      state.generation === request.generation && state.revision === request.revision && state.tab === request.tab)
    this.proposal = {
      token: randomUUID(), tab: state.tab, id: item.id, label: item.label, prices: item.prices, stage:item.stage,
      reason: String(request.reason || '').slice(0, 240), expires: Date.now() + 60_000
    }
    return { pending: true, expires: this.proposal.expires }
  }

  currentView(cmd,view,navigation = false) {
    const pane = paneKey(view.pane)
    if (!pane || cmd.seq === undefined) return true
    requireState(Number.isSafeInteger(cmd.seq) && cmd.seq > 0)
    if (cmd.seq <= (this.navigation.get(pane) ?? 0)) return false
    if (navigation) {
      this.navigation.delete(pane)
      this.navigation.set(pane,cmd.seq)
      if (this.navigation.size > 32) this.navigation.delete(this.navigation.keys().next().value)
    }
    return true
  }

  act(cmd, view, background = false) {
    const { actions, state } = snapshot(this.runtime, view)
    requireState(state.tab === view.tab || !view.tab)
    const run = actions.get(cmd.id)
    requireState(run)
    const knownBatches = this.quantities.get(paneKey(view.pane) + '/' + cmd.id)
    if (cmd.quantity !== undefined || typeof cmd.selection === 'boolean' || knownBatches) {
      const quantity = cmd.quantity
      requireState((quantity === null || Number.isSafeInteger(quantity) && quantity >= 0) &&
        knownBatches?.includes(batchIntent(cmd)),'quantity')
    }
    const [building, link] = cmd.id.split('/')
    if (building.startsWith('buildings:') && link !== 'stageLinks') {
      // The same upstream ID can become an entirely different building. An
      // upgrade/downgrade link already includes its stage in its own ID.
      requireStage(this.runtime.g,building.slice('buildings:'.length),cmd.stage)
    }
    // A delayed click can still be valid, but it must not activate the
    // tab the player has since left or affect its successor's link models.
    if (!background && view.tab && this.currentView(cmd,view)) this.runtime.selectView(view)
    const result = run(input(cmd))
    // A blocked policy only logs a message upstream; it does not fail the click.
    const cappedTears = cmd.id === 'religion:refineBtn' && result?.reason === 'already-bought'
    if (result?.itemBought === false && !this.runtime.signals.prompt && result.reason !== 'blocked' && !cappedTears) {
      throw playerError('stale', result.reason)
    }
  }

  // Mutations are independent of the panel cache. Only an explicit export
  // returns data, which must stay out of all shared snapshots.
  execute(cmd, background = false) {
    const { view = {}, op } = cmd
    const rt = this.runtime
    const { g, signals } = rt
    requireState(cmd.generation === this.generation)
    requireState(!this.catchingUp || op === 'view' || op === 'clicks','catchingUp')
    let clicks = 0
    if (cmd.clicks !== undefined) {
      requireState(Number.isSafeInteger(cmd.clicks) && cmd.clicks > 0 && cmd.clicks <= 10000)
      clicks = cmd.clicks
    }
    const before = cmd.clicksBefore ?? 0
    requireState(Number.isSafeInteger(before) && before >= 0 && before <= clicks)
    if (before) {
      g.stats.getStat('totalClicks').val += before
      clicks -= before
    }
    // The Web counter listens on the document, after the click handler has
    // finished (including any save it made).
    const countClicks = () => { if (clicks) this.runtime.g.stats.getStat('totalClicks').val += clicks }
    // UI-only clicks must not invalidate proposals or execute gameplay.
    if (op === 'clicks') { countClicks(); return }
    if (op === 'view') {
      if (!signals.prompt && !this.catchingUp && this.currentView(cmd,view,true) &&
          rt.selectView(view,cmd.reopen === true,cmd.reopen === 'options',true)) {
        if (rt.activeView.tab === 'Village') {
          this.revision++
          this.proposal = null
        }
      }
      countClicks()
      return
    }
    requireState(!signals.prompt || op === 'answer', 'prompt')
    const resetAction = op === 'reset' || op === 'wipe' ||
      op === 'act' && ['reset:0', 'challenge:apply', 'challenge:ironWill'].includes(cmd.id)
    let exported, beforeReset
    switch (op) {
      case 'act': this.act(cmd, view, background); break
      case 'review': {
        const p = this.proposal
        requireState(p && p.token === cmd.token && p.expires > Date.now())
        this.proposal = null
        if (cmd.accept === true) {
          const item = this.inspect(p.tab).choices.find(c => c.id === p.id)
          requireState(item?.enabled && item.stage === p.stage && JSON.stringify(item.prices) === JSON.stringify(p.prices), 'price')
          this.act({ id:p.id, stage:p.stage }, { tab:p.tab })
        }
        break
      }
      case 'pause': setChecked(g.isPaused,cmd.checked,() => g.togglePause()); break
      case 'clear': g.clearLog(); break
      case 'undo':
        requireState(g.undoChange && cmd.token === identity(g.undoChange,'undo'), 'undo')
        g.undo()
        break
      case 'save': this.save(undefined, 'manual'); break
      case 'export': exported = rt.exportSave(); break
      case 'import':
        requireState(cmd.confirmed === true && typeof cmd.save === 'string')
        requireState(cmd.localRevision === undefined || cmd.localRevision === this.revision,
          'saveChanged')
        this.importSave(cmd.save)
        break
      case 'language':
        requireState(isLanguage(cmd.language))
        if (cmd.language !== rt.language) this.replace(rt.readSave(), cmd.language, { previous:this.record(rt, rt.checkpoint()), keepGoals:true })
        break
      case 'filter': {
        const filter = g.console.filters[cmd.id]
        requireState(filter?.unlocked && typeof cmd.enabled === 'boolean')
        filter.enabled = cmd.enabled
        break
      }
      case 'option':
        if (cmd.id === 'onlineBulletin') {
          requireState(this.bulletins && typeof cmd.value === 'boolean')
          if (this.bulletins.online !== cmd.value) {
            this.bulletins.set(cmd.value)
            // Don't use a local blank bulletin as a fresh online response (or vice versa).
            g.server.motdContent = g.server.motdContentPrevious = g.server.motdTitle = null
            g.server.motdFreshMessage = false
            g.server.refresh()
          }
        } else option(rt, cmd)
        break
      case 'queue': queueCommand(g, cmd); break
      case 'reset': g.reset(); break
      case 'wipe': g.wipe(); break
      case 'answer': {
        const prompt = signals.prompt
        requireState(prompt && prompt.id === cmd.id)
        if (cmd.accept === true && prompt.backupOnAccept) {
          beforeReset = rt.resetCheckpoint()
        }
        signals.prompt = null
        prompt.answer(cmd.accept === true, String(cmd.text || '').slice(0, 128))
        if (signals.prompt && prompt.backupOnAccept) signals.prompt.backupOnAccept = true
        if (!signals.prompt) rt.resumeAfterPrompt()
        break
      }
      default: throw playerError('unsupported')
    }
    this.revision++
    if (op !== 'review') this.proposal = null
    if (rt === this.runtime) {
      if (signals.prompt && resetAction) signals.prompt.backupOnAccept = true
      if (!signals.prompt) {
        g.timer.updateScheduledEvents()
      }
      if (signals.reload) {
        const previous = beforeReset && this.record(rt,beforeReset.save)
        try { this.replace(rt.readSave(),rt.language,{previous}) }
        catch (error) {
          beforeReset?.restore()
          this.drainBacklog()
          throw error
        }
      } else if (signals.saved) this.save(rt.readSave(), op === 'export' ? 'export' : 'manual')
    }
    countClicks()
    this.drainBacklog()
    return exported
  }

  close() {
    try {
      this.drainBacklog(Infinity)
      this.runtime.finishTickOnClose()
      this.save(undefined,'close')
    } finally { this.runtime.dispose() }
  }
}
