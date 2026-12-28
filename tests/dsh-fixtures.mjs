// Test-only Cordis entry for synthetic, local histories. Nothing wakes a
// model. This file is excluded from the distributed plugin.
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { offlineWorkerArgs } from './offline-worker.mjs'

export const inject = ['agents','workspaceRegistry','sessionTitle','agentDefaultModel']

function isolateGameWorker(home) {
  // Scope the wrapper to the installed test plugin. The DSH web client runs
  // the original bundle and RPC/Worker code, with no outbound fetches.
  const threads = createRequire(import.meta.url)('node:worker_threads')
  const NativeWorker = threads.Worker
  const dir = resolve(home,'dsh-kittens-game')
  threads.Worker = class extends NativeWorker {
    constructor(entry, options) {
      if (entry instanceof URL && entry.pathname.endsWith('/dsh-kittens-game/host/worker.js') &&
          resolve(options?.workerData?.dir || '.') === dir) {
        super(...offlineWorkerArgs(entry, options, join(home,'test-bulletin-reads')))
      } else super(entry,options)
    }
  }
  syncBuiltinESMExports()
  return () => { threads.Worker = NativeWorker; syncBuiltinESMExports() }
}

export function apply(ctx) {
  const home = process.env.DSH_HOME
  if (!home || !basename(home).startsWith('dsh-kittens-game-host-') ||
      resolve(process.env.KITTENS_TEST_HOME || '.') !== resolve(home)) throw new Error('Requires an isolated test profile')
  const stop = join(home,'test-stop')
  const ready = join(home,'test-ready')
  ctx.effect(() => {
    const restoreGameWorker = isolateGameWorker(home)
    const timer = setInterval(() => {
      if (existsSync(stop)) {
        unlinkSync(stop)
        process.emit('SIGINT')
      }
    },100)
    return () => { clearInterval(timer); restoreGameWorker() }
  })
  if (existsSync(ready)) return
  // Approve exactly one synthetic test call inside this temporary profile.
  // The weekly task is cancelled from the game before it can wake a model.
  const grant = randomUUID()
  let pendingTask
  ctx.on('approval/request',async (request,next) => {
    if (request.callId === grant && request.toolName === 'kittens_goal') return 'allowed-once'
    return next()
  },{prepend:true})
  ctx.on('schedule/changed',async () => {
    if (!pendingTask) return
    const row = await ctx.get('schedule').view({id:pendingTask})
    if (row.status === 'paused') writeFileSync(join(home,'test-paused'),'ok')
  })
  async function seed() {
    // Read registry metadata, never send a prompt to an ordinary session.
    const presets = ctx.get('agentPresets'), skills = ctx.get('skills'), registry = ctx.get('tools')
    if (presets.defaultId === 'kittens') throw new Error('Game preset became the DSH default')
    if (presets.acquireScope) {
      for (const {id,broken} of await presets.list()) {
        if (broken || id === 'kittens') continue
        const lease = await presets.acquireScope(id)
        try {
          const tools = registry.getAll(lease.key)
          const game = await skills.get('kittens-game',{scope:lease.key,cwd:home})
          if (game || tools.some(t => t.name.startsWith('kittens_')) ||
            registry.getRegistration?.('kittens_act',lease.key)) throw new Error('Game visible in ' + id)
        } finally { await lease[Symbol.asyncDispose]() }
      }
    }
    for (const letter of ['A','B']) {
      const cwd = join(home,'kg-project-'+letter)
      mkdirSync(cwd,{recursive:true})
      const workspace = await ctx.workspaceRegistry.create(cwd)
      const {agent} = await ctx.agents.create({
        sessionId:'session-'+randomUUID(), agentOptions:ctx.agentDefaultModel.currentSelection(), meta:{cwd},
        async setup(scope) { await presets.mount(scope,letter === 'A' ? 'kittens' : 'standard') }
      })
      const s = agent.session
      await workspace.attachSession(agent.id)
      s.append('turn/start',{turn:1})
      s.append('step/start',{turn:1,step:1})
      s.append('user/message',{id:randomUUID(),role:'user',source:{kind:'user'},
        content:[{type:'text',text:'Local test '+letter}]},{surfaceOp:'append'})
      const tools = ctx.get('tools')
      if (tools.getAll(agent).some(t => t.name.startsWith('kittens_')) !== (letter === 'A')) {
        throw new Error('Kittens tools must be visible only in the game preset')
      }
      const gameSkill = await skills.get('kittens-game',{scope:agent,cwd})
      if (!!gameSkill !== (letter === 'A')) throw new Error('Game skill leaked or missing')
      if (letter === 'A' && tools?.get && ctx.get('schedule')?.submit) {
        for (const name of ['kittens_inspect','kittens_act','kittens_goal']) {
          if (!tools.get(name,agent)) throw new Error('DSH tool not registered: ' + name)
        }
        const call = async (name,args,id = randomUUID()) => {
          const batch = await tools.execute({agent,signal:AbortSignal.timeout(4000),calls:[{
            id,type:'tool_call',name,arguments:JSON.stringify(args)
          }]})
          const result = batch.results[0].result.value
          if (!result?.ok) throw new Error('DSH ' + name + ' failed ' + result?.code)
          return result.result
        }
        const skill = await tools.execute({agent,signal:AbortSignal.timeout(4000),calls:[{
          id:randomUUID(),type:'tool_call',name:'skill',arguments:JSON.stringify({name:'kittens-game'})
        }]})
        if (!JSON.stringify(skill.results[0].result.value).includes('kittens_goal')) throw new Error('Game skill not loaded')
        const result = await call('kittens_inspect',{target:'tech:rocketry'})
        if (result.target.id !== 'tech:rocketry') throw new Error('DSH inspection failed')
        const goal = await call('kittens_goal',{operation:'create',target:'gather',
          targetValue:200,everyMinutes:10080,maxActions:5},grant)
        pendingTask = goal.scheduleId
        const status = await call('kittens_goal',{operation:'status',goalId:goal.id})
        if (status.schedule !== 'active') throw new Error('DSH task not active')
        // A real open user turn has no schedule receipt, even when the
        // model knows the goal ID and a valid live snapshot.
        const scoped = await call('kittens_inspect',{goalId:goal.id})
        const denied = await call('kittens_act',{goalId:goal.id,id:'gather',snapshot:scoped.snapshot})
          .then(() => false,error => error.message.endsWith('scheduled_turn_required'))
        if (!denied) throw new Error('DSH user turn was not distinguished from a scheduled turn')
        writeFileSync(join(home,'test-automation'),'ok')
      }
      s.append('step/end',{turn:1,step:1})
      s.append('turn/end',{turn:1,reason:{kind:'completed'}})
      ctx.sessionTitle.rename(s,'KG Test '+letter)
      // Stage inputs without calling followup/wake. Check both the native
      // registry and PTC bindings, with a second live viewer throughout.
      if (letter === 'B' && presets.composedPreset && registry.getRegistration && agent.inbox?.append &&
          (await presets.list()).some(row => row.id === 'ptc' && !row.broken)) {
        const other = await ctx.agents.create({
          sessionId:'session-'+randomUUID(),agentOptions:ctx.agentDefaultModel.currentSelection(),meta:{cwd},
          async setup(scope) { await presets.mount(scope,'ptc') }
        })
        const exposed = async (viewer,expected) => {
          const hasSkill = !!(await skills.get('kittens-game',{scope:viewer,cwd}))
          const registered = ['kittens_act','kittens_inspect','kittens_goal'].filter(n => registry.getRegistration(n,viewer))
          if (hasSkill !== expected || registered.length !== (expected ? 3 : 0)) throw new Error('Game turn isolation failed')
        }
        for (const [viewer,peer] of [[agent,other.agent],[other.agent,agent]]) {
          let turn = viewer === agent ? 1 : 0
          for (const [text,expected] of [['帮我发展历法科技',true],['解释火箭发射原理',false]]) {
            viewer.inbox.append('next-turn',{id:randomUUID(),role:'user',source:{kind:'user'},content:[{type:'text',text}]})
            viewer.session.append('turn/start',{turn:++turn})
            await exposed(viewer,expected)
            await exposed(peer,false)
            await exposed(undefined,false)
            viewer.inbox.clear()
            viewer.session.append('turn/end',{turn,reason:{kind:'completed'}})
            await exposed(viewer,false)
          }
        }
        writeFileSync(join(home,'test-game-turns'),'ok')
      }
    }
    writeFileSync(ready,'ok')
  }
  ctx.effect(() => {
    const timer = setTimeout(() => seed().catch(error => writeFileSync(ready,error.message)),700)
    return () => clearTimeout(timer)
  })
}
