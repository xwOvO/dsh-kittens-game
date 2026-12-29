import test from 'node:test'
import assert from 'node:assert/strict'
import { GameError } from '../engine/agent.js'
import { gameTools } from '../host/tools.js'
import { gameMessage, enableGameTurns } from '../host/intent.js'
import { panelRequests } from '../host/panel.js'
import { instruction, createSchedule, deliveryFor, notifySchedule, scheduleState } from '../host/schedule.js'

const message = (text,kind='user') => ({source:{kind},content:[{type:'text',text}]})

const bound = {noticeVersion:3,id:'goal',target:'tech:calendar',owner:'game',scheduleId:'schedule-1'}
const reminder = (goal = bound) => 'schedule_id_json: '+JSON.stringify(goal.scheduleId)+
  '\nreminder_prompt_json: '+JSON.stringify(instruction(goal))

test('chat, manual schedules, altered tasks and copies never activate game discovery', () => {
  for (const text of ['帮我研究火箭科技','请帮我发展历法科技','今晚八点帮我建一座剧院','查看农业委托',
    'Kittens Game，帮我研究火箭科技','猫国建设者里帮我收菜','In Kittens Game, research Calendar',
    reminder(),instruction(bound)]) {
    for (const source of ['user','assistant','runtime-context','skill-catalog']) {
      assert.equal(gameMessage(message(text,source),'game',() => [bound]),false,text)
    }
  }
  assert.equal(gameMessage({source:{kind:'user'},get content() { assert.fail('read chat') }}),false)
  let reads = 0
  const match = (text,owner='game') => gameMessage(message(text,'schedule'),owner,() => { reads++; return [bound] })
  assert.equal(match('Kittens Game，帮我发展火箭科技'),false)
  assert.equal(match(instruction(bound)),false)
  assert.equal(match('reminders_json: malformed Kittens goal '),false)
  assert.equal(reads,0)
  assert.equal(match(reminder(),'other'),false)
  assert.equal(match(reminder({...bound,scheduleId:'manual-copy'})),false)
  assert.equal(match(reminder({...bound,id:'unbound'})),false)
  assert.equal(match(reminder().replace('calendar','rocketry')),false)
  assert.equal(match(reminder()+'\nsource_input_json: "observed"'),true)
  const batch = [{schedule_id:'other',reminder_prompt:instruction(bound)},
    {schedule_id:bound.scheduleId,reminder_prompt:instruction(bound)}]
  assert.equal(match('reminders_json: '+JSON.stringify(batch)),true)
  assert.equal(match('reminders_json: '+JSON.stringify(batch.slice(0,1))),false)
})

test('on-demand discovery is scoped to the exact turn, respects restrictions and never starts the Worker', () => {
  const sessions = new Map(), hooks = {}, skills = new Set()
  let registry, cleanup
  const ctx = {
    on:(name,handler) => { hooks[name] = handler },
    agents:sessions, effect:fn => { cleanup = fn() },
    agentPresets:{composedPreset:scope => scope.preset},
    tools:{include:r => { registry = r }, getRegistration:(name,agent) =>
      name === 'skill' ? {} : agent.denied === name ? undefined : registry.get(name,agent)}
  }
  enableGameTurns(ctx,() => assert.fail('unexpected Worker request'),() => [bound])
  const agent = id => {
    const a = {session:{id},inbox:{nextTurn:[message(reminder(),'schedule')]},ctx:{preset:'standard',get:name => ({
      register:skill => {
        assert.equal(name,'skills')
        assert.equal(skill.name,'kittens-game')
        skills.add(id)
        return () => skills.delete(id)
      }
    })}}
    sessions.set(id,a)
    return a
  }
  const start = a => hooks['session/event'](a.session,{type:'turn/start'})
  const a = agent('game'), b = agent('ordinary')
  b.inbox.nextTurn = [message('Kittens Game，帮我研究火箭科技')]
  start(a)
  start(b)
  assert.deepEqual([...skills],['game'])
  assert.equal(registry.getAll(a).length,3)
  assert.equal(registry.getAll(b).length,0)
  assert.equal(registry.getAll().length,0)
  assert.equal(registry.get('kittens_act',b),undefined)
  hooks['session/event'](a.session,{type:'turn/end'})
  assert.equal(skills.size,0)
  assert.equal(registry.getAll(a).length,0)
  a.inbox.nextTurn.push(message('帮我发展火箭科技'))
  start(a)
  assert.equal(skills.size,0)
  a.inbox.nextTurn.pop()
  a.ctx.preset = 'chat'
  start(a)
  assert.equal(skills.size,0)
  a.ctx.preset = 'ptc'
  a.denied = 'kittens_act'
  start(a)
  assert.equal(skills.size,0)
  delete a.denied
  a.options = {subagentDepth:1}
  start(a)
  assert.equal(skills.size,0)
  delete a.options
  start(a)
  assert.equal(skills.size,1)
  hooks['agent/disposed']({agent:a})
  assert.equal(skills.size,0)
  start(a)
  cleanup()
  assert.equal(registry.getAll(a).length,0)
  assert.equal(skills.size,0)
})

function fixture() {
  const writes = [], edits = [], observations = [], creates = []
  const owner = 'local-session'
  const session = { id:owner, header:{delegationDepth:0}, seq:2, readEvents:async () => events }
  const events = [{type:'turn/start'},{type:'user/message',data:{id:'message',source:{kind:'schedule'}}}]
  const exec = { agent:{session}, callId:'call', signal:new AbortController().signal }
  const schedule = {
    async create({title,prompt,timing,target},caller) {
      assert.equal(caller,undefined)
      assert.deepEqual(target,{kind:'new_once',create:{agentPreset:'standard'}})
      creates.push(prompt)
      const once = timing.kind === 'at'
      return schedule.row = { title,prompt,kind:timing.kind,target:{...target,sessionId:owner},id:'task',updatedAt:'v1',
        everySeconds:timing.every_seconds,scheduledAt:timing.at,status:once ? 'ended' : 'active',
        lastDelivery:{messageId:'message',targetSessionId:owner,scheduledAt:timing.at ?? new Date().toISOString()} }
    },
    async view({id}) { assert.equal(id,'task'); return schedule.row },
    async edit(change,caller) { assert.equal(caller,owner); edits.push(change); return {status:'paused'} },
    async submit(id,data) { observations.push({id,...data}) }
  }
  const services = { schedule }
  const spec = {noticeVersion:4,generation:'gen',saveId:'local-save',strategy:preview.draft.strategy,
    strategyHash:'test-digest',maxActions:200,everyMinutes:5}
  const legacy = {noticeVersion:3,generation:'gen',saveId:'local-save',target:'tech:rocketry',
    allow:[{id:'tech:rocketry',label:'火箭学'}],maxActions:4,everyMinutes:5,
    reserves:[{id:'science',amount:10}],watch:{id:'blueprint',amount:125}}
  const goal = {...legacy,owner,id:'goal',scheduleId:'task',status:'active'}
  const send = async (command,sessionId,args,delivery) => {
    if (command === 'preview') {
      assert.equal(sessionId,'panel')
      return structuredClone(spec)
    }
    assert.equal(sessionId,owner)
    if (command === 'get') return goal
    if (command === 'bind' && services.failBind) throw new GameError('scope_changed')
    if (['bind','act','cancel'].includes(command)) writes.push({command,args,delivery})
    return {command,args}
  }
  const tools = new Map(gameTools({get:key => services[key]},send).map(t => [t.name,t]))
  const panel = panelRequests(() => services.schedule,send)
  const request = args => panel({pane:'a',generation:'gen',...args})
  const call = (name,args) => tools.get('kittens_'+name).execute(args,exec)
  return {tools,exec,session,events,services,spec,goal,call,request,creates,writes,edits,observations,schedule}
}

test('scheduled tools cannot create goals, execute standalone or enter through a delegated Session', async () => {
  const {tools,call,exec,session,services,writes,goal,schedule} = fixture()
  assert.deepEqual([...tools.keys()],['kittens_inspect','kittens_act','kittens_goal'])
  await createSchedule(schedule,goal)
  const act = {snapshot:'snap',id:'gather',goalId:'goal'}
  for (const args of [null,{}, {snapshot:'snap',id:'gather'}, {...act,delivery:{}},{...act,goalId:0},
    {...act,count:1.5},{...act,count:21},{...act,shift:true}]) {
    assert.equal((await call('act',args)).code,'invalid_arguments')
  }
  assert.equal((await call('inspect',{})).code,'invalid_arguments')
  for (const operation of ['list','create','edit']) {
    assert.equal((await call('goal',{operation,goalId:'goal'})).code,'invalid_arguments')
  }
  const inspect = () => call('inspect',{goalId:'goal'})
  session.header.delegationDepth = 1
  assert.equal((await inspect()).code,'subagent_session')
  exec.agent.session = {}
  assert.equal((await inspect()).code,'missing_session')
  session.header.delegationDepth = 0
  exec.agent.session = session
  assert.ok((await inspect()).ok)
  assert.equal((await call('goal',{operation:'complete',goalId:'goal'})).code,'outside_goal')
  delete services.schedule
  assert.equal((await inspect()).code,'schedule_unavailable')
  assert.deepEqual(writes,[])
})

test('a single strategy ends on its verified turn only, and the same session resumes without the skill',async () => {
  const {exec,goal,schedule,services} = fixture()
  const {agent} = exec
  const at = new Date(Date.now()-100).toISOString()
  Object.assign(goal,{noticeVersion:4,strategy:'等到食物充裕再建造',strategyHash:'test-hash',at})
  const row = await createSchedule(schedule,goal)
  let registry, skill
  const hooks = {}, ended = []
  const ctx = {
    get:key => services[key], on:(name,handler) => { hooks[name] = handler },effect:fn => fn(),
    agents:new Map([[goal.owner,agent]]),agentPresets:{composedPreset:() => 'standard'},
    tools:{include:r => { registry = r },getRegistration:(name,a) => name === 'skill' ? {} : registry.get(name,a)}
  }
  agent.ctx = {get:() => ({register:s => { skill=s; return () => { skill=undefined } }})}
  agent.inbox = {nextTurn:[message(reminder(goal),'schedule')]}
  enableGameTurns(ctx,async (command,owner,args,proof) => {
    assert.equal(owner,goal.owner)
    if (command === 'get') return goal
    if (command === 'end') ended.push({args,proof})
    return {goal,choices:[]}
  },() => [goal])
  const turn = type => hooks['session/event'](agent.session,{type:'turn/'+type})
  turn('start')
  assert.ok(skill.content.includes('goal.strategy'))
  const read = () => registry.get('kittens_inspect',agent).execute({goalId:goal.id},exec)
  row.status = 'active'
  assert.equal((await read()).code,'not_due')
  turn('end')
  assert.equal(ended.length,0)
  row.status = 'ended'
  turn('start')
  assert.equal((await read()).result.goal.strategy,goal.strategy)
  assert.equal((await read()).ok,true)
  turn('end')
  assert.equal(skill,undefined)
  assert.deepEqual(ended,[{args:{goalId:goal.id},proof:{scheduleId:goal.scheduleId,time:Date.parse(at),messageId:'message'}}])
  agent.inbox.nextTurn = [message(reminder(goal))]
  turn('start')
  assert.equal(skill,undefined)
  assert.equal(registry.getAll(agent).length,0)
  turn('end')
  assert.equal(ended.length,1)
})

const preview = {op:'previewAutomation',draft:{strategy:'食物充足再研究火箭学，保留冬粮。',everyMinutes:5}}
const confirm = token => ({op:'createAutomation',token,confirmed:true})

test('panel approval is single-use, tied to its pane, save and exact reviewed scope', async () => {
  const {request,creates,spec,writes,schedule} = fixture()
  for (const injected of [{owner:'other'},{target:'gather'},{allow:['gather']},{maxActions:1000},{prompt:'custom'}]) {
    assert.equal((await request({...preview,draft:{...preview.draft,...injected}})).error,'invalid_scope')
  }
  const {review} = await request(preview)
  assert.equal(review.strategy,spec.strategy)
  assert.equal(review.target,undefined)
  assert.equal(review.allow,undefined)
  assert.equal(review.saveId,undefined)
  assert.equal(review.generation,undefined)
  for (const change of [{token:'made-up'},{pane:'other'},{confirmed:false},{generation:'other'},{draft:preview.draft}]) {
    assert.equal((await request({...confirm(review.token),...change})).error,'preview_expired')
  }
  assert.equal(creates.length,0)
  const [first,repeated] = await Promise.all([request(confirm(review.token)),request(confirm(review.token))])
  assert.equal(first.created,true)
  assert.equal(repeated.error,'preview_expired')
  assert.equal(creates.length,1)
  assert.equal(writes.length,1)
  assert.equal(writes[0].args.scheduleId,'task')
  assert.ok(schedule.row.prompt.includes(writes[0].args.goalId))
  assert.ok(schedule.row.prompt.includes('skill kittens-game'))
  assert.ok(!JSON.stringify(schedule.row).includes(spec.strategy))
  assert.equal(schedule.row.everySeconds,300)
  const next = await request(preview)
  spec.saveId = 'different'
  assert.equal((await request(confirm(next.review.token))).error,'scope_changed')
  assert.equal(creates.length,1)
})

test('a failed bind pauses the new reservation and provider errors do not leak', async () => {
  const {request,services,edits,schedule,call,exec,session,goal} = fixture()
  const marker = 'private_test_marker'
  session.header.metadata = {credential:marker}
  services.failBind = true
  const create = async () => request(confirm((await request(preview)).review.token))
  assert.equal((await create()).error,'scope_changed')
  assert.deepEqual(edits,[{id:'task',action:'update',patch:{active:false},expectedUpdatedAt:'v1'}])
  await createSchedule(schedule,goal)
  assert.ok(!JSON.stringify(schedule.row).includes(marker))
  const fail = () => { throw Object.assign(new Error(marker),{code:marker}) }
  schedule.view = schedule.create = fail
  assert.deepEqual(await create(),{error:'schedule_failed'})
  const status = {operation:'status',goalId:goal.id}
  assert.deepEqual(await call('goal',status),{ok:false,code:'game_error'})
  exec.signal = AbortSignal.abort(new Error(marker))
  await assert.rejects(call('goal',status),{name:'AbortError',message:'Aborted'})
  delete services.schedule
  assert.equal((await request(preview)).error,'schedule_unavailable')
})

test('scheduled writes require the actual current turn, receipt, owner, timing and instruction', async () => {
  const {schedule,goal,exec,events,writes,call} = fixture()
  const row = await createSchedule(schedule,goal,exec.signal)
  const act = () => call('act',{snapshot:'snap',goalId:'goal',id:'tech:rocketry'})
  events[1].data.source.kind = 'user'
  assert.equal((await call('inspect',{goalId:'goal'})).code,'scheduled_turn_required')
  assert.equal((await call('goal',{operation:'cancel',goalId:'goal'})).code,'scheduled_turn_required')
  assert.equal((await act()).code,'scheduled_turn_required')
  events[1].data.source.kind = 'schedule'
  events.push(...['runtime-context','skill-catalog'].map(kind => ({type:'user/message',data:{id:kind,source:{kind}}})))
  assert.ok((await call('inspect',{goalId:'goal'})).ok)
  events.push({type:'user/message',data:{id:'manual',source:{kind:'user'}}})
  assert.equal((await act()).code,'scheduled_turn_required')
  events.splice(2)
  events.push({type:'turn/end'},{type:'turn/start'})
  assert.equal((await act()).code,'scheduled_turn_required')
  events.pop()
  assert.equal((await act()).code,'no_active_turn')
  events.pop()
  for (const change of [{target:{kind:'new'}},{prompt:'new goal'},{everySeconds:60},{id:'another'}]) {
    schedule.row = {...row,...change}
    assert.equal((await act()).code,'schedule_changed')
  }
  schedule.row = {...row,status:'paused'}
  assert.equal((await act()).code,'schedule_paused')
  schedule.row = {...row,lastDelivery:{...row.lastDelivery,targetSessionId:'other'}}
  assert.equal((await act()).code,'wrong_destination')
  schedule.row = {code:'schedule_not_found'}
  assert.equal((await act()).code,'schedule_changed')
  assert.equal(await scheduleState(schedule,goal),'deleted')
  assert.deepEqual(writes,[])
  schedule.row = row
  const view = schedule.view
  let reads = 0
  schedule.view = args => ++reads === 1 ? {...row,lastDelivery:undefined} : view(args)
  assert.ok((await act()).ok)
  assert.equal(reads,2)
  assert.deepEqual(writes[0].delivery,{scheduleId:'task',time:Date.parse(row.lastDelivery.scheduledAt),messageId:'message'})
})

test('one-shot needs an ended task and original due receipt, observations are best effort', async () => {
  const {goal,schedule,observations,exec,edits} = fixture()
  const once = {...goal,at:new Date(Date.now()+5000).toISOString()}
  const row = await createSchedule(schedule,once,exec.signal)
  row.status = 'active'
  await assert.rejects(deliveryFor(schedule,once,exec),{code:'not_due'})
  row.status = 'ended'
  row.lastDelivery.scheduledAt = new Date().toISOString()
  await assert.rejects(deliveryFor(schedule,once,exec),{code:'not_due'})
  row.lastDelivery.scheduledAt = once.at
  assert.equal((await deliveryFor(schedule,once,exec)).time,Date.parse(once.at))
  await notifySchedule(schedule,{event:'pause',goal:once})
  assert.deepEqual(edits,[])
  await createSchedule(schedule,goal,exec.signal)
  await notifySchedule(schedule,{event:'ready',goal})
  assert.match(observations[0].text,/blueprint reached 125/)
  schedule.submit = async () => { throw Object.assign(new Error(),{code:'SOURCE_TASK_BUSY'}) }
  await notifySchedule(schedule,{event:'ready',goal})
  schedule.row.prompt = 'repurposed'
  await notifySchedule(schedule,{event:'pause',goal})
  assert.deepEqual(edits,[])
})

test('current and prior reminders only match their own version and both activate the game turn', async () => {
  const {goal,schedule,exec} = fixture()
  const id = '11111111-1111-4111-8111-111111111111'
  const original = {...goal,id,noticeVersion:undefined}
  const current = {...original,noticeVersion:2}
  const old = await createSchedule(schedule,original,exec.signal)
  const row = await createSchedule(schedule,current,exec.signal)
  assert.ok(row.prompt.length < old.prompt.length)
  for (const entry of [old,row]) entry.target = {kind:'session',sessionId:goal.owner}
  for (const version of [original,current,goal]) {
    assert.ok(gameMessage(message(reminder(version),'schedule'),goal.owner,() => [version]))
  }
  assert.equal(await scheduleState(schedule,current),'active')
  assert.equal(await scheduleState(schedule,original),'changed')
  schedule.row = old
  assert.equal(await scheduleState(schedule,original),'active')
  assert.equal(await scheduleState(schedule,current),'changed')
  schedule.row = {...row,prompt:row.prompt + ' extra instructions'}
  await assert.rejects(deliveryFor(schedule,current,exec),{code:'schedule_changed'})
})

test('abandoned previews expire even without changes to the save', async t => {
  const {request,creates} = fixture()
  const {review} = await request(preview)
  const later = Date.now()+121000
  t.mock.method(Date,'now',() => later)
  assert.equal((await request(confirm(review.token))).error,'preview_expired')
  assert.deepEqual(creates,[])
})
