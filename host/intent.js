import { snapshotLifetime } from '../engine/agent.js'
import { bundledSkill, gameTools } from './tools.js'
import { instruction, updatedSchedule } from './schedule.js'

// Never inspect chat content, including a user's copy of a real reminder.
// A mixed schedule batch belongs to the host, not to the game.
function gameDelivery(message,owner,bindings) {
  if (message?.source?.kind !== 'schedule') return
  const parts = message.content
  if (!Array.isArray(parts) || parts.length !== 1 || parts[0]?.type !== 'text') return
  const text = parts[0].text
  if (typeof text !== 'string' || text.startsWith('[SCHEDULE CHANGE]') || !text.includes('Kittens goal ')) return
  try {
    const batch = /^reminders_json: (.+)$/m.exec(text)
    const reminders = batch ? JSON.parse(batch[1]) : [{
      schedule_id:JSON.parse(/^schedule_id_json: (.+)$/m.exec(text)?.[1]),
      reminder_prompt:JSON.parse(/^reminder_prompt_json: (.+)$/m.exec(text)?.[1])
    }]
    if (!Array.isArray(reminders) || reminders.length !== 1) return
    const [row] = reminders
    return bindings().find(goal => (!goal.revokedMessageId || goal.revokedMessageId !== message.id) &&
      goal.owner === owner && goal.scheduleId === row?.schedule_id &&
      row.reminder_prompt === instruction(goal))
  } catch { return }
}

export function gameMessage(...args) {
  return !!gameDelivery(...args)
}

// A pause followed by resume leaves two updates beside the next reminder.
// Never remove inbox items, accept two deliveries or mix tasks or user input.
function gameTurn(inbox,owner,bindings) {
  let reminder, updated
  for (const message of [...(inbox?.nextStep ?? []),...(inbox?.nextTurn ?? [])]) {
    if (message?.source?.kind !== 'schedule') return
    const id = updatedSchedule(message)
    if (id) {
      if (updated && updated !== id) return
      updated = id
    } else {
      if (reminder) return
      reminder = message
    }
  }
  if (!reminder) return
  const goal = gameDelivery(reminder,owner,bindings)
  if (goal && (!updated || updated === goal.scheduleId)) return {goal,messageId:reminder.id}
}

// Select a temporary execution host on this Agent only. Filtering the actual
// root also hides the Agent's own tools, which inherited restrictions alone
// cannot do. Never make a definition available if the host already hid it.
function gameHost(agent,allowed) {
  let root
  const get = (name,viewer) => {
    if (viewer !== agent || !allowed.has(name)) return
    const entry = root?.get(name,viewer)
    if (entry === allowed.get(name)) return entry
  }
  return {
    include(source) { root = source; return () => { root = undefined } },
    get,
    getAll:viewer => [...allowed.keys()].map(name => get(name,viewer)).filter(Boolean)
  }
}

// Give each verified game turn a chance to inspect, decide and act before the
// next one reads the same save. This is not a grant: dispatch must still check
// the live turn, receipt, quote and permissions after waiting. A stalled model
// loses its place after the lifetime of an unused quote.
function gameTurns() {
  const pending = new Map()
  let current, timer
  function take(turn) {
    current = turn
    clearTimeout(timer)
    timer = setTimeout(() => leave(turn),snapshotLifetime).unref()
  }
  function leave(turn) {
    for (const settle of pending.get(turn) ?? []) settle(false)
    if (current !== turn) return
    clearTimeout(timer)
    current = undefined
    const next = pending.keys().next().value
    if (next) {
      take(next)
      for (const settle of pending.get(next)) settle(true)
    }
  }
  function enter(turn,signal) {
    signal.throwIfAborted()
    if (!current || current === turn) {
      take(turn)
      return true
    }
    return new Promise(resolve => {
      const calls = pending.get(turn) ?? new Set()
      pending.set(turn,calls)
      const abort = () => settle(false)
      const settle = admitted => {
        signal.removeEventListener('abort',abort)
        calls.delete(settle)
        if (!calls.size) pending.delete(turn)
        resolve(admitted)
      }
      calls.add(settle)
      signal.addEventListener('abort',abort,{once:true})
    })
  }
  return {enter,leave}
}

export function enableGameTurns(ctx,send,bindings) {
  if (!ctx.tools.include || !ctx.tools.getRegistration || !ctx.tools.get || !ctx.tools.setHosts ||
      !ctx.tools.guard || !ctx.agentPresets.composedPreset) return false
  const active = new Map()
  const queue = gameTurns()
  ctx.tools.include({
    get: (name,agent) => active.get(agent)?.tools.find(t => t.name === name),
    getAll: agent => active.get(agent)?.tools ?? []
  })
  function release(agent,ended = false) {
    const turn = active.get(agent)
    if (!turn) return
    active.delete(agent)
    queue.leave(turn)
    for (const remove of turn.remove.reverse()) {
      try { remove() } catch { ctx.logger.warn('Kittens · 清理本轮工具时出错。') }
    }
    if (ended && turn.single) {
      void send('end',agent.session.id,{goalId:turn.goalId},turn.single).catch(() => ctx.logger.warn('Kittens · 未能记录单次委托结束。'))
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
    const delivery = gameTurn(agent.inbox,session.id,bindings)
    if (!delivery) return
    const {goal,messageId} = delivery
    const turn = {remove:[],goalId:goal.id,messageId,tools:[],ready:false}
    const allowed = new Map()
    // Revoke without restoring the normal tool set to a game turn that
    // may still be running. Only turn/end or disposal lifts the guard.
    turn.revoke = () => {
      turn.ready = false
      queue.leave(turn)
      turn.single = undefined
      turn.tools = []
      allowed.clear()
      const remove = turn.removeSkill
      turn.removeSkill = undefined
      try { remove?.() } catch { ctx.logger.warn('Kittens · 清理游戏技能时出错。') }
    }
    active.set(agent,turn)
    try {
      const scoped = agent.ctx.get('tools')
      // Deny before dispatch as well as filtering declarations. This catches
      // nested calls, alternate providers, and other names passed to skill.
      turn.remove.push(scoped.guard(exec => {
        if (!turn.ready || active.get(agent) !== turn || exec.agent !== agent || exec.parent || !allowed.has(exec.name) ||
            (exec.name === 'skill' ? exec.arguments?.name !== 'kittens-game' : exec.arguments?.goalId !== goal.id)) {
          return 'Only this Kittens task and its bundled skill are available.'
        }
      }))
      const skill = ctx.tools.getRegistration('skill',agent)
      if (!skill || !['standard','ptc'].includes(ctx.agentPresets.composedPreset(agent.ctx))) return
      const tools = gameTools(ctx,send,{
        binding:goal,
        onSingleTurn:(_agent,_owner,_id,delivery) => { turn.single = delivery },
        active:(caller,id,proof) => caller === agent && active.get(agent) === turn && id === goal.id &&
          turn.ready && (!proof || proof.messageId === turn.messageId),
        enter:signal => queue.enter(turn,signal)
      })
      if (tools.some(t => ctx.tools.getRegistration(t.name,agent))) return
      turn.tools = tools
      for (const t of [skill,...tools]) {
        if (ctx.tools.getRegistration(t.name,agent) !== t) throw new Error('tool conflict')
        allowed.set(t.name,t)
      }
      turn.remove.push(scoped.setHosts(gameHost(agent,allowed)))
      if ([...allowed].some(([name,t]) => ctx.tools.get(name,agent) !== t)) throw new Error('missing native tool')
      turn.removeSkill = agent.ctx.get('skills').register(bundledSkill(goal))
      turn.remove.push(() => turn.removeSkill?.())
      turn.ready = true
    } catch {
      // Keep the deny guard until turn/end even on a composition error.
      allowed.clear()
      turn.tools = []
      ctx.logger.warn('Kittens · 本轮无法隔离游戏委托工具，请检查 DSH 版本和工具权限。')
    }
  })
  return routes => {
    for (const [agent,turn] of active) {
      if (turn.ready && !routes.some(g => g.status === 'active' && g.id === turn.goalId &&
          g.owner === agent.session.id && (!g.revokedMessageId || g.revokedMessageId !== turn.messageId))) {
        turn.revoke()
      }
    }
  }
}
