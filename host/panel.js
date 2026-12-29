import { randomUUID } from 'node:crypto'
import { paneKey } from '../engine/adapter.js'
import { check, GameError } from '../engine/agent.js'
import { createSchedule, pauseSchedule } from './schedule.js'

const fields = new Set(['strategy','at','everyMinutes','condition'])
const lifetime = 120_000

// A pane can confirm only the exact preview the host still has on file.
// The browser never supplies a prompt, Session, schedule id or approved scope.
export function panelRequests(getSchedule,send) {
  const pending = new Map()
  return async function request({op,pane,generation,draft,token,confirmed}) {
    try {
      check(paneKey(pane) && typeof generation === 'string' && generation,'invalid_panel')
      const schedule = getSchedule?.()
      check(schedule?.create && schedule.view && schedule.edit,'schedule_unavailable')
      if (op === 'automationOptions') return { options:await send('options','panel',{generation}) }
      if (op === 'previewAutomation') {
        pending.delete(pane)
        check(draft && typeof draft.strategy === 'string' && Object.keys(draft).every(k => fields.has(k)),'invalid_scope')
        if (draft.condition !== undefined) {
          check(draft.condition === true && draft.everyMinutes === undefined && draft.at === undefined,'invalid_scope')
          check(typeof schedule.submit === 'function','schedule_unavailable')
        }
        const spec = await send('preview','panel',draft)
        check(spec.generation === generation,'scope_changed')
        const key = randomUUID()
        pending.set(pane,{key,spec,draft,expires:Date.now()+lifetime})
        if (pending.size > 32) pending.delete(pending.keys().next().value)
        const {strategy,at,everyMinutes,maxActions,condition} = spec
        return {review:{strategy,at,everyMinutes,maxActions,...(condition && {condition}),token:key}}
      }
      const entry = pending.get(pane)
      check(op === 'createAutomation' && confirmed === true && draft === undefined &&
        entry && entry.key === token && entry.spec.generation === generation && Date.now() < entry.expires,'preview_expired')
      // Consume before the first await. Retrying a lost response cannot create a second task.
      pending.delete(pane)
      const {spec} = entry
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
      return {error:error instanceof GameError ? error.code : 'schedule_failed'}
    }
  }
}
