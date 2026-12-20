import { parentPort, workerData } from 'node:worker_threads'
import { readSource } from '../engine/source.js'
import { Session } from '../engine/session.js'
import { storeAt } from './storage.js'
import { createUpdates } from './updates.js'

const store = storeAt(workerData.dir)
let timer, session, fatal, updates
function start() {
  const pin = workerData.root ? { root: workerData.root } : store.binding()
  const source = readSource(pin.root, pin.digest)
  try {
    store.lock()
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
    if (error.code === 'EEXIST') throw new Error('另一实例正在使用这份存档，请先关闭该实例')
    throw error
  }
}

parentPort.on('message', ({ seq, op, payload }) => {
  try {
    if (op === 'close') {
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
    if (!session) start()
    let value
    switch (op) {
      case 'request': value = updates.request(payload); break
      case 'inspect': value = session.inspect(payload); break
      case 'propose':
        value = session.propose(payload)
        updates.advance()
        break
      default: throw new Error('未知的宿主操作')
    }
    parentPort.postMessage({ seq, value })
  } catch (error) {
    parentPort.postMessage({ seq, error: error.message || String(error) })
  }
})
