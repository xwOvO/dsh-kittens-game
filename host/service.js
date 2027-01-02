import { readFile } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { playerError } from '../engine/errors.js'
import { bindingStatus, GameError, isBound, taskBindings } from '../engine/agent.js'
import { panelRequests } from './panel.js'
import { scheduleSnapshot } from './schedule.js'
import { dataDirectory, releaseExitedWorker, savedAutomation, storeAt } from './storage.js'
import { maxZipBytes } from './zip.js'

export const endpoint = 'kittens/run'

export function createService({ dir = dataDirectory(), source, workerFactory, onAutomation, getSchedule, onBindings } = {}) {
  let css, routes, worker, sequence = 0, closed = false
  let initialized, retry, syncing = Promise.resolve(), ready = false
  let lastSync, changing, changedAgain, editing
  const waiting = new Map()
  function fail(error) {
    for (const item of waiting.values()) item.reject(error)
    waiting.clear()
  }
  function post(op, payload, uiLanguage) {
    if (closed) return Promise.reject(playerError('closed'))
    if (!worker) {
      // Resolve paths in the host. The game needs neither DSH's environment
      // (which can contain provider credentials) nor its Node startup flags.
      const options = { workerData:{dir,source}, env:{}, execArgv:[], resourceLimits:{maxOldGenerationSizeMb:256} }
      worker = workerFactory ? workerFactory(options) : new Worker(new URL('./worker.js', import.meta.url),options)
      worker.on('message', ({ seq, error, value, setup, automation, code, bindings, english, downloadFailed }) => {
        if (bindings) {
          routes = bindings
          if (ready) onBindings?.(routes)
          return
        }
        if (automation) {
          if (automation.event === 'pause' && routes) {
            routes = routes.filter(r => r.id !== automation.goal.id)
            if (ready) onBindings?.(routes)
          }
          if (!closed) onAutomation?.(automation)
          return
        }
        const item = waiting.get(seq)
        waiting.delete(seq)
        if (error) item?.reject(code ? new GameError(code) : Object.assign(new Error(error), {setup,english,downloadFailed}))
        else item?.resolve(value)
      })
      worker.on('error', () => fail(playerError('crash')))
      const id = worker.threadId // becomes -1 on exit
      worker.on('exit', () => {
        try { releaseExitedWorker(dir,id) }
        catch { console.warn('游戏线程退出后无法清理存档锁') }
        routes = undefined
        initialized = undefined
        ready = false
        lastSync = undefined
        syncing = Promise.resolve()
        clearTimeout(retry)
        worker = null
        fail(playerError('stopped'))
      })
    }
    const seq = ++sequence
    return new Promise((resolve, reject) => {
      waiting.set(seq, { resolve, reject })
      worker.postMessage({ seq, op, payload, uiLanguage })
    })
  }
  // DSH emits a global change signal without a task ID. Limit every read
  // to our validated bindings. Only live resource triggers need a running
  // game before the first panel opens.
  // Even overlapping reads must reach the single writer in order.
  async function syncSchedules() {
    // DSH announces its write before edit() resolves. Wait for the matching
    // private grant to commit before comparing the new prompt with the save.
    while (editing) await editing.catch(() => {})
    if (!getSchedule || closed || !routes?.length) return
    const current = worker
    const schedule = getSchedule()
    const reads = Promise.all(routes.map(goal => scheduleSnapshot(schedule,goal)))
    syncing = Promise.all([syncing.catch(() => {}),reads]).then(async ([,rows]) => {
      if (closed || current !== worker) return
      clearTimeout(retry)
      if (schedule && rows.some(row => row.state === 'unavailable')) {
        retry = setTimeout(() => syncSchedules().catch(() => {}),5000).unref()
      }
      if (current) {
        // Only skip an identical, successfully applied projection. Revisions,
        // message IDs and admission floors participate even if status is equal.
        const key = JSON.stringify(rows)
        if (key === lastSync) return
        lastSync = undefined
        await post('schedules',rows)
        if (current === worker) lastSync = key
        return
      }
      // While the game is closed, only update discovery in memory. The
      // single writer rechecks DSH before its first frame or tool call.
      routes = routes.map(goal => {
        const row = rows.find(r => r.id === goal.id && r.owner === goal.owner && r.scheduleId === goal.scheduleId)
        if (!row) return goal
        const status = bindingStatus(row)
        return {...goal,status,revokedMessageId:status === 'paused' ? row.messageId : goal.revokedMessageId}
      }).filter(isBound)
      onBindings?.(routes)
      // Do not wait for initialization inside the sync queue: its first
      // step is another schedule check using the Worker's validated save.
      if (routes.some(g => g.condition === true && g.noticeVersion === 6 && g.status === 'active')) {
        void initialize().catch(() => {
          if (!closed) console.warn('Kittens · 无法启动资源监测，请打开游戏检查存档。')
        })
      }
    })
    return syncing
  }

  // Read the first notification immediately. If more arrive before the
  // refresh settles, read the latest state again before releasing writers.
  function schedulesChanged() {
    if (changing) {
      changedAgain = true
      return changing
    }
    return changing = (async () => {
      try {
        do {
          changedAgain = false
          await syncSchedules()
        } while (changedAgain && !closed)
      } finally { changing = undefined }
    })()
  }

  function initialize(uiLanguage) {
    // Reconcile on first use after a restart, before returning a panel
    // frame or accepting an Agent operation. Do not poll on game ticks.
    if (!initialized) {
      const init = post('init',undefined,uiLanguage).then(syncSchedules).then(() => {
        ready = true
        onBindings?.(routes)
      })
      initialized = init
      init.catch(() => { if (initialized === init) initialized = undefined })
    }
    return initialized
  }

  async function send(op,payload) {
    const uiLanguage = op === 'request' && payload.uiLanguage === 'en' ? 'en' : 'zh'
    if (!getSchedule) return post(op,payload,uiLanguage)
    await initialize(uiLanguage)
    const decision = op === 'request' && ['reviewAutomation','answer'].includes(payload.op)
    if (decision || op === 'automation' && (payload.command === 'preview' ||
        payload.command === 'options' && payload.args.id !== undefined)) await syncSchedules()
    if (decision || op === 'automation' && payload.delivery) {
      // A pause or deletion may have committed while an older read was
      // outstanding. Drain every already announced change before posting
      // the decision or tool call to the single writer.
      let barrier
      do {
        barrier = syncing
        await Promise.all([barrier,changing,editing?.catch(() => {})])
      } while (barrier !== syncing || changing || editing)
    }
    const value = await post(op,payload)
    if (op === 'automation' && payload.command === 'bind') await syncSchedules()
    return value
  }
  const automation = (command, owner, args, delivery) => send('automation',{command,owner,args,delivery})
  async function editGrant(write) {
    // Serialize edits with already started reads. Only use the private
    // worker channel inside this section, so a change callback cannot
    // inadvertently wait on itself.
    while (editing) await editing.catch(() => {})
    const current = worker
    const sendEdit = (command,args) => {
      if (!current || current !== worker) throw new GameError('scope_changed')
      return post('automation',{command,args,owner:'panel'})
    }
    editing = syncing.then(() => write(sendEdit))
    try { return await editing }
    finally {
      editing = undefined
      await syncSchedules()
    }
  }
  const panel = panelRequests(getSchedule,automation,syncSchedules,editGrant)
  return {
    // Never expose these private adapters through ctx.kittens or a raw RPC.
    automation,
    syncSchedules,
    schedulesChanged,
    async restoreSchedules() {
      if (!worker && !routes) {
        const record = await savedAutomation(dir)
        if (!worker && !routes && !closed) routes = taskBindings(record?.goals,{cold:true})
      }
      await syncSchedules()
    },
    bindings() {
      // A verified envelope can arrive while the async startup read runs.
      if (!routes) {
        const goals = storeAt(dir).read()?.automation?.goals
        routes = taskBindings(goals,{cold:true})
      }
      return routes.filter(g => g.status === 'active')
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
        } else if (cmd.op === 'importSource') {
          const {zip, ...view} = cmd
          // This setup operation must run before initialize(), which
          // would try the failing network download again.
          if (typeof zip !== 'string' || !zip.length || zip.length > Math.ceil(maxZipBytes / 3) * 4) {
            throw playerError('zipSize')
          }
          await post('importSource',zip,cmd.uiLanguage === 'en' ? 'en' : 'zh')
          result = {ok:true,value:await send('request',{...view,op:'state'})}
        } else if (['automationOptions','previewAutomation','createAutomation','editAutomation'].includes(cmd.op)) {
          if (cmd.clicks) await send('request',{...cmd,op:'clicks'})
          const delegation = await panel(cmd)
          const frame = await send('request',{...cmd,op:'state'})
          result = {ok:true,value:{...frame,delegation}}
        } else result = { ok: true, value: await send('request',cmd) }
      } catch (error) {
        // DSH's Connection envelope validates `error.details` as an object and
        // drops every other failure field. Recovery information must live in
        // details. Only the pinned revision is needed for the ZIP link.
        const setup = error.setup && {commit:error.setup.commit}
        const message = body.payload.uiLanguage === 'en' && error.english || error.message
        result = { ok: false, error: { code: 'kittens/request', message, details: { setup, downloadFailed:error.downloadFailed } } }
      }
      return Response.json({ type: 'server-response', rpcId: body.rpcId, result }, { headers })
    },
    async close() {
      if (closed) return
      closed = true
      clearTimeout(retry)
      if (!worker) return
      await new Promise(resolve => {
        worker.once('exit', resolve)
        worker.postMessage({ op: 'close' })
      })
    }
  }
}
