import React, { useContext, useState } from 'react'
import { Game, Modal } from './Controls.jsx'

function initial() {
  const date = new Date(Date.now()+3600000)
  const at = new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16)
  return {name:'',strategy:'',mode:'repeat',minutes:15,at}
}

function Editor({options,form,setForm,en}) {
  const {name,strategy,mode,minutes,at} = form
  const change = patch => setForm({...form,...patch})
  return <>
    <label>{en ? 'Name' : '名称'}
      <input type="text" autoFocus required value={name} maxLength={options.maxNameLength} autoComplete="off"
        placeholder={en ? 'For example, grow catnip' : '例如：种猫薄荷'}
        onChange={e => change({name:e.target.value})}/>
    </label>
    <label>{en ? 'Content' : '内容'}
      <textarea rows="4" required value={strategy} maxLength={options.maxLength} autoComplete="off" spellCheck={false}
        placeholder={en ? 'Describe the task and the result you want.\nFor example, grow some catnip for me.' :
          '说明任务内容和预期结果\n例如：帮我种猫薄荷'}
        onChange={e => change({strategy:e.target.value})}/>
    </label>
    {en ? 'Schedule' : '运行时间'}
    <div className="kg-schedule">
      <label>{en ? 'Run' : '执行方式'}
        <select value={mode} onChange={e => change({mode:e.target.value})}>
          <option value="repeat">{en ? 'Repeat' : '定期执行'}</option>
          <option value="once">{en ? 'Run once' : '定时执行一次'}</option>
          <option value="condition">{en ? 'Resource condition' : '资源条件'}</option>
        </select>
      </label>
      {mode === 'condition' ? <small className="kg-muted">{en ?
        'Describe a condition in the task, such as hunting when catpower is full. The model sets one watch. It runs locally with the panel closed.' :
        '在内容里写明条件，例如「喵力满时帮我打猎」。模型会设置一个资源条件，关闭面板后游戏仍会在本地监测。'}</small> :
      mode === 'once' ? <label>{en ? 'Local date and time' : '本地日期和时间'}
        <input type="datetime-local" required value={at} onChange={e => change({at:e.target.value})}/>
      </label> : <label>{en ? 'Interval (minutes)' : '执行间隔（分钟）'}
        <input type="number" min="1" max="10080" step="1" required value={minutes} onChange={e => change({minutes:e.target.value})}/>
      </label>}
    </div>
    <small className="kg-muted">{en ? 'The model receives your task content and game state in a separate session.' :
      '执行时，模型会在独立会话中读取委托内容和游戏状态。'}</small>
  </>
}

function Review({review,options,en}) {
  const {strategy,at,everyMinutes,maxActions} = review
  return <div className="kg-goal-review">
    <strong>{en ? 'Name' : '名称'}</strong>
    <div className="kg-task-title">{review.title}</div>
    <strong>{en ? 'Content' : '内容'}</strong>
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
      '出售、切换建筑阶段、政策、献祭、稀有资源支出、队列和重置等操作，需要你在「Agent」逐次确认。游戏本身的弹窗仍由你处理。'}</p>
    <p>{at ? (en ? 'Up to '+maxActions+' actions, at most 15 minutes late.' :
      '本轮最多操作 '+maxActions+' 次，最多延迟 15 分钟。') :
      (en ? 'Up to '+options.maxSteps+' actions per turn, '+maxActions+' total. Pause or delete the task under Agent.' :
        '每轮最多操作 '+options.maxSteps+' 次，累计上限 '+maxActions+' 次。可在「Agent」暂停或删除委托。')}</p>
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
  invalid_name:['请填写有效的单行名称。','Enter a valid single-line name.'],
  invalid_strategy:['请填写委托内容。','Enter the task content.'],
  goal_not_found:['委托已结束或存档已变更，请核对委托列表。','The task or save has changed. Check the task list.'],
  schedule_changed:['DSH 任务状态已变化，请核对后重试。','The DSH task changed. Check its status and try again.'],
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

const filters = {
  active:['已开启','Active','没有已开启的委托','No active tasks'],
  paused:['已暂停','Paused','没有已暂停的委托','No paused tasks'],
  ended:['已结束','Ended','没有已结束的委托','No ended tasks'],
  all:['全部','All','暂无委托','No tasks yet']
}

function groupOf({status}) {
  if (status === 'active') return 'active'
  return status === 'paused' || status === 'offline' ? 'paused' : 'ended'
}

function EmptyTasks({filter,en,busy,create}) {
  return <div className="kg-task-empty">
    <svg aria-hidden="true" viewBox="0 0 112 104" color="var(--kg-faint)" fill="currentColor" width="112" height="104">
      <ellipse cx="56" cy="99" rx="30" ry="2" opacity=".3"/>
      <path opacity=".14" d="M6 58C-5 34 12 14 44 23s54-3 62 25-9 51-41 39S18 86 6 58Z"/>
      <rect x="21" y="17" width="56" height="64" rx="6" transform="rotate(-7 49 49)" opacity=".32"/>
      <rect x="28" y="14" width="56" height="64" rx="6" fill="var(--kg-bg)"/>
      <rect x="28" y="14" width="56" height="64" rx="6" opacity=".58"/>
      <path d="M38 31h5v5h-5zm10 1h25v3H48zm-10 11h5v5h-5zm10 1h25v3H48zm-10 11h5v5h-5zm10 1h12v3H48z"/>
      <g fill="var(--kg-bg)" stroke="currentColor" strokeWidth="3">
        <circle cx="82" cy="67" r="15"/>
        <path fill="currentColor" opacity=".32" stroke="none" d="M82 53a14 14 0 1 0 0 28 14 14 0 0 0 0-28Z"/>
        <path d="M82 59v8l6 3" fill="none"/>
      </g>
      <path d="m10 76 1 3 3 1-3 1-1 3-1-3-3-1 3-1zm86-57 1 3 3 1-3 1-1 3-1-3-3-1 3-1zM82 3l.7 2.3L85 6l-2.3.7L82 9l-.7-2.3L79 6l2.3-.7z"/>
    </svg>
    <span className="kg-muted">{filters[filter][en ? 3 : 2]}</span>
    <button disabled={busy} onClick={create}>{en ? 'New task' : '新建委托'}</button>
  </div>
}

function TaskRow({goal,en,busy,run}) {
  const [deleting,setDeleting] = useState(false)
  const [keep,setKeep] = useState(false)
  const {id,title,status,canPause} = goal
  const ended = groupOf(goal) === 'ended'
  const edit = action => run({op:'editAutomation',id,action})
  const remove = () => run(keep ? {op:'stopAutomation',id} :
    {op:'editAutomation',id,action:ended ? 'clear' : 'delete',confirmed:true})
  return <article className="kg-rule">
    <div className="kg-pair">
      <div className="kg-task-summary">
        <strong>{title}</strong>
        <small className="kg-muted" data-status={status}>{goal.label}</small>
        <p className="kg-muted">{goal.details}</p>
      </div>
      {!deleting && <div className="kg-actions">
        {canPause && <button disabled={busy} onClick={() => edit('pause')}>{en ? 'Pause' : '暂停'}</button>}
        {status === 'paused' && <button disabled={busy} onClick={() => edit('resume')}>{en ? 'Resume' : '恢复'}</button>}
        <button disabled={busy} onClick={() => setDeleting(true)}>{ended ?
          (en ? 'Remove record' : '删除记录') : (en ? 'Delete' : '删除')}</button>
      </div>}
    </div>
    {deleting ? <div className="kg-decision">
      <div>{ended ? (en ? 'Remove this record from the game history?' : '从游戏中删除这条委托记录？') :
        keep ? (en ? 'Revoke authorization and pause the DSH task?' : '撤销授权并暂停对应的 DSH 任务？') :
          (en ? 'Revoke authorization and delete the associated DSH task? This cannot be undone.' :
            '撤销授权并删除对应的 DSH 自动化任务？删除后无法恢复。')}</div>
      {!ended && <small className="kg-muted"><label><input type="checkbox" disabled={busy} checked={keep} onChange={e => setKeep(e.target.checked)}/>
        {en ? 'Keep the DSH task and only cancel authorization' : '保留 DSH 任务，仅取消委托'}</label></small>}
      <div className="kg-actions">
        <button disabled={busy} onClick={() => { setDeleting(false); setKeep(false) }}>{en ? 'Back' : '返回'}</button>
        <button disabled={busy} className="kg-negative" onClick={remove}>
          {keep ? (en ? 'Cancel task' : '取消委托') : (en ? 'Confirm deletion' : '确认删除')}</button>
      </div>
    </div> : goal.review && <Decision goal={goal} en={en} busy={busy} run={run}/>}
  </article>
}

export function Automation({close}) {
  const {state:{automation},send,en,clearError} = useContext(Game)
  const [options,setOptions] = useState()
  const [form,setForm] = useState()
  const [review,setReview] = useState()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [filter,setFilter] = useState('active')
  const reset = () => { setReview(); setForm(); setError(''); clearError() }
  function preview(e) {
    e.preventDefault()
    const {name,strategy,mode,at,minutes} = form
    if (!name.trim() || !strategy.trim() || busy) return
    const timing = mode === 'condition' ? {condition:true} :
      mode === 'once' ? {at:new Date(at).toISOString()} : {everyMinutes:Number(minutes)}
    run({op:'previewAutomation',draft:{name:name.trim(),strategy,...timing}})
  }
  async function run(cmd) {
    if (busy) return
    setBusy(true)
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
      if (result?.created) { reset(); setFilter('active') }
    } finally { setBusy(false) }
  }
  const create = () => run({op:'automationOptions'})
  const rows = automation.rows.filter(goal => filter === 'all' || groupOf(goal) === filter)
  const title = review ? (en ? 'Review permissions' : '核对授权') : form ? (en ? 'New task' : '新建委托') : automation.title
  const actions = !form && <button className="kg-task-primary" disabled={busy} onClick={create}>
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14"><path stroke="currentColor" d="M2 7h10M7 2v10"/></svg>
    {en ? 'New' : '新建'}
  </button>
  return <Modal className={'kg-goal '+(form ? 'kg-goal-editor' : 'kg-goal-list')} title={title}
    actions={actions} close={close} visualOnly iconClose>
    {form ? review ? <>
      <div className="kg-task-body"><Review review={review} options={options} en={en}/></div>
      <div className="kg-task-footer kg-actions">
        <button disabled={busy} onClick={() => setReview()}>{en ? 'Back' : '返回修改'}</button>
        <button className="kg-task-primary" disabled={busy} onClick={() => run({op:'createAutomation',token:review.token,confirmed:true})}>
          {en ? 'Authorize and create' : '确认授权并创建'}</button>
      </div>
    </> : <form onSubmit={preview}>
      <div className="kg-task-body">
        <fieldset disabled={busy}>
          <Editor options={options} form={form} setForm={setForm} en={en}/>
        </fieldset>
      </div>
      <div className="kg-task-footer kg-actions">
        <button type="button" disabled={busy} onClick={reset}>{en ? 'Cancel' : '取消'}</button>
        <button type="submit" className="kg-task-primary" disabled={busy || !form.name.trim() || !form.strategy.trim()}>
          {en ? 'Review permissions' : '核对授权'}</button>
      </div>
    </form> : <>
      <div className="kg-task-filters kg-muted" role="group" aria-label={en ? 'Task status' : '委托状态'}>
        {Object.entries(filters).map(([key,labels]) =>
          <button key={key} aria-pressed={filter === key} onClick={() => { setFilter(key); setError('') }}>
            {labels[en ? 1 : 0]}</button>)}
      </div>
      <div className="kg-task-body" key={filter}>
        {rows.length ? rows.map(goal => <TaskRow key={goal.id+goal.status} goal={goal} en={en} busy={busy} run={run}/>) :
          <EmptyTasks filter={filter} en={en} busy={busy} create={create}/>}
      </div>
    </>}
    {error && <div className="kg-negative" role="alert">{(errors[error] || errors.unknown)[en ? 1 : 0]}</div>}
  </Modal>
}
