import { readFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { check, GameError } from '../engine/agent.js'
import { maxTargets } from '../engine/gameplay.js'
import { watchLimits } from '../engine/watches.js'
import { simpleMinutes } from '../engine/timing.js'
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
const trigger = {type:'string',description:'For multiple watches, the matching resource ID from goal.triggered.'}
const watchFields = {
  resource:{type:'string'},when:{type:'string',enum:['full','at_least','at_most','percent']},
  amount:{type:'number'},recover:{type:'number',description:'Rearm threshold. Use percent for full or percent.'},
  cooldownMinutes:{type:'integer',minimum:0,maximum:watchLimits.maxCooldown}
}

const guides = ['economy','buildings','village','science','workshop','trade','religion','space','time','prestige']
const tabs = ['Bonfire','Science','Workshop','Village','Trade','Religion','Space','Time','Challenges','Achievements','Stats','Queue']
const catalogs = ['buildings','tech','upgrades','craft','job','policies','perks','zebraUpgrades','tradeBtn','religion',
  'zigguratUpgrades','transcendenceUpgrades','pacts','spaceMission','spaceBuilding','chronoforge','voidSpace','challenge']
const definitions = {
  kittens_inspect: {
    description:'Read kittens-game. Start with goalId alone. Prefer targets for routine actions. Use target for details, tab for a page, resource for production, catalog for IDs, guide for help.',
    required:['goalId'],
    properties:{tab:{type:'string',enum:tabs},catalog:{type:'string',enum:catalogs},target:id,goalId,
      targets:{type:'array',items:{type:'string'},minItems:1,maxItems:maxTargets,
        description:'Compact quotes for distinct gather, refine, craft:*, tradeBtn:*, village:huntBtn or religion:praiseBtn main IDs.'},
      detail:{type:'string',enum:['compact','full']},
      guide:{type:'string',enum:guides,description:'Read this chapter with just goalId.'},
      resource:{type:'string',description:'Visible resource ID for production details.'},
      census:{type:'integer',minimum:0,maximum:100000,description:'Village census page, starting at 0.'},
      job:{type:'string'},trait:{type:'string'},queueSource:{type:'string',enum:catalogs}}
  },
  kittens_act: {
    description:'Use id OR actions from one fresh snapshot. Verify prices and batches. Check results, stopped and next. Confirmations are proposals only. Never retry uncertain writes.',
    required:['goalId','snapshot'],
    properties:{snapshot:{type:'string'},id,trigger,
      actions:{type:'array',minItems:2,maxItems:maxTargets,
        items:{type:'object',properties:{id:{type:'string'},trigger:{type:'string'}},required:['id'],additionalProperties:false},
        description:'One click per distinct compact target in order. No confirmations. Stops on change.'},
      count:{type:'integer',minimum:1,maximum:20,
      description:'1–20 for gather, or for ordinary refine and craft main buttons in strategy or research tasks. Omit for batches, side controls and proposals.'},goalId}
  },
  kittens_goal: {
    description:'On watch_required, set all resource rules in one watches array. Then inspect. Only complete on verified final success, never for continuing care.',
    required:['operation','goalId'],
    properties:{operation:{type:'string',enum:['status','complete','cancel','watch']},goalId,
      ...watchFields,watches:{type:'array',minItems:1,maxItems:watchLimits.maxWatches,
        items:{type:'object',properties:watchFields,required:['resource','when'],additionalProperties:false}}}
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
  watch_required:'Use kittens_goal watch once with all requested watches, then inspect again.',
  invalid_trigger:'Use a resource ID in goal.triggered as trigger on each action.',
  condition_not_met:'Do not act or poll. End this turn and wait for the next resource event.',
  review_pending:'Wait for the player in Agent tasks. Do not retry or approve.',
  player_required:'This older task cannot request approval. Leave this action for the player.',
  player_declined:'Respect the player’s decision. Replan without this action.',
  quote_changed:'The live control changed. Inspect again and reconsider.',
  invalid_count:'Use 1–20 for gather or ordinary refine and craft main buttons in strategy or research tasks. Omit count for a batch, side control or proposal.',
  invalid_arguments:'Use the delivered goalId and check the tool schema.',
  single_action_only:'Submit a confirmation separately with id, without actions.',
  not_quoted:'Inspect the exact target first. Use only enabled, permitted IDs in choices. Before Workshop use refine for wood.',
  unknown_action:'Use exact IDs from choices.',
  stale_snapshot:'Inspect again. Never reuse a snapshot after an action.',
  round_limit:'Stop this turn and wait for the next DSH delivery.',
  winter_reserve:'Keep village.catnipReserve for food. Use a woodcutter and wait for production.',
  reserved_for_scholar:'Keep this kitten for job:scholar after building a library. Wait for wood production.'
}

// All reads, cancellations and writes require the receipt, even if a tool
// reference outlives its turn. The model cannot create or expand a grant.
async function dispatch(ctx,send,name,args,exec,onSingleTurn,active) {
  const owner = caller(exec)
  exec.signal.throwIfAborted()
  const schedule = ctx.get('schedule')
  check(schedule?.view,'schedule_unavailable')
  const goal = await send('get',owner,{goalId:args.goalId})
  const delivery = await deliveryFor(schedule,{...goal,owner},exec)
  exec.signal.throwIfAborted()
  check(!active || active(exec.agent,args.goalId,delivery),'scheduled_turn_required')
  if (goal.noticeVersion >= 4 && (goal.at || delivery.final)) onSingleTurn?.(exec.agent,owner,goal.id,delivery)
  if (name === 'kittens_inspect') {
    if (args.detail === 'compact') {
      check(Object.keys(args).every(k => ['goalId','detail','targets','target'].includes(k)),'invalid_arguments')
    }
    if (args.targets || args.detail === 'compact' && args.target) {
      check(goal.noticeVersion === 6,'outside_goal')
      check(args.detail !== 'full' && Object.keys(args).every(k =>
        ['goalId','detail',args.targets ? 'targets' : 'target'].includes(k)),'invalid_arguments')
      return send('inspect',owner,{goalId:args.goalId,targets:args.targets ?? [args.target]},delivery)
    }
    if (![5,6].includes(goal.noticeVersion)) {
      check(Object.keys(args).every(k => ['goalId','tab','target','catalog'].includes(k)) &&
        (!args.tab || tabs.slice(0,4).includes(args.tab)) &&
        (!args.catalog || catalogs.slice(0,5).includes(args.catalog)),'outside_goal')
    }
    if (args.guide) {
      check(guides.includes(args.guide) && Object.keys(args).length === 2,'invalid_arguments')
      const path = new URL('../skills/kittens-game/references/'+args.guide+'.md',import.meta.url)
      return {guide:args.guide,content:readFileSync(path,'utf8')}
    }
    return send('inspect',owner,args,delivery)
  }
  if (name === 'kittens_goal') {
    if (args.operation === 'watch') {
      check(goal.noticeVersion === 6 && goal.condition && (args.watches || args.resource && args.when),'outside_goal')
      return send('watch',owner,args,delivery)
    }
    check(Object.keys(args).length === 2,'invalid_arguments')
    if (args.operation === 'status') return goal.noticeVersion >= 4 ? send('get',owner,args,delivery) : goal
    if (args.operation === 'complete') check(goal.noticeVersion >= 4,'outside_goal')
    return send(args.operation,owner,args,delivery)
  }
  check(args.actions ? !args.id && args.count === undefined && args.trigger === undefined : !!args.id,'invalid_arguments')
  if (args.trigger || args.actions?.some(a => a.trigger)) check(goal.condition,'outside_goal')
  if (args.actions) check(goal.noticeVersion === 6,'outside_goal')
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
    case 'array': return Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems &&
      Array.from(value).every(item => valid(schema.items,item))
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

function modelResult(result,{operation,tab,target,targets,detail,catalog,resource,queueSource}) {
  const current = result.goal || result
  if (current.noticeVersion >= 4) {
    const {id,strategy,at,status,used,maxActions,round,last} = current
    const goal = {id,at,everyMinutes:simpleMinutes(current),status,used,maxActions,round}
    if (current.noticeVersion >= 5) Object.assign(goal,{gameplay:true,review:current.review,declined:current.declined})
    if (current.noticeVersion === 6) Object.assign(goal,{batches:true,condition:current.condition,watch:current.watch,
      watches:current.watches,triggered:current.triggered})
    if (targets || detail === 'compact' && target || result.results || result.changes) {
      const {snapshot,...data} = result
      return {...data,snapshot:result.choices ? snapshot : undefined,
        goal:{id,status,used,maxActions,round:round && {remaining:round.remaining},review:goal.review,triggered:goal.triggered}}
    }
    if (last && goal.gameplay && (operation === 'status' || result.choices && !tab && !target && !catalog)) {
      const {snapshot,...receipt} = last
      goal.last = receipt
    }
    if (operation === 'status') return goal.gameplay ? {...goal,strategy} : {...goal,strategy,last}
    if (operation) return goal
    if (result.choices) {
      if (!tab && !target && !catalog && !resource && !queueSource) goal.strategy = strategy
      const {snapshot,calendar,village,choices,ticksPerSecond,tabs,blocked} = result
      // Keep all visible IDs, labels and exact quantities. Omit only known
      // zero defaults. A full inspection retains the original inventory.
      const brief = current.noticeVersion === 6 && detail !== 'full'
      const resources = brief && !resource ? result.resources?.map(({max,perTick,...r}) =>
        ({...r,max:max === 0 ? undefined : max,perTick:perTick === 0 ? undefined : perTick})) : result.resources
      if (brief && goal.strategy !== undefined) {
        return {goal,snapshot,blocked,calendar,village,resources,choices,ticksPerSecond,
          tabs:tabs?.map(({id,warning}) => ({id,warning:warning || undefined})),world:result.world,tab:result.tab}
      }
      // Catalog and focused lookups can otherwise repeat a whole late-game
      // inventory for every ingredient or disabled prerequisite.
      if (goal.gameplay && catalog && !target && !tab) return {goal,catalog:result.catalog,blocked}
      if (goal.gameplay && resource && !target && !tab && !queueSource) {
        return {goal,blocked,calendar,ticksPerSecond,resource:result.resource,
          resources:resources.filter(r => r.id === resource)}
      }
      const extra = {}
      if (goal.gameplay) for (const key of ['world','resource','census','engineers','trade','religion','space','time',
        'challenges','reserves','reports','queue']) extra[key] = result[key]
      if (goal.gameplay && target) {
        const relevant = new Set(['catnip',resource,result.target?.id?.split(':')[1]])
        if (goal.watch) relevant.add(goal.watch.id)
        for (const rule of goal.watches ?? []) relevant.add(rule.id)
        for (const item of [result.target,...choices]) {
          for (const price of item?.prices ?? []) relevant.add(price.id)
          if (item?.all) relevant.add(item.all)
        }
        extra.resources = resources.filter(r => relevant.has(r.id))
      }
      return {goal,snapshot,calendar,village,resources,choices,ticksPerSecond,tabs:target && goal.gameplay ? undefined : tabs,blocked,...extra,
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
export function gameTools(ctx,send,onSingleTurn,active,enter) {
  return Object.entries(definitions).map(([name,{description,properties,required = []}]) => {
    const parameters = {type:'object',properties,required,additionalProperties:false}
    return {
      name, description, host:'independent',
      parameters,
      output:{schema:{},render:(_args,result) => [{type:'text',text:JSON.stringify(result)}]},
      async execute(args,exec) {
        try {
          check(valid(parameters,args), 'invalid_arguments')
          check(!active || active(exec.agent,args.goalId),'scheduled_turn_required')
          if (enter && !args.guide) {
            const admitted = await enter(exec.signal)
            exec.signal.throwIfAborted()
            check(admitted && active(exec.agent,args.goalId),'scheduled_turn_required')
          }
          const result = await dispatch(ctx,send,name,args,exec,onSingleTurn,active)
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

export async function gameNotification(ctx,notification,signal) {
  // Only revocation is retried here. The Worker checks live stock and
  // the current receipt again before issuing any new resource observation.
  for (const delay of notification.event === 'pause' ? [0,1000,5000,30000] : [0]) {
    if (delay) await wait(delay,undefined,{signal,ref:false}).catch(() => {})
    if (signal.aborted) return
    try { return await notifySchedule(ctx.get('schedule'),notification) }
    catch { /* Next attempt re-reads the task and verifies its owner. */ }
  }
  ctx.logger.warn('Kittens · 无法同步 DSH 任务状态，请在自动化任务页面核对。')
}
