import { bundledSkill, gameTools } from './tools.js'

// Match a direct, short game command only. No model, workspace scan or
// conversation-history lookup. Arbitrary prose mentioning a game is inert.
export function gameMessage(message) {
  const parts = message?.content
  const source = message?.source?.kind
  if (!Array.isArray(parts) || parts.length !== 1 || parts[0]?.type !== 'text') return false
  const text = parts[0].text
  if (typeof text !== 'string') return false
  if (source === 'schedule') {
    return /Kittens goal [\da-f-]{36} \((?:tech:[\w-]+|buildings:[\w-]+|gather)\)\. Call kittens_inspect with this goalId\./.test(text)
  }
  if (source !== 'user' || text.length > 120 || /[\r\n"'“”「」『』\x60]/.test(text)) return false
  const command = text.trim().replace(/[。！!？?]+$/,'')
  if (/^(?:请|麻烦)?(?:你)?帮我(?:发展|研究|点出|解锁)(?:火箭科技|火箭学|历法科技|农业科技)$/.test(command)) return true
  if (/^(?:今天|明天|今晚)?(?:上午|中午|下午|晚上)?(?:[0-2]?\d[:：][0-5]\d|[\d一二三四五六七八九十两]{1,3}点(?:半|[0-5]?\d分)?)帮我(?:建造|建设|建)(?:一下|一座|一个)?(?:剧院|剧场)$/.test(command)) return true
  if (/^(?:请)?(?:帮我)?(?:取消|停止|查看)(?:火箭学?|历法|农业)(?:科技)?委托$/.test(command)) return true
  if (/插件|源码|代码|开发|教程|攻略|翻译|示例|\b(?:source code|plugin|example|tutorial|translate)\b/i.test(command)) return false
  if (/^(?:请)?(?:帮我)?(?:在)?(?:kittens(?:\s+game)?|小猫游戏|猫国建设者)(?:游戏)?(?:里|中)?[\s:：，,]*(?:请)?(?:帮我)?(?:查|看|读取|收菜|采集|发展|研究|点出|建|升级|取消|停止|每|明天|今晚|\d+点)/i.test(command)) return true
  return /^(?:in kittens game[, ]+|kittens game[:, ]+)(?:please )?(?:gather|inspect|build|research|work towards|cancel|check)\b/i.test(command)
}

// DSH captures the tool set before agent/pre-step. At turn/start the next
// message is still in the inbox. Scope never depends on pasted history.
export function enableGameTurns(ctx,send) {
  if (!ctx.tools.include || !ctx.tools.getRegistration || !ctx.agentPresets.composedPreset) return
  const active = new Map()
  const tools = gameTools(ctx,send)
  // Use an inherited source so each preset's tool restrictions still apply.
  // No Agent, no declarations. A child Agent has a distinct identity.
  ctx.tools.include({
    get: (name,agent) => active.has(agent) ? tools.find(t => t.name === name) : undefined,
    getAll: agent => active.has(agent) ? tools : []
  })
  function release(agent) {
    const remove = active.get(agent)
    active.delete(agent)
    remove?.()
  }
  ctx.effect(() => () => { for (const agent of active.keys()) release(agent) })
  ctx.on('agent/disposed',({agent}) => release(agent))
  ctx.on('session/event',(session,event) => {
    if (event.type !== 'turn/start' && event.type !== 'turn/end') return
    const agent = ctx.agents.get(session.id)
    if (!agent || agent.session !== session) return
    if (event.type === 'turn/end') return release(agent)
    if (active.has(agent) || agent.options?.subagentDepth || session.header?.delegationDepth) return
    const message = agent.inbox?.nextTurn?.[0] ?? agent.inbox?.nextStep?.[0]
    if (!gameMessage(message)) return
    try {
      if (!['standard','ptc'].includes(ctx.agentPresets.composedPreset(agent.ctx))) return
      if (!ctx.tools.getRegistration('skill',agent) || tools.some(t => ctx.tools.getRegistration(t.name,agent))) return
      active.set(agent,agent.ctx.get('skills').register(bundledSkill()))
      if (tools.some(t => ctx.tools.getRegistration(t.name,agent) !== t)) release(agent)
    } catch {
      release(agent)
      ctx.logger.warn('Kittens · 此会话不支持按需加载，可使用 Kittens Game 预设。')
    }
  })
}
