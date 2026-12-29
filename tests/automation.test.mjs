import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session } from '../engine/session.js'
import { describeAction, researchActions } from '../engine/agent.js'
import { createService, endpoint } from '../host/service.js'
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
  assert.equal(goal.noticeVersion,4)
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
  assert.throws(() => inspect({target:'job:clear'}),{code:'unsupported_action'})
  assert.throws(() => inspect({target:'reset:0'}),{code:'unsupported_action'})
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
  await call('act',{snapshot,id:'job:clear'},'unsupported_action')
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
  bind(stock)
  fail = 1
  assert.throws(() => act('gather',delivery()))
  assert.equal(g.resPool.get('catnip').value,0)
  assert.ok(s.saveError)
  assert.throws(() => act('gather',delivery()),{code:'save_failed'})
  s.save()
  fail = 2
  assert.throws(() => act('gather',delivery()))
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
  const rpc = async (op,args = {}) => {
    const res = await service.fetch(new Request('http://localhost/api/'+endpoint,{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({type:'client-request',method:endpoint,rpcId:'1',payload:{after:'',pane:'pane',op,...args}})
    }))
    const {result} = await res.json()
    assert.ok(result.ok,result.error?.message)
    return result.value
  }
  const {generation,automation} = (await rpc('state')).state
  assert.deepEqual(automation.rows,[])
  const {options} = (await rpc('automationOptions',{generation})).delegation
  assert.deepEqual(options,{maxLength:4000,maxSteps:20,maxActions:200})
  const at = new Date(Date.now()+3600000).toISOString()
  const draft = {strategy,at}
  const {review} = (await rpc('previewAutomation',{generation,draft})).delegation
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
  assert.equal(row.prompt,instruction(restored))
  const state = (await rpc('state')).state
  assert.notEqual(state.generation,generation)
  assert.equal(state.automation.rows[0].status,'active')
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
