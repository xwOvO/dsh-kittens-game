import { parentPort, workerData } from 'node:worker_threads'
import { setTimeout as delay } from 'node:timers/promises'
import { playerError } from '../engine/errors.js'
import { Session } from '../engine/session.js'
import { GameError, taskBindings } from '../engine/agent.js'
import { storeAt } from './storage.js'
import { checkUpstreamVersion, commit, createBulletins, importSourceZip, prepareLanguage, prepareSource, resolveSource } from './upstream.js'
import { createUpdates } from './updates.js'
import { createCloud } from './cloud.js'
import { readGoldPrice } from './market.js'

const store = storeAt(workerData.dir)
const shutdown = new AbortController()
let timer, session, fatal, updates, starting, versionCheck, sourceRoot, cloud, firstTick
let lastVersionCheck = 0, deferredTicks = 0, batch, pump
const languageDownloads = new Map()

function ensureLanguage(language) {
  if (!languageDownloads.has(language)) {
    languageDownloads.set(language, prepareLanguage(shutdown.signal, sourceRoot, language)
      .finally(() => languageDownloads.delete(language)))
  }
  return languageDownloads.get(language)
}

function updateNotice() {
  if (!session.runtime.signals.checkForUpdates) return
  session.runtime.signals.checkForUpdates = false
  const now = Date.now()
  if (versionCheck || now - lastVersionCheck < 5 * 60_000) return
  lastVersionCheck = now
  versionCheck = checkUpstreamVersion(session.source.version.version, shutdown.signal)
    .then(available => {
      if (!shutdown.signal.aborted) {
        session.availableUpdate = available
        updates.advance()
      }
    })
    .catch(() => { /* A network failure must not interrupt local play. */ })
    .finally(() => { versionCheck = undefined })
}

// A paused task stays in the host's watch list, but not in its tool routes.
function publishBindings() {
  parentPort.postMessage({bindings:taskBindings(session.automation.goals)})
}

function failTick(error) {
  clearInterval(timer)
  fatal = error
}

function catchUp() {
  if (pump || fatal || shutdown.signal.aborted || !session?.catchingUp) return
  pump = setImmediate(() => {
    pump = undefined
    try {
      session.drainBacklog()
      updates.advance()
      catchUp()
    } catch (error) { failTick(error) }
  })
}

function tick() {
  // A batch receipt compares resources just before and after its own clicks.
  // Keep clock events in order without including passive income in the diff.
  if (batch) { deferredTicks++; return }
  try {
    updates.tick()
    if (!session.catchingUp) cloud.tick()
    updateNotice()
  } catch (error) { failTick(error) }
  firstTick.resolve()
  if (!fatal && !session.catchingUp && !cloud.state().busy && session.automation.goals.length) {
    try { session.automation.observe() }
    catch { console.warn('Kittens · 检查委托状态失败，请核对本地存档。') }
  }
}

async function start(zip, uiLanguage) {
  try { store.lock() } catch (error) {
    if (error.code === 'EEXIST') throw playerError('busy')
    throw error
  }
  try {
    let record = zip === undefined ? undefined : store.read()
    let source
    try {
      if (zip !== undefined) {
        source = importSourceZip(zip, workerData.dir, record?.language)
      } else {
        source = await (workerData.source
          ? prepareSource(shutdown.signal, workerData.source)
          : resolveSource(shutdown.signal, workerData.dir))
      }
    } catch (error) {
      error.setup = {commit}
      throw error
    }
    sourceRoot = source.root
    shutdown.signal.throwIfAborted()
    if (zip === undefined) record = store.read()
    if (record) await ensureLanguage(record.language).catch(error => {
      error.setup = {commit}
      throw error
    })
    shutdown.signal.throwIfAborted()
    // The host preference only seeds a new game. Never reload an existing
    // game or change its language when another panel connects.
    const initial = record ?? {language:uiLanguage === 'en' ? 'en' : 'zh'}
    session = new Session(source, initial, (record, previous) => store.commit(record, previous),
      createBulletins(store,shutdown.signal), signal => readGoldPrice(AbortSignal.any([shutdown.signal, signal])))
    session.backlogSliceMs = 12
    publishBindings()
    session.automation.connect((event,goal,previous) => {
      if (!shutdown.signal.aborted) parentPort.postMessage({automation:{event,goal,previous}})
    }, () => {
      updates.advance()
      return delay(0)
    })
    cloud = createCloud({session,dir:workerData.dir,signal:shutdown.signal,changed:() => updates.advance()})
    updates = createUpdates(session, cloud)
    firstTick = Promise.withResolvers()
    timer = setInterval(tick, 1000 / session.runtime.g.ticksPerSecond)
  } catch (error) {
    session?.runtime.dispose()
    session = null
    store.unlock()
    throw error
  }
}

parentPort.on('message', async ({ seq, op, payload, uiLanguage }) => {
  try {
    if (op === 'close') {
      shutdown.abort()
      if (starting) await starting.catch(() => {})
      clearInterval(timer)
      clearImmediate(pump)
      firstTick?.resolve()
      if (batch) await batch
      await Promise.allSettled([...languageDownloads.values(), versionCheck])
      try {
        if (session && !fatal) session.close()
      } finally {
        store.unlock()
        parentPort.close()
      }
      return
    }
    if (fatal) throw fatal
    if (op === 'importSource') {
      // Startup and imports share one writer. If a concurrent panel has
      // already started the game, leave the running engine untouched.
      if (starting) await starting.catch(() => {})
      shutdown.signal.throwIfAborted()
      if (!session) {
        starting ??= start(payload,uiLanguage).finally(() => { starting = undefined })
        await starting
      }
      parentPort.postMessage({seq})
      return
    }
    if (!session) {
      // Concurrent panels share one download and one session. A failed
      // attempt releases the lock so the next request can retry.
      starting ??= start(undefined,uiLanguage).finally(() => { starting = undefined })
      await starting
    }
    // A batch owns ordinary writes. Only reads, pause and permission
    // changes can interleave with its independently committed steps.
    if (op === 'automation') await firstTick.promise
    const concurrent = op === 'schedules' || op === 'inspect' ||
      op === 'automation' && ['cancel','list','get','panelBinding'].includes(payload.command) ||
      op === 'request' && ['state','view','clicks','pause','stopAutomation'].includes(payload.op)
    while (batch && !concurrent) await batch
    shutdown.signal.throwIfAborted()
    if (fatal) throw fatal
    let value
    switch (op) {
      case 'init': break // start() published the validated bindings before this reply
      case 'schedules':
        // A private Worker message, never an operation on the client RPC.
        {
          let changed = true
          try { changed = session.automation.reconcile(payload) }
          finally { if (changed) { publishBindings(); updates.advance() } }
        }
        break
      case 'automation':
        try {
          value = session.automation.request(payload,cloud.state().busy)
          if (value instanceof Promise) {
            // Waiters only need the barrier. The initiating RPC owns errors.
            batch = value.catch(() => {})
            try { value = await value }
            finally {
              batch = undefined
              while (deferredTicks && !fatal) { deferredTicks--; tick() }
            }
          }
        } finally {
          if (['bind','amend','watch'].includes(payload.command)) publishBindings()
          updates.advance()
        }
        break
      case 'request':
        if (session.catchingUp && ['reviewAutomation','cloud'].includes(payload.op)) throw playerError('catchingUp')
        if (payload.op === 'reviewAutomation') {
          let error
          try { session.automation.review(payload,cloud.state().busy) }
          catch (cause) { error = cause instanceof GameError ? cause.code : 'game_error' }
          finally { updates.advance() }
          value = {...updates.request({...payload,op:'state'}),delegation:{error}}
          break
        }
        if (payload.op === 'stopAutomation') {
          try { session.automation.stop(payload.id,payload.generation) }
          finally { updates.advance() }
          value = updates.request({...payload,op:'state'})
          break
        }
        if (payload.op === 'cloud') {
          if (payload.clicks) session.execute({...payload,op:'clicks'})
          const extra = await cloud.run(payload)
          shutdown.signal.throwIfAborted()
          value = {...updates.request({...payload,op:'state'}),...extra}
          break
        }
        if (payload.op === 'language' && payload.generation === session.generation && !session.runtime.signals.prompt) {
          await ensureLanguage(payload.language)
          while (batch) await batch
          shutdown.signal.throwIfAborted()
          if (fatal) throw fatal
        }
        value = updates.request(payload)
        break
      case 'inspect': value = session.inspect(payload); break
      case 'propose':
        value = session.propose(payload)
        updates.advance()
        break
      default: throw playerError('hostAction')
    }
    parentPort.postMessage({ seq, value })
  } catch (error) {
    if (op === 'automation') {
      const code = error instanceof GameError ? error.code : 'game_error'
      parentPort.postMessage({seq,error:code,code})
    } else {
      // Node filesystem errors can contain the full cache and staging paths.
      const failure = error.path || error.dest ? playerError('files') : error.message ? error : playerError('failed')
      parentPort.postMessage({seq,error:failure.message,english:failure.english,
        downloadFailed:failure.downloadFailed,setup:error.setup})
    }
  } finally {
    // Also continue after a failed reset restores the old runtime.
    catchUp()
  }
})
