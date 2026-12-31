import React, { useContext, useState } from 'react'
import { simpleMinutes, timingLabel } from '../engine/timing.js'
import { Game, Modal } from './Controls.jsx'

function localInput(date) {
  return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19)
}

function initial(task = {}) {
  const at = localInput(new Date(task.at || Date.now()+3600000))
  const minutes = simpleMinutes(task)
  const mode = task.condition ? 'condition' : task.at ? 'once' : task.time ? 'calendar' : task.everySeconds ? 'seconds' :
    !minutes && (task.rrule || task.cron) ? 'custom' : 'repeat'
  return {strategy:task.strategy ?? '',mode,minutes:minutes ?? 15,at,seconds:task.everySeconds,
    rule:task.rrule ?? task.cron ?? '',timeZone:task.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    time:task.time,weekdays:task.weekdays?.join(',')}
}

function customExample(minutes) {
  const interval = Number.isSafeInteger(+minutes) && +minutes > 0 && +minutes <= 10080 ? +minutes : 15
  const start = new Date(Date.now()+interval*60000)
  const stamp = start.toISOString().slice(0,19).replaceAll(/[-:]/g,'')
  return 'DTSTART:'+stamp+'Z\nRRULE:FREQ=MINUTELY;INTERVAL='+interval+';COUNT=3'
}

function formTiming(form,task) {
  const {mode,at,minutes,rule,timeZone,seconds,time,weekdays} = form
  if (mode === 'condition') return {condition:true}
  if (mode === 'once') {
    if (task?.at && at === localInput(new Date(task.at))) return {at:task.at}
    return {at:new Date(at).toISOString()}
  }
  if (mode === 'custom') return rule.trimStart().startsWith('DTSTART') ? {rrule:rule} : {cron:rule,timeZone}
  if (mode === 'calendar') return {time,timeZone,...(weekdays !== undefined && {weekdays:weekdays.split(',').map(Number)})}
  if (mode === 'seconds') return {everySeconds:Number(seconds)}
  // Editing just the strategy must not reset DSH's original anchor or zone.
  if (task?.rrule && simpleMinutes(task) === Number(minutes)) return {rrule:task.rrule}
  return {everyMinutes:Number(minutes)}
}

function Editor({options,form,setForm,en}) {
  const {strategy,mode,minutes,at,rule,timeZone} = form
  const change = patch => setForm({...form,...patch})
  const choose = mode => change({mode,...(mode === 'custom' && !rule && {rule:customExample(minutes)})})
  return <>
    <label>{en ? 'Content' : '内容'}
      <textarea rows="4" required autoFocus value={strategy} maxLength={options.maxLength} autoComplete="off" spellCheck={false}
        placeholder={en ? 'Describe the task and the result you want.\nFor example, grow some catnip for me.' :
          '说明任务内容和预期结果\n例如：帮我种猫薄荷'}
        onChange={e => change({strategy:e.target.value})}/>
    </label>
    {en ? 'Schedule' : '运行时间'}
    <div className="kg-schedule">
      <label>{en ? 'Run' : '执行方式'}
        <select value={mode} disabled={!!options.editing?.condition} onChange={e => choose(e.target.value)}>
          <option value="repeat">{en ? 'Repeat' : '定期执行'}</option>
          <option value="once">{en ? 'Run once' : '定时执行一次'}</option>
          <option value="custom">{en ? 'Custom rule' : '自定义规则'}</option>
          {options.editing?.time && <option value="calendar">{en ? 'Calendar' : '按日历执行'}</option>}
          {options.editing?.everySeconds && <option value="seconds">{en ? 'Interval in seconds' : '按秒间隔'}</option>}
          {(!options.editing || options.editing.condition) && <option value="condition">{en ? 'Resource condition' : '资源条件'}</option>}
        </select>
      </label>
      {mode === 'condition' && <small className="kg-muted">{en ?
        'Describe up to 8 resources and what to do for each. For example, hunt when catpower is full and praise the sun when faith is full.' :
        '在内容中写清每种资源的条件和操作，最多 8 种。例如「喵力满时打猎，信仰满时赞美太阳」。'}</small>}
      {mode === 'once' && <label>{en ? 'Local date and time' : '本地日期和时间'}
        <input type="datetime-local" step="1" required value={at} onChange={e => change({at:e.target.value})}/>
      </label>}
      {mode === 'repeat' && <label>{en ? 'Interval (minutes)' : '执行间隔（分钟）'}
        <input type="number" min="1" step="1" required value={minutes} onChange={e => change({minutes:e.target.value})}/>
      </label>}
      {mode === 'seconds' && <label>{en ? 'Interval (seconds)' : '执行间隔（秒）'}
        <input type="number" min="60" step="1" required value={form.seconds} onChange={e => change({seconds:e.target.value})}/>
      </label>}
      {mode === 'custom' && <>
        <label>{en ? 'DSH rule' : 'DSH 规则'}
          <textarea rows="3" required maxLength={8192} value={rule} spellCheck={false} onChange={e => change({rule:e.target.value})}/>
        </label>
        <small className="kg-muted">{en ? 'Use DTSTART and RRULE on separate lines, or enter a cron expression. Set COUNT for a fixed number of occurrences or UNTIL for a UTC end time.' :
          '可粘贴 DSH 的两行规则或 Cron 表达式。RRULE 中用 COUNT 限定次数，或用 UNTIL 指定截止时间（UTC），两者选一。'}</small>
      </>}
      {mode === 'calendar' && <>
        <label>{en ? 'Time' : '时间'}<input type="time" step="any" required value={form.time} onChange={e => change({time:e.target.value})}/></label>
        {form.weekdays !== undefined && <label>{en ? 'Weekdays (Mon = 1)' : '星期（周一为 1）'}
          <input required value={form.weekdays} onChange={e => change({weekdays:e.target.value})}/>
        </label>}
      </>}
      {(mode === 'calendar' || mode === 'custom' && !rule.trimStart().startsWith('DTSTART')) && <label>{en ? 'Time zone' : '时区'}
        <input required value={timeZone} onChange={e => change({timeZone:e.target.value})}/>
      </label>}
    </div>
    <small className="kg-muted">{en ? 'The model receives your task content and game state in a separate session.' :
      '执行时，模型会在独立会话中读取委托内容和游戏状态。'}</small>
  </>
}

function Review({review,options,en}) {
  const {strategy,at,maxActions,used} = review
  return <div className="kg-goal-review">
    <strong>{en ? 'Content' : '委托内容'}</strong>
    <div className="kg-strategy-text" tabIndex={0}>{strategy}</div>
    <p><strong>{at ? new Date(at).toLocaleString()+(en ? ' · One turn' : ' · 仅执行一轮') : timingLabel(review,en)}</strong></p>
    {review.condition && <p>{en ? 'The agent reads the conditions from your task. Each resource is monitored locally, with a weekly DSH backup check.' :
      'Agent 根据内容识别条件，在本地分别监测各项资源。DSH 每周还会唤醒一次，核对委托状态。'}</p>}
    <p>{at ? (en ? 'Up to '+maxActions+' actions, at most 15 minutes late.' : '最多操作 '+maxActions+' 次，最多延迟 15 分钟。') :
      (en ? 'Up to '+options.maxSteps+' actions per turn, '+maxActions+' total.' : '每轮最多 '+options.maxSteps+' 次操作，累计上限 '+maxActions+' 次。')}
      {used !== undefined && (en ? ' Already used '+used+'. Pending approvals will be cleared.' : '已用 '+used+' 次，保存后待确认操作将取消。')}</p>
    <p>{en ? 'The agent manages this save and decides when to stop. Bulk actions can use all available resources.' :
      'Agent 可管理当前存档的生产、岗位、研究、贸易等，并判断何时停止。批量操作可能用尽库存。'}</p>
    <p>{en ? 'You confirm sales, sacrifices, rare spending, queue changes and resets individually, and handle game prompts.' :
      '出售、献祭、消耗稀有资源、修改队列和重置等须逐次确认。游戏弹窗由你处理。'}</p>
    <small className="kg-muted">{en ? 'Keep DSH running. Each wake-up can use model credits, even without an action.' :
      '请保持 DSH 运行。每次唤醒都可能消耗模型额度，即使没有执行操作。'}</small>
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
  invalid_rule:['请检查 DSH 规则、时区和起止时间，确保还有下次执行时间。','Check the DSH rule, time zone and dates. A future occurrence is required.'],
  invalid_budget:['已用次数达到单次委托上限，请保留重复规则。','Too many actions used for a one-time task. Keep a recurring rule.'],
  invalid_strategy:['请填写委托内容。','Enter the task content.'],
  goal_not_found:['委托已结束或存档已变更，请核对委托列表。','The task or save has changed. Check the task list.'],
  schedule_changed:['DSH 任务已变化，请返回委托列表后重试。','The DSH task changed. Return to the task list and try again.'],
  invalid_interval:['请填写至少 1 分钟的整数间隔。','Enter a whole number of minutes, at least 1.'],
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
        {goal.canEdit && <button disabled={busy} onClick={() => run({op:'automationOptions',id})}>{en ? 'Edit' : '编辑'}</button>}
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
  const editing = options?.editing
  const reset = () => { setOptions(); setReview(); setForm(); setError(''); clearError() }
  function preview(e) {
    e.preventDefault()
    if (!form.strategy.trim() || busy) return
    const draft = {strategy:form.strategy,...formTiming(form,editing)}
    run({op:'previewAutomation',draft,...(editing && {id:editing.id,version:editing.version})})
  }
  function confirm() {
    const cmd = editing ? {op:'editAutomation',action:'update',id:editing.id} : {op:'createAutomation'}
    run({...cmd,token:review.token,confirmed:true})
  }
  async function run(cmd) {
    if (busy) return
    setBusy(true)
    setError('')
    clearError()
    try {
      const result = (await send(cmd))?.delegation
      if (cmd.token) setReview()
      if (result?.error) setError(result.error)
      if (result?.options) {
        setOptions(result.options)
        setForm(initial(result.options.editing))
      }
      if (result?.review) setReview(result.review)
      if (result?.edited && cmd.action === 'update') reset()
      if (result?.created) { reset(); setFilter('active') }
    } finally { setBusy(false) }
  }
  const create = () => run({op:'automationOptions'})
  const rows = automation.rows.filter(goal => filter === 'all' || groupOf(goal) === filter)
  const title = review ? (en ? 'Review permissions' : '核对授权') :
    editing ? (en ? 'Edit task' : '编辑委托') : form ? (en ? 'New task' : '新建委托') : automation.title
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
        <button className="kg-task-primary" disabled={busy} onClick={confirm}>
          {editing ? (en ? 'Authorize and save' : '确认授权并保存') : (en ? 'Authorize and create' : '确认授权并创建')}</button>
      </div>
    </> : <form onSubmit={preview}>
      <div className="kg-task-body">
        <fieldset disabled={busy}>
          <Editor options={options} form={form} setForm={setForm} en={en}/>
        </fieldset>
      </div>
      <div className="kg-task-footer kg-actions">
        <button type="button" disabled={busy} onClick={reset}>{en ? 'Cancel' : '取消'}</button>
        <button type="submit" className="kg-task-primary" disabled={busy || !form.strategy.trim()}>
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
