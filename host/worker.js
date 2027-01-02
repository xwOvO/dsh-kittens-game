import { parentPort, workerData } from 'node:worker_threads'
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
let lastVersionCheck = 0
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
    publishBindings()
    session.automation.connect((event,goal,previous) => {
      if (!shutdown.signal.aborted) parentPort.postMessage({automation:{event,goal,previous}})
    })
    cloud = createCloud({session,dir:workerData.dir,signal:shutdown.signal,changed:() => updates.advance()})
    updates = createUpdates(session, cloud)
    firstTick = Promise.withResolvers()
    timer = setInterval(() => {
      try {
        session.tick()
        cloud.tick()
        updateNotice()
        updates.advance()
      } catch (error) {
        clearInterval(timer)
        fatal = error
      }
      firstTick.resolve()
      if (!fatal && !cloud.state().busy && session.automation.goals.length) {
        try { session.automation.observe() }
        catch { console.warn('Kittens · 检查委托状态失败，请核对本地存档。') }
      }
    }, 1000 / session.runtime.g.ticksPerSecond)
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
      firstTick?.resolve()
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
        // A cold game initializes capacities and offline production on tick 1.
        await firstTick.promise
        shutdown.signal.throwIfAborted()
        if (fatal) throw fatal
        try {
          value = session.automation.request(payload,cloud.state().busy)
        } finally {
          if (['bind','amend','watch'].includes(payload.command)) publishBindings()
          updates.advance()
        }
        break
      case 'request':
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
  }
})
