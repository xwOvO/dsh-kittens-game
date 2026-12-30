import { randomUUID } from 'node:crypto'
import { paneKey } from '../engine/adapter.js'
import { check, GameError } from '../engine/agent.js'
import { timingFields, timingOf } from '../engine/timing.js'
import { createSchedule, instruction, pauseSchedule, scheduleSnapshot, scheduleTiming } from './schedule.js'

const fields = new Set(['strategy','condition',...timingFields])
const lifetime = 120_000

// Resolve the binding in the current save, then check the actual DSH destination
// and revision. A stale button must never toggle or delete a repurposed task.
async function editTask(schedule,goal,action) {
  check(schedule?.view && schedule.edit,'schedule_unavailable')
  const row = await scheduleSnapshot(schedule,goal)
  check(row.state !== 'unavailable','schedule_unavailable')
  const deleting = action === 'delete'
  if (deleting && row.state === 'deleted') return
  const active = action === 'resume'
  check(row.state !== 'changed' && row.updatedAt,'schedule_changed')
  if (!deleting) check(row.state === goal.status && row.state === (active ? 'paused' : 'active'),'schedule_changed')
  const change = {id:goal.scheduleId,expectedUpdatedAt:row.updatedAt}
  const result = await schedule.edit(deleting ? {...change,action:'delete'} : {...change,action:'update',patch:{active}})
  check(deleting ? result?.deleted === true : result?.status === (active ? 'active' : 'paused'),'schedule_changed')
}

async function updateTask(schedule,send,{spec,draft}) {
  const {editing:{id,version},generation} = spec
  const current = await send('preview',draft)
  check(JSON.stringify(current) === JSON.stringify(spec),'scope_changed')
  const goal = await send('panelBinding',{id,generation})
  const row = await scheduleSnapshot(schedule,goal)
  check(row.state === goal.status && row.updatedAt === version,'schedule_changed')
  const prompt = instruction({...spec,id})
  const result = await schedule.edit({id:goal.scheduleId,action:'update',expectedUpdatedAt:version,
    patch:{timing:scheduleTiming(spec),prompt}})
  check(result?.id === goal.scheduleId && result.status === goal.status && result.prompt === prompt &&
    result.target?.sessionId === goal.owner,'schedule_changed')
  try {
    await send('amend',{spec})
    return {edited:true}
  } catch (error) {
    // Don't leave a new prompt running if the save was replaced or failed.
    if (result.status === 'active') {
      try { await pauseSchedule(schedule,result,goal.owner) }
      catch { throw new GameError('pause_failed') }
    }
    throw error
  }
}

// A pane can confirm only the exact preview the host still has on file.
// The browser never supplies a prompt, Session, schedule id or approved scope.
export function panelRequests(getSchedule,send,syncSchedules,editGrant) {
  const pending = new Map()
  return async function request({op,pane,generation,draft,token,confirmed,id,action,version}) {
    try {
      check(paneKey(pane) && typeof generation === 'string' && generation,'invalid_panel')
      const schedule = getSchedule?.()
      if (op === 'editAutomation' && action !== 'update') {
        const remove = action === 'delete' || action === 'clear'
        check(remove ? confirmed === true : action === 'pause' || action === 'resume','invalid_scope')
        if (action !== 'clear') {
          const goal = await send('panelBinding','panel',{id,generation})
          try { await editTask(schedule,goal,action) }
          finally { await syncSchedules() }
        }
        if (remove) await send('removeRecord','panel',{id,generation})
        return {edited:true}
      }
      check(schedule?.create && schedule.view && schedule.edit,'schedule_unavailable')
      if (op === 'automationOptions') {
        return {options:await send('options','panel',{generation,id})}
      }
      if (op === 'previewAutomation') {
        pending.delete(pane)
        check(draft && typeof draft.strategy === 'string' && Object.keys(draft).every(k => fields.has(k)),'invalid_scope')
        if (draft.condition !== undefined) {
          check(draft.condition === true && !Object.keys(timingOf(draft)).length && id === undefined,'invalid_scope')
          check(typeof schedule.submit === 'function','schedule_unavailable')
        }
        if (id !== undefined) check(typeof id === 'string' && typeof version === 'string' && version,'invalid_scope')
        const input = id === undefined ? draft : {...draft,editing:{id,version}}
        const spec = await send('preview','panel',input)
        check(spec.generation === generation,'scope_changed')
        const key = randomUUID()
        pending.set(pane,{key,spec,draft:input,expires:Date.now()+lifetime})
        if (pending.size > 32) pending.delete(pending.keys().next().value)
        const {strategy,maxActions,condition,editing} = spec
        return {review:{strategy,...timingOf(spec),maxActions,...(condition && {condition}),
          ...(editing && {used:editing.used}),token:key}}
      }
      const entry = pending.get(pane)
      check(confirmed === true && draft === undefined && entry && entry.key === token &&
        entry.spec.generation === generation && Date.now() < entry.expires &&
        (entry.spec.editing ? op === 'editAutomation' && action === 'update' && entry.spec.editing.id === id :
          op === 'createAutomation'),'preview_expired')
      // Consume before the first await. Retrying a lost response cannot create a second task.
      pending.delete(pane)
      const {spec} = entry
      if (spec.editing) return await editGrant(write => updateTask(schedule,write,entry))
      const current = await send('preview','panel',entry.draft)
      check(JSON.stringify(spec) === JSON.stringify(current),'scope_changed')
      const goal = {...spec,id:randomUUID()}
      const row = await createSchedule(schedule,goal)
      check(typeof row?.id === 'string' && row.id,'schedule_create_failed')
      const owner = row.target?.sessionId
      try {
        check(row.target?.kind === 'new_once' && row.target.create?.agentPreset === 'standard' &&
          typeof owner === 'string' && owner,'schedule_create_failed')
        await send('bind',owner,{spec,goalId:goal.id,scheduleId:row.id})
        return {created:true}
      } catch (error) {
        // Do not leave an unbound task spending the player's model quota.
        try { await pauseSchedule(schedule,row,owner) }
        catch { throw new GameError('pause_failed') }
        throw error
      }
    } catch (error) {
      if (['invalid_rule','not_future','frequency_too_high','time_out_of_range'].includes(error?.code)) {
        return {error:'invalid_rule'}
      }
      return {error:error instanceof GameError ? error.code : 'schedule_failed'}
    }
  }
}
