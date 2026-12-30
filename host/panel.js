import { randomUUID } from 'node:crypto'
import { paneKey } from '../engine/adapter.js'
import { check, GameError, maxNameLength, taskPrefix, taskTitle } from '../engine/agent.js'
import { createSchedule, pauseSchedule, scheduleSnapshot } from './schedule.js'

const fields = new Set(['name','strategy','at','everyMinutes','condition'])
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

// A pane can confirm only the exact preview the host still has on file.
// The browser never supplies a prompt, Session, schedule id or approved scope.
export function panelRequests(getSchedule,send,syncSchedules) {
  const pending = new Map()
  return async function request({op,pane,generation,draft,token,confirmed,id,action}) {
    try {
      check(paneKey(pane) && typeof generation === 'string' && generation,'invalid_panel')
      const schedule = getSchedule?.()
      if (op === 'editAutomation') {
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
        const limits = await send('options','panel',{generation})
        return {options:{...limits,maxNameLength}}
      }
      if (op === 'previewAutomation') {
        pending.delete(pane)
        check(draft && typeof draft.strategy === 'string' && Object.keys(draft).every(k => fields.has(k)),'invalid_scope')
        if (draft.condition !== undefined) {
          check(draft.condition === true && draft.everyMinutes === undefined && draft.at === undefined,'invalid_scope')
          check(typeof schedule.submit === 'function','schedule_unavailable')
        }
        const {name,...strategyDraft} = draft
        const title = taskTitle(name)
        check(title,'invalid_name')
        const spec = await send('preview','panel',strategyDraft)
        check(spec.generation === generation,'scope_changed')
        const key = randomUUID()
        pending.set(pane,{key,spec,draft:strategyDraft,title,expires:Date.now()+lifetime})
        if (pending.size > 32) pending.delete(pending.keys().next().value)
        const {strategy,at,everyMinutes,maxActions,condition} = spec
        return {review:{title:title.slice(taskPrefix.length),strategy,at,everyMinutes,maxActions,...(condition && {condition}),token:key}}
      }
      const entry = pending.get(pane)
      check(op === 'createAutomation' && confirmed === true && draft === undefined &&
        entry && entry.key === token && entry.spec.generation === generation && Date.now() < entry.expires,'preview_expired')
      // Consume before the first await. Retrying a lost response cannot create a second task.
      pending.delete(pane)
      const {spec,title} = entry
      const current = await send('preview','panel',entry.draft)
      check(JSON.stringify(spec) === JSON.stringify(current),'scope_changed')
      const goal = {...spec,id:randomUUID(),title}
      const row = await createSchedule(schedule,goal)
      check(typeof row?.id === 'string' && row.id,'schedule_create_failed')
      const owner = row.target?.sessionId
      try {
        check(row.target?.kind === 'new_once' && row.target.create?.agentPreset === 'standard' &&
          typeof owner === 'string' && owner,'schedule_create_failed')
        await send('bind',owner,{spec,goalId:goal.id,scheduleId:row.id,title})
        return {created:true}
      } catch (error) {
        // Do not leave an unbound task spending the player's model quota.
        try { await pauseSchedule(schedule,row,owner) }
        catch { throw new GameError('pause_failed') }
        throw error
      }
    } catch (error) {
      return {error:error instanceof GameError ? error.code : 'schedule_failed'}
    }
  }
}
