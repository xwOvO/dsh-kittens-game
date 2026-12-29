import { createHash, randomUUID } from 'node:crypto'
import { plain } from './adapter.js'
import { actionQuote, blocked, check, describeAction, GameError, inspectGame, researchActions, validateAction } from './agent.js'

const maxGoals = 8
const maxSnapshots = 32
const maxSteps = 20
const strategyLimits = {maxLength:4000,maxSteps,maxActions:200}
const snapshotLifetime = 120_000
const grace = 15 * 60_000

function resourceLimit(g, rule) {
  check(typeof rule?.id === 'string' && g.resPool.resources.some(r => r.name === rule.id) &&
    Number.isFinite(rule.amount) && rule.amount > 0, 'invalid_resource')
  return { id:rule.id, amount:rule.amount }
}

function timing({at,everyMinutes},restoring) {
  if (at !== undefined) {
    check(typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(at)
      && Date.parse(at) > (restoring ? 0 : Date.now()) && everyMinutes === undefined, 'invalid_time')
    return {at:new Date(at).toISOString()}
  }
  check(Number.isSafeInteger(everyMinutes) && everyMinutes >= 1 && everyMinutes <= 10080, 'invalid_interval')
  return {everyMinutes}
}

// The text is the player's strategy, never a DSH command. The reminder binds
// its exact contents without interpolating user input into the host prompt.
function strategyScope(args,restoring = false) {
  const {strategy} = args
  check(typeof strategy === 'string' && strategy.trim() && strategy.length <= strategyLimits.maxLength &&
    !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(strategy),'invalid_strategy')
  const schedule = timing(args,restoring)
  const strategyHash = createHash('sha256').update(JSON.stringify([strategy,schedule])).digest('hex')
  return {noticeVersion:4,strategy,strategyHash,...schedule,maxActions:schedule.at ? maxSteps : strategyLimits.maxActions}
}

function verifyDelivery(goal,delivery,now) {
  check(delivery?.scheduleId === goal.scheduleId && Number.isSafeInteger(delivery.time) &&
    identifier(delivery.messageId) && delivery.time <= now && delivery.time >= (goal.run?.time ?? 0), 'invalid_delivery')
  if (goal.at) check(delivery.time === Date.parse(goal.at), 'not_due')
  if (goal.run?.time === delivery.time) check(goal.run.messageId === delivery.messageId,'duplicate_delivery')
}

// Materialize the scope before approval. Never accept a caller-supplied label,
// owner, building stage, task identity or completion function.
function scope(g, {target, stage, targetValue, support, allow = [], reserves = [], watch, maxActions, at, everyMinutes}, restoring = false) {
  const item = describeAction(g,target)
  check(['buildings','tech'].includes(item.kind) || target === 'gather', 'invalid_target')
  // Some upgrades reuse a building ID with an entirely new meaning. Only
  // the original stage may be inferred when no explicit stage is requested.
  if (!restoring) {
    const expected = item.stage === undefined ? stage : stage ?? 0
    check(expected === item.stage, 'stage_changed')
  }
  check(Array.isArray(allow) && allow.length <= 24 && Array.isArray(reserves) && reserves.length <= 12,
    'invalid_scope')
  const once = at !== undefined
  if (support !== undefined) {
    check(support === 'research' && item.kind === 'tech' && !once && !allow.length, 'invalid_support')
    allow = researchActions(g,item)
  }
  const schedule = timing({at,everyMinutes},restoring)
  if (once) {
    check(target !== 'gather', 'single_action_only')
    check(!allow.length && !watch && targetValue === undefined && (maxActions ?? 1) === 1, 'single_action_only')
  } else {
    check(Number.isSafeInteger(maxActions) && maxActions > 0 && maxActions <= 10000, 'invalid_budget')
  }
  if (item.kind === 'tech') check(targetValue === undefined, 'invalid_target_value')
  if (!once && target === 'gather') check(targetValue !== undefined, 'missing_target_value')
  const limit = item.kind === 'tech' ? 1 : targetValue ?? (Math.floor(item.value) + 1)
  check(Number.isSafeInteger(limit) && limit > 0, 'invalid_target_value')
  if (!restoring) check(item.value < limit, 'already_complete')
  const actions = [...new Set([target,...allow])].map(id => {
    const { stage, label } = describeAction(g,id)
    return { id, stage, label }
  })
  const floors = reserves.map(r => resourceLimit(g,r))
  check(new Set(floors.map(r => r.id)).size === floors.length, 'duplicate_reserve')
  return {
    noticeVersion:3, target, stage:item.stage, targetValue:once || item.kind === 'tech' ? undefined : limit,
    support, allow:actions, reserves:floors,
    maxActions:once ? 1 : maxActions, watch:watch && resourceLimit(g,watch),
    ...schedule
  }
}

function status(g, goal, now) {
  if (goal.noticeVersion === 4) {
    if (goal.at && now > Date.parse(goal.at) + grace) return goal.used ? 'ended' : 'missed'
    if (goal.used >= goal.maxActions) return goal.at ? 'ended' : 'budget_exhausted'
    return
  }
  const target = describeAction(g,goal.target)
  if (target.stage !== goal.allow[0].stage) return 'stage_changed'
  if (target.kind === 'tech' ? target.value : !goal.at && target.value >= goal.targetValue) return 'completed'
  if (goal.at && now > Date.parse(goal.at) + grace) return 'missed'
  if (goal.at && goal.used) return 'completed'
  if (goal.used >= goal.maxActions) return 'budget_exhausted'
}

function publicGoal({owner, pending, run, ...goal},delivery) {
  if (goal.noticeVersion === 4 && delivery && run?.time !== delivery.time) run = {time:delivery.time,used:0}
  if (run) goal.round = {
    time:run.time, used:run.used, limit:maxSteps, remaining:Math.min(maxSteps-run.used,goal.maxActions-goal.used),
    counts:run.counts
  }
  return structuredClone(goal)
}

const statuses = new Set(['active','completed','ended','cancelled','budget_exhausted','stage_changed','missed','uncertain','unavailable'])
const identifier = id => typeof id === 'string' && id.length > 0 && id.length <= 256

// Rebuild the model-visible receipt from game metadata and scalar results.
// A local record can contain fields written by other versions or tools.
function restoreProgress(g,goal,{run,last,reason}) {
  if (run) {
    const {time,used,messageId} = run
    const counts = {}
    for (const id of Object.keys(run.counts ?? {})) {
      if (goal.noticeVersion === 4) describeAction(g,id)
      else if (!goal.allow.some(a => a.id === id)) continue
      const n = run.counts?.[id]
      if (Number.isSafeInteger(n) && n > 0 && n <= used) counts[id] = n
    }
    goal.run = {time,used,messageId,counts}
  }
  if (last) {
    const {id,snapshot,count,before,after,time} = last
    check(typeof snapshot === 'string' && /^[a-f0-9-]{36}$/.test(snapshot) &&
      Number.isSafeInteger(count) && count > 0 && count <= maxSteps && Number.isSafeInteger(time) &&
      Number.isFinite(before) && Number.isFinite(after),'invalid_goal')
    const action = describeAction(g,id)
    const label = goal.allow?.find(a => a.id === id)?.label ?? action.label
    const {spent} = action
    goal.last = {id,snapshot,label,count,before,after,time,...(spent && {spentResource:spent})}
  }
  if (reason === 'unavailable' || reason === 'reserve_limit') goal.reason = reason
}

function restoredScope(g,row) {
  if (row.noticeVersion === 4) {
    const spec = strategyScope(row,true)
    check(spec.strategyHash === row.strategyHash && spec.maxActions === row.maxActions &&
      !row.target && !row.support && !row.allow,'invalid_goal')
    return spec
  }
  check([undefined,2,3].includes(row.noticeVersion) && Array.isArray(row.allow) &&
    row.allow[0]?.id === row.target && Array.isArray(row.reserves),'invalid_goal')
  const spec = scope(g,{...row,allow:row.support ? [] : row.allow.slice(1).map(a => a.id)},true)
  // Early research used to require the full research grant. Only
  // migrate the exact legacy list, retaining the originally approved
  // stages and narrowing the scope without invalidating its schedule.
  let allow = row.allow
  if (row.support === 'research' && allow.length > spec.allow.length) {
    const legacy = [row.target,...researchActions(g,describeAction(g,row.target),true)]
    check(legacy.length === allow.length && legacy.every((id,i) => allow[i].id === id),'invalid_goal')
    allow = spec.allow.map(({id}) => row.allow.find(a => a.id === id))
  }
  check(spec.maxActions === row.maxActions && spec.targetValue === row.targetValue && row.stage === row.allow[0].stage &&
    spec.allow.length === allow.length && allow.every((a,i) => identifier(a.label) && a.id === spec.allow[i].id &&
      (a.stage === undefined || Number.isSafeInteger(a.stage) && a.stage >= 0)), 'invalid_goal')
  const {stage} = row
  const goal = {...spec,stage}
  // Keep the stages that were approved, even if a building has since changed.
  goal.allow = spec.allow.map((action,i) => {
    const {id,stage} = allow[i]
    if (stage === action.stage) return action
    const label = describeAction(g,id).meta?.stages?.[stage]?.label
    check(label,'invalid_goal')
    return {id,stage,label:plain(label)}
  })
  return goal
}

function restored(g, data) {
  if (data?.schema !== 1 || !identifier(data.saveId) || !Array.isArray(data.goals)) return []
  const goals = []
  for (const row of data.goals.slice(0,16)) {
    try {
      const {noticeVersion,owner,id,scheduleId,used,run} = row
      check([owner,id,scheduleId].every(identifier) && statuses.has(row.status) &&
        !goals.some(goal => goal.id === id || goal.scheduleId === scheduleId) &&
        Number.isSafeInteger(used) && used >= 0 && used <= row.maxActions &&
        (!run || identifier(run.messageId) && Number.isSafeInteger(run.time) && Number.isSafeInteger(run.used) &&
          run.used >= 0 && run.used <= maxSteps && run.used <= used), 'invalid_goal')
      const goal = {...restoredScope(g,row),noticeVersion,owner,id,scheduleId,used,status:row.pending ? 'uncertain' : row.status}
      if (row.pending) goal.pending = true
      restoreProgress(g,goal,row)
      goals.push(goal)
    } catch { /* A broken optional goal must never prevent manual play. */ }
  }
  return goals
}

// This controller lives only in the single writer. No asynchronous calls are
// allowed between a final validation, the game operation and its checkpoint.
export class Automation {
  constructor(session, record) {
    this.session = session
    this.quotes = new Map()
    const data = record?.digest === session.source.digest ? record?.automation : undefined
    this.goals = restored(session.runtime.g,data)
    this.saveId = this.goals.length ? data.saveId : randomUUID()
    this.emit = () => {}
    this.ready = new Set()
    this.nextCheck = 0
  }

  record() {
    if (this.goals.length) return structuredClone({ schema:1, saveId:this.saveId, goals:this.goals })
  }

  connect(emit) {
    this.emit = emit
    // Storage may have committed a terminal state just before the host exited.
    // Reconcile it on startup without ever replaying a purchase.
    for (const goal of this.goals) if (goal.status !== 'active' && !goal.at) emit('pause',goal)
  }

  reset() {
    for (const goal of this.goals) if (goal.status === 'active') this.emit('pause',goal)
    this.goals = []
    this.ready.clear()
    this.quotes.clear()
    this.saveId = randomUUID()
  }

  find(id, owner) {
    const goal = this.goals.find(row => row.id === id && row.owner === owner)
    check(goal, 'goal_not_found')
    return goal
  }

  checkpoint() {
    try { this.session.save(undefined,'manual') }
    catch (cause) { throw new GameError('save_failed',{cause}) }
  }

  finish(goal, reason) {
    goal.status = reason
    this.ready.delete(goal.id)
    try { this.checkpoint() }
    finally { this.emit('pause',goal) }
    return publicGoal(goal)
  }

  stop(id, generation) {
    const goal = this.goals.find(row => row.id === id)
    check(generation === this.session.generation && goal?.status === 'active', 'goal_not_found')
    return this.finish(goal,'cancelled')
  }

  // No second clock. Observe only armed goals, on the existing game tick.
  observe(now = Date.now()) {
    const s = this.session
    if (!this.goals.length || blocked(s) || now < this.nextCheck) return
    this.nextCheck = now + 1000
    const g = s.runtime.g
    for (const goal of this.goals) {
      if (goal.status !== 'active') continue
      const terminal = status(g,goal,now)
      if (terminal) { this.finish(goal,terminal); continue }
      if (!goal.watch) continue
      const r = g.resPool.get(goal.watch.id)
      if (r.value < goal.watch.amount) this.ready.delete(goal.id)
      else if (!this.ready.has(goal.id)) {
        this.ready.add(goal.id)
        this.emit('ready',goal)
      }
    }
  }

  options(generation) {
    check(this.session.generation === generation,'scope_changed')
    return {...strategyLimits}
  }

  preview(args) {
    const s = this.session
    const strategy = Object.hasOwn(args,'strategy')
    const spec = strategy ? strategyScope(args) : scope(s.runtime.g,args)
    check(!this.goals.some(row => row.status === 'active' && (strategy ?
      row.strategy?.trim() === spec.strategy.trim() : row.target === spec.target)),
      'goal_exists')
    check(this.goals.filter(row => row.status === 'active').length < maxGoals, 'too_many_goals')
    return { ...spec, saveId:this.saveId, generation:s.generation }
  }

  bind(owner, {spec, scheduleId, goalId}) {
    check(identifier(scheduleId) && identifier(goalId) &&
      !this.goals.some(g => g.id === goalId || g.scheduleId === scheduleId),'invalid_binding')
    const { generation, saveId, ...approved } = spec
    const current = this.preview(approved.noticeVersion === 4 ? approved :
      { ...approved, allow:approved.support ? [] : approved.allow.slice(1).map(a => a.id) })
    check(saveId === this.saveId && generation === this.session.generation &&
      JSON.stringify(current) === JSON.stringify(spec), 'scope_changed')
    const goal = { ...approved, id:goalId, scheduleId, owner, status:'active', used:0 }
    const previous = this.goals
    this.goals = [goal, ...previous.filter(g => g.status === 'active'),
      ...previous.filter(g => g.status !== 'active').slice(0,8)]
    try { this.checkpoint() }
    catch (error) { this.goals = previous; throw error }
    return publicGoal(goal)
  }

  inspect(owner, args, busy, delivery) {
    const s = this.session
    const goal = args.goalId ? this.find(args.goalId,owner) : undefined
    if (goal?.noticeVersion === 4) {
      check(goal.status === 'active','inactive_goal')
      verifyDelivery(goal,delivery,Date.now())
    }
    const state = inspectGame(s,args,goal)
    const snapshot = randomUUID()
    const quotes = new Map(state.choices.filter(c => c.enabled && c.permitted !== false).map(c => [c.id,actionQuote(c)]))
    this.quotes.set(snapshot,{ owner, goalId:goal?.id, generation:s.generation, revision:s.revision,
      target:(!args.tab || args.tab === state.target?.tab) ? state.target?.id : undefined,
      messageId:delivery?.messageId,expires:Date.now()+snapshotLifetime, tab:state.tab, quotes })
    if (this.quotes.size > maxSnapshots) this.quotes.delete(this.quotes.keys().next().value)
    return { ...state, snapshot, blocked:blocked(s,busy), goal:goal && publicGoal(goal,delivery) }
  }

  context(owner, {snapshot, goalId}, busy) {
    const s = this.session
    const quote = this.quotes.get(snapshot)
    const goal = goalId ? this.find(goalId,owner) : undefined
    check(quote && quote.owner === owner && quote.goalId === goal?.id &&
      quote.generation === s.generation && quote.revision === s.revision &&
      quote.expires > Date.now(), 'stale_snapshot')
    const reason = blocked(s,busy)
    check(!reason,reason)
    if (goal) {
      check(goal.status === 'active', 'inactive_goal')
      const terminal = status(s.runtime.g,goal,Date.now())
      if (terminal) {
        this.finish(goal,terminal)
        check(false,terminal)
      }
    }
    return {quote,goal}
  }

  preflight(owner, args, busy) {
    const {quote,goal} = this.context(owner,args,busy)
    const {id,count = 1} = args
    const { choice } = validateAction(this.session,quote,id,count,goal)
    return { id, label:choice.label, prices:choice.prices.map(p => ({id:p.id,amount:p.amount})), count }
  }

  // A short page can be re-quoted with the write receipt. Keep it out of
  // durable state, and never turn an already committed action into a failure.
  continuation(owner, goal, tab, busy) {
    if (goal?.support !== 'research' || goal.status !== 'active' || goal.run.used >= maxSteps ||
        !['Bonfire','Village'].includes(tab)) return
    try {
      const state = this.inspect(owner,{goalId:goal.id,tab},busy)
      const choices = state.choices.filter(c => c.permitted)
      if (state.blocked || state.tab !== tab || choices.length > 8 || !choices.some(c => c.enabled && !c.blocked)) {
        this.quotes.delete(state.snapshot)
        return
      }
      const resources = state.resources.filter(r => ['catnip','wood','minerals','manpower'].includes(r.id))
      return { snapshot:state.snapshot,tab,village:state.village,resources,choices,ticksPerSecond:state.ticksPerSecond }
    } catch { return }
  }

  act(owner, args, delivery, busy) {
    const { id, snapshot, count = 1, goalId } = args
    const goal = goalId ? this.find(goalId,owner) : undefined
    if (goal?.last && !goal.pending && goal.last.snapshot === snapshot && goal.last.id === id) {
      return { ...goal.last, duplicate:true, saved:true, goal:publicGoal(goal) }
    }
    const {quote} = this.context(owner,args,busy)
    const s = this.session
    const now = Date.now()
    if (goal) {
      verifyDelivery(goal,delivery,now)
      if (goal.noticeVersion === 4) check(quote.messageId === delivery.messageId,'stale_snapshot')
    }
    try { validateAction(s,quote,id,count,goal) }
    catch (error) {
      // A one-shot can record a verified no-op. An unquoted or unaffordable
      // action must never fall through to the controller, even if prices drop.
      if (!goal?.at || id !== goal.target || quote.target !== id ||
          !['not_quoted','unavailable','reserve_limit'].includes(error.code)) throw error
      this.quotes.delete(snapshot)
      goal.reason = error.code === 'not_quoted' ? 'unavailable' : error.code
      return {id,count:0,reason:goal.reason,goal:this.finish(goal,'unavailable')}
    }
    let limit = count
    if (goal) {
      if (goal.run?.time !== delivery.time) goal.run = { time:delivery.time, messageId:delivery.messageId, used:0 }
      limit = Math.min(count,maxSteps-goal.run.used,goal.maxActions-goal.used)
      check(limit > 0, 'round_limit')
    }
    this.quotes.delete(snapshot)
    const { g } = s.runtime
    const first = describeAction(g,id)
    const before = first.value
    if (goal) {
      goal.pending = snapshot
      try { this.checkpoint() }
      catch (error) { delete goal.pending; throw error }
    }
    let done = 0
    try {
      while (done < limit) {
        if (done && (blocked(s,busy) || goal && status(g,goal,now))) break
        // Subsequent items must still match the original unit quote. Save
        // a partial batch if the next item is no longer affordable or safe.
        let action
        try { action = validateAction(s,quote,id,1,goal).action }
        catch (error) {
          if (done && ['unavailable','reserve_limit','winter_reserve','capacity','quote_changed'].includes(error.code)) break
          throw error
        }
        s.execute({ op:'act', generation:s.generation, id, stage:action.stage, view:{ tab:action.tab } }, true)
        const after = describeAction(g,id).value
        check(!s.runtime.signals.prompt && (action.spent ? after < action.value : after > action.value), 'effect_unverified')
        done++
      }
      const result = { id, label:first.label, snapshot, count:done, before, after:describeAction(g,id).value, time:now }
      if (first.spent) result.spentResource = first.spent
      if (goal) {
        goal.used += done
        goal.run.used += done
        const counts = goal.run.counts ??= {}
        counts[id] = (counts[id] ?? 0) + done
        goal.last = result
        delete goal.pending
        goal.status = status(g,goal,now) ?? 'active'
      }
      this.checkpoint()
      if (goal && goal.status !== 'active') {
        this.ready.delete(goal.id)
        this.emit('pause',goal)
      }
      return { ...result, saved:true, goal:goal && publicGoal(goal),
        next:this.continuation(owner,goal,first.tab,busy) }
    } catch (error) {
      if (goal) {
        goal.pending = snapshot
        goal.status = 'uncertain'
        this.emit('pause',goal)
      }
      throw error
    }
  }

  // Private Worker protocol. Never dispatch these methods from a UI payload.
  request({command, owner, args, delivery}, busy = false) {
    check(identifier(owner), 'missing_session')
    if (command === 'preview' || command === 'bind') {
      const reason = blocked(this.session,busy)
      check(!reason,reason)
    }
    switch (command) {
      case 'list': return this.goals.filter(g => g.owner === owner).map(g => publicGoal(g))
      case 'get': return publicGoal(this.find(args.goalId,owner),delivery)
      case 'complete':
      case 'end': {
        const goal = this.find(args.goalId,owner)
        check(goal.noticeVersion === 4 && (command === 'complete' || goal.at),'outside_goal')
        if (goal.status !== 'active') return publicGoal(goal)
        verifyDelivery(goal,delivery,Date.now())
        return this.finish(goal,status(this.session.runtime.g,goal,Date.now()) ??
          (command === 'complete' ? 'completed' : 'ended'))
      }
      case 'cancel': {
        const goal = this.find(args.goalId,owner)
        return goal.status === 'active' ? this.finish(goal,'cancelled') : publicGoal(goal)
      }
      case 'options': return this.options(args.generation)
      case 'preview': return this.preview(args)
      case 'bind': return this.bind(owner,args)
      case 'inspect': return this.inspect(owner,args,busy,delivery)
      case 'preflight': return this.preflight(owner,args,busy)
      case 'act': return this.act(owner,args,delivery,busy)
      default: check(false,'unknown_command')
    }
  }
}
