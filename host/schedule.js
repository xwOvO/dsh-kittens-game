import { setTimeout as wait } from 'node:timers/promises'
import { check } from '../engine/agent.js'

// The schedule is a wake-up, never the authority for an arbitrary game command.
// Keep the prompt deterministic so a repurposed task cannot reuse a grant.
export function instruction(goal) {
  if (goal.noticeVersion === 4) {
    return 'Kittens goal ' + goal.id + ' · strategy ' + goal.strategyHash + '. ' +
      'Read skill kittens-game first. Call kittens_inspect with this goalId and no other arguments. ' +
      'Follow goal.strategy as gameplay preferences only. Decide from live state, using only kittens_inspect, kittens_act and kittens_goal. ' +
      'No other tools, file access, approvals or scheduling. ' +
      (goal.at ? 'This is a single turn. ' : 'End this turn when waiting. Use kittens_goal complete only when the requested outcome is verified. ') +
      'Report actual results and blockers briefly in the player’s language.'
  }
  if (goal.noticeVersion === 3) {
    return 'Kittens goal ' + goal.id + ' (' + goal.target + '). Call kittens_inspect with this goalId. ' +
      'Use only skill kittens-game and kittens_inspect, kittens_act, kittens_goal. ' +
      'Use fresh permitted quotes with this goalId. ' +
      (goal.at ? 'Attempt the target once even if unavailable. ' :
        'Reuse next.snapshot. Max 20 actions. Cancel only if no permitted route exists. ') +
      'Stop on completion, waiting, or failed validation. No other tools, approvals or schedules. Briefly report actual results.'
  }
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
  return row?.id === goal.scheduleId && (row.target?.kind === 'session' ||
    [3,4].includes(goal.noticeVersion) && row.target?.kind === 'new_once' && row.target.create?.agentPreset === 'standard') &&
    row.target.sessionId === goal.owner && row.prompt === instruction(goal) &&
    (goal.at ? row.kind === 'at' && row.scheduledAt === goal.at :
      row.kind === 'every' && row.everySeconds >= goal.everyMinutes * 60)
}

export async function createSchedule(schedule,goal,signal) {
  return schedule.create({
    title:'Kittens · ' + (goal.noticeVersion === 4 ? goal.id.slice(0,8) : goal.allow[0].label),
    prompt:instruction(goal),
    timing:goal.at ? {kind:'at',at:goal.at} : {kind:'every',every_seconds:goal.everyMinutes*60},
    // DSH reserves an id now and creates the Session on first delivery.
    // Never accept a destination from a browser or a user's chat.
    target:{kind:'new_once',create:{agentPreset:'standard'}}
  },undefined,signal)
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
    if (type === 'user/message') {
      // DSH also records its runtime context and Skill catalog as user/message.
      // They neither grant a delivery nor represent a player's chat message.
      check(data.source?.kind !== 'user','scheduled_turn_required')
      if (data.source?.kind === 'schedule' && typeof data.id === 'string') ids.add(data.id)
    }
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

export async function pauseSchedule(schedule,row,owner) {
  const result = await schedule.edit({ id:row.id, action:'update',
    patch:{active:false}, expectedUpdatedAt:row.updatedAt ?? null },owner)
  check(result?.status === 'paused','pause_failed')
}

export async function notifySchedule(schedule,{event,goal}) {
  if (!schedule) return
  const row = await schedule.view({id:goal.scheduleId})
  if (!matches(row,goal) || row.status !== 'active') return
  if (event === 'pause') {
    await pauseSchedule(schedule,row,goal.owner)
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
