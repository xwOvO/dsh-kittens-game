import { Worker } from 'node:worker_threads'
import { GameError } from '../engine/agent.js'
import { dataDirectory, releaseExitedWorker } from './storage.js'

export const endpoint = 'kittens/run'

export function createService({ dir = dataDirectory(), source, workerFactory, onAutomation } = {}) {
  let worker, sequence = 0, closed = false
  const waiting = new Map()
  function fail(error) {
    for (const item of waiting.values()) item.reject(error)
    waiting.clear()
  }
  function send(op, payload) {
    if (closed) return Promise.reject(new Error('插件已关闭'))
    if (!worker) {
      // Resolve paths in the host. The game needs neither DSH's environment
      // (which can contain provider credentials) nor its Node startup flags.
      const options = { workerData:{dir,source}, env:{}, execArgv:[], resourceLimits:{maxOldGenerationSizeMb:256} }
      worker = workerFactory ? workerFactory(options) : new Worker(new URL('./worker.js', import.meta.url),options)
      worker.on('message', ({ seq, error, value, setup, automation, code }) => {
        if (automation) {
          if (!closed) onAutomation?.(automation)
          return
        }
        const item = waiting.get(seq)
        waiting.delete(seq)
        if (error) item?.reject(code ? new GameError(code) : Object.assign(new Error(error), {setup}))
        else item?.resolve(value)
      })
      worker.on('error', () => fail(new Error('游戏线程异常退出')))
      const id = worker.threadId // becomes -1 on exit
      worker.on('exit', () => {
        try { releaseExitedWorker(dir,id) }
        catch { console.warn('游戏线程退出后无法清理存档锁') }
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
    // Only used by the local DSH tool adapter, never provided on ctx.kittens.
    automation: (command, owner, args, delivery) => send('automation',{command,owner,args,delivery}),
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
        // DSH's Connection envelope validates `error.details` as an object and
        // drops every other failure field. Recovery information must live in
        // details so the client can still offer the retry, ZIP and folder help.
        result = { ok: false, error: { code: 'kittens/request', message: error.message, details: { setup: error.setup } } }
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
