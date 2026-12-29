// Test-only Cordis entry for synthetic, local histories. Nothing wakes a
// model. This file is excluded from the distributed plugin.
import { existsSync, mkdirSync, writeFileSync, unlinkSync, readFileSync } from 'node:fs'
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
  const presets = ctx.get('agentPresets'), skills = ctx.get('skills'), registry = ctx.get('tools')
  const schedule = ctx.get('schedule')
  let pendingTask, reserved, delivered, ordinary
  ctx.on('schedule/changed',async () => {
    if (!pendingTask) return
    const row = await schedule.view({id:pendingTask})
    if (row.status === 'paused') writeFileSync(join(home,'test-paused'),'ok')
  })
  // Only in the disposable fixture: stage a real DSH delivery in the reserved
  // inbox without waking a model. Replay its turn through the native registry.
  ctx.on('agent/created',({agent}) => {
    if (agent.session.id !== reserved) return
    agent.followup = input => {
      delivered = input
      agent.inbox.append('next-turn',input)
    }
  },{global:true})

  async function exerciseSchedule() {
    const record = JSON.parse(readFileSync(join(home,'dsh-kittens-game/current.json'),'utf8'))
    const {id:goalId,owner,scheduleId,strategy} = record.automation.goals[0]
    if (strategy !== '先看猫咪能不能过冬。\n食物紧张时只采集猫薄荷，库存稳定后再研究火箭科技。') throw new Error('Strategy changed')
    reserved = owner
    pendingTask = scheduleId
    const row = await schedule.view({id:scheduleId})
    if (row.prompt.includes('过冬') || row.title.includes('过冬')) throw new Error('Strategy in scheduler input')
    if (row.target.kind !== 'new_once' || row.target.sessionId !== owner || row.target.create.agentPreset !== 'standard' ||
      row.everySeconds !== 604800 || ctx.agents.get(owner)) throw new Error('Expected a reserved Standard Session')
    const receipt = await schedule.run({id:scheduleId})
    if (!delivered || receipt.lastDelivery?.messageId !== delivered.id ||
      receipt.target.kind !== 'session' || receipt.target.sessionId !== owner) throw new Error('No verified DSH receipt')
    const agent = ctx.agents.get(owner)
    const s = agent.session
    s.append('turn/start',{turn:1})
    s.append('step/start',{turn:1,step:1})
    agent.inbox.clear()
    s.append('user/message',delivered,{surfaceOp:'append'})
    // The real loop admits these as user/message events before a tool call.
    for (const kind of ['runtime-context','skill-catalog']) {
      s.append('user/message',{id:randomUUID(),role:'user',source:{kind},
        content:[{type:'text',text:'Test host context'}]},{surfaceOp:'append'})
    }
    for (const name of ['kittens_inspect','kittens_act','kittens_goal']) {
      if (!registry.getRegistration(name,agent)) throw new Error('Scheduled tool missing: '+name)
      if (registry.getRegistration(name,ordinary)) throw new Error('Ordinary session saw '+name)
    }
    if (await skills.get('kittens-game',{scope:ordinary,cwd:home})) throw new Error('Skill leaked to adjacent chat')
    const call = async (name,args) => {
      const batch = await registry.execute({agent,signal:AbortSignal.timeout(4000),calls:[{
        id:randomUUID(),type:'tool_call',name,arguments:JSON.stringify(args)
      }]})
      return batch.results[0].result.value
    }
    const skill = await call('skill',{name:'kittens-game'})
    if (!JSON.stringify(skill).includes('goal.strategy')) throw new Error('Game skill not loaded')
    const inspect = await call('kittens_inspect',{goalId})
    if (!inspect?.ok || inspect.result.goal.strategy !== strategy || inspect.result.target ||
        !inspect.result.choices.some(c => c.id === 'gather' && c.permitted)) throw new Error('Inspect failed: '+inspect?.code)
    const tree = await call('kittens_inspect',{goalId,catalog:'tech',target:'tech:rocketry'})
    if (tree?.result?.catalog?.['tech:rocketry'] !== '火箭学' || !tree.result.target.unlocksFrom.length) throw new Error('Missing tech data')
    const act = await call('kittens_act',{goalId,snapshot:inspect.result.snapshot,id:'gather'})
    if (!act?.ok || act.result.count !== 1 || !act.result.saved) throw new Error('Scheduled gather failed: '+act?.code)
    s.append('step/end',{turn:1,step:1})
    s.append('turn/end',{turn:1,reason:{kind:'completed'}})
    const released = async () => {
      if (registry.getAll(agent).some(t => t.name.startsWith('kittens_')) ||
          await skills.get('kittens-game',{scope:agent,cwd:home})) throw new Error('Game skill or tools lingered after delivery')
    }
    await released()
    agent.inbox.append('next-turn',{id:randomUUID(),role:'user',source:{kind:'user'},
      content:[{type:'text',text:'能给我讲讲火箭原理吗？'}]})
    s.append('turn/start',{turn:2})
    await released()
    agent.inbox.clear()
    s.append('turn/end',{turn:2,reason:{kind:'completed'}})
    writeFileSync(join(home,'test-delivery'),'ok')
  }

  async function seed() {
    if (presets.defaultId === 'kittens' || (await presets.list?.())?.some(p => p.id === 'kittens')) {
      throw new Error('Unexpected game preset')
    }
    if (presets.acquireScope) {
      for (const {id,broken} of await presets.list()) {
        if (broken) continue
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
        async setup(scope) { await presets.mount(scope,'standard') }
      })
      const s = agent.session
      await workspace.attachSession(agent.id)
      ordinary = agent
      s.append('turn/start',{turn:1})
      s.append('step/start',{turn:1,step:1})
      s.append('user/message',{id:randomUUID(),role:'user',source:{kind:'user'},
        content:[{type:'text',text:'Local test '+letter}]},{surfaceOp:'append'})
      if (registry.getAll(agent).some(t => t.name.startsWith('kittens_')) || await skills.get('kittens-game',{scope:agent,cwd})) {
        throw new Error('Game tools in a user turn')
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
          for (const text of ['帮我发展历法科技','Kittens Game，帮我研究火箭科技','解释火箭发射原理']) {
            viewer.inbox.append('next-turn',{id:randomUUID(),role:'user',source:{kind:'user'},content:[{type:'text',text}]})
            viewer.session.append('turn/start',{turn:++turn})
            await exposed(viewer,false)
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
    if (registry.include && registry.getRegistration && presets.composedPreset && schedule?.submit && schedule.run) {
      writeFileSync(join(home,'test-automation'),'ok')
      const flag = join(home,'test-run')
      ctx.effect(() => {
        const timer = setInterval(() => {
          if (!existsSync(flag)) return
          clearInterval(timer)
          exerciseSchedule().catch(e => writeFileSync(join(home,'test-delivery'),e.message))
        },50)
        return () => clearInterval(timer)
      })
    }
    writeFileSync(ready,'ok')
  }
  ctx.effect(() => {
    const timer = setTimeout(() => seed().catch(error => writeFileSync(ready,error.message)),700)
    return () => clearTimeout(timer)
  })
}
