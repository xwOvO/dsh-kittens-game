import { parentPort, workerData } from 'node:worker_threads'
import { Session } from '../engine/session.js'
import { storeAt } from './storage.js'
import { commit, gameRoot, prepareSource } from './upstream.js'
import { createUpdates } from './updates.js'

const store = storeAt(workerData.dir)
const shutdown = new AbortController()
let timer, session, fatal, updates, starting
async function start() {
  try { store.lock() } catch (error) {
    if (error.code === 'EEXIST') throw new Error('另一实例正在使用这份存档，请先关闭该实例')
    throw error
  }
  try {
    const source = await prepareSource(shutdown.signal).catch(error => {
      error.setup = { directory: gameRoot, commit }
      throw error
    })
    shutdown.signal.throwIfAborted()
    session = new Session(source, store.read(), (record, previous) => store.commit(record, previous))
    updates = createUpdates(session)
    timer = setInterval(() => {
      try {
        session.tick()
        updates.advance()
      } catch (error) {
        clearInterval(timer)
        fatal = error
      }
    }, 1000 / session.runtime.g.ticksPerSecond)
  } catch (error) {
    session?.runtime.dispose()
    session = null
    store.unlock()
    throw error
  }
}

parentPort.on('message', async ({ seq, op, payload }) => {
  try {
    if (op === 'close') {
      shutdown.abort()
      if (starting) await starting.catch(() => {})
      clearInterval(timer)
      try {
        if (session && !fatal) session.close()
      } finally {
        store.unlock()
        parentPort.close()
      }
      return
    }
    if (fatal) throw fatal
    if (!session) {
      // Concurrent panels share one download and one session. A failed
      // attempt releases the lock so the next request can retry.
      starting ??= start().finally(() => { starting = undefined })
      await starting
    }
    let value
    switch (op) {
      case 'request':
        session.renewCensus(payload)
        value = updates.request(payload)
        break
      case 'inspect': value = session.inspect(payload); break
      case 'propose':
        value = session.propose(payload)
        updates.advance()
        break
      default: throw new Error('未知的宿主操作')
    }
    parentPort.postMessage({ seq, value })
  } catch (error) {
    parentPort.postMessage({ seq, error: error.message || String(error), setup: error.setup })
  }
})
