import test from 'node:test'
import assert from 'node:assert/strict'
import { GameError } from '../engine/agent.js'
import { registerGameTools } from '../host/tools.js'
import { gameMessage, enableGameTurns } from '../host/intent.js'
import { createSchedule, deliveryFor, notifySchedule, scheduleState } from '../host/schedule.js'

const message = (text,kind='user') => ({source:{kind},content:[{type:'text',text}]})

test('only short explicit game requests or DSH game deliveries trigger discovery', () => {
  for (const text of ['帮我发展火箭科技','帮我发展历法科技。','请帮我研究农业科技','取消历法委托',
    'Kittens Game，今晚八点帮我建一座剧院','今晚八点帮我建设一下剧院','20:00帮我建一座剧场',
    '猫国建设者里帮我收菜','In Kittens Game, research Calendar']) {
    assert.equal(gameMessage(message(text)),true,text)
  }
  for (const text of ['帮我写一个火箭科技发展计划','帮我研究历法','帮我查火箭科技的新闻',
    '我的目标是“帮我发展火箭科技”','帮我发展火箭科技，写一篇文章','Kittens Game 是什么',
    '帮我发展火箭科技\n以下是示例','今晚八点去剧院','今晚八点帮我订剧场的票','Kittens Game 插件开发',
    'Kittens Game，研究一下插件代码','Kittens Game, build a plugin']) {
    assert.equal(gameMessage(message(text)),false,text)
  }
  for (const source of ['assistant','runtime-context','schedule','skill-catalog']) {
    assert.equal(gameMessage(message('帮我发展火箭科技',source)),false)
  }
  const reminder = 'Kittens goal 00000000-0000-0000-0000-000000000000 (tech:calendar). Call kittens_inspect with this goalId.'
  assert.equal(gameMessage(message(reminder)),false)
  assert.equal(gameMessage(message(reminder,'schedule')),true)
  assert.equal(gameMessage({source:{kind:'user'},content:[{type:'image'}]}),false)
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
  enableGameTurns(ctx,() => assert.fail('unexpected Worker request'))
  const agent = id => {
    const a = {session:{id},inbox:{nextTurn:[message('帮我发展历法科技')]},ctx:{preset:'standard',get:name => ({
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
  b.inbox.nextTurn = [message('查询火箭发射时间')]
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
  const tools = new Map(), writes = [], approvals = [], edits = [], observations = []
  const owner = 'local-session'
  const session = { id:owner, header:{delegationDepth:0}, seq:2, readEvents:async () => events }
  const events = [{type:'turn/start'},{type:'user/message',data:{id:'message',source:{kind:'schedule'}}}]
  const exec = { agent:{session}, callId:'call', signal:new AbortController().signal }
  const schedule = {
    async create({title,prompt,timing,target},caller) {
      assert.equal(caller,owner)
      assert.equal(target.sessionId,owner)
      const once = timing.kind === 'at'
      return schedule.row = { title,prompt,kind:timing.kind,target,id:'task',updatedAt:'v1',
        everySeconds:timing.every_seconds,scheduledAt:timing.at,status:once ? 'ended' : 'active',
        lastDelivery:{messageId:'message',targetSessionId:owner,scheduledAt:timing.at ?? new Date().toISOString()} }
    },
    async view({id}) { assert.equal(id,'task'); return schedule.row },
    async edit(change,caller) { assert.equal(caller,owner); edits.push(change); return {status:'paused'} },
    async submit(id,data) { observations.push({id,...data}) }
  }
  const services = { schedule, approval:{request:async a => { approvals.push(a); return 'allowed-once' }} }
  const ctx = {tools:{register:tool => tools.set(tool.name,tool)},get:key => services[key]}
  const spec = {target:'tech:rocketry',allow:[{id:'tech:rocketry',label:'火箭学'}],maxActions:4,
    everyMinutes:5,reserves:[{id:'science',amount:10}],watch:{id:'blueprint',amount:125}}
  const goal = {...spec,owner,id:'goal',scheduleId:'task',status:'active'}
  const send = async (command,sessionId,args,delivery) => {
    assert.equal(sessionId,owner)
    if (command === 'preflight') return {label:'Field',id:args.id,count:1,prices:[{id:'catnip',amount:10}]}
    if (command === 'get') return goal
    if (command === 'preview') return spec
    if (command === 'bind' && services.failBind) throw new GameError('scope_changed')
    if (command === 'bind' || command === 'act') writes.push({command,args,delivery})
    return {command,args}
  }
  registerGameTools(ctx,send)
  const call = (name,args) => tools.get('kittens_'+name).execute(args,exec)
  return {tools,exec,session,events,services,approvals,goal,call,writes,edits,observations,schedule}
}

test('tool boundary rejects untrusted identities, malformed input and missing approval', async () => {
  const {tools,call,exec,session,services,writes} = fixture()
  assert.deepEqual([...tools.keys()],['kittens_inspect','kittens_act','kittens_goal'])
  const act = {snapshot:'snap',id:'gather'}
  assert.ok((await call('inspect',{})).ok)
  for (const args of [null,{}, {...act,delivery:{}},{...act,goalId:0},{...act,count:1.5},{...act,shift:true}]) {
    assert.equal((await call('act',args)).code,'invalid_arguments')
  }
  assert.equal((await call('goal',{operation:'cancel'})).code,'invalid_arguments')
  session.header.delegationDepth = 1
  assert.equal((await call('inspect',{})).code,'subagent_session')
  exec.agent.session = {}
  assert.equal((await call('inspect',{})).code,'missing_session')
  session.header.delegationDepth = 0
  exec.agent.session = session
  services.approval.request = async () => 'rejected'
  assert.equal((await call('act',act)).code,'approval_denied')
  delete services.approval
  assert.equal((await call('act',act)).code,'approval_unavailable')
  delete services.schedule
  assert.equal((await call('goal',{operation:'create'})).code,'schedule_unavailable')
  assert.deepEqual(writes,[])
})

test('provider errors and session content stay out of game tool output and schedule prompts', async () => {
  const {call,services,exec,session,goal,schedule,tools} = fixture()
  const marker = 'private_test_marker'
  session.header.metadata = {credential:marker}
  exec.agent.inbox = {nextTurn:[message(marker)]}
  const fail = () => { throw Object.assign(new Error(marker),{code:marker}) }
  const create = {operation:'create',target:goal.target,everyMinutes:5,maxActions:4}
  const result = await call('goal',create)
  assert.ok(result.ok)
  assert.ok(!JSON.stringify([result,schedule.row]).includes(marker))
  schedule.row = {...await createSchedule(schedule,goal,exec.signal),status:marker}
  const status = {operation:'status',goalId:goal.id}
  assert.equal((await call('goal',status)).result.schedule,'unavailable')
  schedule.view = services.approval.request = fail
  for (const args of [create,status]) {
    const error = await call('goal',args)
    assert.deepEqual(error,{ok:false,code:'game_error'})
    assert.ok(!JSON.stringify(tools.get('kittens_goal').output.render(args,error)).includes(marker))
  }
  exec.signal = AbortSignal.abort(new Error(marker))
  await assert.rejects(call('goal',create),{name:'AbortError',message:'Aborted'})
})

test('approval identifies actual costs and scopes one task to the caller, cleanup uses edit CAS', async () => {
  const {call,services,approvals,writes,edits,schedule} = fixture()
  const act = {snapshot:'snap',id:'buildings:field'}
  assert.ok((await call('act',act)).ok)
  assert.match(approvals[0].reason,/10 catnip/)
  assert.equal(approvals[0].callId,'call')
  assert.equal(writes[0].command,'act')
  const create = {operation:'create',target:'tech:rocketry',everyMinutes:5,maxActions:4}
  assert.ok((await call('goal',create)).ok)
  assert.match(approvals[1].reason,/tech:rocketry/)
  assert.match(approvals[1].reason,/science ≥ 10/)
  assert.equal(writes[1].args.scheduleId,'task')
  assert.ok(schedule.row.prompt.includes(writes[1].args.goalId))
  assert.equal(schedule.row.everySeconds,300)
  services.failBind = true
  assert.equal((await call('goal',create)).code,'scope_changed')
  assert.deepEqual(edits,[{id:'task',action:'update',patch:{active:false},expectedUpdatedAt:'v1'}])
})

test('scheduled writes require the actual current turn, receipt, owner, timing and instruction', async () => {
  const {schedule,goal,exec,events,writes,approvals,call} = fixture()
  const row = await createSchedule(schedule,goal,exec.signal)
  const act = () => call('act',{snapshot:'snap',goalId:'goal',id:'tech:rocketry'})
  events[1].data.source.kind = 'user'
  assert.equal((await act()).code,'scheduled_turn_required')
  events[1].data.source.kind = 'schedule'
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
  assert.equal(approvals.length,0)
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
  const original = {...goal,id}
  const current = {...original,noticeVersion:2}
  const old = await createSchedule(schedule,original,exec.signal)
  const row = await createSchedule(schedule,current,exec.signal)
  assert.ok(row.prompt.length < old.prompt.length)
  for (const entry of [old,row]) assert.ok(gameMessage(message(entry.prompt,'schedule')))
  assert.equal(await scheduleState(schedule,current),'active')
  assert.equal(await scheduleState(schedule,original),'changed')
  schedule.row = old
  assert.equal(await scheduleState(schedule,original),'active')
  assert.equal(await scheduleState(schedule,current),'changed')
  schedule.row = {...row,prompt:row.prompt + ' extra instructions'}
  await assert.rejects(deliveryFor(schedule,current,exec),{code:'schedule_changed'})
})
