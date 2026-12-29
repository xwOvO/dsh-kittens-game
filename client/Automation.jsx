import React, { useContext, useState } from 'react'
import { Game } from './Controls.jsx'

function initial() {
  const date = new Date(Date.now()+3600000)
  const at = new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16)
  return {strategy:'',mode:'repeat',minutes:15,at}
}

function Editor({options,form,setForm,en}) {
  const {strategy,mode,minutes,at} = form
  const change = patch => setForm({...form,...patch})
  return <>
    <label className="kg-strategy">{en ? 'Game strategy' : '游戏策略'}
      <textarea rows="5" required value={strategy} maxLength={options.maxLength} autoComplete="off" spellCheck={false}
        placeholder={en ? 'Keep enough food for winter. Work toward Rocketry when supplies are stable. Stop once researched.' :
          '先保证猫咪能安全过冬，资源充足时再发展火箭科技。研究完成后停止。'}
        onChange={e => change({strategy:e.target.value})}/>
    </label>
    <small className="kg-muted">{en ? 'Describe priorities, constraints and when to stop. The model decides how to play each turn.' :
      '写下目标、偏好和停止条件。模型每轮读取存档，自主决定操作或等待。'}</small>
    <div className="kg-goal-grid">
      <label>{en ? 'Schedule' : '执行方式'}
        <select value={mode} onChange={e => change({mode:e.target.value})}>
          <option value="repeat">{en ? 'Repeat' : '定期执行'}</option>
          <option value="once">{en ? 'Run once' : '定时执行一次'}</option>
          <option value="condition">{en ? 'Resource condition' : '资源条件'}</option>
        </select>
      </label>
      {mode === 'condition' ? <small>{en ? 'For example, send all hunters whenever catpower is full.' :
        '例如「每次喵力满时，派出全部猎人打猎」。'}</small> : mode === 'once' ? <label>{en ? 'Local date and time' : '本地日期和时间'}
        <input type="datetime-local" required value={at} onChange={e => change({at:e.target.value})}/>
      </label> : <label>{en ? 'Interval (minutes)' : '执行间隔（分钟）'}
        <input type="number" min="1" max="10080" step="1" required value={minutes} onChange={e => change({minutes:e.target.value})}/>
      </label>}
    </div>
    {mode === 'condition' && <p>{en ? 'The model sets one resource condition on the first turn. The game watches locally, even with the panel closed.' :
      '创建后模型会先读取策略，设置一个资源条件。游戏在本地监测，关闭面板后也能运行。'}</p>}
    <small className="kg-muted">{en ? 'Your strategy and game state will be shared with the model in a separate task session.' :
      '执行时，策略原文和游戏状态会发给独立任务会话中的模型。'}</small>
  </>
}

function Review({review,options,en}) {
  const {strategy,at,everyMinutes,maxActions} = review
  return <div className="kg-goal-review">
    <strong>{en ? 'Your strategy' : '游戏策略'}</strong>
    <div className="kg-strategy-text" tabIndex={0}>{strategy}</div>
    <strong>{review.condition ? (en ? 'Resource condition' : '资源条件') :
      at ? new Date(at).toLocaleString()+(en ? ' · One turn' : ' · 仅执行一轮') :
      en ? 'Every '+everyMinutes+' min' : '每 '+everyMinutes+' 分钟执行一轮'}</strong>
    <p>{en ? 'The model manages production, jobs, research, crafting, trade, faith and space in this save. It interprets your strategy and decides when to stop.' :
      '模型可管理当前存档的生产、岗位、科技、合成、贸易、信仰和太空发展。策略中的限制和停止条件由模型判断。'}</p>
    {review.condition && <p>{en ?
      'Wake now to set one watch, then each time it becomes true. DSH deliveries are at least 60 seconds apart. A weekly fallback may also wake the model. Active watches start the game in the background when DSH launches.' :
      '立即唤醒模型设置一个条件，此后每次从不满足变为满足时唤醒。DSH 两次投递至少间隔 60 秒，另有每周一次备用唤醒。DSH 重启时会在后台启动游戏以继续监测。'}</p>}
    <p>{en ? 'A single action can send all hunters, trade all or craft in bulk. This can spend all available inputs.' :
      '允许全部打猎、全部交易和批量合成。一次批量点击计为一次操作，可能用尽相关资源。'}</p>
    <p>{en ? 'Review sales, stage changes, policies, sacrifices, rare resources, queues and resets here, one action at a time. Only you can answer game prompts.' :
      '出售、切换建筑阶段、政策、献祭、稀有资源支出、队列和重置等操作，需要你在「Agent 委托」逐次确认。游戏本身的弹窗仍由你处理。'}</p>
    <p>{at ? (en ? 'Up to '+maxActions+' actions, at most 15 minutes late.' :
      '本轮最多操作 '+maxActions+' 次，最多延迟 15 分钟。') :
      (en ? 'Up to '+options.maxSteps+' actions per turn, '+maxActions+' total. Cancel any time in Agent tasks.' :
        '每轮最多操作 '+options.maxSteps+' 次，累计上限 '+maxActions+' 次。可随时在「Agent 委托」取消。')}</p>
    <small className="kg-muted">{en ? 'Keep DSH running. Each wake-up can consume model credits, even when waiting. Action limits do not cap wake-ups.' :
      '请保持 DSH 运行。每次唤醒都可能消耗模型额度，等待时也可能产生费用。操作上限不限制唤醒次数。'}</small>
  </div>
}

const risks = {
  reset:['将重置当前周目，可能丢失进度，并取消全部游戏委托。','Starts a new run. Progress can be lost and all tasks will end.'],
  sell:['出售一座建筑或一级升级，通常只返还部分成本。','Sells one unit. Refunds can be partial.'],
  stage:['切换阶段可能清除这一类已有建筑和队列项。','Changing stage can remove existing buildings and queue entries.'],
  exclusive_policy:['可能永久排除本周目的其他政策。','Can lock out other policies for this run.'],
  exit_iron_will:['将退出本周目的钢铁意志。','Ends Iron Will for this run.'],
  prestige:['将更改跨周目加成或消耗领导力。','Changes persistent bonuses or spends paragon.'],
  burn_paragon:['将燃烧所有可用领导力。','Burns all available paragon.'],
  sacrifice:['将献祭生物，消耗后无法直接取回。','Sacrifices creatures. You cannot directly reclaim them.'],
  adore:['将重置信仰积累以换取顿悟。','Resets worship for epiphany.'],
  transcend:['将消耗顿悟以提升超越等级。','Spends epiphany to advance a transcendence tier.'],
  pact:['将改变契约或债务，可能产生持续消耗。','Changes pacts or debt and may incur recurring costs.'],
  exchange_all:['可能兑换全部持仓或使市场崩盘。','Can exchange the entire balance or crash the market.'],
  time:['将改变时间设施或其自动化，可能持续消耗资源。','Changes time facilities or automation. Costs may recur.'],
  skip_time:['将向前跳过游戏时间，无法倒退。','Advances the game clock irreversibly.'],
  claim:['将取回挑战储备。','Claims challenge reserves.'],
  queue:['将更改队列。队列可在委托结束后继续按届时的价格自动购买。','Changes the queue. It can keep buying at future prices after this task ends.'],
  undo:['将撤销所示的最近操作，可能包括你的操作。','Undoes the indicated action, which may be yours.'],
  loadout:['将新增、切换或覆盖岗位配置。','Creates, switches or overwrites a job loadout.'],
  clear_loadouts:['将删除所示岗位配置，可能清除全部配置。','Deletes the indicated loadout or clears all loadouts.'],
  reassign:['将批量更换现有岗位，可能中断生产。','Reassigns workers and can interrupt production.'],
  promote_all:['将批量提升小猫等级，可能消耗大量黄金。','Promotes multiple kittens and may spend substantial gold.'],
  rare_resources:['将消耗稀有资源或启用持续消耗。','Spends rare resources or enables recurring consumption.']
}

function Decision({goal,en,busy,run}) {
  const {token,id,label,expires,reason,selection,prices} = goal.review
  const queueChanges = {add:['加入队列','Enqueue'],up:['上移一组','Move group up'],down:['下移一组','Move group down'],
    remove:['移除一个','Remove one'],drop:['移除整组','Remove group']}
  const title = reason === 'queue' ? queueChanges[id.split(':')[1]]?.[en ? 1 : 0] : undefined
  const decide = accept => run({op:'reviewAutomation',id:goal.id,token,accept})
  return <div className="kg-decision">
    <strong>{title || (en ? 'Review one action' : '待确认操作')} · {label}</strong>
    <small className="kg-muted">{id}{selection && ' · '+selection}</small>
    <div>{(risks[reason] || risks.rare_resources)[en ? 1 : 0]}</div>
    {prices.length > 0 && <div>{reason === 'queue' ? (en ? 'Estimated cost now' : '当前参考成本') : (en ? 'Cost' : '消耗')} · {prices.map(p => p.label+' × '+p.amount).join(' · ')}</div>}
    <small>{en ? 'Expires' : '有效至'} {new Date(expires).toLocaleTimeString()}</small>
    <div className="kg-actions">
      <button className="kg-standard" disabled={busy} onClick={() => decide(false)}>{en ? 'Decline for this task' : '此委托不再允许此操作'}</button>
      <button className="kg-standard" disabled={busy} onClick={() => decide(true)}>{en ? 'Approve once' : '确认执行一次'}</button>
    </div>
  </div>
}

const errors = {
  condition_not_met:['资源条件已不满足，本次未执行。','The resource condition no longer holds. No action was taken.'],
  review_expired:['确认已失效，本次未执行。','Approval expired. No action was taken.'],
  quote_changed:['价格、对象或状态已变化，本次未执行。','The price, target or state changed. No action was taken.'],
  unavailable:['操作已不可用。','This action is no longer available.'],
  invalid_strategy:['请填写游戏策略。','Enter your game strategy.'],
  invalid_interval:['执行间隔应为 1 到 10080 分钟。','Choose an interval from 1 to 10080 minutes.'],
  schedule_unavailable:['当前 DSH 缺少定时任务或按轮加载工具的支持。','This DSH host lacks scheduling or per-turn tool support.'],
  preview_expired:['授权预览已过期，请重新核对。','The preview expired. Review the task again.'],
  scope_changed:['存档或操作范围已变化，请重新核对。','The save or permissions changed. Review the task again.'],
  goal_exists:['这条策略已有委托，请先取消原委托。','There is already an active task for this strategy.'],
  too_many_goals:['最多同时授权 8 个委托。','Up to 8 active tasks are allowed.'],
  invalid_time:['请选择未来的执行时间。','Choose a future time.'],
  schedule_create_failed:['DSH 无法为委托预留独立会话，请检查版本。','DSH could not reserve a session. Check the host version.'],
  paused:['请先恢复游戏。','Resume the game first.'],
  cloud_busy:['请等待云存档操作完成。','Wait for the cloud operation to finish.'],
  proposal_pending:['请先处理当前操作建议。','Review the pending proposal first.'],
  save_failed:['本地保存失败，请先检查存档。','Could not save locally. Check the save first.'],
  pause_failed:['委托绑定失败，请在 DSH 自动化任务页核对并暂停该任务。','Binding failed. Check and pause the task in DSH.'],
  unknown:['未能完成操作，请核对存档和 DSH 自动化任务。','Could not finish. Check the save and DSH schedules.']
}

export function Automation() {
  const {state:{automation},send,en,clearError} = useContext(Game)
  const [options,setOptions] = useState()
  const [form,setForm] = useState()
  const [review,setReview] = useState()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [created,setCreated] = useState(false)
  const reset = () => { setReview(); setForm(); setError(''); clearError() }
  function preview(e) {
    e.preventDefault()
    const {strategy,mode,at,minutes} = form
    if (!strategy.trim() || busy) return
    const draft = mode === 'condition' ? {strategy,condition:true} :
      mode === 'once' ? {strategy,at:new Date(at).toISOString()} : {strategy,everyMinutes:Number(minutes)}
    run({op:'previewAutomation',draft})
  }
  async function run(cmd) {
    if (busy) return
    setBusy(true)
    setCreated(false)
    setError('')
    clearError()
    try {
      const result = (await send(cmd))?.delegation
      if (cmd.op === 'createAutomation') setReview()
      if (result?.error) setError(result.error)
      if (result?.options) {
        setOptions(result.options)
        setForm(initial())
      }
      if (result?.review) setReview(result.review)
      if (result?.created) { reset(); setCreated(true) }
    } finally { setBusy(false) }
  }
  return <div className="kg-goal">
    {form ? <>
      {review ? <Review review={review} options={options} en={en}/> :
        <form onSubmit={preview}>
          <fieldset disabled={busy}>
            <Editor options={options} form={form} setForm={setForm} en={en}/>
            <div className="kg-actions">
              <button type="submit" className="kg-standard" disabled={!form.strategy.trim()}>{en ? 'Review permissions' : '核对授权'}</button>
              <button type="button" onClick={reset}>{en ? 'Back' : '返回'}</button>
            </div>
          </fieldset>
        </form>}
      {review && <div className="kg-actions">
        <button className="kg-standard" disabled={busy} onClick={() => run({op:'createAutomation',token:review.token,confirmed:true})}>
          {en ? 'Authorize and create' : '确认授权并创建'}</button>
        <button disabled={busy} onClick={() => setReview()}>{en ? 'Back' : '返回修改'}</button>
      </div>}
    </> : <>
      <div className="kg-actions">
        <button className="kg-standard" disabled={busy} onClick={() => run({op:'automationOptions'})}>
          {en ? 'New task' : '新建委托'}</button>
        {created && <span role="status">{en ? 'Scheduled in DSH' : '已创建 DSH 定时任务'}</span>}
      </div>
      {!automation.rows.length && <p>{en ? 'No tasks yet. Describe a strategy and choose when the model should play.' :
        '暂无委托。写下游戏策略，选择模型开始游戏的时间。'}</p>}
      {automation.rows.map(goal => <div className="kg-pair kg-rule" key={goal.id}>
        <p><strong>{goal.title}</strong><br/>{goal.details}</p>
        {goal.review && <Decision goal={goal} en={en} busy={busy} run={run}/>}
        {['active','paused','offline'].includes(goal.status) && <div className="kg-actions">
          <button disabled={busy} className="kg-standard" onClick={() => run({op:'stopAutomation',id:goal.id})}>{automation.cancel}</button>
        </div>}
      </div>)}
      <small className="kg-muted">{automation.hint}</small>
    </>}
    {error && <p className="kg-negative" role="alert">{(errors[error] || errors.unknown)[en ? 1 : 0]}</p>}
  </div>
}
