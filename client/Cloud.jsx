import React, { useContext, useLayoutEffect, useRef, useState } from 'react'
import { Game, External } from './Controls.jsx'

const messages = {
  conflict:['另一台设备已更新此存档。自动备份已暂停，请先同步列表，再选择加载或另存。','Cloud save changed. Auto backup stopped. Refresh before loading or saving separately.'],
  network:['无法连接云端。本地进度保留，请先同步列表核对结果。','Cloud unavailable. Local progress is safe. Refresh to check the result.'],
  auth:['授权失败或已过期，请重新登录。','Authorization failed or expired. Sign in again.'],
  setup:['请检查 Supabase 数据库脚本和权限。','Check the Supabase database setup and permissions.'],
  invalid:['存档校验、试载或备份失败，已取消加载。','Validation, trial load or backup failed. Load cancelled.'],
  expired:['登录超时，请重试。','Login timed out. Please retry.'],
  port:['本机端口 47821 正在使用，请稍后重试。','Local port 47821 is busy. Please retry.'],
  label:['请输入 1–40 个字符的名称。','Enter a name of 1–40 characters.'],
  size:['压缩后的存档不能超过 2 MB。','Compressed saves must be under 2 MB.'],
  changed:['游戏状态已变化，请核对后重试。','Game state changed. Check and retry.']
}

function Saves({call, t, cloud, labels, localRevision}) {
  const {slots, current, auto} = cloud
  const [form, set] = useState()
  const [name, rename] = useState('')
  const [history, show] = useState()
  const active = slots.find(s => s.slot === current)
  const free = [1,2,3].find(id => !slots.some(s => s.slot === id))
  const ids = s => ({slot:s.slot,revision:s.revision})
  const date = time => new Date(time).toLocaleString(t('zh-CN','en-GB'),{
    month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'
  })
  const ask = (action,s) => set({action, ...ids(s),label:s.label,version:s.version,localRevision})
  const edit = async s => {
    show()
    const result = await call('history',ids(s))
    if (result?.history) {
      show(result.history)
      rename(s.label)
    }
  }
  const submit = async (action,params) => {
    if (await call(action,params)) {
      set()
      show()
    }
  }
  const button = (text, onClick, title) => <button type="button" title={title} onClick={onClick}>{text}</button>
  const load = s => button(labels['ui.kgnet.save.load'],() => ask('load',s))
  const first = history?.[0]
  return <>
    <table>
      <thead><tr><th>Id</th><th>{t('存档','Save')}</th><th>{t('更新时间','Last update')}</th>
        <th>{t('大小','Size')}</th><th>{t('操作','Actions')}</th></tr></thead>
      <tbody>{(history || slots).map(s => <tr key={s.slot+'-'+s.version}>
        <td>{history ? 'v'+s.version : <>
          {s.label}{s.slot === current && ' ['+labels['ui.kgnet.save.current']+']'}
          {s.archived && t(' [归档]',' [archived]')}</>}</td>
        <td>{t(s.year+' 年 '+s.day+' 天','Year '+s.year+', day '+s.day)}</td>
        <td title={new Date(s.time).toLocaleString()}>{date(s.time)}</td>
        <td>{Math.ceil(s.bytes / 1024)} KB</td>
        <td>{!history && !s.archived && button(labels['ui.kgnet.save.save'],() => ask('push',s))}
          {load(s)}
          {!history && button('..',() => edit(s),t('存档管理与历史','Manage save and history'))}</td>
      </tr>)}</tbody>
    </table>
    {form ? <div className="kg-cloud-line">
      {form.revision === 0 ? <label>{t('新存档 ','New save ')}
        <input autoFocus maxLength={40} value={name} onChange={e => rename(e.target.value)}/></label>
        : form.action === 'load'
          ? t('加载「'+form.label+'」v'+form.version+'？将先备份并替换本地进度。','Load '+form.label+' v'+form.version+'? Back up and replace local progress.')
          : t('用当前进度更新「'+form.label+'」？保留最近 10 版。','Update '+form.label+'? Only the last 10 versions are kept.')}
      {button(t('确定','Confirm'),() => submit(form.action,{...form,label:name,confirmed:true}))}
      {button(t('取消','Cancel'),() => set())}
    </div> : first ? <div className="kg-cloud-line">
      <label>{t('名称 ','Name ')}<input maxLength={40} value={name} onChange={e => rename(e.target.value)}/></label>
      {button(t('改名','Rename'),() => submit('edit',{...ids(first),label:name,archived:first.archived}))}
      {button(first.archived ? t('取消归档','Unarchive') : t('归档','Archive'),
        () => submit('edit',{...ids(first),label:first.label,archived:!first.archived}))}
      {button(t('返回','Back'),() => show())}
    </div> : <div className="kg-cloud-line">
      {free && button(t('创建存档','Create save'),() => {
        rename(t('存档 ','Save ')+free)
        set({action:'push',slot:free,revision:0})
      })}
      {button(labels['ui.kgnet.sync'],() => call('refresh'))}
      {active && <label><input type="checkbox" checked={auto}
        onChange={e => call('auto',{...ids(active),enabled:e.target.checked})}/>
        {t('每 15 分钟自动备份','Auto backup every 15 min')}</label>}
    </div>}
  </>
}

export function Cloud({shown,open}) {
  const {state,send,error} = useContext(Game)
  const {cloud,labels} = state
  const {actor,slots,configured,pending,issue,name} = cloud
  const [link, authorize] = useState()
  const [waiting, wait] = useState(false)
  const [problem, warn] = useState()
  const trigger = useRef(null)
  const panel = useRef(null)
  const dialog = useRef(open)
  dialog.current = open
  const t = (zh,en) => ['zh','zht'].includes(state.language) ? zh : en
  const last = Math.max(0,...slots.map(s => s.time))
  const status = labels[name ? 'ui.kgnet.online' : 'ui.kgnet.login']
  const title = labels['menu.kgnet']

  useLayoutEffect(() => {
    if (!shown) return
    const button = trigger.current, box = panel.current
    const root = box.closest('.kg-root'), doc = box.ownerDocument
    function position() {
      const rect = root.getBoundingClientRect()
      box.style.setProperty('--kg-anchor',button.getBoundingClientRect().left - rect.left - 34 + 'px')
      box.style.maxHeight = Math.max(80,rect.bottom - box.getBoundingClientRect().top - 6) + 'px'
    }
    function outside(e) {
      if (!box.contains(e.target) && !button.contains(e.target)) dialog.current('')
    }
    function key(e) {
      if (e.key === 'Escape') {
        e.preventDefault()
        dialog.current('')
        button.focus()
      }
    }
    const observer = new ResizeObserver(position)
    observer.observe(root)
    observer.observe(button.closest('header'))
    position()
    box.focus({preventScroll:true})
    doc.addEventListener('pointerdown',outside)
    doc.addEventListener('keydown',key)
    return () => {
      observer.disconnect()
      doc.removeEventListener('pointerdown',outside)
      doc.removeEventListener('keydown',key)
    }
  },[shown])

  async function call(action,params) {
    if (waiting || cloud.busy) return
    wait(true)
    warn()
    const reply = await send({op:'cloud',action,actor,...params})
    wait(false)
    if (reply?.problem) { warn(reply.problem); return }
    if (reply?.authorizationUrl) {
      authorize(reply.authorizationUrl)
      trigger.current?.ownerDocument.defaultView.open(reply.authorizationUrl,'_blank','noopener,noreferrer')
    }
    return reply
  }
  const busy = waiting || cloud.busy
  return <>
    <button ref={trigger} className="kg-cloud-button" data-game-ui-only="" data-online={!!name}
      aria-expanded={shown} aria-haspopup="dialog" title={title} onClick={() => { warn(); open(shown ? '' : 'cloud') }}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7"/>
        <circle cx="8" cy="6" r="2.3"/><path d="M3.5 13a4.8 4.8 0 0 1 9 0"/></svg>
      {status}{issue && ' !'}
    </button>
    {shown && <div ref={panel} className="kg-cloud" role="dialog" aria-label={title} tabIndex={-1} data-game-ui-only="">
      <div className="kg-cloud-title">
        {t('上次备份','Last backup')}　{last ? new Date(last).toLocaleString() : '—'}
        <button aria-label={labels['ui.close']} onClick={() => open('')}>×</button>
      </div>
      <fieldset disabled={busy}>
        {!configured ? <>{cloud.invalid ? t('Supabase 配置无效。','Invalid Supabase configuration.') :
          t('尚未配置 Supabase。','Supabase is not configured.')}
          {t('请在插件数据目录的 supabase.json 中填写项目地址和公开密钥，然后重启 DSH。本地存档可照常使用。',
            ' Enter the project URL and publishable key in supabase.json in the plugin data directory, then restart DSH. Local saves remain available.')}</>
          : pending ? <div className="kg-cloud-line">{link ? <External href={link}>{t('继续 GitHub 授权','Continue with GitHub')}</External>
            : t('等待 GitHub 授权…','Waiting for GitHub…')}
            <button onClick={() => call('cancel')}>{t('取消登录','Cancel login')}</button></div>
          : name ? <>
            <div className="kg-cloud-line">{name}<button onClick={() => call('logout')}>{labels['ui.kgnet.logout']}</button></div>
            <Saves key={actor+state.generation} {...{call,cloud,t,labels}} localRevision={state.revision}/>
          </> : <div className="kg-cloud-line">
            <button onClick={() => call('login')}>{t('使用 GitHub 登录','Sign in with GitHub')}</button>
            <small>{t('登录后可备份和加载存档','Sign in to back up and restore saves')}</small>
          </div>}
      </fieldset>
      {busy && <small role="status">{t('请稍候…','Please wait…')}</small>}
      {(error || issue || problem) && <div role="alert">{error || t(...(messages[issue || problem] || messages.changed))}</div>}
    </div>}
  </>
}
