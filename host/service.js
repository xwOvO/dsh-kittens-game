import { readFile } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { GameError } from '../engine/agent.js'
import { panelRequests } from './panel.js'
import { dataDirectory, releaseExitedWorker, storeAt } from './storage.js'

export const endpoint = 'kittens/run'

export function createService({ dir = dataDirectory(), source, workerFactory, onAutomation, getSchedule } = {}) {
  let css, routes, worker, sequence = 0, closed = false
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
      worker.on('message', ({ seq, error, value, setup, automation, code, bindings }) => {
        if (bindings) { routes = bindings; return }
        if (automation) {
          if (automation.event === 'pause') routes = routes?.filter(r => r.id !== automation.goal.id)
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
        routes = undefined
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
  const automation = (command, owner, args, delivery) => send('automation',{command,owner,args,delivery})
  const panel = panelRequests(getSchedule,automation)
  return {
    // Never expose these private adapters through ctx.kittens or a raw RPC.
    automation,
    bindings() {
      // A reminder can arrive after a restart, before the first panel opens.
      // Only a matching schedule envelope reaches this cold-start read.
      if (!routes) {
        const goals = storeAt(dir).read()?.automation?.goals
        routes = Array.isArray(goals) ? goals.filter(g => g?.status === 'active' && !g.pending) : []
      }
      return routes
    },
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
        const cmd = body.payload
        if (cmd.op === 'stylesheet') {
          css ??= await readFile(new URL('../dist/client.css',import.meta.url),'utf8')
          result = {ok:true,value:css}
        } else if (['automationOptions','previewAutomation','createAutomation'].includes(cmd.op)) {
          if (cmd.clicks) await send('request',{...cmd,op:'clicks'})
          const delegation = await panel(cmd)
          const frame = await send('request',{...cmd,op:'state'})
          result = {ok:true,value:{...frame,delegation}}
        } else result = { ok: true, value: await send('request',cmd) }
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
