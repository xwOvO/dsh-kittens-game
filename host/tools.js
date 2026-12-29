import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { check, GameError } from '../engine/agent.js'
import { createSchedule, deliveryFor, notifySchedule, scheduleState } from './schedule.js'

// Cordis loads this entry in the selected preset's scope. The shared Worker
// and its private command channel stay with the host plugin.
export const inject = ['tools','skills','kittensToolset']
export function apply(ctx) {
  ctx.skills.register(bundledSkill())
  ctx.kittensToolset.mount(ctx)
}

let skill
export function bundledSkill() {
  if (skill) return skill
  // Register the one bundled resource in the preset layer. Do not scan
  // project or user skill directories, or expose the plugin's local path.
  const file = readFileSync(new URL('../skills/kittens-game/SKILL.md',import.meta.url),'utf8').replaceAll('\r\n','\n')
  const match = /^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---\n([\s\S]+)$/.exec(file)
  if (!match) throw new Error('Invalid bundled Kittens skill')
  return skill = { name:match[1], description:match[2], content:match[3].trim(), source:'bundled' }
}

const id = { type:'string', description:'Exact game action ID, e.g. gather, tech:rocketry, buildings:amphitheatre.' }
const goalId = { type:'string', description:'Goal ID returned by kittens_goal, not the DSH task ID.' }
const amount = { type:'object', additionalProperties:false, required:['id','amount'],
  properties:{id:{type:'string'},amount:{type:'number'}} }

const definitions = {
  kittens_inspect: {
    description:'Kittens Game. Read skill kittens-game for game goals. Inspect live state, costs and unlocks. ' +
      'For scheduled play pass goalId. Each snapshot is single-use.',
    properties:{ tab:{type:'string',enum:['Bonfire','Science','Workshop','Village']}, target:id, goalId }
  },
  kittens_act: {
    description:'Use a fresh kittens_inspect snapshot. Standalone actions require approval. For scheduled play pass goalId. ' +
      'A due one-shot records zero if unavailable. next is a fresh inspection for the same tab. Never retry an uncertain write.',
    required:['snapshot','id'],
    properties:{snapshot:{type:'string'},id,count:{type:'integer',minimum:1,maximum:20,
      description:'1–20 for gather. Research grants also allow up to 20 for refine or craft:*. Otherwise 1.'},goalId}
  },
  kittens_goal: {
    description:'Kittens Game delegation in this session. Read skill kittens-game and inspect first. ' +
      'Only create on player request. Includes approval and DSH schedule. Never add another schedule. ' +
      'Use at once or everyMinutes with maxActions. Status and cancel require goalId.',
    required:['operation'],
    properties:{
      operation:{type:'string',enum:['create','list','status','cancel']},goalId,target:id,
      stage:{type:'integer',description:'Building stage from inspect. Defaults to the original stage (0).'},
      targetValue:{type:'integer',description:'Absolute target stock for gather or total building count (default one more).'},
      at:{type:'string',description:'Future ISO 8601 timestamp including seconds and Z or UTC offset. One attempt only.'},
      everyMinutes:{type:'integer',description:'Recurring schedule, 1–10080 minutes.'},
      maxActions:{type:'integer',description:'Total action budget for recurring goals (1–10000).'},
      support:{type:'string',enum:['research'],description:'For long technology projects. Requests the built-in set of prerequisite technologies and economy actions. Omit allow.'},
      allow:{type:'array',maxItems:24,items:id,description:'Up to 24 exact extra action IDs. For long research use support instead.'},
      reserves:{type:'array',items:amount,description:'Minimum stock to keep when spending each resource.'},
      watch:{...amount,description:'Optional resource threshold that can wake a recurring goal early.'}
    }
  }
}

function caller(exec) {
  const agent = exec.agent
  check(typeof agent?.session?.id === 'string' && agent.session.id.length > 0, 'missing_session')
  check((agent.options?.subagentDepth ?? 0) === 0 && (agent.session.header?.delegationDepth ?? 0) === 0,
    'subagent_session')
  return agent.session.id
}

const recovery = {
  invalid_count:'Use 1–20 for gather, or refine and craft:* under support=research. Otherwise omit count.',
  invalid_arguments:'Check the tool schema. A manual allow list has at most 24 IDs. Use support=research alone for a research grant.',
  not_quoted:'Inspect the exact target first. Use only enabled, permitted IDs in choices. Before Workshop use refine for wood.',
  unknown_action:'Use exact IDs from choices. For a long technology goal request support=research instead of guessing IDs.',
  stale_snapshot:'Inspect again. Never reuse a snapshot after an action.',
  round_limit:'Stop this turn and wait for the next DSH delivery.',
  winter_reserve:'Keep village.catnipReserve for food. Use a woodcutter and wait for production.',
  reserved_for_scholar:'Keep this kitten for job:scholar after building a library. Wait for wood production.'
}

async function approve(ctx,exec,toolName,reason) {
  const approval = ctx.get('approval')
  check(approval?.request,'approval_unavailable')
  const outcome = await approval.request({agent:exec.agent,toolName,reason,callId:exec.callId,signal:exec.signal})
  check(outcome === 'allowed-once','approval_denied')
  exec.signal.throwIfAborted()
}

function describeGrant(spec) {
  const timing = spec.at ? spec.at + '，到点尝试一次，最多延迟 15 分钟' :
    '每 ' + spec.everyMinutes + ' 分钟，最多 ' + spec.maxActions + ' 次操作，达标自动暂停'
  const allow = spec.allow.map(a => a.label + ' (' + a.id + ')').join('、')
  const floors = spec.reserves.map(r => r.id + ' ≥ ' + r.amount).join('、')
  const watch = spec.watch && spec.watch.id + ' ≥ ' + spec.watch.amount
  return ['授权在当前存档创建 DSH 任务并自动操作。',timing,
    '目标 ' + spec.target + (spec.targetValue ? ' ≥ ' + spec.targetValue : ''),
    '允许 ' + allow, floors && '保留 ' + floors, watch && '提前唤醒 ' + watch,
    spec.at ? '任务可能产生模型用量。' : '操作额度不限制唤醒次数，等待材料时也可能持续产生模型用量。'].filter(Boolean).join('\n')
}

function requireSchedule(ctx) {
  const schedule = ctx.get('schedule')
  check(schedule?.view && schedule?.edit && schedule?.create,'schedule_unavailable')
  return schedule
}

async function goalTool(ctx,send,owner,args,exec) {
  const { operation } = args
  if (operation !== 'create') {
    check(Object.keys(args).every(k => k === 'operation' || k === 'goalId') &&
      (operation === 'list' ? !args.goalId : !!args.goalId), 'invalid_arguments')
  } else check(!args.goalId, 'invalid_arguments')
  if (operation === 'list') return send('list',owner)
  if (operation === 'cancel') return send('cancel',owner,args)
  if (operation === 'status') {
    const goal = await send('get',owner,args)
    const schedule = await scheduleState(ctx.get('schedule'),{...goal,owner})
    return {...goal,schedule}
  }
  check(operation === 'create','invalid_operation')
  const schedule = requireSchedule(ctx)
  const spec = await send('preview',owner,args)
  await approve(ctx,exec,'kittens_goal',describeGrant(spec))
  const goal = {...spec,id:randomUUID(),owner}
  const row = await createSchedule(schedule,goal,exec.signal)
  check(typeof row?.id === 'string','schedule_create_failed')
  try {
    exec.signal.throwIfAborted()
    const bound = await send('bind',owner,{spec,goalId:goal.id,scheduleId:row.id})
    const time = typeof row.scheduledAt === 'string' ? Date.parse(row.scheduledAt) : NaN
    return { ...bound, scheduledAt:Number.isFinite(time) ? new Date(time).toISOString() : undefined }
  } catch (error) {
    // DSH and the game cannot commit together. Disarm a task that lost
    // its race with a save replacement or another binding.
    await notifySchedule(schedule,{event:'pause',goal:{...goal,scheduleId:row.id}})
    throw error
  }
}

async function dispatch(ctx,send,name,args,exec) {
  const owner = caller(exec)
  exec.signal.throwIfAborted()
  if (name === 'kittens_inspect') return send('inspect',owner,args)
  if (name === 'kittens_goal') return goalTool(ctx,send,owner,args,exec)
  let delivery
  if (args.goalId) {
    const goal = await send('get',owner,args)
    delivery = await deliveryFor(requireSchedule(ctx),{...goal,owner},exec)
  } else {
    const action = await send('preflight',owner,args)
    const prices = action.prices.map(p => p.amount + ' ' + p.id).join(', ')
    await approve(ctx,exec,name,'Kittens · ' + action.label + ' (' + action.id + ') × ' + action.count +
      (prices ? '\n' + prices : ''))
  }
  exec.signal.throwIfAborted()
  return send('act',owner,args,delivery)
}

// The native registry can call execute() with unparsed JSON arguments.
// Validate the small set of schema features used above on that path too.
function valid(schema,value) {
  if (schema.enum) return schema.enum.includes(value)
  switch (schema.type) {
    case 'string': return typeof value === 'string' && value.length > 0 && value.length <= 256
    case 'number': return Number.isFinite(value)
    case 'integer': return Number.isSafeInteger(value)
    case 'array': return Array.isArray(value) && value.length <= 24 && value.every(v => valid(schema.items,v))
    case 'object': return value && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).every(k => Object.hasOwn(schema.properties,k) && valid(schema.properties[k],value[k])) &&
      schema.required.every(k => Object.hasOwn(value,k))
    default: return false
  }
}

// Keep detailed prices on the requested target. In a scheduled research
// round, omit repeated inventory and controller metadata from page choices.
function researchPage({snapshot,tab,village,resources,choices,ticksPerSecond}) {
  return {snapshot,tab,village,
    resources:resources.map(({id,value,max,perTick}) => ({id,value,max,perSecond:perTick*ticksPerSecond})),
    choices:choices.filter(c => c.permitted).map(({id,value,enabled,stage,prices,blocked}) => ({
      id,value,enabled,stage,blocked,permitted:true,
      prices:prices.map(({id,amount,missing,estimatedSeconds,exceedsCapacity}) =>
        ({id,amount,missing:missing || undefined,estimatedSeconds,exceedsCapacity}))
    }))}
}

function modelResult(result,operation) {
  if (operation === 'status') return result
  if (Array.isArray(result)) return result.map(row => modelResult(row))
  if (result?.goal?.support === 'research') {
    const {id,target,status,used,maxActions,support,reserves,round} = result.goal
    const goal = {id,target,status,support,used,maxActions,reserves:reserves.length ? reserves : undefined}
    if (result.choices) {
      return {...researchPage(result),calendar:result.calendar,
        target:result.target,blocked:result.blocked,goal}
    }
    const {snapshot,time,...receipt} = result
    return {...receipt,goal:{...goal,round},next:result.next && researchPage(result.next)}
  }
  if (result?.support === 'research' && result.allow) {
    const {allow,...summary} = result
    return {...summary,allowedCount:allow.length}
  }
  return result
}

// Native definitions use plain JSON Schema, keeping the installed plugin
// independent of a second, potentially incompatible copy of the DSH runtime.
export function registerGameTools(ctx,send) {
  if (typeof ctx.tools?.register !== 'function') return
  for (const tool of gameTools(ctx,send)) ctx.tools.register(tool)
}

export function gameTools(ctx,send) {
  return Object.entries(definitions).map(([name,{description,properties,required = []}]) => {
    const parameters = {type:'object',properties,required,additionalProperties:false}
    return {
      name, description, host:'independent',
      parameters,
      output:{schema:{},render:(_args,result) => [{type:'text',text:JSON.stringify(result)}]},
      async execute(args,exec) {
        try {
          check(valid(parameters,args), 'invalid_arguments')
          const result = await dispatch(ctx,send,name,args,exec)
          // Drop optional undefined properties before the host JSON boundary.
          return JSON.parse(JSON.stringify({ok:true,result:modelResult(result,args.operation)}))
        } catch (error) {
          if (exec.signal.aborted) throw new DOMException('Aborted','AbortError')
          // Host providers can put arbitrary data in both message and code.
          const code = error instanceof GameError ? error.code : 'game_error'
          return {ok:false,code,...(Object.hasOwn(recovery,code) && {hint:recovery[code]})}
        }
      }
    }
  })
}

export function gameNotification(ctx,notification) {
  void notifySchedule(ctx.get('schedule'),notification).catch(() => {
    ctx.logger.warn('Kittens · 无法同步 DSH 任务状态，请在自动化任务页面核对。')
  })
}
