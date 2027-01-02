import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { runInContext } from 'node:vm'
import { Session } from '../engine/session.js'
import { describeAction, researchActions, taskBindings } from '../engine/agent.js'
import { createService, endpoint } from '../host/service.js'
import { createCloud } from '../host/cloud.js'
import { storeAt } from '../host/storage.js'
import { instruction, notifySchedule } from '../host/schedule.js'
import { gameTools } from '../host/tools.js'
import { offlineWorker } from './offline-worker.mjs'
import { advancedSave, integration, source } from './source.mjs'

const owner = 'test-session'
const goalId = 'goal'
const scheduleId = 'task'
const delivery = (time = Date.now()) => ({scheduleId,time,messageId:'message'})
const stock = {target:'gather',targetValue:30,everyMinutes:5,maxActions:50}

function game(t,record,persist) {
  const s = new Session(source,record,persist)
  t.after(() => s.runtime.dispose())
  const g = s.runtime.g, a = s.automation
  const send = (command,args,delivery,busy) => a.request({command,owner,args,delivery},busy)
  const bind = args => send('bind',{spec:send('preview',args),goalId,scheduleId})
  const inspect = target => send('inspect',{goalId,target})
  const act = (id,receipt,count) => send('act',{id,count,goalId,snapshot:inspect(id).snapshot},receipt)
  const events = []
  a.emit = (event,goal) => events.push([event,goal.status])
  return {s,g,a,send,bind,inspect,act,events}
}

function advanced(t) {
  const ctx = game(t,{save:advancedSave()})
  const {g} = ctx
  const theatre = g.bld.get('amphitheatre'), rocket = g.science.get('rocketry')
  Object.assign(theatre,{stage:0,val:2,on:2,unlocked:true})
  Object.assign(rocket,{unlocked:true,researched:false})
  g.resPool.get('blueprint').value = 124
  g.resPool.get('science').value = 200000
  g.render()
  return {...ctx,theatre,rocket}
}

const strategy = '先照顾村民，冬天不要急着扩建。\n资源充足时再发展到火箭科技，按实际情况选择路线。'
const freePlay = {strategy,everyMinutes:10}

test('a free-form strategy exposes live facts and every supported catalog without assigning a target',integration,t => {
  const {s,a,send,bind} = game(t)
  s.tick()
  const goal = bind(freePlay)
  assert.equal(goal.noticeVersion,6)
  assert.equal(goal.strategy,strategy)
  assert.equal(goal.target,undefined)
  assert.equal(goal.allow,undefined)
  assert.ok(!instruction(goal).includes('村民'))
  assert.throws(() => send('inspect',{goalId}),{code:'invalid_delivery'})
  const receipt = delivery()
  const inspect = args => send('inspect',{goalId,...args},receipt)
  const state = inspect()
  assert.equal(state.goal.round.remaining,20)
  assert.equal(state.target,undefined)
  assert.ok(state.choices.some(c => c.id === 'gather' && c.permitted && c.enabled))
  assert.ok(state.village.jobs)
  assert.ok(state.calendar.daysPerSeason > 0)
  const rocket = inspect({target:'tech:rocketry',catalog:'tech'})
  assert.equal(rocket.catalog['tech:rocketry'],rocket.target.label)
  assert.ok(rocket.target.description && rocket.target.unlocks.tech.includes('oilProcessing'))
  assert.ok(rocket.target.unlocksFrom.some(t => t.id === 'tech:electronics'))
  assert.equal(rocket.target.researched,false)
  assert.equal(inspect({target:'buildings:field'}).target.effects.catnipPerTickBase,0.125)
  for (const catalog of ['buildings','upgrades','craft','job']) {
    const entries = inspect({catalog}).catalog
    assert.ok(Object.keys(entries).length > 0)
    assert.ok(Object.keys(entries).every(id => id.startsWith(catalog+':') && id !== 'job:clear'))
  }
  assert.throws(() => inspect({catalog:'__proto__'}),{code:'invalid_arguments'})
  assert.equal(inspect({target:'job:clear'}).target.enabled,false)
  assert.equal(inspect({target:'reset:0'}).target.enabled,false)
  assert.throws(() => inspect({target:'wipe'}),{code:'unsupported_action'})
  assert.equal(s.revision,0)
  assert.equal(a.goals[0].used,0)
})

test('verified strategy tools allow multiple choices, refresh the round and report model completion',integration,async t => {
  const {s,send,bind,events} = game(t)
  s.tick()
  const goal = bind(freePlay)
  const receipt = delivery(Date.now()-5000)
  const schedule = {view:async () => ({id:scheduleId,target:{kind:'session',sessionId:owner},kind:'every',
    everySeconds:600,prompt:instruction(goal),status:'active',lastDelivery:{messageId:receipt.messageId,
      targetSessionId:owner,scheduledAt:new Date(receipt.time).toISOString()}})}
  const tools = gameTools({get:() => schedule},(command,caller,args,proof) => {
    assert.equal(caller,owner)
    return send(command,args,proof)
  })
  const exec = {agent:{session:{id:owner,seq:2,readEvents:async () => [
    {type:'turn/start'},{type:'user/message',data:{id:receipt.messageId,source:{kind:'schedule'}}}
  ]}},signal:AbortSignal.timeout(2000)}
  const call = async (name,args = {},error) => {
    const value = await tools.find(t => t.name === 'kittens_'+name).execute({goalId,...args},exec)
    if (error) assert.equal(value.code,error)
    else assert.ok(value.ok,value.code)
    return value.result
  }
  const {snapshot,goal:visible} = await call('inspect')
  assert.equal(visible.strategy,strategy)
  assert.equal(visible.scheduleId,undefined)
  assert.equal(visible.strategyHash,undefined)
  await call('act',{snapshot,id:'tech:rocketry'},'not_quoted')
  await call('act',{snapshot,id:'job:clear'},'not_quoted')
  const gathered = await call('act',{snapshot,id:'gather',count:15})
  assert.equal(gathered.count,15)
  assert.equal(gathered.goal.strategy,undefined)
  s.tick()
  const next = await call('inspect',{tab:'Bonfire'})
  assert.equal(next.goal.round.remaining,5)
  const built = await call('act',{snapshot:next.snapshot,id:'buildings:field'})
  assert.equal(built.after,1)
  assert.equal(built.goal.status,'active')
  const old = await call('inspect')
  receipt.time += 1000
  receipt.messageId = 'next'
  await call('act',{snapshot:old.snapshot,id:'gather'},'stale_snapshot')
  const status = await call('goal',{operation:'status'})
  assert.equal(status.strategy,strategy)
  assert.equal(status.round.remaining,20)
  assert.equal((await call('inspect')).goal.round.used,0)
  const done = await call('goal',{operation:'complete'})
  assert.equal(done.used,16)
  assert.equal(done.status,'completed')
  assert.deepEqual(events,[['pause','completed']])
  await call('inspect',{},'inactive_goal')
})

test('single strategy grants one verified turn with any number of actions up to its limit, including none',integration,t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const due = now+60000
  const at = new Date(due).toISOString()
  const first = game(t), second = game(t)
  for (const ctx of [first,second]) {
    ctx.s.tick()
    const goal = ctx.bind({strategy,at})
    assert.equal(goal.maxActions,20)
    assert.throws(() => ctx.send('inspect',{goalId},delivery()),{code:'not_due'})
  }
  now = due
  const proof = delivery()
  for (const count of [4,2]) {
    const {snapshot} = first.send('inspect',{goalId},proof)
    const result = first.send('act',{goalId,snapshot,id:'gather',count},proof)
    assert.equal(result.count,count)
    assert.equal(result.goal.status,'active')
  }
  assert.equal(first.send('end',{goalId},proof).status,'ended')
  assert.equal(first.send('get',{goalId}).used,6)
  assert.equal(second.send('end',{goalId},proof).used,0)
  assert.equal(second.send('get',{goalId}).status,'ended')
  assert.throws(() => first.send('inspect',{goalId},proof),{code:'inactive_goal'})
})

test('strategy saves restore only the approved text, timing and limits, including action receipts',integration,t => {
  const {s,send,bind} = game(t)
  s.tick()
  for (const text of ['','  ','a'.repeat(4001),false,null,'a\x00b']) {
    assert.throws(() => send('preview',{strategy:text,everyMinutes:5}),{code:'invalid_strategy'})
  }
  assert.throws(() => send('preview',{...freePlay,at:new Date(Date.now()+1e5).toISOString()}),{code:'invalid_time'})
  const goal = bind(freePlay)
  assert.throws(() => send('preview',freePlay),{code:'goal_exists'})
  const proof = delivery()
  const {snapshot} = send('inspect',{goalId},proof)
  send('act',{goalId,snapshot,id:'gather',count:3},proof)
  const record = JSON.parse(JSON.stringify(s.record()))
  const restored = game(t,record).send('get',{goalId})
  assert.equal(restored.strategy,strategy)
  assert.equal(instruction(restored),instruction(goal))
  assert.deepEqual(restored.round.counts,{gather:3})
  assert.equal(restored.last.count,3)
  for (const changes of [{strategy:'different'},{everyMinutes:1},{maxActions:500},{target:'gather'},{noticeVersion:3}]) {
    const broken = structuredClone(record)
    Object.assign(broken.automation.goals[0],changes)
    assert.deepEqual(game(t,broken).send('list'),[])
  }
})

test('inspect sees hidden technology, missing storage and the real unlock graph without page changes', integration, t => {
  const {s,send} = game(t)
  s.tick()
  const state = send('inspect',{target:'tech:rocketry'})
  assert.equal(state.target.unlocked,false)
  assert.equal(state.target.researched,false)
  assert.equal(state.target.unlocksFrom[0].id,'tech:electronics')
  assert.ok(state.target.unlocksFrom.some(t => t.id === 'tech:mechanization'))
  assert.ok(state.target.prices.find(p => p.id === 'science').exceedsCapacity)
  assert.equal(state.target.prices.find(p => p.id === 'blueprint').missing,125)
  assert.equal(state.resources.find(r => r.id === 'catnip').value,0)
  assert.equal(state.choices.find(c => c.id === 'gather').enabled,true)
  assert.equal(s.revision,0)
  assert.throws(() => send('inspect',{target:'reset:0'}),{code:'unsupported_action'})
})

test('single-use quotes are scoped to one session and rechecked after approval and player actions', integration, t => {
  const {s,g,a,send} = game(t)
  s.tick()
  const action = () => ({id:'gather',snapshot:send('inspect',{}).snapshot})
  const args = action()
  assert.throws(() => a.request({command:'act',owner:'other',args}),{code:'stale_snapshot'})
  assert.throws(() => send('act',args,null,true),{code:'cloud_busy'})
  assert.throws(() => send('act',{...args,count:21}),{code:'invalid_count'})
  s.proposal = {token:'manual'}
  assert.throws(() => send('act',args),{code:'proposal_pending'})
  s.proposal = null
  g.isPaused = true
  assert.throws(() => send('act',args),{code:'paused'})
  g.isPaused = false
  assert.equal(send('preflight',args).count,1)
  s.execute({op:'act',id:'gather',generation:s.generation})
  assert.throws(() => send('act',args),{code:'stale_snapshot'})
  const next = action()
  assert.equal(send('act',next).after,2)
  assert.throws(() => send('act',next),{code:'stale_snapshot'})
  const expired = action()
  const later = Date.now()+121000
  t.mock.method(Date,'now',() => later)
  assert.throws(() => send('act',expired),{code:'stale_snapshot'})
  assert.equal(g.resPool.get('catnip').value,2)
})

test('full stock blocks refining, normal refine, job and workshop operations verify actual effects', integration, t => {
  const {g,send} = advanced(t)
  const inspect = target => send('inspect',{target})
  const act = id => send('act',{id,snapshot:inspect(id).snapshot})
  const wood = g.resPool.get('wood')
  wood.value = wood.maxValue
  assert.equal(inspect('refine').target.blocked,'capacity')
  assert.throws(() => act('refine'),{code:'capacity'})
  wood.value = 0
  g.village.clearJobs(true)
  g.render()
  assert.ok(act('refine').after > 0)
  assert.equal(act('job:woodcutter').after,1)
  assert.equal(act('upgrades:prospecting').after,1)
})

test('gather stops at stock, per-delivery and total limits, with replay protection', integration, t => {
  const {s,g,send,act,bind,inspect,events} = game(t)
  s.tick()
  bind(stock)
  assert.throws(() => bind(stock),{code:'goal_exists'})
  const receipt = delivery(Date.now()-1000)
  const step = {id:'gather',goalId,count:20,snapshot:inspect().snapshot}
  assert.throws(() => send('act',step),{code:'invalid_delivery'})
  assert.equal(send('act',step,receipt).count,20)
  assert.equal(send('act',step,receipt).duplicate,true)
  assert.equal(g.stats.getStat('totalClicks').val,20)
  assert.deepEqual(inspect().goal.round,{time:receipt.time,used:20,limit:20,remaining:0,counts:{gather:20}})
  assert.throws(() => act('gather',receipt),{code:'round_limit'})
  assert.throws(() => act('gather',{...receipt,messageId:'repeated'}),{code:'duplicate_delivery'})
  assert.throws(() => act('gather',delivery(receipt.time-1)),{code:'invalid_delivery'})
  const result = act('gather',delivery(),20)
  assert.equal(result.count,10)
  assert.equal(result.goal.used,30)
  assert.deepEqual(result.goal.round.counts,{gather:10})
  assert.equal(result.goal.status,'completed')
  assert.equal(g.resPool.get('catnip').value,30)
  assert.deepEqual(events,[['pause','completed']])
  assert.throws(() => act('gather',delivery()),{code:'inactive_goal'})
  assert.equal(send('cancel',{goalId}).status,'completed')
  assert.deepEqual(send('list').map(g => g.status),['completed'])
  const other = game(t)
  other.s.tick()
  other.bind({...stock,maxActions:3})
  assert.equal(other.act('gather',delivery(),10).goal.status,'budget_exhausted')
  assert.equal(other.g.resPool.get('catnip').value,3)
})

test('research support is explicit, bound to concrete IDs, and survives restart without expanding', integration, t => {
  const {s,send,bind,inspect} = game(t)
  s.tick()
  const request = {target:'tech:rocketry',support:'research',everyMinutes:1,maxActions:1000}
  assert.throws(() => send('preview',{...stock,support:'research'}),{code:'invalid_support'})
  assert.throws(() => send('preview',{...request,allow:['buildings:field']}),{code:'invalid_support'})
  const approved = bind(request)
  const allowed = approved.allow.map(a => a.id)
  for (const id of ['tech:calendar','tech:electronics','tech:mining','buildings:hut','job:scholar',
    'village:huntBtn','craft:parchment','craft:compedium','craft:blueprint']) assert.ok(allowed.includes(id),id)
  for (const id of ['reset:0','job:clear','village:festivalBtn','tech:nuclearFission']) assert.ok(!allowed.includes(id))
  assert.ok(inspect().choices.find(c => c.id === 'gather').permitted)
  assert.deepEqual(inspect().village,{kittens:0,capacity:0,free:0,woodcutters:0,scholars:0})
  const full = inspect(request.target)
  assert.ok(full.target.unlocksFrom.length > inspect().target.unlocksFrom.length)
  assert.deepEqual(inspect().target.unlocksFrom,full.target.unlocksFrom.filter(t => t.unlocked && !t.researched))
  assert.equal(inspect('craft:wood').target.visible,false)
  assert.equal(inspect('craft:wood').target.alternative,'refine')
  assert.equal(inspect('buildings:hut').target.value,0)
  const record = JSON.parse(JSON.stringify(s.record()))
  const resumed = game(t,record)
  assert.deepEqual(resumed.send('get',{goalId}).allow.map(a => a.id),allowed)
  record.automation.goals[0].allow[1].id = 'tech:nuclearFission'
  assert.deepEqual(game(t,record).send('list'),[])
})

test('early research grants stay narrow and restore only the exact prior scope or its subset', integration, t => {
  const {s,g,bind} = game(t)
  s.tick()
  const target = 'tech:calendar'
  const goal = bind({target,support:'research',everyMinutes:2,maxActions:50})
  assert.deepEqual(goal.allow.map(a => a.id),[target,'gather','refine','buildings:field','buildings:hut',
    'buildings:library','job:woodcutter','job:scholar'])
  const record = JSON.parse(JSON.stringify(s.record()))
  const row = record.automation.goals[0]
  row.allow = [target,...researchActions(g,describeAction(g,target),true)].map(id => {
    const {label,stage} = describeAction(g,id)
    return {id,label,...(stage === undefined ? {} : {stage})}
  })
  assert.ok(row.allow.length > goal.allow.length)
  assert.deepEqual(game(t,record).send('get',{goalId}).allow.map(a => a.id),goal.allow.map(a => a.id))
  row.allow.pop()
  assert.deepEqual(game(t,record).send('list'),[])
})

test('a new research goal can reach Calendar using only normal game ticks and approved actions', integration, t => {
  const {s,bind,act,inspect} = game(t)
  s.tick()
  bind({target:'tech:rocketry',support:'research',everyMinutes:1,maxActions:500})
  let receipt = delivery(Date.now()-30*60000)
  // Drive the real engine clock in memory. No stock, jobs or tech are seeded.
  function advance(minutes = 1) {
    for (let i = 0; i < minutes*300; i++) s.tick()
    receipt = delivery(receipt.time+minutes*60000)
  }
  const build = () => act('buildings:field',receipt)
  assert.equal(act('gather',receipt,20).after,20)
  advance()
  build()
  advance()
  assert.ok(inspect('refine').target.prices[0].estimatedSeconds > 0)
  for (let i = 0; i < 4; i++) {
    for (let n = 0; n < 5 && inspect('buildings:field').target.enabled; n++) build()
    advance()
  }
  assert.equal(act('refine',receipt,5).after,5)
  advance()
  act('buildings:hut',receipt)
  advance()
  assert.equal(inspect().village.free,2)
  act('job:woodcutter',receipt)
  assert.equal(inspect('job:woodcutter').target.blocked,'reserved_for_scholar')
  assert.throws(() => act('job:woodcutter',receipt),{code:'reserved_for_scholar'})
  advance(6)
  act('buildings:library',receipt)
  advance()
  assert.equal(inspect().village.free,1)
  act('job:scholar',receipt)
  advance(5)
  assert.equal(act('tech:calendar',receipt).after,1)
  assert.equal(inspect('tech:calendar').target.researched,true)
  assert.equal(inspect('tech:agriculture').target.unlocked,true)
  assert.equal(inspect().goal.status,'active')
  assert.equal(inspect().target.researched,false)
})

test('the model sees compact research inspections, correct rate units and full permissions on status', integration, async t => {
  const {s,bind,inspect,act,send} = game(t)
  s.tick()
  const goal = bind({target:'tech:calendar',support:'research',everyMinutes:2,maxActions:50})
  const receipt = delivery()
  const schedule = {view:async () => ({id:scheduleId,target:{kind:'session',sessionId:owner},kind:'every',
    everySeconds:120,prompt:instruction(goal),status:'active',lastDelivery:{messageId:receipt.messageId,
      targetSessionId:owner,scheduledAt:new Date(receipt.time).toISOString()}})}
  const tools = gameTools({get:() => schedule},(command,caller,args) => {
    assert.equal(caller,owner)
    return send(command,args)
  })
  const exec = {agent:{session:{id:owner,seq:2,readEvents:async () => [
    {type:'turn/start'},{type:'user/message',data:{id:receipt.messageId,source:{kind:'schedule'}}}
  ]}},signal:AbortSignal.timeout(1000)}
  const call = async (name,args) => {
    const value = await tools.find(t => t.name === 'kittens_'+name).execute(args,exec)
    assert.ok(value.ok,value.code)
    return value.result
  }
  act('gather',receipt,15)
  s.tick()
  act('buildings:field',receipt)
  for (let i = 0; i < 20; i++) s.tick()
  const raw = inspect()
  const compact = await call('inspect',{goalId})
  assert.equal(compact.goal.allow,undefined)
  assert.equal(compact.goal.round,undefined)
  assert.equal(compact.goal.scheduleId,undefined)
  assert.equal(compact.target.id,'tech:calendar')
  assert.ok(compact.choices.every(c => c.permitted))
  assert.ok(compact.snapshot)
  const rate = raw.resources.find(r => r.id === 'catnip').perTick
  assert.ok(rate > 0)
  assert.equal(compact.resources.find(r => r.id === 'catnip').perSecond,rate*raw.ticksPerSecond)
  assert.ok(JSON.stringify(compact).length < JSON.stringify(raw).length)
  const status = await call('goal',{operation:'status',goalId})
  assert.deepEqual(status.allow.map(a => a.id),goal.allow.map(a => a.id))
})

test('a follow-up quote is fresh, single-use, ephemeral and capped by the same delivery', integration, t => {
  const {s,send,bind,inspect} = game(t)
  s.tick()
  bind({target:'tech:calendar',support:'research',maxActions:30,everyMinutes:2})
  const receipt = delivery()
  const step = {id:'gather',count:9,goalId,snapshot:inspect().snapshot}
  const first = send('act',step,receipt)
  assert.ok(first.next.choices.some(c => c.id === 'gather' && c.enabled))
  assert.notEqual(first.next.snapshot,step.snapshot)
  assert.equal(send('act',step,receipt).next,undefined)
  assert.equal(JSON.stringify(s.record()).includes(first.next.snapshot),false)
  const second = send('act',{...step,snapshot:first.next.snapshot,count:20},receipt)
  assert.equal(second.count,11)
  assert.equal(second.next,undefined)
  assert.equal(second.goal.round.remaining,0)
  assert.throws(() => send('act',step,receipt),{code:'stale_snapshot'})
})

test('winter protection stops refinement partway before farming without spending the food supply', integration, t => {
  const {s,g,bind,inspect,act} = game(t)
  s.tick()
  bind({target:'tech:calendar',support:'research',maxActions:50,everyMinutes:2})
  const receipt = delivery()
  const wood = g.resPool.get('wood'), food = g.resPool.get('catnip')
  wood.value = 5
  for (let i = 0; i < 20; i++) s.tick()
  act('buildings:hut',receipt)
  for (let i = 0; i < 10; i++) s.tick()
  const floor = inspect().village.catnipReserve
  assert.ok(floor >= 1700)
  food.value = floor + 250
  const batch = act('refine',receipt,8)
  assert.equal(batch.count,2)
  assert.equal(food.value,floor+50)
  assert.equal(batch.next.choices.find(c => c.id === 'refine').blocked,'winter_reserve')
  assert.throws(() => act('refine',receipt),{code:'winter_reserve'})
  g.calendar.season = 3
  g.calendar.day = 50
  assert.ok(inspect().village.catnipReserve < floor)
  assert.equal(act('refine',receipt).count,1)
  g.science.get('agriculture').researched = true
  assert.equal(inspect().village.catnipReserve,undefined)
})

test('research batches stop before touching reserves and report the saved per-action increments', integration, t => {
  const {s,g,send,bind,act,inspect} = game(t)
  s.tick()
  const receipt = delivery()
  const request = {target:'tech:rocketry',everyMinutes:5,maxActions:50}
  bind({...request,support:'research',reserves:[{id:'catnip',amount:75}]})
  const food = g.resPool.get('catnip')
  food.value = 350
  s.tick()
  assert.throws(() => send('preflight',{id:'refine',snapshot:send('inspect',{}).snapshot,count:2}),{code:'invalid_count'})
  assert.throws(() => act('buildings:field',receipt,2),{code:'invalid_count'})
  const result = act('refine',receipt,20)
  assert.equal(result.count,2)
  assert.equal(food.value,150)
  assert.equal(result.after,2)
  assert.equal(result.goal.status,'active')
  assert.equal(inspect('refine').target.blocked,'reserve_limit')
  const gather = act('gather',receipt,2)
  assert.deepEqual(gather.goal.round.counts,{refine:2,gather:2})
  assert.equal(gather.goal.round.remaining,16)
  const resumed = game(t,JSON.parse(JSON.stringify(s.record())))
  assert.deepEqual(resumed.inspect().goal.round,gather.goal.round)
})

test('only research support batches workshop recipes, rechecking the quote before every craft', integration, t => {
  const {bind,g,act,inspect} = advanced(t)
  const id = 'craft:blueprint'
  const request = {target:'tech:rocketry',everyMinutes:5,maxActions:10}
  bind({...request,support:'research',reserves:[{id:'science',amount:175000}]})
  const output = inspect(id).target.output
  const result = act(id,delivery(),10)
  assert.equal(result.count,1)
  assert.equal(result.after,124+output)
  assert.equal(g.resPool.get('science').value,175000)
  const manual = advanced(t)
  manual.bind({...request,allow:[id]})
  assert.throws(() => manual.act(id,delivery(),2),{code:'invalid_count'})
})

test('one hunt quotes and charges one squad, enforces manpower reserves and stays outside the legacy API', integration, t => {
  const {s,g,send,bind,inspect,act} = advanced(t)
  const id = 'village:huntBtn'
  assert.equal(s.inspect('Village').choices.some(c => c.id === id),false)
  const power = g.resPool.get('manpower')
  const before = power.value
  bind({target:'tech:rocketry',support:'research',everyMinutes:1,maxActions:5,reserves:[{id:'manpower',amount:before}]})
  assert.equal(inspect(id).target.blocked,'reserve_limit')
  assert.throws(() => act(id,delivery()),{code:'reserve_limit'})
  assert.equal(power.value,before)
  const quote = send('inspect',{target:id})
  const result = send('act',{id,snapshot:quote.snapshot})
  assert.equal(result.spentResource,'manpower')
  assert.equal(result.after,before-quote.target.prices[0].amount)
})

test('one-shot theatre checks due time, quote, stage and actual building count', integration, t => {
  const {s,g,bind,act,inspect,send,theatre} = advanced(t)
  const id = 'buildings:amphitheatre'
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const at = new Date(now+60000).toISOString()
  bind({at,target:id})
  assert.throws(() => act(id,delivery(now)),{code:'not_due'})
  const due = delivery(Date.parse(at))
  assert.throws(() => act(id,due),{code:'invalid_delivery'})
  now += 60000
  const quote = inspect()
  assert.equal(quote.target.stage,0)
  assert.equal(quote.target.enabled,true)
  assert.throws(() => act('gather',due),{code:'not_quoted'})
  theatre.val++
  g.render()
  assert.throws(() => send('act',{id,snapshot:quote.snapshot,goalId},due),{code:'quote_changed'})
  theatre.val--
  g.render()
  const active = s.runtime.activeView.tab
  const result = act(id,due)
  assert.equal(result.before,2)
  assert.equal(result.after,3)
  assert.equal(result.goal.status,'completed')
  assert.equal(s.runtime.activeView.tab,active)
  assert.throws(() => act(id,due),{code:'inactive_goal'})
  assert.equal(theatre.val,3)
})

test('a changed stage, missing parchment or a late trigger cannot buy anything', integration, t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const target = 'buildings:amphitheatre'
  const {g,send,bind,inspect,act,theatre} = advanced(t)
  bind({target,at:new Date(now+1000).toISOString()})
  now += 1000
  g.resPool.get('parchment').value = 0
  g.render()
  assert.ok(inspect().target.prices.find(p => p.id === 'parchment').missing > 0)
  assert.equal(act(target,delivery()).count,0)
  assert.equal(send('get',{goalId}).status,'unavailable')
  assert.throws(() => act(target,delivery()),{code:'inactive_goal'})
  assert.equal(theatre.val,2)
  const changed = advanced(t)
  const approved = changed.bind({target,at:new Date(now+1000).toISOString()})
  changed.theatre.stage = 1
  changed.a.observe()
  assert.equal(changed.send('get',{goalId}).status,'stage_changed')
  const restored = game(t,JSON.parse(JSON.stringify(changed.s.record()))).send('get',{goalId})
  assert.deepEqual(restored.allow,approved.allow)
  assert.throws(() => changed.send('preview',{target,everyMinutes:10,maxActions:1}),{code:'stage_changed'})
  const late = advanced(t)
  late.bind({target,at:new Date(now+1000).toISOString()})
  now += 16*60000
  assert.throws(() => late.act(target,delivery(now-16*60000+1000)),{code:'missed'})
  assert.equal(late.theatre.val,2)
})

test('research uses live craft output and costs, stops on the engine state, and does not navigate', integration, t => {
  const {g,s,act,bind,inspect,rocket,events} = advanced(t)
  const target = 'tech:rocketry', blueprint = 'craft:blueprint'
  const tab = s.runtime.activeView.tab
  bind({target,allow:[blueprint],maxActions:4,everyMinutes:10})
  assert.equal(inspect().target.prices.find(p => p.id === 'blueprint').missing,1)
  const observation = inspect(blueprint)
  const receipt = delivery()
  assert.ok(observation.target.enabled)
  assert.equal(observation.tab,'Workshop')
  assert.equal(act(blueprint,receipt).after,124+observation.target.output)
  assert.equal(g.resPool.get('science').value,175000)
  assert.equal(inspect().target.enabled,true)
  assert.equal(act(target,receipt).goal.status,'completed')
  assert.ok(rocket.researched)
  assert.equal(s.runtime.activeView.tab,tab)
  assert.deepEqual(events,[['pause','completed']])
  assert.throws(() => bind({target,everyMinutes:1,maxActions:1}),{code:'already_complete'})
})

test('reserve limits, resource threshold edges and manual completion are independent of the task clock', integration, t => {
  const {g,a,bind,act,inspect,rocket,events} = advanced(t)
  const watch = {id:'blueprint',amount:125}
  bind({target:'tech:rocketry',allow:['craft:blueprint'],reserves:[{id:'science',amount:180000}],
    watch,everyMinutes:10,maxActions:5})
  assert.equal(inspect('craft:blueprint').target.blocked,'reserve_limit')
  assert.equal(inspect('gather').target.blocked,'outside_goal')
  assert.throws(() => act('craft:blueprint',delivery()),{code:'reserve_limit'})
  assert.equal(g.resPool.get('science').value,200000)
  const now = Date.now()
  a.observe(now)
  g.resPool.get('blueprint').value = 125
  a.observe(now+1000)
  a.observe(now+2000)
  g.resPool.get('blueprint').value = 124
  a.observe(now+3000)
  g.resPool.get('blueprint').value = 125
  a.observe(now+4000)
  rocket.researched = true
  a.observe(now+5000)
  assert.deepEqual(events,[['ready','active'],['ready','active'],['pause','completed']])
})


test('untrusted scopes cannot add destructive actions, ambiguous timing or broaden approved access', integration, t => {
  const {s,send,a} = game(t)
  s.tick()
  for (const [fields,code] of [
    [{target:'reset:0'},'unsupported_action'],[{allow:['job:clear']},'unsupported_action'],
    [{allow:['buildings:noSuchBuilding']},'unknown_action'],[{everyMinutes:0},'invalid_interval'],
    [{at:'2030-01-01T12:00:00'},'invalid_time'],[{maxActions:0},'invalid_budget'],
    [{watch:{id:'noSuchResource',amount:1}},'invalid_resource']
  ]) {
    assert.throws(() => send('preview',{...stock,...fields}),{code})
  }
  const at = new Date(Date.now()+60000).toISOString()
  assert.throws(() => send('preview',{at,target:'buildings:field',allow:['gather']}),{code:'single_action_only'})
  const spec = send('preview',stock)
  a.reset()
  assert.throws(() => send('bind',{spec,goalId,scheduleId}),{code:'scope_changed'})
})

test('local records survive restart, ignore damaged grants, never follow imported saves, and fail closed after a crash', integration, t => {
  const writes = []
  const {s,bind,act,send,a,events} = game(t,undefined,record => writes.push(record))
  s.tick()
  bind(stock)
  const receipt = delivery()
  act('gather',receipt,4)
  const [created,pending,after] = writes.slice(-3).map(row => JSON.parse(JSON.stringify(row)))
  assert.ok(created.automation.saveId)
  assert.ok(pending.automation.goals[0].pending)
  assert.equal(after.automation.goals[0].pending,undefined)
  for (const record of [created,pending,after]) {
    const data = s.runtime.g._parseLSSaveData(record.save)
    assert.equal(data.automation,undefined)
    assert.equal(data.game.automation,undefined)
    assert.ok(!JSON.stringify(data).includes(created.automation.saveId))
  }
  assert.throws(() => a.request({command:'get',owner:'other',args:{goalId}}),{code:'goal_not_found'})
  const next = game(t,after)
  next.s.tick()
  assert.equal(next.g.resPool.get('catnip').value,4)
  assert.equal(next.send('get',{goalId}).used,4)
  assert.equal(next.act('gather',receipt,20).count,16)
  const interrupted = game(t,pending)
  interrupted.a.connect((event,goal) => interrupted.events.push([event,goal.status]))
  assert.deepEqual(interrupted.events,[['pause','uncertain']])
  assert.equal(interrupted.send('get',{goalId}).status,'uncertain')
  assert.throws(() => interrupted.act('gather',receipt),{code:'inactive_goal'})
  const damaged = structuredClone(created)
  damaged.automation.goals[0].maxActions = 1e6
  assert.deepEqual(game(t,damaged).send('list'),[])
  assert.deepEqual(game(t,{...created,digest:'wrong'}).send('list'),[])
  assert.equal(s.state().automation.rows[0].status,'active')
  assert.ok(!JSON.stringify(s.state().automation).includes(owner))
  s.importSave(after.save)
  assert.deepEqual(send('list'),[])
  assert.deepEqual(events,[['pause','active']])
  assert.equal(s.record().automation,undefined)
  // An imported game cannot grant authority even if it embeds a valid
  // copy of this plugin's local task metadata.
  const imported = s.runtime.g._parseLSSaveData(after.save)
  imported.automation = after.automation
  s.importSave(s.runtime.g.compressLZData(JSON.stringify(imported)))
  assert.deepEqual(send('list'),[])
  assert.equal(s.runtime.g._parseLSSaveData(s.runtime.exportSave()).automation,undefined)
})

test('reopening a goal projects trusted game fields into the panel, tools and duplicate receipt', integration, t => {
  const {s,bind,act} = game(t)
  s.tick()
  bind({...stock,watch:{id:'catnip',amount:10}})
  const receipt = delivery()
  const {snapshot} = act('gather',receipt,3)
  const record = JSON.parse(JSON.stringify(s.record()))
  const row = record.automation.goals[0]
  const marker = 'private_test_marker'
  for (const item of [row,row.watch,row.allow[0],row.last,row.run,row.run.counts]) item[marker] = marker
  row.allow[0].label = row.last.label = row.reason = marker
  const next = game(t,record)
  const view = next.send('get',{goalId})
  assert.deepEqual(view.round.counts,{gather:3})
  const duplicate = next.send('act',{id:'gather',goalId,snapshot},receipt)
  assert.equal(duplicate.duplicate,true)
  for (const output of [view,duplicate,next.s.state().automation,next.s.record().automation,next.send('list')]) {
    assert.ok(!JSON.stringify(output).includes(marker))
  }
})

test('failed commits prevent execution or disable the goal when the result is uncertain', integration, t => {
  let fail = 0
  const {s,g,bind,send,act,events} = game(t,undefined,() => {
    if (fail && --fail === 0) throw new Error('no space')
  })
  s.tick()
  g.ticksBeforeSave = 17
  bind(stock)
  assert.equal(g.ticksBeforeSave,17)
  fail = 1
  assert.throws(() => act('gather',delivery()))
  assert.equal(g.ticksBeforeSave,17)
  assert.equal(g.stats.getStat('totalClicks').val,0)
  assert.equal(g.resPool.get('catnip').value,0)
  assert.ok(s.saveError)
  assert.throws(() => act('gather',delivery()),{code:'save_failed'})
  s.save()
  fail = 2
  assert.throws(() => act('gather',delivery()))
  assert.equal(g.stats.getStat('totalClicks').val,1)
  assert.equal(g.resPool.get('catnip').value,1)
  assert.equal(send('get',{goalId}).status,'uncertain')
  assert.deepEqual(events,[['pause','uncertain']])
  s.save()
  assert.throws(() => act('gather',delivery()),{code:'inactive_goal'})
})

test('real Worker starts headless, reopens durable goals, isolates RPC and honors stop from the panel', integration, async t => {
  const dir = mkdtempSync(join(tmpdir(),'kittens-automation-'))
  const notices = []
  const open = () => createService({dir,source:source.root,workerFactory:offlineWorker,onAutomation:m => notices.push(m)})
  let service = open()
  t.after(async () => { await service.close(); rmSync(dir,{recursive:true,force:true}) })
  const send = (command,args,delivery) => service.automation(command,owner,args,delivery)
  const rpc = async payload => {
    const res = await service.fetch(new Request('http://localhost/api/'+endpoint,{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',method:endpoint,rpcId:'1',payload:{after:'',...payload}})
    }))
    return (await res.json()).result
  }
  const spec = await send('preview',stock)
  await send('bind',{goalId,scheduleId,spec})
  const {snapshot} = await send('inspect',{goalId})
  const step = {goalId,snapshot,id:'gather',count:5}
  assert.equal((await rpc({op:'automation',command:'act',owner,args:step,delivery:delivery()})).ok,false)
  assert.equal((await send('act',step,delivery())).after,5)
  await service.close()
  service = open()
  const fresh = await send('inspect',{goalId})
  assert.equal(fresh.goal.used,5)
  assert.equal(fresh.target.value,5)
  const {generation,automation} = (await rpc({op:'state'})).value.state
  assert.match(automation.rows[0].details,/× 5/)
  assert.ok(!JSON.stringify(automation).includes(snapshot))
  assert.equal((await rpc({op:'stopAutomation',id:goalId,generation:'stale'})).ok,false)
  assert.equal((await rpc({op:'stopAutomation',id:goalId,generation})).value.state.automation.rows[0].status,'cancelled')
  assert.equal(notices.at(-1).event,'pause')
  await assert.rejects(send('act',{...step,snapshot:fresh.snapshot},delivery()),{code:'inactive_goal'})
})

async function panelRequest(service,op,args = {}) {
  const res = await service.fetch(new Request('http://localhost/api/'+endpoint,{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({type:'client-request',method:endpoint,rpcId:'1',payload:{after:'',pane:'pane',op,...args}})
  }))
  const {result} = await res.json()
  assert.ok(result.ok,result.error?.message)
  return result.value
}

test('panel edits use the current binding and DSH revision and delete only after confirmation',integration,async t => {
  const dir = mkdtempSync(join(tmpdir(),'kittens-panel-edits-'))
  const writes = []
  let row, conflict = false
  const schedule = {
    view:async ({id}) => {
      assert.equal(id,scheduleId)
      return row
    },
    edit:async change => {
      writes.push(change)
      assert.equal(change.id,scheduleId)
      assert.equal(change.expectedUpdatedAt,row.updatedAt)
      if (conflict) {
        row = {...row,updatedAt:'v2'}
        return {code:'conflict'}
      }
      if (change.action === 'delete') {
        row = {code:'schedule_not_found'}
        return {deleted:true}
      }
      row = {...row,status:change.patch.active ? 'active' : 'paused',updatedAt:'rev-'+writes.length}
      return row
    }
  }
  const service = createService({dir,source:source.root,workerFactory:offlineWorker,getSchedule:() => schedule})
  t.after(async () => { await service.close(); rmSync(dir,{recursive:true,force:true}) })
  const {generation} = (await panelRequest(service,'state')).state
  const spec = await service.automation('preview',owner,freePlay)
  const bind = async () => {
    row = {id:scheduleId,kind:'every',everySeconds:600,status:'active',updatedAt:'v1',
      target:{kind:'session',sessionId:owner},prompt:instruction({...spec,id:goalId})}
    await service.automation('bind',owner,{goalId,scheduleId,spec})
  }
  const edit = (action,extra) => panelRequest(service,'editAutomation',{id:goalId,generation,action,...extra})
  await bind()
  assert.equal((await edit('delete')).delegation.error,'invalid_scope')
  assert.equal((await edit('clear',{confirmed:true})).delegation.error,'schedule_changed')
  assert.equal((await edit('pause',{generation:'stale'})).delegation.error,'goal_not_found')
  assert.equal((await edit('pause',{id:'other'})).delegation.error,'goal_not_found')
  assert.equal((await edit('resume')).delegation.error,'schedule_changed')
  assert.deepEqual(writes,[])
  conflict = true
  assert.equal((await edit('pause')).delegation.error,'schedule_changed')
  assert.equal(writes.length,1)
  conflict = false
  const paused = await edit('pause',{scheduleId:'other',owner:'other',patch:{active:true}})
  assert.equal(paused.state.automation.rows[0].status,'paused')
  assert.deepEqual(writes.at(-1),{id:scheduleId,action:'update',patch:{active:false},expectedUpdatedAt:'v2'})
  assert.deepEqual(service.bindings(),[])
  const resumed = await edit('resume')
  assert.equal(resumed.state.automation.rows[0].status,'active')
  assert.equal(service.bindings().length,1)
  assert.equal(JSON.stringify(resumed).includes(owner),false)
  const deleted = await edit('delete',{confirmed:true})
  assert.deepEqual(writes.at(-1),{id:scheduleId,action:'delete',expectedUpdatedAt:'rev-3'})
  assert.deepEqual(deleted.state.automation.rows,[])
  assert.equal(storeAt(dir).read().automation,undefined)
  assert.deepEqual(service.bindings(),[])
  await bind()
  row.prompt = 'Changed externally'
  const changed = await edit('delete',{confirmed:true})
  assert.equal(changed.delegation.error,'schedule_changed')
  assert.equal(changed.state.automation.rows[0].status,'changed')
  assert.deepEqual((await edit('clear',{confirmed:true})).state.automation.rows,[])
  assert.equal(writes.length,4)
})

test('a panel can authorize a one-shot, restore its reservation cold, and cancel before first delivery', integration, async t => {
  const dir = mkdtempSync(join(tmpdir(),'kittens-panel-'))
  let row, paused = false
  const schedule = {
    async create({title,prompt,timing,target},actor) {
      assert.equal(actor,undefined)
      assert.equal(target.kind,'new_once')
      assert.equal(timing.kind,'at')
      row = {id:'dsh-schedule',status:'active',title,prompt,kind:'at',scheduledAt:timing.at,
        target:{...target,sessionId:'dsh-owner'},updatedAt:'original'}
      return row
    },
    view:async () => row,
    edit:async change => {
      assert.deepEqual(change,{id:row.id,action:'update',patch:{active:false},expectedUpdatedAt:'original'})
      paused = true
      return {status:'paused'}
    }
  }
  const open = () => createService({dir,source:source.root,workerFactory:offlineWorker,getSchedule:() => schedule,
    onAutomation:event => notifySchedule(schedule,event)})
  let service = open()
  t.after(async () => { await service.close(); rmSync(dir,{recursive:true,force:true}) })
  const rpc = (op,args) => panelRequest(service,op,args)
  const {generation,automation} = (await rpc('state')).state
  assert.deepEqual(automation.rows,[])
  const {options} = (await rpc('automationOptions',{generation})).delegation
  assert.deepEqual(options,{maxLength:4000,maxSteps:20,maxActions:200})
  const at = new Date(Date.now()+3600000).toISOString()
  const draft = {strategy,at}
  const {review} = (await rpc('previewAutomation',{generation,draft})).delegation
  assert.equal(review.title,undefined)
  assert.equal(review.strategy,strategy)
  assert.equal(review.maxActions,20)
  assert.equal(row,undefined)
  assert.equal(review.allow,undefined)
  assert.equal(review.at,at)
  assert.equal(row,undefined)
  const submit = {generation,token:review.token,confirmed:true}
  const created = await rpc('createAutomation',submit)
  assert.equal(created.delegation.created,true)
  assert.equal(row.scheduledAt,at)
  const [task] = created.state.automation.rows
  assert.equal(row.title,'Kittens · '+task.id.slice(0,8))
  assert.ok(!row.prompt.includes('先照顾村民'))
  assert.match(task.title,/先照顾村民/)
  assert.ok(task.details.includes(row.title))
  assert.ok(!JSON.stringify(created).includes('dsh-owner'))
  assert.ok(!JSON.stringify(created).includes('dsh-schedule'))
  assert.equal((await rpc('createAutomation',submit)).delegation.error,'preview_expired')
  assert.equal((await rpc('previewAutomation',{generation,draft,pane:'other'})).delegation.error,'goal_exists')
  const [{id}] = created.state.automation.rows
  assert.equal(service.bindings()[0].id,id)
  await service.close()
  service = open()
  const [restored] = service.bindings()
  assert.equal(restored.id,id)
  assert.equal(restored.title,undefined)
  assert.equal(row.prompt,instruction(restored))
  const state = (await rpc('state')).state
  assert.notEqual(state.generation,generation)
  assert.equal(state.automation.rows[0].status,'active')
  assert.equal(state.automation.rows[0].title,task.title)
  await rpc('stopAutomation',{id,generation:state.generation})
  assert.deepEqual(service.bindings(),[])
  assert.equal(paused,true)
})

test('legacy goals remain visible for cancellation without adding a new chat preset', integration, t => {
  const {s,bind} = game(t)
  bind(stock)
  const record = s.record()
  record.automation.goals[0].noticeVersion = 2
  const restarted = game(t,record)
  const panel = restarted.s.state().automation
  assert.match(panel.rows[0].details,/旧版委托|Legacy task/)
  assert.equal(restarted.a.stop(goalId,restarted.s.generation).status,'cancelled')
})

// Exercise the same quotes, single writer and panel approval path as a live
// task. No model, network, local profile or personal save is involved.
function gameplay(t, {once = false,fresh = false} = {}) {
  const ctx = game(t,fresh ? undefined : {save:advancedSave()})
  const {s,a,send,bind} = ctx
  s.tick()
  let time = Date.now()
  if (once) {
    t.mock.method(Date,'now',() => time)
    bind({strategy,at:new Date(time+60000).toISOString()})
    time += 60000
  } else bind(freePlay)
  const proof = delivery(time)
  const inspect = args => send('inspect',{goalId,...args},proof)
  const act = (id,args = {target:id},count) => send('act',{id,count,goalId,snapshot:inspect(args).snapshot},proof)
  const panel = () => s.state().automation.rows[0].review
  const decide = (accept,token = panel().token) => a.review({generation:s.generation,id:goalId,token,accept})
  const answer = accept => s.execute({op:'answer',id:s.runtime.signals.prompt.id,generation:s.generation,accept})
  return {...ctx,inspect,act,proof,panel,decide,answer}
}

const scheduleRow = (state,details = {}) => ({id:goalId,owner,scheduleId,state,messageId:'message',...details})

const onFull = {strategy:'每次喵力满时，帮我派出全部猎人打猎。',condition:true}
const huntAll = 'village:huntBtn/allLink0'
const watchPower = {goalId,resource:'manpower',when:'full'}

test('manual and automatic cloud backups carry only the Web export, even with a pending approval',integration,async t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const {s,g,act,send,panel,decide,events} = gameplay(t)
  runInContext('Date.now = () => 1796000000000',s.runtime.ctx)
  g.opts.forceLZ = true
  g.resPool.get('manpower').value = 1000
  assert.equal(act(huntAll).batch,10)
  const expected = s.execute({op:'export',generation:s.generation})
  const uploads = []
  let login
  const cloud = createCloud({session:s,signal:new AbortController().signal,changed(){},
    connect(dir,signal,callback) {
      login = callback
      return {configured:true,name:'Test',async rpc(name,params) {
        if (name === 'saves') return []
        if (name === 'load') {
          const save = uploads.at(-1).p_save
          return {save,checksum:createHash('sha256').update(save).digest('hex')}
        }
        assert.equal(name,'push')
        uploads.push(params)
        return [{slot:1,label:'Main',revision:uploads.length,version:uploads.length,archived:false,
          year:params.p_year,day:params.p_day,bytes:params.p_save.length,saved_at:new Date().toISOString()}]
      }}
    }})
  login(null)
  await setImmediate()
  const run = (action,params) => cloud.run({action,actor:cloud.state().actor,generation:s.generation,
    slot:1,revision:uploads.length,...params})
  assert.equal(await run('push',{label:'Main'}),undefined)
  assert.equal(await run('auto',{enabled:true}),undefined)
  now += 15*60_000
  const id = 'queue:add:buildings:field'
  const proof = delivery()
  const {snapshot} = send('inspect',{goalId,target:id},proof)
  assert.equal(send('act',{goalId,id,snapshot},proof).confirmationRequired,true)
  const {token} = panel()
  const local = s.runtime.readSave()
  g.ticksBeforeSave = 9
  cloud.tick()
  await setImmediate()
  assert.equal(uploads.length,2)
  assert.equal(s.runtime.readSave(),local)
  assert.equal(g.ticksBeforeSave,9)
  assert.equal(panel().token,token)
  const task = send('get',{goalId})
  assert.equal(task.strategy,strategy)
  assert.equal(task.used,1)
  assert.ok(uploads.every(params => params.p_save === expected))
  const data = g._parseLSSaveData(expected)
  assert.equal(data.calendar.weather,null)
  const outgoing = JSON.stringify([data,uploads])
  for (const marker of [strategy,owner,id,snapshot,token,task.last.snapshot,s.automation.saveId]) {
    assert.ok(!outgoing.includes(JSON.stringify(marker)))
  }
  g.resPool.get('manpower').value = 500
  assert.equal(await run('load',{confirmed:true,localRevision:s.revision,version:2}),undefined)
  assert.equal(s.runtime.g.resPool.get('manpower').value,0)
  assert.deepEqual(events,[['pause','active']])
  assert.deepEqual(send('list'),[])
  assert.throws(() => decide(true,token),{code:'review_expired'})
  assert.equal(s.runtime.g.time.queue.queueLength(),0)
})

function scheduledTools(t) {
  const ctx = gameplay(t)
  ctx.g.resPool.get('manpower').value = 1000
  return deliveryTools(ctx,ctx.proof)
}

function deliveryTools(ctx,proof) {
  const {send,a} = ctx
  const goal = send('get',{goalId})
  const [binding] = taskBindings(a.goals)
  const row = {id:scheduleId,kind:'every',everySeconds:goal.everyMinutes*60,status:'active',
    prompt:instruction(goal),target:{kind:'session',sessionId:owner},lastDelivery:{
      messageId:proof.messageId,scheduledAt:new Date(proof.time).toISOString(),targetSessionId:owner}}
  const [read,write,manage] = gameTools({get:() => ({view:async () => row})},
    (op,caller,args,receipt) => send(op,args,receipt),{binding})
  const session = {id:owner,seq:2,readEvents:async () => [
    {type:'turn/start'},{type:'user/message',data:{id:proof.messageId,source:{kind:'schedule'}}}]}
  const call = tool => async (args,error) => {
    const response = await tool.execute({goalId,...args},{agent:{session},signal:AbortSignal.timeout(4000)})
    if (error) {
      assert.equal(response.code,error)
      return response
    }
    assert.equal(response.ok,true,response.code)
    return response.result
  }
  return {...ctx,inspect:call(read),act:call(write),manage:call(manage),row}
}

test('overviews and resource reports stay compact, full page and target quotes stay available',integration,async t => {
  const {send,proof,inspect} = scheduledTools(t)
  const summary = await inspect()
  const full = await inspect({tab:'Bonfire'})
  const detailed = await inspect({detail:'full'})
  const size = view => Buffer.byteLength(JSON.stringify(view))
  assert.ok(size(summary) < size(full)/2)
  assert.ok(size(summary) < size(detailed))
  assert.deepEqual(summary.resources.map(r => ({max:0,perTick:0,...r})),detailed.resources)
  assert.deepEqual(summary.resources,full.resources)
  assert.equal(summary.goal.strategy,strategy)
  assert.ok(summary.choices.some(c => c.id === 'gather'))
  const field = 'buildings:field'
  assert.ok(full.choices.some(c => c.id === field))
  assert.throws(() => send('act',{goalId,id:field,snapshot:summary.snapshot},proof),{code:'not_quoted'})
  const hunt = await inspect({target:'village:huntBtn'})
  assert.equal(hunt.census,undefined)
  assert.ok(hunt.choices.find(c => c.id === huntAll).prices.some(p => p.id === 'manpower'))
  assert.ok((await inspect({tab:'Village'})).census.rows.length)
  const report = await inspect({resource:'manpower'})
  assert.equal(report.snapshot,undefined)
  assert.deepEqual(report.resources.map(r => r.id),['manpower'])
  assert.ok(report.resource.lines.length)
})

const actionsFor = (...ids) => ids.map(id => ({id}))

test('compact targets share inventory and return verified changes and fresh remaining choices',integration,async t => {
  const {inspect,act,g,s} = scheduledTools(t)
  const targets = ['craft:beam','craft:slab','village:huntBtn','religion:praiseBtn']
  g.resPool.get('faith').value = 100
  const wood = g.resPool.get('wood').value
  const full = await Promise.all(targets.map(target => inspect({target,detail:'full'})))
  const compact = await inspect({targets})
  assert.ok(JSON.stringify(compact).length < JSON.stringify(full).length/2)
  assert.equal(compact.goal.strategy,undefined)
  assert.equal(compact.calendar,undefined)
  assert.ok(compact.resources.every(r => !('perTick' in r)))
  assert.equal(compact.resources.filter(r => r.id === 'wood').length,1)
  assert.equal(compact.choices.some(c => c.id.includes('assign')),false)
  assert.equal(compact.choices.find(c => c.id === huntAll).batch,g.village.getMaxHuntAmt())
  const single = await inspect({target:targets[0],detail:'compact'})
  assert.deepEqual(single.choices,compact.choices.filter(c => c.id.split('/')[0] === targets[0]))
  const first = await act({snapshot:compact.snapshot,id:'craft:beam'})
  assert.deepEqual(first.changes.wood,[wood,wood-175])
  assert.ok(first.next.snapshot && first.next.snapshot !== compact.snapshot)
  assert.equal(first.next.choices.some(c => c.id.startsWith('craft:beam')),false)
  await act({snapshot:single.snapshot,id:'craft:beam'},'stale_snapshot')
  const args = {snapshot:first.next.snapshot,actions:actionsFor('craft:slab',huntAll,'religion:praiseBtn')}
  const batch = await act(args)
  assert.equal(batch.results.length,3)
  assert.ok(batch.results.every(r => r.saved && !r.snapshot && !r.goal))
  assert.equal(batch.results[1].batch,compact.choices.find(c => c.id === huntAll).batch)
  assert.equal(batch.goal.round.remaining,16)
  assert.equal(batch.changes.faith[0],100)
  assert.equal(batch.changes.manpower[1],g.resPool.get('manpower').value)
  assert.equal(batch.next,undefined)
  assert.equal(batch.stopped,undefined)
  assert.equal((await act(args)).duplicate,true)
  assert.equal(s.revision,4)
  const restored = game(t,s.record())
  assert.throws(() => restored.send('act',{goalId,...args},delivery()),{code:'stale_snapshot'})
  assert.equal(restored.a.goals[0].used,4)
})

test('one read per routine tab, live prices per committed step and no replay after a partial run',integration,async t => {
  const {s,g,a,send,proof,inspect} = gameplay(t)
  const targets = ['craft:beam','craft:slab','craft:plate','craft:steel','craft:gear','craft:scaffold','craft:concrate','craft:alloy']
  const read = t.mock.method(s,'inspect')
  const quote = inspect({targets})
  assert.equal(read.mock.callCount(),1)
  for (const target of targets) {
    const one = inspect({targets:[target]})
    assert.deepEqual(one.choices,quote.choices.filter(c => c.id.split('/')[0] === target))
  }
  const records = []
  s.persist = data => records.push(data)
  a.connect(a.emit,async () => {
    assert.equal(records.length,2)
    assert.equal(records[0].automation.goals[0].pending,quote.snapshot)
    assert.equal(records[1].automation.goals[0].pending,undefined)
    assert.equal(records[1].automation.goals[0].used,1)
    g.workshop.getCraft('slab').prices = [{name:'minerals',val:1}]
  })
  const args = {goalId,snapshot:quote.snapshot,actions:actionsFor(...targets)}
  const result = await send('act',args,proof)
  assert.equal(result.results.length,1)
  assert.deepEqual(result.stopped,{id:'craft:slab',code:'quote_changed'})
  assert.equal((await send('act',args,proof)).duplicate,true)
  assert.equal(records.length,2)
  assert.equal(s.revision,1)
})

test('a batch cannot continue past revocation, a replacement delivery or another panel mutation',integration,async t => {
  for (const interrupt of ['pause-resume','stop','replace','player']) {
    const {s,a,send,proof,inspect} = gameplay(t)
    const targets = ['craft:beam','craft:slab','craft:plate']
    a.reconcile([scheduleRow('active')])
    const {snapshot} = inspect({targets})
    const args = {goalId,snapshot,actions:actionsFor(...targets)}
    a.connect(a.emit,async () => {
      assert.equal(s.revision,1)
      if (interrupt === 'pause-resume') {
        a.reconcile([scheduleRow('paused')])
        a.reconcile([scheduleRow('active')])
      }
      if (interrupt === 'stop') a.stop(goalId,s.generation)
      if (interrupt === 'replace') a.reconcile([scheduleRow('active',{messageId:'next'})])
      if (interrupt === 'player') s.execute({op:'pause',generation:s.generation,checked:true})
    })
    const result = await send('act',args,proof)
    assert.equal(result.results.length,1)
    assert.ok(result.results[0].saved)
    assert.equal(result.stopped.code,interrupt === 'player' ? 'stale_snapshot' : 'schedule_changed')
    assert.equal(result.goal.used,1)
    assert.equal(a.batch,undefined)
    const restored = game(t,s.record())
    assert.throws(() => restored.send('act',args,proof))
    assert.equal(restored.s.revision,0)
  }
})

test('a Worker serves a panel and accepts stop between two durable steps',integration,async t => {
  const dir = mkdtempSync(join(tmpdir(),'kittens-batch-'))
  const seed = gameplay(t)
  const store = storeAt(dir)
  store.lock()
  try { store.commit(seed.s.record()) } finally { store.unlock() }
  const service = createService({dir,source:source.root,workerFactory:offlineWorker})
  t.after(async () => { await service.close(); rmSync(dir,{recursive:true,force:true}) })
  const targets = ['craft:beam','craft:slab','craft:plate','craft:steel']
  const proof = delivery()
  const {snapshot} = await service.automation('inspect',owner,{goalId,targets},proof)
  const {generation} = (await panelRequest(service,'state')).state
  const [result,read,stopped] = await Promise.all([
    service.automation('act',owner,{goalId,snapshot,actions:actionsFor(...targets)},proof),
    panelRequest(service,'state'),
    panelRequest(service,'stopAutomation',{id:goalId,generation})
  ])
  assert.ok(read.state.revision > 0 && read.state.revision < targets.length)
  assert.equal(result.stopped.code,'schedule_changed')
  assert.equal(stopped.state.revision,result.results.length)
  assert.equal(stopped.state.automation.rows[0].status,'cancelled')
  assert.equal(store.read().automation.goals[0].used,result.results.length)
})

test('grouped actions stop on changed shared costs, report the committed prefix and never replay it',integration,async t => {
  const {inspect,act,s,g} = scheduledTools(t)
  const trade = 'tradeBtn:nagas'
  const q = await inspect({targets:[trade,'village:huntBtn','craft:beam']})
  const args = {snapshot:q.snapshot,actions:actionsFor(trade,huntAll,'craft:beam')}
  const result = await act(args)
  assert.deepEqual(result.stopped,{id:huntAll,code:'quote_changed'})
  assert.deepEqual(result.results.map(r => r.id),[trade])
  assert.equal(result.goal.used,1)
  assert.ok(result.changes.manpower[1] < 1000)
  const remaining = result.next.choices.find(c => c.id === huntAll)
  assert.equal(remaining.batch,g.village.getMaxHuntAmt())
  assert.equal((await act(args)).duplicate,true)
  await act({...args,actions:actionsFor(trade,'craft:beam')},'stale_snapshot')
  assert.equal(s.revision,1)
  assert.equal((await act({id:huntAll,snapshot:result.next.snapshot})).batch,remaining.batch)
})

test('compact lists reject mixed selectors, forged controls, stale deliveries and over-budget groups before spending',integration,async t => {
  const {inspect,act,s,a,send,proof,row} = scheduledTools(t)
  const targets = ['craft:beam','craft:slab']
  for (const params of [{targets:[]},{targets:[...targets,...targets]},{targets:Array(9).fill('gather')},
    {targets,detail:'full'},{targets,tab:'Workshop'},{targets,target:'gather'},{targets:['reset:0']},
    {targets:['craft:beam/all']},{targets:[{id:'gather'}]}]) await inspect(params,'invalid_arguments')
  const {snapshot} = await inspect({targets})
  const actions = actionsFor(...targets)
  for (const params of [{},{actions:[]},{actions:[{id:'gather'}]},{actions,id:'gather'},{actions,count:2},
    {actions:actionsFor('craft:beam','craft:beam/all')},{actions:[...actions,{id:'gather',confirmed:true}]}]) {
    await act({snapshot,...params},'invalid_arguments')
  }
  await act({snapshot,actions:actionsFor('craft:beam','reset:0')},'not_quoted')
  await act({snapshot:(await inspect()).snapshot,actions},'not_quoted')
  assert.throws(() => send('act',{goalId,snapshot,actions},{...proof,messageId:'other'}),{code:'stale_snapshot'})
  assert.throws(() => a.request({command:'act',args:{goalId,snapshot,actions},owner:'other',delivery:proof}),{code:'goal_not_found'})
  a.goals[0].used = 199
  await act({snapshot,actions},'round_limit')
  row.status = 'paused'
  await act({snapshot,actions},'schedule_paused')
  assert.equal(s.revision,0)
})

test('a protected ingredient cannot be approved or hidden inside a group',integration,async t => {
  const {g,inspect,act,decide,s} = scheduledTools(t)
  g.workshop.getCraft('beam').prices = [{name:'timeCrystal',val:1}]
  g.resPool.get('timeCrystal').value = 250
  const q = await inspect({targets:['craft:slab','craft:beam']})
  const id = 'craft:beam/all'
  assert.equal(q.choices.find(c => c.id === id).requiresConfirmation,'rare_resources')
  await act({snapshot:q.snapshot,actions:actionsFor('craft:slab',id)},'single_action_only')
  assert.equal(s.revision,0)
  const proposal = await act({snapshot:q.snapshot,id})
  assert.equal(proposal.confirmationRequired,true)
  assert.equal(proposal.next,undefined)
  decide(false)
  assert.equal(g.resPool.get('timeCrystal').value,250)
  assert.ok((await inspect({targets:['craft:beam']})).choices.every(c => c.blocked === 'player_declined'))
})

test('a grouped click that disarms the resource watch stops the rest of the delivery',integration,t => {
  const {g,s,bind,send,a} = game(t,{save:advancedSave()})
  s.tick()
  bind(onFull)
  a.reconcile([scheduleRow('active')])
  const power = g.resPool.get('manpower')
  power.value = power.maxValue
  const proof = delivery()
  send('watch',watchPower,proof)
  const {snapshot} = send('inspect',{goalId,targets:['village:huntBtn','craft:beam']},proof)
  const result = send('act',{goalId,snapshot,actions:actionsFor(huntAll,'craft:beam')},proof)
  assert.equal(result.stopped.code,'condition_not_met')
  assert.equal(result.next,undefined)
  assert.equal(result.goal.used,1)
})

test('a failed second commit stops the group and cannot replay after recovery',integration,t => {
  const {s,send,proof,inspect,a} = gameplay(t)
  const targets = ['craft:beam','craft:slab','village:huntBtn']
  const {snapshot} = inspect({targets})
  const args = {goalId,snapshot,actions:actionsFor(...targets)}
  let persisted
  s.persist = record => {
    const goal = record.automation.goals[0]
    if (goal.used === 2 && !goal.pending) throw new Error('test interrupted write')
    persisted = record
  }
  assert.throws(() => send('act',args,proof),{code:'save_failed'})
  assert.equal(s.revision,2)
  assert.equal(a.goals[0].status,'uncertain')
  assert.equal(persisted.automation.goals[0].pending,snapshot)
  const restored = game(t,persisted)
  restored.a.observe()
  assert.equal(restored.a.goals[0].status,'uncertain')
  assert.throws(() => restored.send('act',args,proof),{code:'inactive_goal'})
  assert.equal(restored.s.revision,0)
})

test('rearm eight watches with a single checkpoint and roll back all latches on a failed save',integration,t => {
  const {s,g,a,send,events} = game(t,{save:advancedSave()})
  s.tick()
  const power = g.resPool.get('manpower')
  power.value = power.maxValue
  for (let i = 0; i < 8; i++) {
    const id = goalId+i, task = scheduleId+i
    const spec = send('preview',{...onFull,strategy:onFull.strategy+i})
    send('bind',{spec,goalId:id,scheduleId:task})
    a.reconcile([scheduleRow('active',{id,scheduleId:task})])
    send('watch',{...watchPower,goalId:id},{...delivery(),scheduleId:task})
  }
  const saved = []
  s.persist = record => {
    saved.push(record)
    if (saved.length === 1) throw new Error('disk unavailable')
  }
  const now = Date.now()
  power.value = 0
  assert.throws(() => a.observe(now),{code:'save_failed'})
  assert.ok(a.goals.every(goal => goal.edges[0].fired === 'message'))
  s.save()
  assert.ok(saved[1].automation.goals.every(goal => goal.edges[0].fired === 'message'))
  a.observe(now+1001)
  a.observe(now+2002)
  assert.equal(saved.length,3)
  assert.ok(saved[2].automation.goals.every(goal => !goal.edges[0].fired && !goal.edges[0].held))
  assert.equal(events.length,0)
  power.value = power.maxValue
  a.observe(now+3003)
  assert.equal(events.length,0,'the internal cooldown still applies after recovery')
  a.observe(now+60001)
  assert.equal(events.length,8)
})

test('a conditional task sets a live capacity watch, wakes on edges and hunts all via one real control',integration,t => {
  const {s,a,g,send,bind,events} = game(t,{save:advancedSave()})
  s.tick()
  const power = g.resPool.get('manpower')
  const cap = power.maxValue
  power.value = cap-1
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const advance = (ms = 1001) => { now += ms; a.observe(now) }
  const receipt = () => delivery(now)
  const read = () => send('inspect',{goalId,target:'village:huntBtn'},receipt())
  const hunt = (snapshot = read().snapshot) => send('act',{goalId,snapshot,id:huntAll},receipt())
  const spec = bind(onFull)
  assert.equal(spec.condition,true)
  assert.equal(spec.everyMinutes,10080)
  assert.ok(!instruction(spec).includes('喵力'))
  a.reconcile([scheduleRow('active',{messageId:undefined})])
  advance()
  assert.deepEqual(events,[['ready','active']])
  a.reconcile([scheduleRow('active',{floor:now+60000})])
  assert.equal(read().blocked,'watch_required')
  assert.throws(() => hunt(),{code:'watch_required'})
  const old = read().snapshot
  assert.deepEqual(send('watch',watchPower,receipt()).watch,{id:'manpower',when:'full'})
  assert.throws(() => hunt(old),{code:'stale_snapshot'})
  assert.throws(() => hunt(),{code:'condition_not_met'})
  assert.throws(() => send('watch',{...watchPower,resource:'gold'},receipt()),{code:'watch_already_set'})
  assert.equal(read().blocked,'condition_not_met')
  power.value = cap
  advance()
  assert.equal(events.length,1,'DSH floor')
  power.maxValue = cap+100
  advance(60000)
  assert.equal(events.length,1,'full tracks current capacity')
  power.maxValue = cap
  advance()
  advance()
  assert.equal(events.length,2)
  advance(10001)
  assert.equal(events.length,3,'a busy submission without a receipt can retry')
  const next = {...receipt(),messageId:'new'}
  a.reconcile([scheduleRow('active',{messageId:next.messageId})])
  advance(60001)
  assert.equal(events.length,3,'an admitted wake is not re-sent while full')
  assert.throws(() => hunt(),{code:'condition_not_met'})
  const check = () => send('inspect',{goalId,target:huntAll},next)
  const snap = check()
  assert.equal(snap.blocked,undefined)
  const n = g.village.getMaxHuntAmt()
  assert.ok(n > 20)
  assert.equal(snap.target.batch,n)
  assert.equal(snap.target.prices[0].amount,n*(100-g.getEffect('huntCatpowerDiscount')))
  const act = snapshot => send('act',{goalId,snapshot,id:huntAll},next)
  power.value--
  assert.throws(() => act(snap.snapshot),{code:'condition_not_met'})
  power.value = cap
  const result = act(check().snapshot)
  assert.equal(result.batch,n)
  assert.equal(result.count,1)
  assert.equal(result.goal.used,1)
  assert.equal(g.village.getMaxHuntAmt(),0)
  assert.equal(send('inspect',{goalId},next).blocked,'condition_not_met')
  assert.equal(game(t,s.record()).send('get',{goalId}).last.batch,n)
  power.value = cap
  advance()
  assert.equal(events.length,4,'rearms after the batch')
  a.reconcile([scheduleRow('paused',{messageId:'new'})])
  advance(60001)
  assert.equal(events.length,4)
  a.reconcile([scheduleRow('active',{messageId:'new'})])
  advance()
  assert.equal(events.length,5)
  a.reconcile([scheduleRow('deleted',{messageId:'new'})])
  advance(60001)
  assert.equal(events.length,5)
})

test('only an explicit resource task can arm one validated local condition',integration,t => {
  const {s,a,g,send,bind,events} = game(t)
  s.tick()
  assert.throws(() => bind({...freePlay,condition:true}),{code:'invalid_interval'})
  bind(onFull)
  const proof = delivery()
  a.reconcile([scheduleRow('active')])
  for (const args of [{resource:'__proto__'},{resource:'unknown'},{when:'script'},{amount:1},
    {when:'percent',amount:101},{when:'at_least',amount:Infinity},{when:'at_most',amount:-1}]) {
    assert.throws(() => send('watch',{...watchPower,...args},proof))
  }
  assert.throws(() => send('watch',watchPower,{...proof,messageId:'fake'}),{code:'invalid_delivery'})
  const catnip = g.resPool.get('catnip')
  catnip.value = catnip.maxValue
  send('watch',{goalId,resource:'catnip',when:'percent',amount:95},proof)
  assert.equal(send('inspect',{goalId},proof).blocked,undefined)
  a.observe(Date.now()+1100)
  assert.equal(events.length,0,'initial full condition is handled in the setup turn')
  const reopened = game(t,s.record())
  reopened.s.tick()
  reopened.g.resPool.get('catnip').value = reopened.g.resPool.get('catnip').maxValue
  reopened.a.reconcile([scheduleRow('active')])
  reopened.a.observe(Date.now()+3000)
  assert.deepEqual(reopened.events,[])
  const ordinary = gameplay(t)
  assert.throws(() => ordinary.send('watch',watchPower,ordinary.proof),{code:'outside_goal'})
  const once = game(t)
  once.bind({strategy,at:new Date(Date.now()+60000).toISOString()})
  assert.throws(() => once.send('watch',watchPower,proof),{code:'outside_goal'})
})

test('numeric thresholds are inclusive and a pending approval cannot outlive the resource condition',integration,t => {
  for (const [when,outside] of [['at_least',99],['at_most',101]]) {
    const {s,g,a,send,bind} = game(t,{save:advancedSave()})
    s.tick()
    bind({strategy:'在指定库存时申请政策。',condition:true})
    a.reconcile([scheduleRow('active')])
    const proof = delivery()
    const r = g.resPool.get('manpower')
    r.value = 100
    const args = {goalId,resource:'manpower',when,amount:100}
    send('watch',args,proof)
    const id = 'policies:liberty'
    const {snapshot,blocked} = send('inspect',{goalId,target:id},proof)
    assert.equal(blocked,undefined)
    assert.ok(send('act',{goalId,snapshot,id},proof).confirmationRequired)
    const {token} = s.state().automation.rows[0].review
    r.value = outside
    assert.throws(() => a.review({id:goalId,token,generation:s.generation,accept:true}),{code:'condition_not_met'})
    assert.ok(!g.science.getPolicy('liberty').researched)
    assert.equal(send('get',{goalId}).used,0)
  }
})

test('batch quotes enforce live prices and click limits, including craft, trade and protected materials',integration,t => {
  const {g,send,proof,inspect,act,panel,decide} = gameplay(t)
  const clicks = g.stats.getStat('totalClicks').val
  const trade = 'tradeBtn:nagas/100'
  const initial = inspect({target:trade})
  const n = g.diplomacy.getMaxTradeAmt(g.diplomacy.get('nagas'))
  assert.equal(initial.target.batch,n)
  assert.equal(initial.target.prices.find(p => p.id === 'gold').amount,n*g.diplomacy.getGoldCost())
  assert.throws(() => act(trade,undefined,2),{code:'invalid_count'})
  const manpower = g.resPool.get('manpower')
  const amount = manpower.value
  manpower.value = amount/2
  assert.throws(() => send('act',{goalId,id:trade,snapshot:initial.snapshot},proof),{code:'quote_changed'})
  assert.equal(manpower.value,amount/2)
  manpower.value = amount
  assert.equal(act(trade).batch,n)
  assert.equal(g.stats.getStat('totalClicks').val,clicks)
  const craft = 'craft:beam/all'
  const resource = g.resPool.get('wood')
  resource.value = 175*250+3
  const before = inspect({target:craft})
  assert.equal(before.target.batch,250)
  assert.equal(before.target.prices[0].amount,175*250)
  assert.equal(before.choices.find(c => c.id === 'craft:beam/5').batch,25)
  resource.value += 175
  assert.throws(() => send('act',{goalId,id:craft,snapshot:before.snapshot},proof),{code:'quote_changed'})
  assert.equal(act(craft).batch,251)
  assert.equal(g.stats.getStat('totalClicks').val,clicks+1)
  assert.equal(resource.value,3)
  const beam = g.workshop.getCraft('beam')
  beam.prices = [{name:'timeCrystal',val:1}]
  const crystals = g.resPool.get('timeCrystal')
  crystals.value = 250
  assert.equal(act(craft).confirmationRequired,true)
  assert.equal(panel().prices[0].amount,250)
  assert.equal(crystals.value,250)
  crystals.value++
  assert.throws(() => decide(true),{code:'quote_changed'})
  assert.equal(crystals.value,251)
  assert.equal(act(craft).confirmationRequired,true)
  decide(false)
  assert.equal(g.stats.getStat('totalClicks').val,clicks+1)
  const recipe = inspect({target:'craft:beam'}).choices.filter(c => c.id === 'craft:beam' || c.batch)
  assert.ok(recipe.length > 1 && recipe.every(c => c.blocked === 'player_declined'))
})

test('0.7.0 gameplay grants never acquire batch or watch permission',integration,t => {
  const {s,bind} = game(t,{save:advancedSave()})
  bind(freePlay)
  const record = s.record()
  const row = record.automation.goals[0]
  row.noticeVersion = 5
  row.strategyHash = createHash('sha256').update(JSON.stringify([5,strategy,{everyMinutes:10}])).digest('hex')
  const {send} = game(t,record)
  const proof = delivery()
  const read = send('inspect',{goalId,target:'village:huntBtn'},proof)
  assert.ok(read.choices.some(c => c.id === 'village:huntBtn'))
  assert.ok(!read.choices.some(c => c.batch))
  assert.throws(() => send('act',{goalId,id:huntAll,snapshot:read.snapshot},proof),{code:'not_quoted'})
  assert.throws(() => send('inspect',{goalId,targets:['village:huntBtn']},proof),{code:'outside_goal'})
  assert.throws(() => send('act',{goalId,snapshot:read.snapshot,actions:actionsFor('gather','refine')},proof),{code:'outside_goal'})
  assert.throws(() => send('watch',watchPower,proof),{code:'outside_goal'})
  row.condition = true
  assert.deepEqual(game(t,record).send('list'),[])
})

test('pause invalidates pending reviews, quotes and that delivery, and resume retains prior spend',integration,t => {
  const {a,s,g,act,inspect,proof,panel,decide,send,events} = gameplay(t)
  g.resPool.get('catnip').value = 1000
  act('gather')
  const snapshot = inspect().snapshot
  act('policies:liberty')
  const {token} = panel()
  for (const change of [{id:'other'},{owner:'other'},{scheduleId:'other'}]) {
    assert.equal(a.reconcile([scheduleRow('deleted',change)]),false)
    assert.equal(panel().token,token)
  }
  assert.equal(a.reconcile([scheduleRow('paused')]),true)
  assert.equal(a.reconcile([scheduleRow('paused')]),false)
  assert.equal(a.quotes.size,0)
  assert.equal(panel(),undefined)
  assert.equal(s.state().automation.rows[0].status,'paused')
  assert.throws(() => send('preview',freePlay),{code:'goal_exists'})
  assert.throws(() => inspect(),{code:'inactive_goal'})
  assert.throws(() => decide(true,token),{code:'review_expired'})
  a.reconcile([scheduleRow('active')])
  assert.throws(() => decide(true,token),{code:'review_expired'})
  assert.throws(() => inspect(),{code:'invalid_delivery'})
  assert.equal(g.science.getPolicy('liberty').researched,false)
  const fresh = {...proof,messageId:'new',time:proof.time+1}
  t.mock.method(Date,'now',() => fresh.time)
  const step = {goalId,snapshot,id:'gather'}
  assert.throws(() => send('act',step,fresh),{code:'stale_snapshot'})
  const next = send('inspect',{goalId},fresh)
  assert.equal(next.goal.used,1)
  assert.equal(send('act',{...step,snapshot:next.snapshot},fresh).goal.used,2)
  assert.deepEqual(events,[])
})

test('revocation dismisses only the native continuation of the bound task, including after a one-shot delivery',integration,t => {
  const {a,s,g,act,decide,send,proof,events} = gameplay(t,{once:true})
  g.opts.noConfirm = false
  a.reconcile([scheduleRow('ended',{delivered:true})])
  assert.equal(s.state().automation.rows[0].canPause,false)
  act('policies:liberty')
  decide(true)
  const prompt = s.runtime.signals.prompt
  assert.ok(prompt)
  a.reconcile([scheduleRow('deleted')])
  assert.equal(s.runtime.signals.prompt,null)
  assert.throws(() => s.execute({op:'answer',id:prompt.id,generation:s.generation,accept:true}))
  assert.equal(g.science.getPolicy('liberty').researched,false)
  assert.equal(send('get',{goalId},proof).status,'deleted')
  assert.equal(a.reconcile([scheduleRow('active')]),false)
  assert.deepEqual(events,[])
  const ordinary = gameplay(t)
  ordinary.s.execute({op:'reset',generation:ordinary.s.generation})
  const dialog = ordinary.s.runtime.signals.prompt
  assert.ok(dialog)
  ordinary.a.reconcile([scheduleRow('paused')])
  assert.equal(ordinary.s.runtime.signals.prompt,dialog)
  ordinary.answer(false)
  assert.equal(ordinary.a.stop(goalId,ordinary.s.generation).status,'cancelled')
  assert.equal(ordinary.a.reconcile([scheduleRow('active')]),false)
})

test('an edited or deleted task cannot reactivate, take up a slot or receive a pause on restart',integration,t => {
  const {s,a,send,events} = gameplay(t)
  const second = {...freePlay,strategy:'Keep food in reserve'}
  send('bind',{spec:send('preview',second),goalId:'second',scheduleId:'other'})
  a.reconcile([scheduleRow('changed'),scheduleRow('deleted',{id:'second',scheduleId:'other'})])
  assert.ok(s.state().automation.rows.every(row => !row.canPause && row.status !== 'active'))
  assert.deepEqual(events,[])
  const next = game(t,s.record())
  next.a.connect(() => assert.fail('must not edit a repurposed or deleted task'))
  assert.deepEqual(next.a.goals.map(g => g.status),['deleted','changed'])
  assert.equal(next.a.reconcile([scheduleRow('active')]),false)
  assert.equal(next.send('preview',freePlay).strategy,strategy)
  assert.equal(next.send('preview',second).strategy,second.strategy)
})

test('after restart a paused watch stays cold until DSH resume and can wake and hunt without a panel',integration,async t => {
  const {s,g,bind,send,a} = game(t,{save:advancedSave()})
  s.tick()
  const power = g.resPool.get('manpower')
  power.value = power.maxValue-1
  const spec = bind(onFull)
  a.reconcile([scheduleRow('active')])
  send('watch',watchPower,delivery())
  power.value = power.maxValue
  const dir = mkdtempSync(join(tmpdir(),'kittens-watch-'))
  const store = storeAt(dir)
  store.lock()
  try { store.commit(s.record()) }
  finally { store.unlock() }
  let starts = 0
  const row = {id:scheduleId,kind:'every',everySeconds:604800,target:{kind:'session',sessionId:owner},
    prompt:instruction(spec),status:'paused',updatedAt:'1',lastDelivery:{messageId:'message',targetSessionId:owner}}
  const ready = Promise.withResolvers()
  const schedule = {
    view:async () => structuredClone(row),
    submit:async (id,{text}) => {
      assert.equal(id,scheduleId)
      assert.match(text,/Resource condition observed/)
      assert.equal(row.status,'active')
      const proof = {...delivery(),messageId:'after-resume'}
      row.lastDelivery = {messageId:proof.messageId,targetSessionId:owner,scheduledAt:new Date(proof.time).toISOString()}
      await service.syncSchedules()
      ready.resolve(proof)
    }
  }
  const service = createService({dir,source:source.root,getSchedule:() => schedule,
    workerFactory:options => { starts++; return offlineWorker(options) },
    onAutomation:event => notifySchedule(schedule,event).catch(ready.reject)})
  t.after(async () => { await service.close(); rmSync(dir,{recursive:true,force:true}) })
  await service.restoreSchedules()
  assert.equal(starts,0)
  row.status = 'active'
  await service.syncSchedules()
  const timeout = setTimeout(() => ready.reject(new Error('Missing resource wake')),8000)
  t.after(() => clearTimeout(timeout))
  const receipt = await ready.promise
  assert.equal(starts,1)
  const state = await service.automation('inspect',owner,{goalId,target:'village:huntBtn'},receipt)
  assert.equal(state.blocked,undefined)
  const result = await service.automation('act',owner,{goalId,snapshot:state.snapshot,id:huntAll},receipt)
  assert.ok(result.batch > 20 && result.saved)
})

test('real Worker synchronizes only bound IDs, rechecks delayed approvals and reconciles before the first frame after restart',integration,async t => {
  const dir = mkdtempSync(join(tmpdir(),'kittens-sync-'))
  const store = storeAt(dir)
  store.lock()
  try { store.commit(game(t,{save:advancedSave()}).s.record()) }
  finally { store.unlock() }
  let row, service, reads = 0, reconciliations = 0, fail = false, delayRead
  const schedule = {
    view:async ({id}) => {
      assert.equal(id,scheduleId)
      reads++
      if (fail) throw new Error('unavailable')
      const snapshot = row
      delayRead?.started.resolve()
      if (delayRead) await delayRead.promise
      return snapshot
    },
    edit:() => assert.fail('external changes must not trigger a write')
  }
  const open = () => createService({dir,source:source.root,getSchedule:() => schedule,
    workerFactory:options => {
      const worker = offlineWorker(options)
      const post = worker.postMessage.bind(worker)
      worker.postMessage = message => {
        if (message.op === 'schedules') reconciliations++
        return post(message)
      }
      return worker
    },
    onAutomation:() => assert.fail('unexpected notification')})
  service = open()
  t.after(async () => { await service.close(); rmSync(dir,{recursive:true,force:true}) })
  const send = (command,args,receipt) => service.automation(command,owner,args,receipt)
  const rpc = async (op,args = {}) => {
    const response = await service.fetch(new Request('http://localhost/api/'+endpoint,{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',method:endpoint,rpcId:'1',payload:{after:'',op,...args}})
    }))
    return (await response.json()).result
  }
  const panel = async () => (await rpc('state')).value.state.automation.rows[0]
  await service.syncSchedules()
  const {generation} = (await rpc('state')).value.state
  assert.equal(reads,0)
  const spec = await send('preview',freePlay)
  const proof = delivery()
  row = {id:scheduleId,kind:'every',everySeconds:600,target:{kind:'session',sessionId:owner},
    prompt:instruction({...spec,id:goalId}),status:'active',updatedAt:'1',
    lastDelivery:{messageId:proof.messageId,targetSessionId:owner,scheduledAt:new Date(proof.time).toISOString()}}
  await send('bind',{spec,goalId,scheduleId})
  const initialReads = reads, initialPosts = reconciliations
  await Promise.all(Array.from({length:80},() => service.schedulesChanged()))
  assert.equal(reads-initialReads,2)
  assert.equal(reconciliations,initialPosts,'unchanged schedule should not wake the Worker')
  const propose = async receipt => {
    const {snapshot} = await send('inspect',{goalId,tab:'Queue',queueSource:'buildings'},receipt)
    await send('act',{goalId,id:'queue:add:buildings:field',snapshot},receipt)
    return (await panel()).review.token
  }
  const token = await propose(proof)
  const confirm = token => rpc('reviewAutomation',{id:goalId,generation,token,accept:true})
  row = {...row,status:'paused',updatedAt:'2'}
  // No change event yet. The panel may be showing a stale confirmation.
  assert.equal((await confirm(token)).value.delegation.error,'review_expired')
  assert.deepEqual(service.bindings(),[])
  assert.equal((await panel()).status,'paused')
  assert.equal((await rpc('schedules',{rows:[scheduleRow('active')]})).ok,false)
  await service.close()
  // Host startup and unrelated schedule events can reconcile discovery
  // without downloading game files or taking ownership of a save.
  const cold = createService({dir,getSchedule:() => schedule,workerFactory:() => assert.fail('unexpected game start')})
  await cold.restoreSchedules()
  assert.deepEqual(cold.bindings(),[])
  row = {...row,status:'active',updatedAt:'2a'}
  await cold.syncSchedules()
  assert.equal(cold.bindings()[0].id,goalId)
  assert.equal(cold.bindings()[0].revokedMessageId,proof.messageId)
  assert.equal(cold.bindings()[0].strategy,undefined)
  row = {...row,status:'paused',updatedAt:'2b'}
  await cold.syncSchedules()
  assert.deepEqual(cold.bindings(),[])
  await cold.close()
  service = open()
  assert.equal((await panel()).status,'paused')
  row = {...row,status:'active',updatedAt:'3'}
  await service.syncSchedules()
  assert.equal((await panel()).status,'active')
  assert.equal((await panel()).review,undefined)
  await assert.rejects(send('inspect',{goalId},proof),{code:'invalid_delivery'})
  const next = {...delivery(),messageId:'next'}
  row = {...row,updatedAt:'4',lastDelivery:{...row.lastDelivery,messageId:next.messageId}}
  await service.syncSchedules()
  await propose(next)
  row = {...row,updatedAt:'6'}
  await service.syncSchedules()
  assert.equal((await panel()).review,undefined)
  assert.equal((await panel()).status,'active')
  fail = true
  await service.syncSchedules()
  assert.equal((await panel()).status,'offline')
  assert.deepEqual(service.bindings(),[])
  fail = false
  await service.syncSchedules()
  assert.equal((await panel()).status,'active')
  const latest = {...delivery(),messageId:'latest'}
  row = {...row,updatedAt:'7',lastDelivery:{...row.lastDelivery,messageId:latest.messageId}}
  await service.syncSchedules()
  const pending = await propose(latest)
  const live = (await rpc('state')).value.state.generation
  const slow = delayRead = {...Promise.withResolvers(),started:Promise.withResolvers()}
  const earlier = rpc('reviewAutomation',{id:goalId,generation:live,token:pending,accept:true})
  await slow.started.promise
  const refreshing = service.schedulesChanged()
  delayRead = undefined
  row = {...row,updatedAt:'8',status:'paused'}
  const later = service.schedulesChanged()
  assert.equal(refreshing,later,'an overlapping edit must be checked by the trailing read')
  slow.resolve()
  const [decision] = await Promise.all([earlier,later])
  assert.equal(decision.value.delegation.error,'review_expired')
  assert.equal((await panel()).status,'paused')
  assert.equal((await send('get',{goalId})).used,0)
  await service.close()
  row = {id:scheduleId,code:'schedule_not_found'}
  service = open()
  await service.restoreSchedules()
  assert.deepEqual(service.bindings(),[])
  assert.equal((await panel()).status,'deleted')
  assert.deepEqual(service.bindings(),[])
  const before = reads
  await service.syncSchedules()
  assert.equal((await send('preview',freePlay)).strategy,strategy)
  assert.equal(reads,before)
})

test('gameplay covers every visible page, its reference catalogs and read-only reports without navigating',integration,t => {
  const {s,g,inspect} = gameplay(t)
  const before = {...s.runtime.activeView}
  const tabs = s.state().tabs.map(t => t.id)
  assert.equal(tabs.length,11)
  for (const tab of tabs) {
    const state = inspect({tab})
    assert.equal(state.tab,tab)
    if (['Achievements','Stats'].includes(tab)) {
      assert.ok(state.reports.length)
      assert.deepEqual(state.choices,[])
    }
    for (const key of ['messages','prompt','save','cloud','options','proposal']) assert.ok(!(key in state))
  }
  const menus = gameTools({},null)[0].parameters.properties
  for (const catalog of menus.catalog.enum) assert.ok(Object.keys(inspect({catalog}).catalog).length,catalog)
  const r = inspect({target:'spaceMission:moonMission'})
  assert.equal(r.target.val,1)
  assert.ok(r.target.unlocksFrom.some(e => e.id === 'spaceMission:orbitalLaunch'))
  assert.ok(inspect({tab:'Village',census:1}).census.rows.length)
  assert.ok(inspect({tab:'Trade'}).trade.some(r => r.terms.length))
  assert.ok(inspect({tab:'Time'}).time.reset)
  assert.ok(inspect({resource:'catnip'}).resource.lines.length)
  assert.deepEqual(s.runtime.activeView,before)
  assert.equal(s.revision,0)
  assert.equal(g.devMode,false)
})

test('real controllers manage jobs, engineers, buildings, observation, festivals, trade, space and time',integration,t => {
  const {g,s,act,inspect,send,proof} = gameplay(t)
  const job = g.village.getJob('woodcutter')
  const n = job.value
  assert.equal(act('job:woodcutter/unassignLinks/unassign').after,n-1)
  assert.equal(act('job:woodcutter').after,n)
  const craft = g.workshop.getCraft('thorium')
  const m = craft.value
  assert.equal(act('craft:thorium/unassignCraftLinks/unassign').after,m-1)
  assert.equal(act('craft:thorium/assignCraftLinks/assign').after,m)
  const mine = g.bld.get('mine')
  const on = mine.on
  assert.equal(act('buildings:mine/off').after,on-1)
  assert.equal(act('buildings:mine/on').after,on)
  const link = 'buildings:steamworks/toggleAutomationLink0'
  const stale = inspect({target:link})
  const steam = g.bld.get('steamworks')
  steam.isAutomationEnabled = !steam.isAutomationEnabled
  assert.throws(() => send('act',{goalId,id:link,snapshot:stale.snapshot},proof),{code:'quote_changed'})
  const toggle = act(link)
  assert.notEqual(toggle.before,toggle.after)
  g.calendar.observeRemainingTime = 10
  const events = g.stats.getStat('eventsObserved').val
  assert.equal(act('observe').after,events+1)
  const days = g.calendar.festivalDays
  assert.ok(act('village:festivalBtn').after > days)
  const manpower = g.resPool.get('manpower').value
  assert.ok(act('tradeBtn:nagas').after < manpower)
  const mission = g.space.getProgram('moonMission')
  Object.assign(mission,{unlocked:true,val:0,on:0})
  g.render()
  assert.equal(act('spaceMission:moonMission').after,1)
  assert.equal(act('spaceBuilding:spaceStation/on').after,1)
  assert.equal(act('time:0').after,1)
  const restored = game(t,s.record()).send('get',{goalId})
  assert.equal(restored.last.id,'time:0')
  assert.equal(restored.round.counts['tradeBtn:nagas'],1)
  assert.equal(restored.round.counts[link],1)
})

test('census uses the exact kitten on the requested page and blocks unquoted controls',integration,t => {
  const {s,inspect,act,send,proof} = gameplay(t)
  const args = {tab:'Village',census:1}
  const state = inspect(args)
  const promote = state.choices.find(c => c.id.endsWith('/promote'))
  assert.ok(state.census.rows.some(k => k.id === promote.id.split('/')[0]))
  const unrelated = inspect({target:'job:farmer'})
  assert.throws(() => send('act',{goalId,id:promote.id,snapshot:unrelated.snapshot},proof),{code:'not_quoted'})
  const changed = act(promote.id,args)
  assert.equal(changed.after,changed.before+1)
  const leader = inspect(args).choices.find(c => c.id.endsWith('/leader'))
  assert.equal(act(leader.id,args).after,1)
  assert.equal(inspect().village.leader,leader.id.split('/')[0])
  assert.equal(game(t,s.record()).send('get',{goalId}).last.id,leader.id)
})

test('risky actions stay proposals, even with native prompts disabled, until an exact single-use decision',integration,t => {
  const {s,g,a,send,proof,inspect,act,panel,decide} = gameplay(t)
  g.opts.noConfirm = true
  const ids = ['policies:liberty','buildings:warehouse/stageLinks/upgrade/0','prestige:burnParagon',
    'religion:sacrificeBtn','religion:adoreBtn','chronoforge:0','reset:0','challenge:ironWill',
    'queue:add:policies:liberty','job:clear','buyBcoin:leviathans','loadout:new']
  for (const id of ids) {
    const item = inspect({target:id}).choices.find(c => c.id === id)
    assert.ok(item?.requiresConfirmation,id)
  }
  const field = g.bld.get('field')
  const amount = field.val
  const id = 'buildings:field/sell'
  assert.throws(() => act(id,{target:id},2),{code:'invalid_count'})
  const response = act(id)
  assert.equal(response.count,0)
  assert.equal(response.saved,false)
  assert.equal(response.confirmationRequired,true)
  assert.equal(field.val,amount)
  const {token} = panel()
  assert.ok(token)
  for (const obj of [response,s.record(),send('get',{goalId}),inspect()]) assert.ok(!JSON.stringify(obj).includes(token))
  assert.equal(inspect().blocked,'review_pending')
  assert.throws(() => act('explore'),{code:'review_pending'})
  assert.throws(() => send('complete',{goalId},proof),{code:'review_pending'})
  assert.throws(() => send('review',{goalId,token,accept:true},proof),{code:'unknown_command'})
  assert.throws(() => decide(true,'fake'),{code:'review_expired'})
  assert.equal(field.val,amount)
  decide(true)
  assert.equal(field.val,amount-1)
  assert.equal(a.goals[0].used,1)
  assert.equal(a.goals[0].last.id,id)
  assert.throws(() => decide(true,token),{code:'review_expired'})
  assert.equal(field.val,amount-1)
})

test('rejection, expiration, cancellation, reloading, repricing and manual changes revoke the proposed operation',integration,t => {
  const {s,g,a,act,panel,decide,inspect} = gameplay(t)
  const policy = 'policies:liberty'
  act(policy)
  decide(false)
  assert.equal(inspect({target:policy}).target.blocked,'player_declined')
  assert.throws(() => act(policy),{code:'player_declined'})
  assert.throws(() => act('queue:add:policies:liberty'),{code:'player_declined'})
  const id = 'religion:sacrificeBtn'
  const original = g.resPool.get('unicorns').value
  act(id)
  const {expires,token} = panel()
  const restored = game(t,s.record())
  assert.equal(restored.s.state().automation.rows[0].review,undefined)
  assert.deepEqual(restored.send('get',{goalId}).declined,[policy])
  a.observe(expires+1)
  assert.throws(() => decide(true,token),{code:'review_expired'})
  act(id)
  s.execute({op:'save',generation:s.generation})
  assert.throws(() => decide(true),{code:'review_expired'})
  act('prestige:burnParagon')
  g.resPool.get('paragon').value++
  assert.throws(() => decide(true),{code:'quote_changed'})
  act(id)
  const last = panel().token
  a.stop(goalId,s.generation)
  assert.throws(() => decide(true,last),{code:'review_expired'})
  assert.equal(g.resPool.get('unicorns').value,original)
  assert.equal(g.science.getPolicy('liberty').researched,false)
})

test('a one-shot can leave a proposal for the player and never accepts native prompts',integration,t => {
  const {s,g,act,decide,send,answer,proof} = gameplay(t,{once:true})
  g.opts.noConfirm = false
  act('policies:liberty')
  assert.equal(send('end',{goalId},proof).status,'active')
  assert.equal(s.runtime.signals.prompt,null)
  decide(true)
  assert.ok(s.runtime.signals.prompt)
  assert.equal(g.science.getPolicy('liberty').researched,false)
  assert.throws(() => act('explore'),{code:'confirmation_pending'})
  answer(true)
  assert.equal(g.science.getPolicy('liberty').researched,true)
  const status = send('get',{goalId})
  assert.equal(status.status,'ended')
  assert.equal(status.used,1)
})

test('a challenge reset needs both the panel and the native answer and invalidates prior grants',integration,t => {
  const {s,g,a,act,decide,answer} = gameplay(t)
  const original = s.generation
  const name = g.challenges.challenges.find(c => c.unlocked && !c.pending && c.name !== 'ironWill').name
  act('challenge:'+name)
  act('challenge:apply')
  assert.ok(s.state().automation.rows[0].review.selection.includes(name))
  assert.equal(s.generation,original)
  assert.equal(s.runtime.signals.prompt,null)
  decide(true)
  assert.ok(s.runtime.signals.prompt)
  assert.equal(s.generation,original)
  answer(true)
  assert.notEqual(s.generation,original)
  assert.equal(a.goals.length,0)
  assert.equal(a.reviews.size,0)
  assert.ok(s.runtime.g.challenges.isActive(name))
})

test('guards reject administrative, forged, stale and cheat-mode writes without changing the game',integration,t => {
  const {g,s,send,proof,inspect,act} = gameplay(t,{fresh:true})
  const {snapshot} = inspect()
  for (const id of ['wipe','reset','answer','import','cloud','pause','export','save','option','script','devMode',
    'buildings:hut/sell','queue:add:policies:liberty','__proto__','constructor','gather/allLink0']) {
    assert.throws(() => send('act',{goalId,id,snapshot},proof),{code:'not_quoted'},id)
  }
  g.devMode = true
  assert.throws(() => act('gather'),{code:'invalid_game_mode'})
  g.devMode = false
  g.ironWill = false
  g.gatherClicks = 2499
  assert.throws(() => act('gather'),{code:'gather_cooldown'})
  assert.equal(s.revision,0)
  assert.equal(g.cheatMode,false)
})

test('0.6.0 strategies retain their instruction and limited actions without silent upgrades',integration,t => {
  const ctx = game(t,{save:advancedSave()})
  ctx.s.tick()
  ctx.bind(freePlay)
  const record = ctx.s.record()
  const row = record.automation.goals[0]
  row.noticeVersion = 4
  row.strategyHash = createHash('sha256').update(JSON.stringify([strategy,{everyMinutes:10}])).digest('hex')
  const {s,g,send} = game(t,record)
  s.tick()
  const proof = delivery()
  const legacy = send('get',{goalId})
  assert.equal(legacy.noticeVersion,4)
  assert.equal(instruction(legacy),instruction(row))
  const state = send('inspect',{goalId,tab:'Trade'},proof)
  assert.equal(state.choices.length,0)
  assert.throws(() => send('act',{goalId,snapshot:state.snapshot,id:'tradeBtn:nagas'},proof),{code:'unsupported_action'})
  const bloodstone = g.workshop.getCraft('bloodstone')
  bloodstone.unlocked = true
  const target = 'craft:bloodstone'
  const rare = send('inspect',{goalId,target},proof)
  assert.equal(rare.target.blocked,'player_required')
  assert.throws(() => send('act',{id:target,goalId,snapshot:rare.snapshot},proof),{code:'player_required'})
  const changed = structuredClone(record)
  changed.automation.goals[0].noticeVersion = 5
  assert.deepEqual(game(t,changed).send('list'),[])
})

test('queue changes require individual approvals, recheck membership and keep history on a fresh load',integration,t => {
  const {s,g,act,decide,inspect} = gameplay(t)
  const q = g.time.queue
  const id = 'queue:add:buildings:field'
  act(id)
  assert.equal(q.queueLength(),0)
  decide(true)
  assert.equal(q.queueLength(),1)
  act('queue:remove:0')
  q.queueItems[0] = {...q.queueItems[0]}
  assert.throws(() => decide(true),{code:'quote_changed'})
  assert.equal(q.queueLength(),1)
  act('queue:remove:0')
  decide(true)
  assert.equal(inspect({tab:'Queue'}).queue.length,0)
  const restored = game(t,s.record()).send('get',{goalId})
  assert.equal(restored.used,2)
  assert.equal(restored.last.id,'queue:remove:0')
})

test('DSH retiming preserves the approved command, legacy display name and spend across a restart',integration,t => {
  const {s,send,a} = game(t)
  s.tick()
  const spec = send('preview',freePlay)
  send('bind',{spec,goalId,scheduleId,title:'kittensgame · 保留旧委托名'})
  const proof = delivery()
  const initial = scheduleRow('active',{updatedAt:'1',timing:{everyMinutes:10}})
  a.reconcile([initial])
  const {snapshot} = send('inspect',{goalId},proof)
  send('act',{id:'gather',snapshot,goalId,count:2},proof)
  const prompt = instruction(a.goals[0])
  const rrule = 'DTSTART;TZID=Asia/Shanghai:20300102T143000\nRRULE:FREQ=MINUTELY;INTERVAL=5;COUNT=9'
  a.reconcile([{...initial,timing:{rrule},updatedAt:'2'}])
  assert.equal(instruction(a.goals[0]),prompt)
  assert.throws(() => send('inspect',{goalId},proof),{code:'invalid_delivery'})
  const restored = game(t,s.record())
  const task = restored.send('get',{goalId})
  assert.equal(task.rrule,rrule)
  assert.equal(task.everyMinutes,undefined)
  assert.equal(task.used,2)
  assert.equal(instruction(task),prompt)
  assert.equal(restored.s.state().automation.rows[0].title,'保留旧委托名')
  assert.throws(() => restored.send('inspect',{goalId},proof),{code:'invalid_delivery'})
  restored.a.reconcile([{...initial,timing:{everyMinutes:60},updatedAt:'3'}])
  assert.equal(restored.send('get',{goalId}).everyMinutes,60)
  assert.equal(restored.send('get',{goalId}).rrule,undefined)
  const record = restored.s.record()
  record.automation.goals[0].strategy = 'tampered'
  assert.deepEqual(game(t,record).send('list'),[])
})

test('only the verified last recurring turn can retain an approval after DSH becomes idle',integration,t => {
  const {a,act,proof,panel,send,decide} = gameplay(t)
  const last = scheduleRow('ended',{delivered:true,final:true,executing:true,messageId:proof.messageId})
  a.reconcile([last])
  act('policies:liberty')
  const {token} = panel()
  send('end',{goalId},proof)
  a.reconcile([{...last,executing:false}])
  assert.equal(panel().token,token)
  assert.throws(() => send('inspect',{goalId},{...proof,messageId:'other'}),{code:'invalid_delivery'})
  decide(false)
  assert.equal(send('get',{goalId}).status,'ended')
  assert.throws(() => decide(true,token),{code:'review_expired'})
  const idle = game(t)
  idle.bind(freePlay)
  idle.a.reconcile([{...last,executing:false}])
  assert.equal(idle.send('get',{goalId}).status,'ended')
})

test('competing game editors and a DSH edit cannot overwrite each other or replace a binding',integration,async t => {
  const dir = mkdtempSync(join(tmpdir(),'kittens-amend-'))
  let service,row,writes = 0
  const schedule = {
    async create({title,prompt,target,timing}) {
      assert.equal(row,undefined)
      return row = {id:scheduleId,title,prompt,target:{...target,sessionId:owner},
        kind:timing.kind,everySeconds:timing.every_seconds,updatedAt:'1',status:'active'}
    },
    async view({id}) { assert.equal(id,scheduleId); return row },
    async edit({id,action,expectedUpdatedAt,patch}) {
      assert.equal(action,'update')
      assert.equal(id,scheduleId)
      assert.equal(expectedUpdatedAt,row.updatedAt)
      assert.deepEqual(Object.keys(patch).sort(),['prompt','timing'])
      writes++
      row = {...row,everySeconds:patch.timing.every_seconds,prompt:patch.prompt,updatedAt:String(+row.updatedAt+1)}
      // DSH publishes the event before the writer sees edit() return.
      void service.schedulesChanged()
      await setImmediate()
      return row
    }
  }
  const open = () => createService({dir,source:source.root,workerFactory:offlineWorker,getSchedule:() => schedule})
  service = open()
  t.after(async () => { await service.close(); rmSync(dir,{recursive:true,force:true}) })
  const {generation} = (await panelRequest(service,'state')).state
  const rpc = async (op,args={}) => (await panelRequest(service,op,{generation,...args})).delegation
  const first = await rpc('previewAutomation',{draft:freePlay})
  assert.ok((await rpc('createAutomation',{token:first.review.token,confirmed:true})).created)
  const [{id}] = service.bindings()
  const edit = async (pane,everyMinutes) => {
    const {editing} = (await rpc('automationOptions',{id,pane})).options
    const draft = {strategy:'changed '+everyMinutes,everyMinutes}
    const {review} = await rpc('previewAutomation',{id,pane,version:editing.version,draft})
    return {pane,action:'update',id,token:review.token,confirmed:true}
  }
  const stale = await edit('first',5)
  row = {...row,everySeconds:1200,updatedAt:'2'}
  await service.schedulesChanged()
  assert.equal((await rpc('editAutomation',stale)).error,'schedule_changed')
  assert.equal(writes,0)
  const one = await edit('first',60), two = await edit('second',5)
  assert.equal((await rpc('editAutomation',{...one,id:'other'})).error,'preview_expired')
  assert.equal((await rpc('createAutomation',one)).error,'preview_expired')
  const results = await Promise.all([one,two].map(change => rpc('editAutomation',change)))
  assert.equal(results.filter(result => result.edited).length,1)
  assert.equal(results.filter(result => result.error === 'schedule_changed').length,1)
  assert.equal(writes,1)
  assert.equal((await rpc('editAutomation',one)).error,'preview_expired')
  await service.close()
  service = open()
  const task = await service.automation('get',owner,{goalId:id})
  assert.equal(task.scheduleId,scheduleId)
  assert.equal(task.everyMinutes,row.everySeconds/60)
  assert.equal(task.strategy,'changed '+task.everyMinutes)
  assert.equal(task.status,'active')
  assert.equal(row.prompt,instruction(task))
  assert.ok(!row.prompt.includes(task.strategy))
})

const mixedRules = [
  {id:'manpower',when:'full',recover:70,cooldownMinutes:10},
  {id:'faith',when:'percent',amount:95,recover:40},
  {id:'wood',when:'at_least',amount:1000,recover:500}
]
const mixedTask = {strategy:'喵力满时打猎，信仰达 95% 时赞美太阳，木材达到 1000 时合成木梁。',condition:true}
const watchArgs = (rules = mixedRules) => ({goalId,watches:rules.map(({id,...rule}) => ({resource:id,...rule}))})
const mixedClicks = [
  {id:huntAll,trigger:'manpower'},
  {id:'religion:praiseBtn',trigger:'faith'},
  {id:'craft:beam',trigger:'wood'}
]
function monitored(t,record = {save:advancedSave()}) {
  const ctx = game(t,record)
  ctx.s.tick()
  const [power,faith,wood] = mixedRules.map(rule => ctx.g.resPool.get(rule.id))
  power.maxValue = 1000
  faith.maxValue = 2000
  power.value = faith.value = wood.value = 0
  return {...ctx,power,faith,wood}
}

const watchSetup = {operation:'watch',watches:watchArgs().watches.map((rule,i) =>
  ({...rule,target:mixedClicks[i].id.split('/')[0]}))}

function setupTools(t) {
  const ctx = monitored(t)
  ctx.bind(mixedTask)
  ctx.a.reconcile([scheduleRow('active')])
  return deliveryTools(ctx,delivery())
}

test('resource setup checks once and a later delivery quotes only matching controls after restart',integration,async t => {
  const {s,inspect,manage,row} = setupTools(t)
  const bytes = data => Buffer.byteLength(JSON.stringify(data))
  const setup = await inspect()
  const full = await inspect({detail:'full'})
  assert.equal(setup.blocked,'watch_required')
  assert.equal(setup.goal.strategy,mixedTask.strategy)
  assert.equal(setup.goal.everyMinutes,undefined)
  assert.equal(setup.snapshot,undefined)
  assert.ok(setup.resources.some(r => r.id === 'manpower' && r.max === 1000))
  assert.ok(setup.resources.every(r => r.label && r.value === undefined && r.perTick === undefined))
  assert.ok(bytes(setup) < bytes(full)/2)
  const receipt = await manage(watchSetup)
  assert.deepEqual(receipt.triggered,[])
  assert.ok(bytes(setup)+bytes(receipt) < 3800,'setup plus the live result should stay below one old overview')
  assert.equal(receipt.next,undefined)
  assert.equal(receipt.everyMinutes,undefined)
  assert.equal(s.revision,0)
  const idle = await inspect()
  assert.equal(idle.blocked,'condition_not_met')
  assert.equal(idle.snapshot,undefined)
  assert.equal(idle.resources,undefined)
  assert.ok(bytes(idle) < bytes(full)/4)
  const restored = monitored(t,s.record())
  restored.a.reconcile([scheduleRow('active')])
  restored.power.value = 1000
  const proof = {...delivery(),messageId:'hungry'}
  restored.a.reconcile([scheduleRow('active',{messageId:proof.messageId})])
  const run = deliveryTools(restored,proof)
  assert.equal(run.row.prompt,row.prompt)
  assert.equal(taskBindings(restored.a.goals)[0].armed,true)
  await run.manage(watchSetup,'invalid_arguments')
  const ready = await run.inspect()
  assert.deepEqual(ready.goal.triggered,['manpower'])
  assert.ok(ready.choices.some(c => c.id === huntAll && c.batch === 10))
  assert.ok(ready.choices.every(c => c.id.startsWith('village:huntBtn')))
  assert.deepEqual(ready.resources.map(r => r.id),['manpower'])
  assert.ok(bytes(ready) < bytes(full)/2)
  assert.equal(ready.calendar,undefined)
  assert.equal(ready.goal.strategy,mixedTask.strategy)
  const request = {...mixedClicks[0],snapshot:ready.snapshot}
  assert.equal((await run.act(request)).batch,10)
  assert.ok((await run.act(request)).duplicate)
  assert.equal(restored.s.revision,1)
})

test('setup quotes and single stale triggers preserve the remaining work without spending or polling',integration,async t => {
  const {power,wood,faith,manage,act,s} = setupTools(t)
  power.value = wood.value = 1000
  faith.value = 1900
  const {next,triggered} = await manage(watchSetup)
  assert.deepEqual(triggered,['manpower','faith','wood'])
  assert.ok(next.snapshot && next.choices.some(c => c.id === huntAll))
  assert.equal(next.goal,undefined)
  assert.equal(s.revision,0)
  const request = {snapshot:next.snapshot,...mixedClicks[0]}
  await act({...request,trigger:'faith'},'invalid_trigger')
  await act({...request,fromWatch:true},'invalid_arguments')
  power.value--
  const skipped = await act(request)
  assert.equal(skipped.saved,false)
  assert.equal(skipped.count,0)
  assert.deepEqual(skipped.skipped,[{...mixedClicks[0],code:'condition_not_met'}])
  assert.deepEqual(skipped.goal.triggered,['faith','wood'])
  assert.equal(skipped.goal.used,0)
  assert.ok(skipped.next.choices.every(c => !c.id.startsWith('village:huntBtn')))
  assert.equal((await act(request,'stale_snapshot')).recovery,'recheck')
  const rest = {snapshot:skipped.next.snapshot,actions:mixedClicks.slice(1)}
  const result = await act(rest)
  assert.equal(result.results.length,2)
  assert.ok((await act(rest)).duplicate)
  assert.equal(s.revision,2)
  assert.ok(faith.value < 1 && wood.value === 825 && power.value === 999)
})

test('a stale group leaves independent triggers usable, but a global stop always wins',integration,async t => {
  const {power,wood,faith,manage,act,s,row} = setupTools(t)
  power.value = wood.value = 1000
  faith.value = 1900
  const {next} = await manage(watchSetup)
  power.value = faith.value = 0
  const result = await act({snapshot:next.snapshot,actions:mixedClicks.slice(0,2)})
  assert.equal(result.skipped.length,2)
  assert.deepEqual(result.goal.triggered,['wood'])
  const last = {snapshot:result.next.snapshot,...mixedClicks[2]}
  row.status = 'paused'
  assert.equal((await act(last,'schedule_paused')).recovery,'stop')
  row.status = 'active'
  wood.value--
  assert.equal((await act(last,'condition_not_met')).recovery,'wait')
  assert.equal(s.revision,0)
})

test('existing watches without lookup hints still support focused and full inspections after a stale single action',integration,async t => {
  const {power,faith,manage,inspect,act,s} = setupTools(t)
  power.value = 1000
  faith.value = 1900
  const setup = await manage({operation:'watch',...watchArgs()})
  assert.equal(setup.next,undefined)
  const live = await inspect()
  assert.deepEqual(live.resources.map(r => r.id),['manpower','faith'])
  assert.ok(!live.snapshot && !live.choices.length)
  assert.ok((await inspect({detail:'full'})).calendar)
  const hunt = await inspect({target:'village:huntBtn'})
  power.value--
  const skipped = await act({snapshot:hunt.snapshot,...mixedClicks[0]})
  assert.deepEqual(skipped.goal.triggered,['faith'])
  assert.equal(skipped.saved,false)
  const remaining = await inspect({targets:['religion:praiseBtn']})
  assert.ok((await act({snapshot:remaining.snapshot,...mixedClicks[1]})).saved)
  assert.equal(s.revision,1)
})

test('watch lookup hints accept only known main IDs and report absent capacity without guessing a threshold',integration,async t => {
  const {manage,inspect,s} = setupTools(t)
  const watch = (rule,error) => manage({operation:'watch',watches:[{resource:'beam',when:'full',...rule}]},error)
  for (const target of ['village:huntBtn/allLink0','reset:0','tradeBtn:missing','craft:unknown','craft:beam/all']) {
    const error = await watch({target},'invalid_watch_target')
    assert.equal(error.recovery,'correct')
    assert.ok(error.hint)
  }
  assert.equal((await watch({amount:100},'invalid_threshold')).recovery,'correct')
  assert.equal((await inspect()).blocked,'watch_required')
  const result = await watch({})
  assert.deepEqual(result.noCapacity,['beam'])
  assert.deepEqual(result.triggered,[])
  assert.equal(s.revision,0)
})

test('existing single-resource saves keep the original prompt and wait for a new edge after migration',integration,t => {
  const original = monitored(t)
  const goal = original.bind(onFull)
  const record = original.s.record()
  const watch = {id:'manpower',when:'full'}
  Object.assign(record.automation.goals[0],{watch,fired:'message'})
  const {a,power,send,events,s} = monitored(t,record)
  power.value = 1000
  a.reconcile([scheduleRow('active',{updatedAt:'1'})])
  const now = Date.now()
  a.observe(now)
  assert.deepEqual(events,[])
  const migrated = send('inspect',{goalId},delivery()).goal
  assert.equal(instruction(migrated),instruction(goal))
  assert.deepEqual(migrated.watch,watch)
  assert.deepEqual(send('options',{generation:s.generation,id:goalId}).editing,
    {id:goalId,version:'1',strategy:onFull.strategy,condition:true})
  power.value = 900
  a.observe(now+1000)
  power.value = 1000
  a.observe(now+2000)
  assert.deepEqual(events,[['ready','active']])
  assert.equal(send('inspect',{goalId},delivery()).blocked,'condition_not_met')
  assert.deepEqual(s.record().automation.goals[0].watches,[watch])
})

test('editing resource tasks revokes old quotes and reviews without resetting budget or changing the session',integration,t => {
  const {s,a,bind,send,power,faith,wood,events} = monitored(t)
  bind(mixedTask)
  power.value = 1000
  faith.value = 1900
  wood.value = 1000
  a.reconcile([scheduleRow('active',{updatedAt:'2'})])
  const proof = delivery(Date.now()-1000)
  send('watch',watchArgs(),proof)
  const inspect = target => send('inspect',{goalId,target},proof)
  const click = (id,trigger) => send('act',{goalId,id,trigger,snapshot:inspect(id).snapshot},proof)
  assert.deepEqual(click(huntAll,'manpower').goal.triggered,['faith','wood'])
  const {snapshot} = inspect('craft:beam')
  assert.ok(click('policies:liberty','faith').confirmationRequired)
  const {token} = s.state().automation.rows[0].review
  const editing = {id:goalId,version:'2'}
  assert.throws(() => send('preview',{...freePlay,editing}),{code:'invalid_scope'})
  const spec = send('preview',{...onFull,editing})
  const updated = send('amend',{spec})
  assert.equal(updated.used,1)
  assert.equal(updated.scheduleId,scheduleId)
  assert.equal(updated.id,goalId)
  assert.equal(updated.watches,undefined)
  assert.equal(updated.review,undefined)
  assert.throws(() => a.request({command:'get',owner:'other',args:{goalId}}),{code:'goal_not_found'})
  assert.throws(() => a.review({id:goalId,generation:s.generation,token,accept:true}),{code:'review_expired'})
  assert.throws(() => send('act',{snapshot,goalId,...mixedClicks[2]},proof),{code:'stale_snapshot'})
  assert.throws(() => inspect(),{code:'invalid_delivery'})
  a.reconcile([scheduleRow('active',{updatedAt:'3'})])
  a.observe()
  assert.deepEqual(events,[['ready','active']])
  const next = {...delivery(),messageId:'revised'}
  a.reconcile([scheduleRow('active',{updatedAt:'4',messageId:next.messageId})])
  assert.equal(send('inspect',{goalId},next).blocked,'watch_required')
  assert.deepEqual(send('watch',watchPower,next).triggered,[])
  const restored = monitored(t,s.record())
  assert.equal(restored.send('get',{goalId}).used,1)
  assert.deepEqual(restored.send('get',{goalId}).watch,{id:'manpower',when:'full'})
  assert.throws(() => restored.send('inspect',{goalId},proof),{code:'invalid_delivery'})
})

test('a different live resource or a later delivery cannot authorize an older proposal',integration,t => {
  for (const superseded of [false,true]) {
    const {s,a,bind,send,power,faith,wood,g} = monitored(t)
    bind(mixedTask)
    power.value = 1000
    faith.value = 1900
    a.reconcile([scheduleRow('active')])
    const proof = delivery()
    send('watch',watchArgs(),proof)
    const id = 'policies:liberty'
    const {snapshot} = send('inspect',{goalId,target:id},proof)
    assert.ok(send('act',{goalId,id,snapshot,trigger:'faith'},proof).confirmationRequired)
    const {token} = s.state().automation.rows[0].review
    if (superseded) {
      wood.value = 1000
      a.reconcile([scheduleRow('active',{messageId:'later'})])
    } else faith.value--
    assert.throws(() => a.review({id:goalId,generation:s.generation,token,accept:true}),{code:'condition_not_met'})
    assert.equal(send('get',{goalId}).used,0)
    assert.ok(!g.science.getPolicy('liberty').researched)
  }
})

test('a single setup delivery arms independent resources and spends only against live triggers',integration,t => {
  const {send,bind,a,s,power,faith,wood} = monitored(t)
  bind(mixedTask)
  a.reconcile([scheduleRow('active')])
  const proof = delivery()
  power.value = 1000
  faith.value = 1900
  wood.value = 1000
  const {watches} = watchArgs()
  const setup = send('watch',{goalId,watches},proof)
  assert.deepEqual(setup.triggered,['manpower','faith','wood'])
  assert.deepEqual(setup.watches,mixedRules)
  assert.equal(setup.edges,undefined)
  assert.throws(() => send('watch',{goalId,watches:watches.slice(0,1)},proof),{code:'watch_already_set'})
  const targets = ['village:huntBtn','religion:praiseBtn','craft:beam']
  const q = send('inspect',{goalId,targets},proof)
  const act = args => send('act',{snapshot:q.snapshot,goalId,...args},proof)
  assert.throws(() => act({id:huntAll}),{code:'invalid_trigger'})
  assert.throws(() => act({id:huntAll,trigger:'gold'}),{code:'invalid_trigger'})
  assert.equal(s.revision,0)
  const r = act({actions:mixedClicks})
  assert.deepEqual(r.results.map(item => item.id),mixedClicks.map(item => item.id))
  assert.ok(r.results.every(item => item.saved))
  assert.ok(power.value < 100 && faith.value < 1)
  assert.equal(wood.value,825)
  assert.deepEqual(r.goal.triggered,[])
  assert.ok(act({actions:mixedClicks}).duplicate)
  assert.equal(s.revision,3)
  assert.equal(send('inspect',{goalId},proof).blocked,'condition_not_met')
})

test('matches merge at a fixed deadline, recheck on receipt and skip a stale resource without losing another',integration,t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const {send,bind,a,events,power,faith,wood} = monitored(t)
  bind(mixedTask)
  a.reconcile([scheduleRow('active',{messageId:'setup'})])
  send('watch',watchArgs(),{...delivery(),messageId:'setup'})
  const tick = ms => { now += ms; a.observe(now) }
  tick(0)
  assert.deepEqual(events,[],'nothing qualifies after setup')
  power.value = 1000
  tick(1000)
  wood.value = 1200
  tick(3000)
  faith.value = 1910
  tick(1000)
  assert.deepEqual(events,[])
  tick(1000)
  assert.deepEqual(events,[['ready','active']])
  wood.value = 900
  a.reconcile([scheduleRow('active')])
  const proof = delivery()
  const q = send('inspect',{goalId,targets:['village:huntBtn','religion:praiseBtn','craft:beam']},proof)
  assert.deepEqual(q.goal.triggered,['manpower','faith'])
  assert.throws(() => send('act',{goalId,snapshot:q.snapshot,...mixedClicks[2]},proof),{code:'invalid_trigger'})
  power.value = 900
  const r = send('act',{goalId,snapshot:q.snapshot,actions:mixedClicks.slice(0,2)},proof)
  assert.deepEqual(r.skipped,[{...mixedClicks[0],code:'condition_not_met'}])
  assert.equal(r.results[0].id,'religion:praiseBtn')
  assert.equal(r.goal.used,1)
  assert.equal(power.value,900)
  tick(1000)
  power.value = 1000
  tick(601000)
  assert.equal(events.length,1,'has not fallen to the recovery threshold')
  power.value = 700
  tick(1000)
  power.value = 1000
  tick(1000)
  tick(5000)
  assert.equal(events.length,2)
})

test('an empty merge window cancels and a later match can combine eight resources into one delivery',integration,t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const {g,bind,a,events,send} = monitored(t)
  const ids = ['manpower','faith','wood','minerals','iron','coal','gold','science']
  const resources = ids.map(id => g.resPool.get(id))
  for (const r of resources) r.value = 0
  bind(mixedTask)
  a.reconcile([scheduleRow('active',{messageId:'setup'})])
  send('watch',watchArgs(ids.map(id => ({id,when:'at_least',amount:1}))),{...delivery(),messageId:'setup'})
  resources[0].value = 1
  a.observe()
  resources[0].value = 0
  now += 4000
  a.observe()
  for (const r of resources) r.value = 1
  now += 1000
  a.observe()
  assert.deepEqual(events,[])
  now += 5000
  a.observe()
  assert.deepEqual(events,[['ready','active']])
  a.reconcile([scheduleRow('active')])
  assert.deepEqual(send('inspect',{goalId},delivery()).goal.triggered,ids)
  now += 60000
  a.observe()
  assert.equal(events.length,1)
})

test('cooldown is per resource, survives restart and rechecks a match at expiry',integration,t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const first = monitored(t)
  first.bind(mixedTask)
  first.power.value = 1000
  first.a.reconcile([scheduleRow('active')])
  first.send('watch',watchArgs(),delivery())
  first.power.value = 700
  first.a.observe()
  const {a,events,power,faith,send} = monitored(t,first.s.record())
  a.reconcile([scheduleRow('active')])
  power.value = 1000
  now += 60000
  a.observe()
  assert.equal(events.length,0)
  faith.value = 1900
  now += 1000
  a.observe()
  now += 5000
  a.observe()
  assert.equal(events.length,1)
  a.reconcile([scheduleRow('active',{messageId:'second'})])
  assert.deepEqual(send('inspect',{goalId},{...delivery(),messageId:'second'}).goal.triggered,['faith'])
  now += 533000
  a.observe()
  assert.equal(events.length,1)
  now += 1000
  a.observe()
  assert.equal(events.length,1,'merge window starts only when the cooldown expires')
  now += 5000
  a.observe()
  assert.equal(events.length,2)
  a.reconcile([scheduleRow('active',{messageId:'third'})])
  assert.deepEqual(send('inspect',{goalId},{...delivery(),messageId:'third'}).goal.triggered,['manpower'])
})

test('paused text edits re-read the new strategy, preserving matching latches and cooldowns across restart',integration,t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const {s,a,send,bind,events,power,faith,wood} = monitored(t)
  bind(mixedTask)
  power.value = 1000
  faith.value = 1900
  wood.value = 1000
  a.reconcile([scheduleRow('active')])
  send('watch',watchArgs(),delivery())
  power.value = 700
  a.observe()
  a.reconcile([scheduleRow('paused',{updatedAt:'2'})])
  const editing = {id:goalId,version:'2'}
  const strategy = mixedTask.strategy.replace('1000','900')
  const spec = send('preview',{strategy,condition:true,editing})
  assert.equal(send('amend',{spec}).status,'paused')
  a.reconcile([scheduleRow('paused',{updatedAt:'3'})])
  assert.deepEqual(send('options',{id:goalId,generation:s.generation}).editing,{id:goalId,version:'3',strategy,condition:true})
  now += 60000
  a.observe()
  assert.deepEqual(events,[])
  const resumed = monitored(t,s.record())
  resumed.power.value = 1000
  resumed.faith.value = 1900
  resumed.wood.value = 1000
  resumed.a.reconcile([scheduleRow('active',{updatedAt:'4'})])
  resumed.a.observe()
  assert.deepEqual(resumed.events.splice(0),[['ready','active']])
  const proof = {...delivery(),messageId:'updated'}
  resumed.a.reconcile([scheduleRow('active',{messageId:proof.messageId})])
  const state = resumed.send('inspect',{goalId},proof)
  assert.equal(state.blocked,'watch_required')
  assert.equal(state.goal.strategy,strategy)
  assert.equal(state.goal.previousWatches,undefined)
  const rules = [mixedRules[1],mixedRules[0],{...mixedRules[2],amount:900}]
  const setup = resumed.send('watch',watchArgs(rules),proof)
  assert.deepEqual(setup.triggered,['wood'],'faith is still high, catpower is still cooling down')
  assert.equal(resumed.s.record().automation.goals[0].previousWatches,undefined)
  now += 539000
  resumed.a.observe()
  now += 1000
  resumed.a.observe()
  assert.deepEqual(resumed.events,[])
  now += 5000
  resumed.a.observe()
  assert.deepEqual(resumed.events,[['ready','active']])
  resumed.a.reconcile([scheduleRow('active',{messageId:'later'})])
  assert.deepEqual(resumed.send('inspect',{goalId},{...delivery(),messageId:'later'}).goal.triggered,['manpower'])
})

test('low stock rearms upwards and held high resources do not repeat after pause or restart',integration,t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const {bind,a,power,wood,s,send} = monitored(t)
  const rules = [mixedRules[0],{id:'wood',when:'at_most',amount:50,recover:200}]
  bind(mixedTask)
  power.value = 1000
  wood.value = 50
  a.reconcile([scheduleRow('active')])
  send('watch',watchArgs(rules),delivery())
  wood.value = 199
  a.observe()
  a.reconcile([scheduleRow('paused')])
  const reopened = monitored(t,s.record())
  reopened.power.value = 1000
  reopened.wood.value = 50
  reopened.a.reconcile([scheduleRow('active')])
  const tick = () => { now += 610000; reopened.a.observe() }
  tick()
  assert.deepEqual(reopened.events,[])
  reopened.wood.value = 200
  tick()
  reopened.wood.value = 50
  tick()
  now += 5000
  reopened.a.observe()
  assert.equal(reopened.events.length,1)
})

test('resource previews expose only the text, mode and approval details and reject manual drafts',integration,async t => {
  const dir = mkdtempSync(join(tmpdir(),'kittens-text-'))
  const schedule = {view:assert.fail,edit:assert.fail,create:assert.fail,submit:assert.fail}
  const service = createService({dir,source:source.root,workerFactory:offlineWorker,getSchedule:() => schedule})
  t.after(async () => { await service.close(); rmSync(dir,{recursive:true,force:true}) })
  const {generation} = (await panelRequest(service,'state')).state
  const preview = async draft => (await panelRequest(service,'previewAutomation',{generation,draft})).delegation
  for (const extra of [{monitor:{rules:mixedRules}},{mergeSeconds:10},{cooldownMinutes:1},watchArgs()]) {
    assert.equal((await preview({...mixedTask,...extra})).error,'invalid_scope')
  }
  const {token,...review} = (await preview(mixedTask)).review
  assert.ok(token)
  assert.deepEqual(review,{...mixedTask,maxActions:200})
})

test('only the setup turn can define resource rules and all thresholds must be valid',integration,t => {
  const {send,bind,a} = monitored(t)
  const monitor = {rules:mixedRules,mergeSeconds:0,cooldownMinutes:0}
  for (const task of [mixedTask,freePlay]) {
    assert.throws(() => send('preview',{...task,monitor}),{code:'invalid_scope'})
  }
  bind(mixedTask)
  a.reconcile([scheduleRow('active')])
  const proof = delivery()
  const setup = watches => send('watch',{goalId,watches},proof)
  for (const rule of [{recover:100},{recover:-1},{when:'percent',amount:95,recover:96},
    {when:'at_most',amount:20,recover:20},{when:'at_least',amount:10,recover:10}]) {
    assert.throws(() => setup([{resource:'wood',when:'full',...rule}]),{code:'invalid_recovery'})
  }
  const {watches:[first]} = watchArgs()
  assert.throws(() => setup([first,first]),{code:'duplicate_watch'})
  assert.throws(() => setup(Array(9).fill(first)),{code:'invalid_watches'})
  assert.throws(() => setup([]),{code:'invalid_watches'})
  assert.throws(() => setup([{...first,fired:'fake'}]),{code:'invalid_watches'})
  assert.throws(() => setup([{...first,cooldownMinutes:-1}]),{code:'invalid_cooldown'})
  assert.throws(() => setup([{...first,mergeSeconds:0}]),{code:'invalid_watches'})
  assert.equal(send('inspect',{goalId},proof).blocked,'watch_required')
})

test('previously saved manual rules keep their grant until the player changes the text',integration,t => {
  const {bind,s} = monitored(t)
  bind(mixedTask)
  const record = s.record()
  const row = record.automation.goals[0]
  row.monitor = {mergeSeconds:3,cooldownMinutes:2,rules:structuredClone(mixedRules)}
  const payload = [6,row.strategy,{condition:true,everyMinutes:10080,monitor:row.monitor}]
  row.strategyHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  const restored = monitored(t,record)
  assert.deepEqual(restored.send('get',{goalId}).watches,mixedRules)
  restored.a.reconcile([scheduleRow('active',{updatedAt:'old'})])
  const spec = restored.send('preview',{...onFull,editing:{id:goalId,version:'old'}})
  const updated = restored.send('amend',{spec})
  assert.equal(updated.watches,undefined)
  assert.equal(restored.s.record().automation.goals[0].monitor,undefined)
  row.monitor.rules[0].recover = 20
  assert.deepEqual(game(t,record).send('list'),[])
})
