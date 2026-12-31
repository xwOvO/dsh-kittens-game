// Resource checks run on the game's clock. A matching observation can request
// a wake, but only a verified delivery can claim the resources for that turn.
import { check, routineTarget } from './agent.js'

export const watchLimits = {maxWatches:8,maxCooldown:10080}
// Give related resources a short window to join the same turn. A single
// resource has nothing to wait for. Match DSH's one-minute delivery floor.
export const mergeWindowMs = 5000
const minimumCooldown = 1
const minutes = value => Number.isSafeInteger(value) && value >= 0 && value <= watchLimits.maxCooldown
const only = (obj,keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(key => keys.includes(key))

export function readWatches(g,rows,tool = false) {
  check(Array.isArray(rows) && rows.length > 0 && rows.length <= watchLimits.maxWatches,'invalid_watches')
  const ids = new Set()
  return Array.from(rows,row => {
    const key = tool ? 'resource' : 'id'
    check(only(row,[key,'when','amount','recover','cooldownMinutes','target']),'invalid_watches')
    const id = row[key]
    const {when,amount,recover,cooldownMinutes} = row
    check(typeof id === 'string' && g.resPool.resources.some(r => r.name === id),'invalid_resource')
    check(!ids.has(id),'duplicate_watch')
    ids.add(id)
    if (when === 'full') check(amount === undefined,'invalid_threshold')
    else check(['at_least','at_most','percent'].includes(when) && Number.isFinite(amount) &&
      (when === 'at_most' ? amount >= 0 : amount > 0) && (when !== 'percent' || amount <= 100),'invalid_threshold')
    const rule = when === 'full' ? {id,when} : {id,when,amount}
    if (row.target !== undefined) {
      const target = row.target
      check(routineTarget(target) &&
        (!target.startsWith('craft:') || g.workshop.crafts.some(c => 'craft:'+c.name === target)) &&
        (!target.startsWith('tradeBtn:') || g.diplomacy.races.some(r => 'tradeBtn:'+r.name === target)),'invalid_watch_target')
      rule.target = target
    }
    if (recover !== undefined) {
      check(Number.isFinite(recover) && recover >= 0 &&
        (when === 'at_most' ? recover > amount : recover < (when === 'full' ? 100 : amount)),'invalid_recovery')
      rule.recover = recover
    }
    if (cooldownMinutes !== undefined) {
      check(minutes(cooldownMinutes),'invalid_cooldown')
      if (cooldownMinutes) rule.cooldownMinutes = cooldownMinutes
    }
    return rule
  })
}

// Older saves may include these fields in the hash of the DSH prompt.
// Read them only when restoring that grant, never from a new draft.
export function restoreMonitor(g,options) {
  check(only(options,['mergeSeconds','cooldownMinutes','rules']),'invalid_watches')
  const {mergeSeconds,cooldownMinutes,rules} = options
  check(Number.isSafeInteger(mergeSeconds) && mergeSeconds >= 0 && mergeSeconds <= 300,'invalid_merge')
  check(minutes(cooldownMinutes),'invalid_cooldown')
  return {mergeSeconds,cooldownMinutes,...(rules !== undefined && {rules:readWatches(g,rules)})}
}

function matches(g,rule,recovery = false) {
  const {id,when,amount,recover} = rule
  const {value,maxValue} = g.resPool.get(id)
  if (!Number.isFinite(value)) return false
  const low = when === 'at_most'
  const percent = when === 'full' || when === 'percent'
  if (percent && !(Number.isFinite(maxValue) && maxValue > 0)) return false
  const threshold = recovery && recover !== undefined ? recover : when === 'full' ? 100 : amount
  const limit = percent ? maxValue * (threshold/100) : threshold
  if (!recovery) return low ? value <= limit : value >= limit
  if (recover === undefined) return low ? value > limit : value < limit
  return low ? value >= limit : value <= limit
}

export function cooldownEnd(rule,edge) {
  return edge.lastAt + Math.max(minimumCooldown,rule.cooldownMinutes ?? 0) * 60000
}

export function triggered(g,goal,delivery) {
  if (!delivery || !goal.watches) return []
  return goal.watches.filter(rule => goal.edges?.some(e => e.id === rule.id && e.fired === delivery.messageId) &&
    matches(g,rule)).map(rule => rule.id)
}

export function conditionBlock(g,goal,delivery,trigger) {
  if (!goal.condition) return trigger === undefined ? undefined : 'outside_goal'
  if (!goal.watches) return 'watch_required'
  const active = triggered(g,goal,delivery)
  if (trigger === undefined ? !active.length : !active.includes(trigger)) return 'condition_not_met'
}

// Once a resource leaves its trigger range, the old receipt cannot act on
// it again. With a recovery threshold it stays latched until it crosses that
// second boundary. Cooldown applies to this resource alone, even after restart.
export function observeWatches(g,goal,now,messageId) {
  let ready = false
  const previous = goal.edges ?? []
  const edges = []
  for (const rule of goal.watches) {
    const {id} = rule
    let edge = previous.find(e => e.id === id)
    const live = matches(g,rule)
    // A later turn supersedes any outstanding receipt without rearming a
    // resource that is still above (or below) its threshold.
    if (messageId && edge?.fired && edge.fired !== messageId) edge = {id,lastAt:edge.lastAt,held:true}
    if (edge?.held && !live) {
      const recovered = matches(g,rule,true)
      if (edge.fired || recovered) edge = {id,lastAt:edge.lastAt,...(!recovered && {held:true})}
    }
    if (live && !edge?.held && (!edge || now >= cooldownEnd(rule,edge))) {
      ready = true
      if (messageId) edge = {id,lastAt:now,held:true,fired:messageId}
    }
    if (edge) edges.push(edge)
  }
  if (edges.length !== previous.length || edges.some((e,i) => e !== previous[i])) goal.edges = edges
  return ready
}

export function restoreWatches(g,goal,row) {
  const current = goal.monitor?.rules ?? row.watches ?? (row.watch && [row.watch])
  const rules = current ?? row.previousWatches
  if (!rules) return
  if (current) goal.watches = readWatches(g,rules)
  else goal.previousWatches = readWatches(g,rules)
  const edges = row.edges ?? (row.fired && row.watch ? [{id:row.watch.id,lastAt:0,held:true,fired:row.fired}] : [])
  check(Array.isArray(edges) && edges.length <= rules.length && new Set(edges.map(e => e.id)).size === edges.length,'invalid_watches')
  if (edges.length) goal.edges = edges.map(({id,lastAt,held,fired}) => {
    check(rules.some(rule => rule.id === id) && Number.isSafeInteger(lastAt) && lastAt >= 0 &&
      (held === undefined || held === true) && (fired === undefined || held && typeof fired === 'string' &&
        fired.length && fired.length <= 256),'invalid_watches')
    return {id,lastAt,...(held && {held}),...(fired && {fired})}
  })
}
