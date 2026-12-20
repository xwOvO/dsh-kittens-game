import { Worker } from 'node:worker_threads'
import { dataDirectory } from './storage.js'

export const endpoint = 'kittens/run'

export function createService({ dir = dataDirectory(), workerFactory } = {}) {
  let worker, sequence = 0, closed = false
  const waiting = new Map()
  function fail(error) {
    for (const item of waiting.values()) item.reject(error)
    waiting.clear()
  }
  function send(op, payload) {
    if (closed) return Promise.reject(new Error('插件已关闭'))
    if (!worker) {
      // workerFactory is a test seam for exercising this protocol without a
      // Kittens Game checkout. Production always uses the isolated Worker.
      worker = workerFactory ? workerFactory({ dir }) : new Worker(new URL('./worker.js', import.meta.url), {
        workerData: { dir }, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 256 }
      })
      worker.on('message', ({ seq, error, value, setup }) => {
        const item = waiting.get(seq)
        waiting.delete(seq)
        if (error) item?.reject(Object.assign(new Error(error), { setup }))
        else item?.resolve(value)
      })
      worker.on('error', fail)
      worker.on('exit', () => {
        worker = null
        fail(new Error('游戏线程已退出'))
      })
    }
    const seq = ++sequence
    return new Promise((resolve, reject) => {
      waiting.set(seq, { resolve, reject })
      worker.postMessage({ seq, op, payload })
    })
  }
  return {
    agent: {
      inspect: tab => send('inspect', tab),
      propose: suggestion => send('propose', suggestion)
    },
    async fetch(request) {
      const headers = { 'cache-control': 'no-store' }
      if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        return new Response('Invalid request', { status: 400 })
      }
      let body
      try { body = await request.json() } catch { return new Response('Invalid JSON', { status: 400 }) }
      if (body?.type !== 'client-request' || body.method !== endpoint || typeof body.rpcId !== 'string' ||
          typeof body.payload?.after !== 'string') {
        return new Response('Invalid request', { status: 400 })
      }
      let result
      try {
        result = { ok: true, value: await send('request', body.payload) }
      } catch (error) {
        result = { ok: false, error: { code: 'kittens/request', message: error.message, setup: error.setup } }
      }
      return Response.json({ type: 'server-response', rpcId: body.rpcId, result }, { headers })
    },
    async close() {
      if (closed) return
      closed = true
      if (!worker) return
      await new Promise(resolve => {
        worker.once('exit', resolve)
        worker.postMessage({ op: 'close' })
      })
    }
  }
}
