import { readFileSync } from 'node:fs'
import { check, GameError } from '../engine/agent.js'
import { deliveryFor, notifySchedule } from './schedule.js'

let skill
export function bundledSkill() {
  if (skill) return skill
  // Register the bundled resource only for a verified reminder. Do not scan
  // project or user skill directories, or expose the plugin's local path.
  const file = readFileSync(new URL('../skills/kittens-game/SKILL.md',import.meta.url),'utf8').replaceAll('\r\n','\n')
  const match = /^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---\n([\s\S]+)$/.exec(file)
  if (!match) throw new Error('Invalid bundled Kittens skill')
  return skill = { name:match[1], description:match[2], content:match[3].trim(), source:'bundled' }
}

const id = { type:'string', description:'Exact game action ID, e.g. gather, tech:rocketry, buildings:amphitheatre.' }
const goalId = { type:'string', description:'Goal ID from this delivery.' }

const definitions = {
  kittens_inspect: {
    description:'Read skill kittens-game. Start with just goalId for player strategy and live state. Use catalog for IDs, target for effects and prerequisites, tab for choices.',
    required:['goalId'],
    properties:{ tab:{type:'string',enum:['Bonfire','Science','Workshop','Village']},
      catalog:{type:'string',enum:['buildings','tech','upgrades','craft','job']},target:id,goalId }
  },
  kittens_act: {
    description:'Execute an enabled, permitted game action using this goal’s fresh inspection. Never retry an uncertain write.',
    required:['goalId','snapshot','id'],
    properties:{snapshot:{type:'string'},id,count:{type:'integer',minimum:1,maximum:20,
      description:'1–20 for gather, and for refine or craft:* in strategy or research tasks. Otherwise 1.'},goalId}
  },
  kittens_goal: {
    description:'Review this task. For strategy tasks complete stops future deliveries after verified success. Cancel if impossible. When waiting, just end the turn.',
    required:['operation','goalId'],
    properties:{operation:{type:'string',enum:['status','complete','cancel']},goalId}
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
  invalid_count:'Use 1–20 for gather, or refine and craft:* in strategy or research tasks. Otherwise omit count.',
  invalid_arguments:'Use the delivered goalId and check the tool schema.',
  not_quoted:'Inspect the exact target first. Use only enabled, permitted IDs in choices. Before Workshop use refine for wood.',
  unknown_action:'Use exact IDs from choices.',
  stale_snapshot:'Inspect again. Never reuse a snapshot after an action.',
  round_limit:'Stop this turn and wait for the next DSH delivery.',
  winter_reserve:'Keep village.catnipReserve for food. Use a woodcutter and wait for production.',
  reserved_for_scholar:'Keep this kitten for job:scholar after building a library. Wait for wood production.'
}

// All reads, cancellations and writes require the receipt, even if a tool
// reference outlives its turn. The model cannot create or expand a grant.
async function dispatch(ctx,send,name,args,exec,onSingleTurn) {
  const owner = caller(exec)
  exec.signal.throwIfAborted()
  const schedule = ctx.get('schedule')
  check(schedule?.view,'schedule_unavailable')
  const goal = await send('get',owner,{goalId:args.goalId})
  const delivery = await deliveryFor(schedule,{...goal,owner},exec)
  exec.signal.throwIfAborted()
  if (goal.noticeVersion === 4 && goal.at) onSingleTurn?.(exec.agent,owner,goal.id,delivery)
  if (name === 'kittens_inspect') return send('inspect',owner,args,delivery)
  if (name === 'kittens_goal') {
    if (args.operation === 'status') return goal.noticeVersion === 4 ? send('get',owner,args,delivery) : goal
    if (args.operation === 'complete') check(goal.noticeVersion === 4,'outside_goal')
    return send(args.operation,owner,args,delivery)
  }
  return send('act',owner,args,delivery)
}

// The native registry can call execute() with unparsed JSON arguments.
// Validate the small set of schema features used above on that path too.
function valid(schema,value) {
  if (schema.enum) return schema.enum.includes(value)
  switch (schema.type) {
    case 'string': return typeof value === 'string' && value.length > 0 && value.length <= 256
    case 'number': return Number.isFinite(value)
    case 'integer': return Number.isSafeInteger(value) && value >= schema.minimum && value <= schema.maximum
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

function modelResult(result,{operation,tab,target,catalog}) {
  const current = result.goal || result
  if (current.noticeVersion === 4) {
    const {id,strategy,at,everyMinutes,status,used,maxActions,round,last} = current
    const goal = {id,at,everyMinutes,status,used,maxActions,round}
    if (operation === 'status') return {...goal,strategy,last}
    if (operation) return goal
    if (result.choices) {
      if (!tab && !target && !catalog) goal.strategy = strategy
      const {snapshot,calendar,village,resources,choices,ticksPerSecond,tabs,blocked} = result
      return {goal,snapshot,calendar,village,resources,choices,ticksPerSecond,tabs,blocked,
        tab:result.tab,target:result.target,catalog:result.catalog}
    }
    const {snapshot,...receipt} = result
    return {...receipt,goal}
  }
  if (operation === 'status') return result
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
export function gameTools(ctx,send,onSingleTurn) {
  return Object.entries(definitions).map(([name,{description,properties,required = []}]) => {
    const parameters = {type:'object',properties,required,additionalProperties:false}
    return {
      name, description, host:'independent',
      parameters,
      output:{schema:{},render:(_args,result) => [{type:'text',text:JSON.stringify(result)}]},
      async execute(args,exec) {
        try {
          check(valid(parameters,args), 'invalid_arguments')
          const result = await dispatch(ctx,send,name,args,exec,onSingleTurn)
          // Drop optional undefined properties before the host JSON boundary.
          return JSON.parse(JSON.stringify({ok:true,result:modelResult(result,args)}))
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
