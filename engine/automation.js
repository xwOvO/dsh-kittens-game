import { createHash, randomUUID } from 'node:crypto'
import { gameplay, maxTargets, receiptLabel, routineGameplay, validatePlay } from './gameplay.js'
import { conditionBlock, mergeWindowMs, observeWatches, readWatches, restoreMonitor, restoreWatches, triggered } from './watches.js'
import { inventory } from './snapshot.js'
import { plain } from './adapter.js'
import { readTiming, replaceTiming, timingOf } from './timing.js'
import { actionQuote, bindingStatus, blocked, boundStatuses, check, describeAction, GameError, inspectGame, isBound, snapshotLifetime,
  researchActions, taskBindings, taskTitle, validateAction } from './agent.js'

const maxGoals = 8
const maxSnapshots = 32
const maxSteps = 20
const strategyLimits = {maxLength:4000,maxSteps,maxActions:200}
const grace = 15 * 60_000

function resourceLimit(g, rule) {
  check(typeof rule?.id === 'string' && g.resPool.resources.some(r => r.name === rule.id) &&
    Number.isFinite(rule.amount) && rule.amount > 0, 'invalid_resource')
  return { id:rule.id, amount:rule.amount }
}

function timing(args,restoring) {
  const result = readTiming(args)
  if (args.at !== undefined) check(result?.at && (restoring || Date.parse(result.at) > Date.now()),'invalid_time')
  check(result,args.everyMinutes !== undefined ? 'invalid_interval' : 'invalid_rule')
  return result
}

// The text is the player's strategy, never a DSH command. The reminder binds
// its exact contents without interpolating user input into the host prompt.
function strategyScope(g,args,restoring = false,noticeVersion = 6) {
  const {strategy} = args
  check(typeof strategy === 'string' && strategy.trim() && strategy.length <= strategyLimits.maxLength &&
    !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(strategy),'invalid_strategy')
  // DSH requires an actual schedule even for source-driven deliveries.
  // A weekly fallback bounds the number of idle model turns. Only the
  // explicit condition mode grants resource-triggered wake-ups.
  if (args.condition !== undefined) {
    check(noticeVersion === 6 && args.condition === true && Object.keys(timingOf(args)).every(k => k === 'everyMinutes') &&
      (args.everyMinutes === undefined || args.everyMinutes === 10080),'invalid_interval')
  }
  const schedule = args.condition ? {condition:true,everyMinutes:10080} : timing(args,restoring)
  if (args.monitor !== undefined) {
    check(restoring && args.condition,'invalid_scope')
    schedule.monitor = restoreMonitor(g,args.monitor)
  }
  const strategyHash = createHash('sha256').update(JSON.stringify(noticeVersion === 4 ? [strategy,schedule] : [noticeVersion,strategy,schedule])).digest('hex')
  return {noticeVersion,strategy,strategyHash,...schedule,maxActions:schedule.at ? maxSteps : strategyLimits.maxActions}
}

function verifyDelivery(goal,delivery,now) {
  check(delivery?.scheduleId === goal.scheduleId && Number.isSafeInteger(delivery.time) &&
    identifier(delivery.messageId) && delivery.messageId !== goal.revokedMessageId &&
    delivery.time <= now && delivery.time >= (goal.run?.time ?? 0), 'invalid_delivery')
  if (goal.final) check(delivery.messageId === goal.final,'invalid_delivery')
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
  if (!once) check(everyMinutes <= 10080,'invalid_interval')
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
  if (goal.noticeVersion >= 4) {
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

function publicGoal(source,delivery,g) {
  const {owner, pending, run:progress, edges, monitor, previousWatches, title, approvedTiming, ...goal} = source
  let run = progress
  if (goal.condition) {
    if (goal.watches?.length === 1) {
      goal.watch = goal.watches[0]
      delete goal.watches
    }
    if (g && delivery) goal.triggered = triggered(g,source,delivery)
  }
  if (goal.noticeVersion >= 4 && delivery && run?.time !== delivery.time) run = {time:delivery.time,used:0}
  if (run) goal.round = {
    time:run.time, used:run.used, limit:maxSteps, remaining:Math.min(maxSteps-run.used,goal.maxActions-goal.used),
    counts:run.counts
  }
  return structuredClone(goal)
}

const statuses = new Set([...boundStatuses,'deleted','changed','completed','ended','cancelled','budget_exhausted','stage_changed','missed','uncertain','unavailable'])
const identifier = id => typeof id === 'string' && id.length > 0 && id.length <= 256

// Rebuild the model-visible receipt from game metadata and scalar results.
// A local record can contain fields written by other versions or tools.
function restoreProgress(g,goal,{run,last,reason}) {
  if (run) {
    const {time,used,messageId} = run
    const counts = {}
    for (const id of Object.keys(run.counts ?? {})) {
      if (goal.noticeVersion >= 5) receiptLabel(g,id)
      else if (goal.noticeVersion === 4) describeAction(g,id)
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
    const action = goal.noticeVersion >= 5 ? {label:receiptLabel(g,id)} : describeAction(g,id)
    const label = goal.allow?.find(a => a.id === id)?.label ?? action.label
    const spent = action.spent ?? (goal.noticeVersion >= 5 && g.resPool.resources.find(r => r.name === last.spentResource)?.name)
    goal.last = {id,snapshot,label,count,before,after,time,...(spent && {spentResource:spent})}
    if (goal.noticeVersion === 6 && Number.isSafeInteger(last.batch) && last.batch > 0) goal.last.batch = last.batch
  }
  if (reason === 'unavailable' || reason === 'reserve_limit') goal.reason = reason
}

function restoredScope(g,row) {
  if ([4,5,6].includes(row.noticeVersion)) {
    // The original authorization is the hash in the immutable DSH prompt.
    // Later DSH timing edits have their own, independently checked fields.
    const spec = strategyScope(g,row.approvedTiming ? {strategy:row.strategy,...timingOf(row.approvedTiming)} : row,true,row.noticeVersion)
    if (row.approvedTiming) {
      const current = timing(row,true)
      check(!row.condition && !!spec.at === !!current.at,'invalid_goal')
      spec.approvedTiming = timingOf(spec)
      replaceTiming(spec,current)
    }
    check(spec.strategyHash === row.strategyHash && spec.maxActions === row.maxActions &&
      !row.target && !row.support && !row.allow,'invalid_goal')
    if (spec.condition) restoreWatches(g,spec,row)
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
      if (noticeVersion >= 4 && row.title && taskTitle(row.title) === row.title) goal.title = row.title
      if (identifier(row.revokedMessageId)) goal.revokedMessageId = row.revokedMessageId
      if (row.pending) goal.pending = true
      if (noticeVersion >= 5) {
        if (row.review && goal.at && goal.status === 'active') goal.status = 'ended'
        if (Array.isArray(row.declined)) goal.declined = row.declined.filter(identifier)
      }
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
    this.batchReceipts = new WeakMap()
    this.reviews = new Map()
    this.schedules = new WeakMap()
    this.wakeAfter = new WeakMap()
    this.mergeAt = new WeakMap()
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

  connect(emit, yieldStep) {
    this.emit = emit
    this.yieldStep = yieldStep
    // Storage may have committed a terminal state just before the host exited.
    // Reconcile it on startup without ever replaying a purchase.
    for (const goal of this.goals) {
      if (!isBound(goal) && !['deleted','changed'].includes(goal.status)) emit('pause',goal)
    }
  }

  reset() {
    for (const goal of this.goals) if (isBound(goal)) this.emit('pause',goal)
    this.goals = []
    this.ready.clear()
    this.quotes.clear()
    this.reviews.clear()
    this.schedules = new WeakMap()
    this.native = undefined
    this.saveId = randomUUID()
  }

  find(id, owner) {
    const goal = this.goals.find(row => row.id === id && row.owner === owner)
    check(goal, 'goal_not_found')
    return goal
  }

  checkpoint() {
    // Persist the grant and game together without moving Web's next autosave.
    const {g} = this.session.runtime
    const {ticksBeforeSave} = g
    try { this.session.save(undefined,'manual') }
    catch (cause) { throw new GameError('save_failed',{cause}) }
    finally { g.ticksBeforeSave = ticksBeforeSave }
  }

  invalidate(goal) {
    if (this.batch?.goal === goal) this.batch.revoked = true
    for (const [key,quote] of this.quotes) if (quote.goalId === goal.id) this.quotes.delete(key)
    this.batchReceipts.delete(goal)
    this.reviews.delete(goal.id)
    delete goal.review
    this.ready.delete(goal.id)
    this.wakeAfter.delete(goal)
    this.mergeAt.delete(goal)
    // An approved action may still be waiting in a native game dialog.
    // Dismiss only that exact continuation, never a player's own prompt.
    const s = this.session
    if (this.native?.goal === goal && this.native.prompt === s.runtime.signals.prompt) {
      const {prompt} = this.native
      this.native = undefined
      delete goal.pending
      s.execute({op:'answer',generation:s.generation,id:prompt.id,accept:false},true)
    }
  }

  // Private Host -> Worker path. Only transition live bindings and never
  // echo an external edit back to DSH. Late reads cannot revive a cancelled
  // goal, cross saves or affect another task with the same strategy.
  reconcile(rows) {
    let changed = false
    for (const row of rows) {
      const goal = this.goals.find(g => g.id === row.id && g.scheduleId === row.scheduleId && g.owner === row.owner)
      if (!isBound(goal)) continue
      const prior = this.schedules.get(goal)
      if (this.batch?.goal === goal && row.messageId !== prior?.messageId &&
          row.messageId !== this.batch.messageId) this.batch.revoked = true
      const retimed = row.timing && goal.noticeVersion >= 4 && !goal.condition &&
        JSON.stringify(timingOf(goal)) !== JSON.stringify(row.timing)
      // A quick pause and resume can leave the same receipt with a newer
      // DSH revision. Never reuse its tool calls or an old approval token.
      const revised = row.messageId && row.messageId === prior?.messageId &&
        (retimed || row.updatedAt !== prior.updatedAt) && row.messageId !== goal.revokedMessageId
      // A final turn may leave exactly one action for the player. Keep it
      // available after DSH goes idle, but never revive an earlier review.
      const awaiting = row.final && !revised && goal.final === row.messageId && (goal.review || goal.pending)
      const next = awaiting ? 'active' : bindingStatus(row)
      check([...boundStatuses,'ended','deleted','changed'].includes(next),'invalid_schedule')
      if (retimed) {
        const rule = timing(row.timing,true)
        check(!!goal.at === !!rule.at,'invalid_schedule')
        goal.approvedTiming ??= timingOf(goal)
        replaceTiming(goal,rule)
      }
      if (row.final && next === 'active') {
        if (goal.final !== row.messageId) {
          if (goal.review || goal.pending) this.invalidate(goal)
          goal.final = row.messageId
          changed = true
        }
      } else if (goal.final) {
        delete goal.final
        changed = true
      }
      if (boundStatuses.includes(next)) this.schedules.set(goal,row)
      else this.schedules.delete(goal)
      if (next !== goal.status || revised || retimed) {
        if (next !== 'active' || revised) {
          const messageId = row.messageId ?? prior?.messageId ?? this.reviews.get(goal.id)?.delivery.messageId ?? goal.run?.messageId
          if (identifier(messageId)) goal.revokedMessageId = messageId
        }
        if (retimed && !prior && row.messageId && row.messageId === goal.run?.messageId) goal.revokedMessageId = row.messageId
        goal.status = next
        this.invalidate(goal)
        changed = true
      }
      // A submission is only a request. Latch the edge on a new durable
      // receipt, never on a busy submission or a stale startup receipt.
      if (goal.condition && next === 'active' && prior && row.messageId && row.messageId !== prior.messageId &&
          row.messageId !== goal.revokedMessageId && goal.watches) {
        const before = goal.edges
        observeWatches(this.session.runtime.g,goal,Date.now(),row.messageId)
        this.mergeAt.delete(goal)
        this.wakeAfter.delete(goal)
        if (before !== goal.edges) changed = true
      }
    }
    if (changed) this.checkpoint()
    return changed
  }

  finish(goal, reason) {
    goal.status = reason
    this.schedules.delete(goal)
    this.invalidate(goal)
    try { this.checkpoint() }
    finally { this.emit('pause',goal) }
    return publicGoal(goal)
  }

  panelGoal(id, generation) {
    const goal = this.goals.find(row => row.id === id)
    check(generation === this.session.generation && goal, 'goal_not_found')
    return goal
  }

  stop(id, generation) {
    const goal = this.panelGoal(id,generation)
    check(isBound(goal), 'goal_not_found')
    return this.finish(goal,'cancelled')
  }

  removeRecord({id,generation}) {
    const goal = this.panelGoal(id,generation)
    // Only drop history. Live permissions must first be revoked by reconciliation.
    check(!isBound(goal),'schedule_changed')
    const previous = this.goals
    this.goals = previous.filter(item => item !== goal)
    try { this.checkpoint() }
    catch (error) { this.goals = previous; throw error }
  }

  // No second clock. Observe only armed goals, on the existing game tick.
  observe(now = Date.now()) {
    const s = this.session
    if (!this.goals.length || blocked(s) || now < this.nextCheck) return
    this.nextCheck = now + 1000
    const g = s.runtime.g
    const rearm = []
    for (const goal of this.goals) {
      if (goal.status !== 'active') continue
      // A failed native reset may restore the old runtime without a
      // prompt. Never leave its in-flight marker open for another delivery.
      if (goal.pending) { this.finish(goal,'uncertain'); continue }
      if (goal.review && now >= goal.review.expires) {
        this.reviews.delete(goal.id)
        delete goal.review
        if (goal.at || goal.final) { this.finish(goal,'ended'); continue }
      }
      const terminal = status(g,goal,now)
      if (terminal) { this.finish(goal,terminal); continue }
      if (goal.condition) {
        const row = this.schedules.get(goal)
        if (row?.state !== 'active') continue
        if (goal.watches) {
          const before = goal.edges
          const ready = observeWatches(g,goal,now)
          if (before !== goal.edges) rearm.push([goal,before])
          if (!ready) {
            this.mergeAt.delete(goal)
            continue
          }
          // Anchor the window to the first match. Later matches join without
          // pushing the deadline forward, even when DSH is already busy.
          if (!this.mergeAt.has(goal)) {
            this.mergeAt.set(goal,now+(goal.watches.length > 1 ? mergeWindowMs : 0))
          }
          if (now < this.mergeAt.get(goal)) continue
        } else if (row.messageId && row.messageId !== goal.revokedMessageId) continue
        if (goal.review) continue
        if (now < (this.wakeAfter.get(goal) ?? 0) || now < row.floor) continue
        // DSH may be busy, throttled or restarting. Retry the observation,
        // never the action. Each retry checks live stock and the same binding.
        this.wakeAfter.set(goal,now+10_000)
        this.emit('ready',goal,row.messageId)
        continue
      }
      if (!goal.watch) continue
      const r = g.resPool.get(goal.watch.id)
      if (r.value < goal.watch.amount) this.ready.delete(goal.id)
      else if (!this.ready.has(goal.id)) {
        this.ready.add(goal.id)
        this.emit('ready',goal)
      }
    }
    // These transitions only arm a future notification. Keep the two
    // durable checkpoints bracketing an actual game action independent.
    if (rearm.length) {
      try { this.checkpoint() }
      catch (error) {
        for (const [goal,edges] of rearm) goal.edges = edges
        throw error
      }
    }
  }

  watch(owner,args,delivery,busy) {
    const goal = this.find(args.goalId,owner)
    check(goal.noticeVersion === 6 && goal.condition && goal.status === 'active','outside_goal')
    verifyDelivery(goal,delivery,Date.now())
    const row = this.schedules.get(goal)
    check(row?.state === 'active' && row.messageId === delivery.messageId,'invalid_delivery')
    const s = this.session
    const reason = blocked(s,busy)
    check(!reason,reason)
    const {resource,when,amount,recover,cooldownMinutes} = args
    check(!args.watches || [resource,when,amount,recover,cooldownMinutes].every(v => v === undefined),'invalid_watches')
    const watches = readWatches(s.runtime.g,args.watches ?? [{resource,when,amount,recover,cooldownMinutes}],true)
    if (goal.watches) {
      check(JSON.stringify(goal.watches) === JSON.stringify(watches),'watch_already_set')
      return this.watchReceipt(goal,delivery,busy)
    }
    this.invalidate(goal)
    // Re-identification after a text edit must not replay an unchanged
    // trigger or let it bypass a cooldown. A changed predicate starts fresh.
    const {previousWatches,edges} = goal
    if (previousWatches) {
      goal.edges = edges?.filter(edge => {
        const old = previousWatches.find(rule => rule.id === edge.id)
        return old && watches.some(r => r.id === edge.id && r.when === old.when && r.amount === old.amount)
      })
      delete goal.previousWatches
    }
    goal.watches = watches
    observeWatches(s.runtime.g,goal,Date.now(),delivery.messageId)
    try { this.checkpoint() }
    catch (error) {
      delete goal.watches
      Object.assign(goal,{previousWatches,edges})
      throw error
    }
    return this.watchReceipt(goal,delivery,busy)
  }

  watchReceipt(goal,delivery,busy) {
    const g = this.session.runtime.g
    const {goal:result,...next} = this.watchView(goal,delivery,busy)
    const noCapacity = goal.watches.filter(w => (w.when === 'full' || w.when === 'percent') &&
      !(g.resPool.get(w.id).maxValue > 0)).map(w => w.id)
    if (noCapacity.length) result.noCapacity = noCapacity
    // The watch has already been saved. A missing quote must never cause a
    // caller to repeat setup. An empty triggered list is itself a live check.
    if (next.snapshot) result.next = next
    return result
  }

  watchView(goal,delivery,busy) {
    const s = this.session
    const g = s.runtime.g
    const visible = publicGoal(goal,delivery,g)
    const blockedBy = blocked(s,busy) || (goal.review && 'review_pending') ||
      (!visible.round.remaining && 'round_limit') || conditionBlock(g,goal,delivery)
    const view = {goal:visible,blocked:blockedBy,choices:[]}
    if (blockedBy === 'watch_required') {
      // Use visible game IDs, labels and capacities, not a full gameplay page.
      const ids = new Set(g.resPool.resources.map(r => r.name))
      view.resources = inventory(g).filter(r => ids.has(r.id)).map(({id,label,max}) => ({id,label,max:max || undefined}))
      if (!view.resources.some(r => r.id === 'catnip')) {
        const r = g.resPool.get('catnip')
        view.resources.push({id:r.name,label:plain(r.title),max:r.maxValue || undefined})
      }
    }
    if (blockedBy) return view
    const live = goal.watches.filter(w => visible.triggered.includes(w.id))
    const targets = [...new Set(live.map(w => w.target).filter(Boolean))]
    if (targets.length) {
      // Reuse the same short-lived quotes and validation as explicit targets.
      // Failure of this read-only enrichment never invalidates a saved watch.
      const args = {goalId:goal.id,targets,fromWatch:true}
      try { return this.quote(goal.owner,args,goal,busy,delivery) }
      catch { /* Fall back to the matching stock for explicit lookups. */ }
    }
    view.resources = live.map(({id}) => {
      const r = g.resPool.get(id)
      return {id,value:r.value,max:r.maxValue || undefined}
    })
    return view
  }

  editable(id,generation,version) {
    const goal = this.panelGoal(id,generation)
    const row = this.schedules.get(goal)
    check(goal.noticeVersion >= 4 && ['active','paused'].includes(goal.status) &&
      !goal.pending && row?.state === goal.status && row.updatedAt &&
      (version === undefined || version === row.updatedAt),'schedule_changed')
    return goal
  }

  options(generation,id) {
    check(this.session.generation === generation,'scope_changed')
    const goal = id === undefined ? undefined : this.editable(id,generation)
    const options = {...strategyLimits}
    if (goal) options.editing = {id,version:this.schedules.get(goal).updatedAt,strategy:goal.strategy,
      ...(goal.condition ? {condition:true} : timingOf(goal))}
    return options
  }

  preview(args) {
    const s = this.session
    const strategy = Object.hasOwn(args,'strategy')
    const editing = args.editing
    const current = editing && this.editable(editing.id,s.generation,editing.version)
    if (current) check(strategy && editing.version && !!current.condition === !!args.condition,'invalid_scope')
    const spec = strategy ? strategyScope(s.runtime.g,args,false,current?.noticeVersion) : scope(s.runtime.g,args)
    if (current) check(current.used < spec.maxActions,'invalid_budget')
    check(!this.goals.some(row => row !== current && isBound(row) && (strategy ?
      row.strategy?.trim() === spec.strategy.trim() : row.target === spec.target)),
      'goal_exists')
    check(current || this.goals.filter(isBound).length < maxGoals, 'too_many_goals')
    return { ...spec, saveId:this.saveId, generation:s.generation,
      ...(current && {editing:{id:current.id,version:editing.version,used:current.used}}) }
  }

  // Only the host calls this after a revision-checked DSH update. Retain
  // the identity, reservation, spent budget, declines and last receipt.
  amend({spec}) {
    const {editing,generation,strategy,strategyHash,maxActions} = spec
    const goal = this.editable(editing.id,generation,editing.version)
    check(JSON.stringify(this.preview(spec)) === JSON.stringify(spec),'scope_changed')
    const receipt = this.schedules.get(goal).messageId
    this.invalidate(goal)
    if (identifier(receipt)) goal.revokedMessageId = receipt
    delete goal.approvedTiming
    if (goal.condition && strategy !== goal.strategy) {
      if (goal.watches && goal.edges?.length) goal.previousWatches = goal.watches
      delete goal.watches
    }
    delete goal.monitor
    replaceTiming(goal,timingOf(spec))
    Object.assign(goal,{strategy,strategyHash,maxActions})
    try { this.checkpoint() }
    catch (error) { goal.status = 'uncertain'; throw error }
    return publicGoal(goal)
  }

  bind(owner, {spec, scheduleId, goalId, title}) {
    check(!spec.editing && identifier(scheduleId) && identifier(goalId) &&
      !this.goals.some(g => g.id === goalId || g.scheduleId === scheduleId),'invalid_binding')
    const { generation, saveId, ...approved } = spec
    const current = this.preview(approved.noticeVersion >= 4 ? approved :
      { ...approved, allow:approved.support ? [] : approved.allow.slice(1).map(a => a.id) })
    check(saveId === this.saveId && generation === this.session.generation &&
      JSON.stringify(current) === JSON.stringify(spec), 'scope_changed')
    const goal = { ...approved, id:goalId, scheduleId, owner, status:'active', used:0 }
    if (title !== undefined) {
      check(goal.noticeVersion >= 4 && taskTitle(title) === title,'invalid_name')
      goal.title = title
    }
    const previous = this.goals
    this.goals = [goal, ...previous.filter(isBound),
      ...previous.filter(g => !isBound(g)).slice(0,8)]
    try { this.checkpoint() }
    catch (error) { this.goals = previous; throw error }
    return publicGoal(goal)
  }

  inspect(owner, args, busy, delivery) {
    const goal = args.goalId ? this.find(args.goalId,owner) : undefined
    if (goal) {
      check(goal.status === 'active','inactive_goal')
      if (goal.noticeVersion >= 4) verifyDelivery(goal,delivery,Date.now())
      if (goal.condition && args.detail !== 'full' && Object.keys(args).every(k => k === 'goalId' || k === 'detail')) {
        return this.watchView(goal,delivery,busy)
      }
    }
    return this.quote(owner,args,goal,busy,delivery)
  }

  quote(owner,args,goal,busy,delivery) {
    const s = this.session
    const active = goal?.condition ? triggered(s.runtime.g,goal,delivery) : undefined
    const expanded = args.targets !== undefined ? routineGameplay(s,args.targets,goal,args.fromWatch ? active : undefined) :
      goal?.noticeVersion >= 5 && gameplay(s,args,goal)
    const state = expanded ? expanded.state : inspectGame(s,args,goal)
    const snapshot = randomUUID()
    const quotes = expanded ? new Map([...expanded.plans].map(([id,plan]) => [id,plan.key])) :
      new Map(state.choices.filter(c => c.enabled && c.permitted !== false).map(c => [c.id,actionQuote(c)]))
    this.quotes.set(snapshot,{ owner, goalId:goal?.id, generation:s.generation, revision:s.revision,
      triggers:goal?.watches?.length > 1 ? active : undefined,
      query:expanded ? structuredClone(args) : undefined,
      target:(!args.tab || args.tab === state.target?.tab) ? state.target?.id : undefined,
      messageId:delivery?.messageId,expires:Date.now()+snapshotLifetime, tab:state.tab, quotes })
    if (this.quotes.size > maxSnapshots) this.quotes.delete(this.quotes.keys().next().value)
    return { ...state, snapshot, blocked:blocked(s,busy) || (goal?.review ? 'review_pending' :
      goal && conditionBlock(s.runtime.g,goal,delivery)), goal:goal && publicGoal(goal,delivery,this.session.runtime.g) }
  }

  context(owner, {snapshot, goalId}, busy) {
    const s = this.session
    const quote = this.quotes.get(snapshot)
    const goal = goalId ? this.find(goalId,owner) : undefined
    if (goal) check(goal.status === 'active','inactive_goal')
    check(quote && quote.owner === owner && quote.goalId === goal?.id &&
      quote.generation === s.generation && quote.revision === s.revision &&
      quote.expires > Date.now(), 'stale_snapshot')
    const reason = blocked(s,busy)
    check(!reason,reason)
    if (goal) {
      check(!goal.review && !goal.pending, 'review_pending')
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
    if (args.actions !== undefined) {
      check(goal?.noticeVersion === 6,'outside_goal')
      check(id === undefined && args.count === undefined && args.trigger === undefined && Array.isArray(args.actions) &&
        args.actions.length >= 2 && args.actions.length <= maxTargets &&
        args.actions.every(a => a && identifier(a.id) && Object.keys(a).every(k => k === 'id' || k === 'trigger')),'invalid_arguments')
      const prior = this.batchReceipts.get(goal)
      if (prior && prior.snapshot === snapshot && goal.last?.snapshot === snapshot && !goal.pending) {
        verifyDelivery(goal,delivery,Date.now())
        check(prior.messageId === delivery.messageId && prior.ids === JSON.stringify(args.actions),'stale_snapshot')
        return {...prior.receipt,duplicate:true,goal:publicGoal(goal,delivery,this.session.runtime.g)}
      }
    }
    if (goal?.last && !goal.pending && goal.last.snapshot === snapshot && goal.last.id === id) {
      return { ...goal.last, duplicate:true, saved:true, goal:publicGoal(goal) }
    }
    const {quote} = this.context(owner,args,busy)
    const s = this.session
    const now = Date.now()
    if (goal) {
      verifyDelivery(goal,delivery,now)
      if (goal.noticeVersion >= 4) check(quote.messageId === delivery.messageId,'stale_snapshot')
    }
    // The shared automatic quote is for the requested pairs only. Explicit
    // lookups remain available for other steps in a complex strategy.
    if (quote.query?.fromWatch && quote.triggers) {
      for (const item of args.actions ?? [args]) {
        check(identifier(item.id) && goal.watches.some(w => w.id === item.trigger &&
          w.target === item.id.split('/')[0]),'invalid_trigger')
      }
    }
    // A single action may lose its condition while a peer is still live.
    // Only skip an originally quoted action with a valid, now stale trigger.
    if (!args.actions && quote.triggers?.includes(args.trigger) && quote.quotes.has(id) &&
        conditionBlock(s.runtime.g,goal,delivery,args.trigger)) {
      return this.skippedTriggers(goal,delivery,busy,snapshot,[{id,trigger:args.trigger,code:'condition_not_met'}])
    }
    if (args.actions) check(quote.query?.targets,'not_quoted')
    if (quote.query?.targets) return this.playRoutine(goal,quote,args,delivery,busy)
    if (goal?.noticeVersion >= 5) return this.play(goal,quote,{id,count,snapshot,trigger:args.trigger},delivery,busy)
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
          if (done && ['unavailable','reserve_limit','winter_reserve','capacity','quote_changed','gather_cooldown'].includes(error.code)) break
          throw error
        }
        s.execute({ op:'act', generation:s.generation, id, stage:action.stage, view:{ tab:action.tab }, clicks:1 }, true)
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

  // Only the panel has this entry point. Neither the model nor the saved
  // goal receives the single-use token or the executable quote.
  review({id,token,generation,accept},busy = false) {
    const entry = this.reviews.get(id)
    const s = this.session
    check(entry && entry.panel.token === token && generation === s.generation && typeof accept === 'boolean','review_expired')
    const {goal,quote,args,delivery} = entry
    check(goal.status === 'active' && goal.review && !goal.pending,'inactive_goal')
    this.reviews.delete(id)
    delete goal.review
    if (!accept) return this.decline(goal,args.id)
    try {
      const reason = blocked(s,busy)
      check(!reason,reason)
      check(quote.generation === s.generation && quote.revision === s.revision &&
        entry.panel.expires > Date.now() && !status(s.runtime.g,goal,Date.now()),'review_expired')
      verifyDelivery(goal,delivery,Date.now())
      return this.play(goal,quote,args,delivery,busy,true)
    } catch (error) {
      if (goal.status === 'active' && (goal.at || goal.final) && !goal.pending) this.finish(goal,'ended')
      throw error
    }
  }

  decline(goal,id) {
    goal.declined ??= []
    goal.declined.push(id)
    // Other sizes spend the same protected materials for this recipe.
    if (id.startsWith('craft:') && id.includes('/')) goal.declined.push(id.split('/')[0])
    if (goal.at || goal.final) this.finish(goal,'ended')
    else this.checkpoint()
  }

  skippedTriggers(goal,delivery,busy,snapshot,skipped) {
    const {goal:current,...next} = this.watchView(goal,delivery,busy)
    check(current.triggered.length,'condition_not_met')
    this.quotes.delete(snapshot)
    return {saved:false,count:0,skipped,goal:current,...(next.snapshot && {next})}
  }

  // A group is an ordered set of independent clicks, not an atomic purchase.
  // Check the entire request before spending. Then re-price each click against
  // the original quote, even after our own previous click changed the game.
  playRoutine(goal,quote,args,delivery,busy) {
    const batch = {goal,messageId:delivery.messageId}
    const steps = this.routineSteps(batch,quote,args,delivery,busy)
    if (this.yieldStep && args.actions) return this.runBatch(batch,steps)
    let step = steps.next()
    while (!step.done) step = steps.next()
    return step.value
  }

  async runBatch(batch,steps) {
    this.batch = batch
    try {
      for (;;) {
        const step = steps.next()
        if (step.done) return step.value
        await this.yieldStep()
      }
    } finally { this.batch = undefined }
  }

  *routineSteps(batch,quote,{actions,id,count = 1,snapshot,trigger},delivery,busy) {
    const {goal} = batch
    const s = this.session
    const steps = actions ?? [{id,trigger}]
    const skipped = []
    if (actions) {
      check(new Set(actions.map(a => a.id.split('/')[0])).size === actions.length,'invalid_arguments')
      check(actions.length <= publicGoal(goal,delivery,this.session.runtime.g).round.remaining,'round_limit')
      const pages = new Map()
      for (const item of actions) {
        if (quote.triggers) {
          check(quote.triggers.includes(item.trigger),'invalid_trigger')
          if (conditionBlock(s.runtime.g,goal,delivery,item.trigger)) {
            check(quote.quotes.has(item.id),'not_quoted')
            continue
          }
        } else if (item.trigger !== undefined) check(item.trigger === goal.watches?.[0]?.id,'invalid_trigger')
        const plan = validatePlay(s,quote,item.id,1,goal,pages)
        check(!plan.confirmation,'single_action_only')
      }
    }
    const before = new Map(inventory(s.runtime.g).map(r => [r.id,r.value]))
    const results = []
    let stopped
    for (const item of steps) {
      try {
        check(!batch.revoked,'schedule_changed')
        const now = Date.now()
        verifyDelivery(goal,delivery,now)
        check(quote.expires > now && s.generation === quote.generation &&
          s.revision === quote.revision + results.length,'stale_snapshot')
        const reason = blocked(s,busy) || status(s.runtime.g,goal,now)
        check(!reason && goal.status === 'active',reason || 'inactive_goal')
        if (actions && quote.triggers && conditionBlock(s.runtime.g,goal,delivery,item.trigger)) {
          skipped.push({id:item.id,trigger:item.trigger,code:'condition_not_met'})
          continue
        }
        const result = this.play(goal,quote,{id:item.id,count,snapshot,trigger:item.trigger},delivery,busy)
        if (result.confirmationRequired) {
          if (!results.length) return result
          stopped = {id:item.id,code:'confirmation_pending'}
          break
        }
        const {goal:updated,snapshot:used,...receipt} = result
        results.push(receipt)
        // Both the pending marker and the receipt are durable before we
        // let the Worker handle reads, pauses and revocations.
        if (results.length + skipped.length < steps.length) yield
      } catch (error) {
        // Never report a failed or uncertain write as a normal partial run.
        if (!results.length || !(error instanceof GameError) || goal.pending ||
            goal.status === 'uncertain' || s.saveError) throw error
        stopped = {id:item.id,code:error.code}
        break
      }
    }
    if (!results.length) return this.skippedTriggers(goal,delivery,busy,snapshot,skipped)
    const receipt = actions ? {results,stopped,skipped:skipped.length ? skipped : undefined} : results[0]
    if (actions && !batch.revoked) this.batchReceipts.set(goal,{snapshot,ids:JSON.stringify(actions),messageId:delivery.messageId,receipt})
    const response = {...receipt,goal:publicGoal(goal,delivery,this.session.runtime.g)}
    // Read-only extras must never turn an already saved click into a retry.
    try {
      response.changes = Object.fromEntries(inventory(s.runtime.g)
        .filter(r => r.value !== (before.get(r.id) ?? 0))
        .map(r => [r.id,[before.get(r.id) ?? 0,r.value]]))
      const done = new Set([...results,...skipped].map(r => r.id.split('/')[0]))
      const targets = quote.query.targets.filter(target => !done.has(target) &&
        (!quote.query.fromWatch || goal.watches.some(w => w.target === target && response.goal.triggered.includes(w.id))))
      if (!batch.revoked && targets.length && goal.status === 'active' && response.goal.round.remaining &&
          !goal.review && !goal.pending && !blocked(s,busy) && !conditionBlock(s.runtime.g,goal,delivery)) {
        const next = this.inspect(goal.owner,{...quote.query,targets},busy,delivery)
        const {snapshot,resources,choices,unavailable,catnipReserve} = next
        response.next = {snapshot,resources,choices,unavailable,catnipReserve}
      }
    } catch { /* A later inspection can refresh missing inventory or quotes. */ }
    return response
  }

  play(goal,quote,args,delivery,busy,approved = false) {
    const {id,count,snapshot} = args
    const s = this.session
    const now = Date.now()
    if (quote.triggers) check(quote.triggers.includes(args.trigger),'invalid_trigger')
    const reason = conditionBlock(s.runtime.g,goal,delivery,args.trigger)
    check(!reason,reason)
    check(!goal.declined?.includes(id),'player_declined')
    const first = validatePlay(s,quote,id,count,goal)
    const round = goal.run?.time === delivery.time ? goal.run : {time:delivery.time,messageId:delivery.messageId,used:0}
    const limit = Math.min(count,maxSteps-round.used,goal.maxActions-goal.used)
    check(limit > 0,'round_limit')
    this.quotes.delete(snapshot)
    if (first.confirmation && !approved) {
      const expires = Math.min(now+10*60_000,goal.at ? Date.parse(goal.at)+grace : Infinity)
      const panel = {token:randomUUID(),id,label:first.label+(first.batch ? ' × '+first.batch : ''),reason:first.confirmation,expires,
        selection:first.selection,prices:(first.estimate ?? first.choice.prices).map(({id,amount}) =>
          ({id,label:plain(s.runtime.g.resPool.get(id)?.title || id),amount}))}
      this.reviews.set(goal.id,{goal,quote,args,delivery,panel})
      goal.review = {id,expires}
      try { this.checkpoint() }
      catch (error) { this.reviews.delete(goal.id); delete goal.review; throw error }
      return {id,count:0,saved:false,confirmationRequired:true,goal:publicGoal(goal,delivery,this.session.runtime.g)}
    }
    check(!!first.confirmation === approved,'quote_changed')
    goal.run = round
    goal.pending = snapshot
    try { this.checkpoint() }
    catch (error) { delete goal.pending; throw error }
    let done = 0
    const uncertain = error => {
      goal.pending = snapshot
      goal.status = 'uncertain'
      this.emit('pause',goal)
      throw error
    }
    const commit = () => {
      const after = first.read()
      const result = {id,label:first.label,snapshot,count:done,before:first.value,after,time:now}
      if (first.batch) result.batch = first.batch
      if (first.spent) result.spentResource = first.spent
      if (after === first.value) result.unchanged = true
      goal.used += done
      round.used += done
      const counts = round.counts ??= {}
      counts[id] = (counts[id] ?? 0)+done
      goal.last = result
      if (goal.watches) observeWatches(s.runtime.g,goal,Date.now())
      delete goal.pending
      goal.status = status(s.runtime.g,goal,Date.now()) ?? (approved && (goal.at || goal.final) ? 'ended' : 'active')
      this.checkpoint()
      if (goal.status !== 'active') this.emit('pause',goal)
      return {...result,saved:true,goal:publicGoal(goal,delivery,s.runtime.g)}
    }
    function verify(plan) {
      const after = plan.read()
      check(Number.isFinite(after) && (plan.verify(plan.value,after) || plan.allowNoChange),'effect_unverified')
      done++
    }
    // A native prompt is still for the human, even after panel approval.
    // Do not answer it here. Count only a final, observed effect. A reset
    // replaces the game, invalidating all grants in Session.replace.
    const waitForPlayer = (prompt,plan) => {
      this.native = {goal,prompt}
      prompt.after.push(accepted => {
        if (this.native?.prompt !== prompt) return
        this.native = undefined
        if (goal.status !== 'active' || s.runtime.signals.reload) return
        if (s.runtime.signals.prompt) return waitForPlayer(s.runtime.signals.prompt,plan)
        if (!accepted) {
          delete goal.pending
          return this.decline(goal,id)
        }
        if (plan.confirmation === 'reset') return // scheduled reload follows prompt callbacks
        try { verify(plan); commit() } catch (error) { uncertain(error) }
      })
    }
    try {
      while (done < limit) {
        if (done && (blocked(s,busy) || conditionBlock(s.runtime.g,goal,delivery,args.trigger))) break
        let plan = first
        if (done) {
          try { plan = validatePlay(s,quote,id,1,goal) }
          catch (error) {
            if (error instanceof GameError) break
            throw error
          }
        }
        s.execute({...plan.command,generation:s.generation},true)
        if (s.runtime.signals.prompt) {
          waitForPlayer(s.runtime.signals.prompt,plan)
          return {id,count:done,saved:false,confirmationRequired:true,goal:publicGoal(goal,delivery,s.runtime.g)}
        }
        verify(plan)
      }
      return commit()
    } catch (error) { uncertain(error) }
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
      case 'get': return publicGoal(this.find(args.goalId,owner),delivery,this.session.runtime.g)
      case 'watch': return this.watch(owner,args,delivery,busy)
      case 'complete':
      case 'end': {
        const goal = this.find(args.goalId,owner)
        check(goal.noticeVersion >= 4 && (command === 'complete' || goal.at || goal.final),'outside_goal')
        if (goal.status !== 'active') return publicGoal(goal)
        verifyDelivery(goal,delivery,Date.now())
        if (goal.review || goal.pending) {
          check(command === 'end','review_pending')
          return publicGoal(goal)
        }
        return this.finish(goal,status(this.session.runtime.g,goal,Date.now()) ??
          (command === 'complete' ? 'completed' : 'ended'))
      }
      case 'cancel': {
        const goal = this.find(args.goalId,owner)
        if (delivery) verifyDelivery(goal,delivery,Date.now())
        return goal.status === 'active' ? this.finish(goal,'cancelled') : publicGoal(goal)
      }
      case 'options': return this.options(args.generation,args.id)
      case 'amend': return this.amend(args)
      case 'panelBinding': {
        const [binding] = taskBindings([this.panelGoal(args.id,args.generation)])
        check(binding,'goal_not_found')
        return binding
      }
      case 'removeRecord': return this.removeRecord(args)
      case 'preview': return this.preview(args)
      case 'bind': return this.bind(owner,args)
      case 'inspect': return this.inspect(owner,args,busy,delivery)
      case 'preflight': return this.preflight(owner,args,busy)
      case 'act': return this.act(owner,args,delivery,busy)
      default: check(false,'unknown_command')
    }
  }
}
