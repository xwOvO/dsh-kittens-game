import { bundledSkill, gameTools } from './tools.js'
import { instruction } from './schedule.js'

// Called synchronously before DSH captures the tool set. Never inspect the
// content of a normal message, including a user's copy of a real reminder.
export function gameMessage(message,owner,bindings) {
  if (message?.source?.kind !== 'schedule') return false
  const parts = message.content
  if (!Array.isArray(parts) || parts.length !== 1 || parts[0]?.type !== 'text') return false
  const text = parts[0].text
  if (typeof text !== 'string' || !text.includes('Kittens goal ')) return false
  try {
    const batch = /^reminders_json: (.+)$/m.exec(text)
    const reminders = batch ? JSON.parse(batch[1]) : [{
      schedule_id:JSON.parse(/^schedule_id_json: (.+)$/m.exec(text)?.[1]),
      reminder_prompt:JSON.parse(/^reminder_prompt_json: (.+)$/m.exec(text)?.[1])
    }]
    if (!Array.isArray(reminders)) return false
    const goals = bindings()
    return reminders.some(row => goals.some(goal => goal.owner === owner && goal.scheduleId === row?.schedule_id &&
      row.reminder_prompt === instruction(goal)))
  } catch { return false }
}

export function enableGameTurns(ctx,send,bindings) {
  if (!ctx.tools.include || !ctx.tools.getRegistration || !ctx.agentPresets.composedPreset) return false
  const active = new Map()
  const tools = gameTools(ctx,send,(agent,owner,goalId,delivery) => {
    const turn = active.get(agent)
    // Recorded only after deliveryFor verified the host receipt. A one-time
    // strategy can make several decisions, or choose to take no action.
    if (turn) turn.singles.set(goalId,{owner,delivery})
  })
  ctx.tools.include({
    get: (name,agent) => active.has(agent) ? tools.find(t => t.name === name) : undefined,
    getAll: agent => active.has(agent) ? tools : []
  })
  function release(agent,ended = false) {
    const turn = active.get(agent)
    if (!turn) return
    active.delete(agent)
    turn.remove()
    if (ended) for (const [goalId,{owner,delivery}] of turn.singles) {
      void send('end',owner,{goalId},delivery).catch(() => ctx.logger.warn('Kittens · 未能记录单次委托结束。'))
    }
  }
  ctx.effect(() => () => { for (const agent of active.keys()) release(agent) })
  ctx.on('agent/disposed',({agent}) => release(agent))
  ctx.on('session/event',(session,event) => {
    if (event.type !== 'turn/start' && event.type !== 'turn/end') return
    const agent = ctx.agents.get(session.id)
    if (!agent || agent.session !== session) return
    if (event.type === 'turn/end') return release(agent,true)
    release(agent)
    if (agent.options?.subagentDepth || session.header?.delegationDepth) return
    const queue = agent.inbox?.nextTurn?.length ? agent.inbox.nextTurn : agent.inbox?.nextStep
    if (queue?.length !== 1 || !gameMessage(queue[0],session.id,bindings)) return
    try {
      if (!['standard','ptc'].includes(ctx.agentPresets.composedPreset(agent.ctx))) return
      if (!ctx.tools.getRegistration('skill',agent) || tools.some(t => ctx.tools.getRegistration(t.name,agent))) return
      active.set(agent,{remove:agent.ctx.get('skills').register(bundledSkill()),singles:new Map()})
      if (tools.some(t => ctx.tools.getRegistration(t.name,agent) !== t)) release(agent)
    } catch {
      release(agent)
      ctx.logger.warn('Kittens · 本轮无法加载游戏委托工具，请检查 DSH 版本和工具权限。')
    }
  })
  return true
}
