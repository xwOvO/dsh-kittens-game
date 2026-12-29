import { setTimeout as wait } from 'node:timers/promises'
import { check } from '../engine/agent.js'

// The schedule is a wake-up, never the authority for an arbitrary game command.
// Keep the prompt deterministic so a repurposed task cannot reuse a grant.
function instruction(goal) {
  if (goal.noticeVersion === 2) {
    return 'Kittens goal ' + goal.id + ' (' + goal.target + '). Call kittens_inspect with this goalId. ' +
      'If active, use kittens_act with the same goalId and a fresh permitted quote. ' +
      (goal.at ? 'Try the target once even if unavailable. ' :
        'Reuse next.snapshot for same-page choices. Max 20 operations. Cancel if no permitted route exists. ') +
      'Stop on completion, waiting or exhausted budget. No separate approvals or schedules. Briefly report the outcome.'
  }
  // Historical reminders must still match their original text exactly.
  return 'Kittens goal ' + goal.id + ' (' + goal.target + '). Call kittens_inspect with this goalId. ' +
    'Stop if the goal is inactive. Use kittens_act with the same goalId and fresh snapshot for permitted steps only. ' +
    (goal.at ? 'Attempt the target exactly once. If unavailable, kittens_act records zero actions. ' :
      'Use at most 20 operations in this turn. For supporting actions inspect their target ID first. ' +
      'If no permitted route can progress, cancel the goal and explain the blocker. ') +
    'Inspect again after each step. If waiting for production, report the shortfall and end this turn. ' +
    'Never create another schedule or request a separate action. Report actual results in the user’s language.'
}

function matches(row,goal) {
  return row?.id === goal.scheduleId && row.target?.kind === 'session' &&
    row.target.sessionId === goal.owner && row.prompt === instruction(goal) &&
    (goal.at ? row.kind === 'at' && row.scheduledAt === goal.at :
      row.kind === 'every' && row.everySeconds >= goal.everyMinutes * 60)
}

export async function createSchedule(schedule,goal,signal) {
  return schedule.create({
    title:'Kittens · ' + goal.allow[0].label,
    prompt:instruction(goal),
    timing:goal.at ? {kind:'at',at:goal.at} : {kind:'every',every_seconds:goal.everyMinutes*60},
    target:{kind:'session',sessionId:goal.owner}
  },goal.owner,signal)
}

// Never trust model-supplied message ids. Inspect only the current, open turn,
// without sending any dialogue content to the Worker or including it in output.
async function currentDeliveries(session) {
  const end = session.seq
  check(Number.isSafeInteger(end) && end > 0,'no_active_turn')
  const from = Math.max(0,end-512)
  const events = session.readEvents ? await session.readEvents(from,end) : session.snapshotEvents?.(from,end)
  check(Array.isArray(events),'session_events_unavailable')
  const ids = new Set()
  for (let i = events.length-1; i >= 0; i--) {
    const { type, data } = events[i]
    if (type === 'turn/end') break
    if (type === 'turn/start') return ids
    if (type === 'user/message' && data.source?.kind === 'schedule' && typeof data.id === 'string') ids.add(data.id)
  }
  check(false,'no_active_turn')
}

export async function deliveryFor(schedule,goal,exec) {
  check(goal.status === 'active','inactive_goal')
  const ids = await currentDeliveries(exec.agent.session)
  check(ids.size,'scheduled_turn_required')
  // followup() precedes durable receipt publication. Only retry reads.
  for (const delay of [0,50,150,350]) {
    if (delay) await wait(delay,undefined,{signal:exec.signal})
    const row = await schedule.view({id:goal.scheduleId})
    check(matches(row,goal),'schedule_changed')
    const receipt = row.lastDelivery
    if (!ids.has(receipt?.messageId)) continue
    check(receipt.targetSessionId === goal.owner,'wrong_destination')
    if (goal.at) {
      // A one-shot is already ended by the time its Agent gets to act.
      check(row.status === 'ended' && receipt.scheduledAt === goal.at,'not_due')
    } else check(row.status === 'active','schedule_paused')
    return { scheduleId:row.id, time:Date.parse(receipt.scheduledAt), messageId:receipt.messageId }
  }
  check(false,'unverified_delivery')
}

export async function notifySchedule(schedule,{event,goal}) {
  if (!schedule) return
  const row = await schedule.view({id:goal.scheduleId})
  if (!matches(row,goal) || row.status !== 'active') return
  if (event === 'pause') {
    const result = await schedule.edit({ id:row.id, action:'update',
      patch:{active:false}, expectedUpdatedAt:row.updatedAt ?? null },goal.owner)
    check(result.status === 'paused','pause_failed')
  } else if (event === 'ready' && goal.watch && schedule.submit) {
    const {id,amount} = goal.watch
    try { await schedule.submit(row.id,{text:id + ' reached ' + amount + '. Recheck live inventory.'}) }
    catch (error) {
      // Busy observations are not queued by DSH. The periodic task remains.
      if (!['SOURCE_TASK_BUSY','SOURCE_TASK_INACTIVE','SOURCE_TASK_UNAVAILABLE'].includes(error.code)) throw error
    }
  }
}

export async function scheduleState(schedule,goal) {
  if (!schedule) return 'unavailable'
  const row = await schedule.view({id:goal.scheduleId})
  if (row.code === 'schedule_not_found') return 'deleted'
  if (!matches(row,goal)) return 'changed'
  return ['active','paused','ended'].includes(row.status) ? row.status : 'unavailable'
}
