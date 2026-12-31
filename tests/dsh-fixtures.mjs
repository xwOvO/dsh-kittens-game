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
  const presets = ctx.get('agentPresets'), skills = ctx.get('skills'), registry = ctx.get('tools')
  const schedule = ctx.get('schedule')
  let pendingTask, reserved, delivered, ordinary, neighborTask, watchingCancel
  ctx.on('schedule/changed',async () => {
    if (!watchingCancel) return
    const row = await schedule.view({id:pendingTask})
    if (row.status === 'paused') {
      const neighbor = await schedule.view({id:neighborTask.id})
      writeFileSync(join(home,'test-paused'),neighbor.status === 'active' && neighbor.updatedAt === neighborTask.updatedAt ?
        'ok' : 'Unexpected change to ordinary schedule')
    }
  })
  // Only in the disposable fixture: stage a real DSH delivery in the reserved
  // inbox without waking a model. Replay its turn through the native registry.
  ctx.on('agent/created',({agent}) => {
    if (existsSync(join(home,'test-timed')) || existsSync(join(home,'test-mixed'))) {
      const record = JSON.parse(readFileSync(join(home,'dsh-kittens-game/current.json'),'utf8'))
      const goal = record.automation?.goals.find(g => g.owner === agent.session.id)
      if (goal && (goal.condition || ['COUNT','UNTIL','EDIT'].includes(goal.strategy))) return timedAgent(agent,goal)
    }
    if (agent.session.id !== reserved) {
      if (!watchingCancel) return
      const record = JSON.parse(readFileSync(join(home,'dsh-kittens-game/current.json'),'utf8'))
      if (!record.automation.goals.some(g => g.condition && g.owner === agent.session.id)) return
      reserved = agent.session.id
    }
    agent.followup = input => {
      delivered = input
      agent.inbox.append('next-turn',input)
    }
  },{global:true})

  const toolsFor = agent => async (name,args) => {
    const batch = await registry.execute({agent,signal:AbortSignal.timeout(4000),calls:[{
      id:randomUUID(),type:'tool_call',name,arguments:JSON.stringify(args)
    }]})
    return batch.results[0].result.value
  }
  if (existsSync(ready)) return

  // Drive real clock deliveries in an isolated host. Only the model is
  // replaced: hold the normal busy slot until its scripted turn ends.
  function timedAgent(agent,goal) {
    const session = agent.session
    let turn = 0
    const flag = suffix => join(home,'test-'+(goal.condition ? 'MIXED' : goal.strategy)+'-'+suffix)
    async function run(input,round) {
      const id = goal.scheduleId
      let row
      for (let i=0;i<100;i++) {
        row = await schedule.view({id})
        if (row.lastDelivery?.messageId === input.id) break
        await new Promise(resolve => setTimeout(resolve,25))
      }
      if (row.lastDelivery?.messageId !== input.id || row.target.sessionId !== session.id ||
          row.status !== (round === 2 ? 'ended' : 'active')) throw new Error('Unexpected timed receipt')
      session.append('turn/start',{turn:round})
      session.append('step/start',{turn:round,step:1})
      agent.inbox.clear()
      session.append('user/message',input,{surfaceOp:'append'})
      const call = toolsFor(agent)
      const goalId = goal.id
      const inspect = await call('kittens_inspect',{goalId})
      if (!inspect?.ok || inspect.result.goal.strategy !== goal.strategy) throw new Error('Timed inspect failed')
      const args = {goalId,snapshot:inspect.result.snapshot,id:'gather'}
      if (goal.condition) {
        if (round !== 1 || !JSON.stringify(input).includes('Initial delivery.') || inspect.result.blocked !== 'watch_required') {
          throw new Error('Expected one setup delivery for the resource description')
        }
        const actions = [{id:'village:huntBtn/allLink0',trigger:'manpower'},
          {id:'religion:praiseBtn',trigger:'faith'},{id:'craft:beam',trigger:'wood'}]
        const watches = actions.map(({trigger,id}) => ({resource:trigger,when:'at_least',amount:1000,target:id.split('/')[0]}))
        const setup = await call('kittens_goal',{goalId,operation:'watch',watches})
        if (setup?.result?.triggered?.join() !== 'manpower,faith,wood') throw new Error('Expected three live resources')
        const quote = setup.result.next
        if (!quote?.snapshot || !actions.every(a => quote.choices.some(c => c.id === a.id && c.enabled))) {
          throw new Error('Missing live quotes on setup')
        }
        const request = {goalId,snapshot:quote.snapshot,actions}
        const act = await call('kittens_act',request)
        if (!act?.ok || act.result.results?.length !== actions.length ||
            !act.result.results.every((r,i) => r.saved && r.id === actions[i].id && r.count === 1)) {
          throw new Error('Missing mixed action: '+(act?.code ?? act?.result?.stopped?.code ?? 'missing receipt'))
        }
        const retry = await call('kittens_act',request)
        if (!retry?.result?.duplicate || retry.result.goal.used !== 3) throw new Error('Mixed delivery replayed')
      } else if (goal.strategy === 'EDIT') {
        writeFileSync(flag('running'),'ok')
        for (let i=0;i<200 && !existsSync(flag('continue'));i++) await new Promise(resolve => setTimeout(resolve,50))
        if (registry.getRegistration('kittens_act',agent)) throw new Error('Running turn kept an edited grant')
      } else {
        const act = await call('kittens_act',args)
        const retry = await call('kittens_act',args)
        if (!act?.ok || act.result.count !== 1 || !retry?.result?.duplicate || retry.result.goal.used !== round) {
          throw new Error('Timed action failed or replayed')
        }
      }
      session.append('step/end',{turn:round,step:1})
      session.append('turn/end',{turn:round,reason:{kind:'completed'}})
    }
    let idle
    agent.followup = input => {
      agent.inbox.append('next-turn',input)
      const round = ++turn
      idle = run(input,round).then(() => writeFileSync(flag(round),'ok'),
        error => writeFileSync(flag(round),error.message))
    }
    agent.whenIdle = () => idle
  }

  async function exerciseSchedule() {
    const record = JSON.parse(readFileSync(join(home,'dsh-kittens-game/current.json'),'utf8'))
    const {id:goalId,owner,scheduleId,strategy} = record.automation.goals[0]
    if (strategy !== '先看猫咪能不能过冬。\n食物紧张时只采集猫薄荷，库存稳定后再研究火箭科技。') throw new Error('Strategy changed')
    reserved = owner
    pendingTask = scheduleId
    const row = await schedule.view({id:scheduleId})
    if (row.title !== 'Kittens · '+goalId.slice(0,8)) throw new Error('Missing generated task name')
    if (row.prompt.includes('过冬') || row.title.includes('过冬')) throw new Error('Strategy in scheduler input')
    if (row.target.kind !== 'new_once' || row.target.sessionId !== owner || row.target.create.agentPreset !== 'standard' ||
      row.everySeconds !== 604800 || ctx.agents.get(owner)) throw new Error('Expected a reserved Standard Session')
    // An unrelated native task deliberately shares the label. No delivery
    // or model will run in this temporary profile.
    neighborTask = await schedule.create({title:row.title,prompt:'An ordinary task about rockets',
      timing:{kind:'every',every_seconds:604800},target:{kind:'new_once',create:{agentPreset:'standard'}}})
    const receipt = await schedule.run({id:scheduleId})
    if (!delivered || receipt.lastDelivery?.messageId !== delivered.id ||
      receipt.target.kind !== 'session' || receipt.target.sessionId !== owner) throw new Error('No verified DSH receipt')
    const agent = ctx.agents.get(owner)
    const s = agent.session
    if (ctx.sessionTitle.get(s)?.title !== row.title) throw new Error('Task and session titles differ')
    const normal = registry.getAll(agent).map(t => t.name).sort()
    const neighbor = registry.getAll(ordinary).map(t => t.name).sort()
    if (normal.length <= 4) throw new Error('No ordinary tools to isolate')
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
    const call = toolsFor(agent)
    const names = registry.getAll(agent).map(t => t.name).sort()
    if (names.join() !== 'kittens_act,kittens_goal,kittens_inspect,skill') throw new Error('Unexpected game tools: '+names.join())
    if (neighbor.join() !== registry.getAll(ordinary).map(t => t.name).sort().join()) throw new Error('Neighbor tools changed')
    for (const name of normal.filter(n => n !== 'skill')) if (registry.get(name,agent)) throw new Error('Tool leak: '+name)
    const skill = await call('skill',{name:'kittens-game'})
    if (!JSON.stringify(skill).includes('goal.strategy')) throw new Error('Game skill not loaded')
    if (registry.getRegistration('kittens_goal',agent).parameters.properties.watches) throw new Error('Unexpected watch parameters')
    const inspect = await call('kittens_inspect',{goalId})
    if (!inspect?.ok || inspect.result.goal.strategy !== strategy || inspect.result.target ||
        !inspect.result.choices.some(c => c.id === 'gather' && c.permitted)) throw new Error('Inspect failed: '+inspect?.code)
    const guide = await call('kittens_inspect',{goalId,guide:'space'})
    if (!guide?.result?.content?.includes('spaceMission:orbitalLaunch')) throw new Error('Guide missing')
    const tree = await call('kittens_inspect',{goalId,catalog:'tech',target:'tech:rocketry'})
    if (tree?.result?.catalog?.['tech:rocketry'] !== '火箭学' || !tree.result.target.unlocksFrom.length) throw new Error('Missing tech data')
    const compact = await call('kittens_inspect',{goalId,targets:['gather','refine']})
    if (!compact?.ok || compact.result.calendar || !compact.result.choices.some(c => c.id === 'gather')) {
      throw new Error('Compact inspection failed: '+compact?.code)
    }
    const batch = await call('kittens_act',{goalId,snapshot:compact.result.snapshot,
      actions:[{id:'gather'},{id:'religion:praiseBtn'}]})
    if (batch?.code !== 'not_quoted') throw new Error('Unquoted group was not rejected')
    const act = await call('kittens_act',{goalId,snapshot:compact.result.snapshot,id:'gather'})
    if (!act?.ok || act.result.count !== 1 || !act.result.saved || act.result.goal.used !== 1 ||
        !act.result.next?.snapshot || !act.result.changes?.catnip) throw new Error('Scheduled gather failed: '+act?.code)
    const id = 'queue:add:buildings:field'
    const queue = await call('kittens_inspect',{goalId,tab:'Queue',queueSource:'buildings'})
    const snapshot = queue?.result?.snapshot
    if (!queue?.result?.choices.some(c => c.id === id && c.requiresConfirmation === 'queue')) throw new Error('Missing queue proposal')
    const forged = await call('kittens_act',{goalId,snapshot,id,confirmed:true})
    if (forged?.code !== 'invalid_arguments') throw new Error('Accepted a model approval')
    const proposed = await call('kittens_act',{goalId,snapshot,id})
    if (!proposed?.result?.confirmationRequired || proposed.result.count || JSON.stringify(proposed).includes('token')) throw new Error('Unsafe approval')
    const pending = await call('kittens_inspect',{goalId,tab:'Queue'})
    if (pending.result.queue.length || pending.result.blocked !== 'review_pending') throw new Error('Unapproved queue write')
    s.append('step/end',{turn:1,step:1})
    s.append('turn/end',{turn:1,reason:{kind:'completed'}})
    const released = async () => {
      if (normal.join() !== registry.getAll(agent).map(t => t.name).sort().join()) throw new Error('Prior tools did not return')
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

  async function exerciseWatch() {
    const record = JSON.parse(readFileSync(join(home,'dsh-kittens-game/current.json'),'utf8'))
    const {id:goalId,owner,scheduleId,strategy} = record.automation.goals.find(g => g.condition)
    let row
    for (let i=0;i<140;i++) {
      row = await schedule.view({id:scheduleId})
      if (reserved === owner && delivered?.id && delivered.id === row.lastDelivery?.messageId) break
      await new Promise(resolve => setTimeout(resolve,50))
    }
    if (reserved !== owner || !delivered?.id || delivered.id !== row.lastDelivery?.messageId ||
        row.everySeconds !== 604800 || row.prompt.includes('喵力') ||
        !JSON.stringify(delivered).includes('Initial delivery.')) throw new Error('Missing resource setup delivery')
    const agent = ctx.agents.get(owner), s = agent.session
    if (row.title !== 'Kittens · '+goalId.slice(0,8) || ctx.sessionTitle.get(s)?.title !== row.title) {
      throw new Error('Unexpected resource task or session name')
    }
    const call = toolsFor(agent)
    s.append('turn/start',{turn:1})
    s.append('step/start',{turn:1,step:1})
    agent.inbox.clear()
    s.append('user/message',delivered,{surfaceOp:'append'})
    const names = registry.getAll(agent).map(t => t.name).sort()
    if (names.join() !== 'kittens_act,kittens_goal,kittens_inspect,skill') throw new Error('Unexpected watch tools')
    const skill = await call('skill',{name:'kittens-game'})
    if (!JSON.stringify(skill).includes('watch_required')) throw new Error('Missing watch setup instructions')
    const setup = await call('kittens_inspect',{goalId})
    if (setup?.result?.blocked !== 'watch_required' || setup.result.goal.strategy !== strategy ||
        !setup.result.goal.batches || !setup.result.goal.condition || setup.result.goal.everyMinutes ||
        !setup.result.resources.length || setup.result.calendar) throw new Error('Failed setup inspection: '+setup?.code)
    const watches = [{resource:'manpower',when:'percent',amount:95,recover:70,cooldownMinutes:10},
      {resource:'faith',when:'full'}]
    const watch = await call('kittens_goal',{goalId,operation:'watch',watches})
    if (watch?.result?.watches?.map(r => r.id).join() !== 'manpower,faith') throw new Error('Failed setup: '+watch?.code)
    if (watch.result.triggered.length || watch.result.next) throw new Error('Expected an idle watch without a quote')
    const locked = await call('kittens_inspect',{goalId,targets:['gather']})
    if (locked?.result?.blocked !== 'condition_not_met') throw new Error('Expected a locked, empty catpower store')
    const act = await call('kittens_act',{goalId,snapshot:locked.result.snapshot,id:'gather',trigger:'manpower'})
    if (act?.code !== 'invalid_trigger') throw new Error('Acted before resource condition')
    s.append('step/end',{turn:1,step:1})
    s.append('turn/end',{turn:1,reason:{kind:'completed'}})
    if (registry.getAll(agent).some(t => t.name.startsWith('kittens_')) ||
        await skills.get('kittens-game',{scope:agent,cwd:home})) throw new Error('Resource tools lingered')
  }

  async function changeSchedule(action) {
    if (action === 'watch') return exerciseWatch()
    if (action === 'rerun') {
      const prior = pendingTask
      await exerciseSchedule()
      if (pendingTask === prior) throw new Error('Expected new task binding')
      watchingCancel = true
      return
    }
    const row = await schedule.view({id:pendingTask})
    const request = {id:row.id,expectedUpdatedAt:row.updatedAt}
    const changed = await schedule.edit(action === 'delete' ? {...request,action} :
      {...request,action:'update',patch:{active:action === 'resume'}})
    if (action === 'delete' ? !changed.deleted : changed.status !== (action === 'resume' ? 'active' : 'paused')) {
      throw new Error('Unexpected DSH edit result: '+JSON.stringify(changed))
    }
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
      ctx.effect(() => {
        const timer = setInterval(() => {
          for (const action of ['run','pause','resume','delete','rerun','watch']) {
            const flag = join(home,'test-'+action)
            if (!existsSync(flag)) continue
            unlinkSync(flag)
            if (action === 'run') exerciseSchedule().catch(e => writeFileSync(join(home,'test-delivery'),e.message))
            else {
              const done = join(home,'test-'+action+'-done')
              changeSchedule(action).then(() => writeFileSync(done,'ok'),e => writeFileSync(done,e.message))
            }
          }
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
