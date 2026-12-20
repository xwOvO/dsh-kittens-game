import React, { useEffect, useRef, useState, useContext, useCallback, useMemo } from 'react'
import { Game, Commands, External, Links, Log, Main, Prices, Resources, Tooltip } from './Controls.jsx'
import { modifiers, useSession } from './useSession.js'
import { useGameKeys, usePreference } from './navigation.js'
import css from './style.css'

const upstream = 'https://github.com/nuclear-unicorn/kittensgame'
const home = 'https://kittensgame.com/'

function Connecting() {
  const { error, setup, clearError, send } = useContext(Game)
  return <div className="kg-connect">
    <strong>Kittens Game</strong>
    {!error ? <p role="status">正在准备原版游戏… 缺少的文件会从 GitHub 自动下载，无需安装 Git。</p> : <>
      <p role="alert">{error}</p>
      <div className="kg-actions">
        <button className="kg-standard" onClick={() => { clearError(); send() }}>重试</button>
        {setup && <External href={upstream+'/archive/'+setup.commit+'.zip'}>下载原版 ZIP</External>}
        <External href={upstream+'/blob/'+(setup?.commit || 'master')+'/license.txt'}>Wet Paws License</External>
      </div>
      {setup && <>
        <p>也可以在其他网络下载上面的 ZIP，解压后将包含 <code>game.js</code> 的文件夹内容放入以下目录，再点「重试」。</p>
        <code className="kg-directory">{setup.directory}</code>
      </>}
      <p>原版仓库　<External href={upstream}>{upstream}</External></p>
    </>}
  </div>
}

// Read/unread is local to this toolbar, just like the original browser.
function Pollution({ icon, notice, reading, hover }) {
  const [seen, setSeen] = useState({ notice, unread:false })
  if (notice !== seen.notice || reading && seen.unread) {
    setSeen({ notice, unread:!reading })
  }
  return icon && <span tabIndex={0} aria-label={icon.label} data-pollution=""
    data-alert={seen.unread ? 'danger' : undefined} {...hover('toolbar:pollution')}>☁︎ {icon.value}</span>
}

function Header({ open }) {
  const { state, view, send, hover } = useContext(Game)
  const { happiness, energy, energyAlert, pollution, pollutionNotice, sorrow, sorrowMax } = state.toolbar
  const l = state.labels
  const [saved, setSaved] = useState(false)
  const previous = useRef(state.lastSaved)
  useEffect(() => {
    if (previous.current === state.lastSaved) return
    previous.current = state.lastSaved
    setSaved(true)
    const timer = setTimeout(() => setSaved(false), 1400)
    return () => clearTimeout(timer)
  }, [state.lastSaved])
  return <header className="kg-header" data-window-drag="">
    <div className="kg-name">Kittens Game <small>by <External href={home}>bloodrizer</External>
      <External href={home+'alpha'}>α</External><External href={home+'beta'}>β</External><External href={home+'web'}>ML</External></small>
    </div>
    <div className="kg-summary">
      {pollutionNotice && <Pollution key={state.generation} icon={pollution} notice={pollutionNotice}
        reading={view.focus === 'toolbar:pollution'} hover={hover}/>}
      {happiness && <span tabIndex={0} data-mood="" {...hover('toolbar:happiness')}><i aria-hidden="true"/> {happiness}</span>}
      {energy && <span tabIndex={0} data-alert={energyAlert} {...hover('toolbar:energy')}>⚡︎ {energy}</span>}
      {sorrow && <span className={sorrowMax ? 'kg-stars' : ''} title={l['resources.sorrow.full']}>{sorrow}</span>}
      <span role="status">{saved && l['ui.save.tooltip']}</span>
    </div>
    <div className="kg-menu"><Links>
      <button onClick={() => send({ op: 'save' })}>{l['menu.save']}</button>
      <button onClick={() => open('options')}>{l['menu.options']}</button>
      <button onClick={() => send({ op: 'reset' })}>{l['menu.reset']}</button>
      <button onClick={() => send({ op: 'wipe' })}>{l['menu.wipe']}</button>
      <button className="kg-store" onClick={() => open('app')}>{l['menu.getTheApp']}</button>
      <External href="https://store.steampowered.com/app/1097410/Kittens_Game/">Steam</External>
      <External href={upstream+'/blob/master/changelog.txt'}>Ver {state.version}</External>
    </Links></div>
  </header>
}

function Modal({ title, close, children }) {
  const { state, error, clearError } = useContext(Game)
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className="kg-modal" onCancel={e => { e.preventDefault(); close() }} aria-label={title}>
    <div className="kg-modal-heading"><strong>{title}</strong><button onClick={close}>{state.labels['ui.close']}</button></div>
    {children}
    {error && <div role="alert" className="kg-negative">{error} <button onClick={clearError}>×</button></div>}
  </dialog>
}

function Options({ theme, setTheme, close }) {
  const { state, send } = useContext(Game)
  const [mode, setMode] = useState('')
  const [save, setSave] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [copy, setCopy] = useState('')
  const opts = state.options
  const l = state.labels
  const en = state.language === 'en'
  const update = (id,value) => send({op:'option',id,value})
  async function exportGame() {
    const result = await send({op:'export'})
    if (result?.exported) { setSave(result.exported); setMode('export'); setCopy('') }
  }
  function flags(extra) {
    return <div className="kg-flags">{opts.flags.filter(f => f.extra === extra).map(f =>
      <label key={f.id} title={f.tip}><input type="checkbox" checked={f.checked} onChange={e => update(f.id, e.target.checked)}/>{f.label}</label>)}</div>
  }
  const isImport = mode === 'import'
  if (mode) return <Modal title={l['ui.option.' + mode + '.button']} close={() => setMode('')}>
    {isImport && <p>{l['ui.option.import.warning']}</p>}
    <textarea aria-label={mode} autoFocus readOnly={!isImport} value={save} spellCheck={false}
      onFocus={event => { if (!isImport) event.target.select() }}
      onChange={e => { setSave(e.target.value); setConfirm(false) }}/>
    {isImport ? <>
      <input type="file" accept=".txt,.json,.sav" onChange={async e => {
        const file = e.target.files?.[0]
        if (file) { setSave(await file.text()); setConfirm(false) }
      }}/>
      <p><label><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)}/>
        {en ? 'Replace the plugin save after making a backup' : '备份并替换插件当前存档'}</label></p>
      <button className="kg-standard" disabled={!save.trim() || !confirm}
        onClick={async () => { if (await send({ op:'import', save, confirmed:true })) close() }}>{l['ui.option.import.button']}</button>
    </> : <div className="kg-actions">
      <button className="kg-standard" onClick={async () => {
        try { await navigator.clipboard.writeText(save); setCopy('✓') }
        catch { setCopy(en ? 'Select the text to copy' : '请选中文字复制') }
      }}>{en ? 'Copy' : '复制'} {copy}</button>
      <a download="kittens.txt" href={'data:text/plain;charset=utf-8,' + encodeURIComponent(save)}>{en ? 'Download' : '下载文件'}</a>
    </div>}
  </Modal>
  return <Modal title={l['menu.options']} close={close}>
    {opts && <>
      <div className="kg-settings">
        <label>{l['ui.option.language']} <select value={state.language} onChange={e => send({op:'language', language:e.target.value})}>
          <option value="zh">中文</option><option value="en">English</option>
        </select></label>
        <label className="kg-scheme">{l['ui.option.scheme']} <select value={theme} onChange={e => setTheme(e.target.value)}>
          <option value="host">DSH</option><option value="classic">{en ? 'Classic' : '原版浅色'}</option>
        </select></label>
        <label>{l['ui.option.notation']} <select value={opts.notation} onChange={e => update('notation', e.target.value)}>
          {opts.notations.map(n => <option key={n} value={n}>{opts.notationNames[n]}</option>)}
        </select></label>
      </div>
      {flags(false)}
      <details><summary>{en ? 'More options…' : '更多设置……'}</summary>
        <label>{en ? 'Batch size' : '批量数量'} <input type="number" min="1" max="9999" defaultValue={opts.batchSize}
          onBlur={e => {
            const n = e.target.valueAsNumber
            if (Number.isInteger(n) && n > 0 && n < 10000) update('batchSize', n)
            else e.target.value = opts.batchSize
          }}/></label>
        {flags(true)}
      </details>
      <div className="kg-actions">
        <button className="kg-standard" onClick={exportGame}>{l['ui.option.export.button']}</button>
        <button className="kg-standard" onClick={() => { setSave(''); setMode('import') }}>{l['ui.option.import.button']}</button>
        <small>{state.lastSaved ? new Date(state.lastSaved).toLocaleString() : ''}</small>
      </div>
      <small>KG {state.version} · {state.fingerprint} · {en ? 'Local plugin save' : '插件独立存档'}</small>
    </>}
  </Modal>
}

function Prompt() {
  const { state, send } = useContext(Game)
  const p = state.prompt
  const [text, setText] = useState(p.input ? p.text : '')
  const answer = accept => send({op:'answer', id:p.id, accept, text})
  const en = state.language === 'en'
  return <Modal title={p.title || 'Kittens Game'} close={() => answer(false)}>
    {p.input ? <input value={text} autoFocus onKeyDown={e => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) answer(true)
    }} onChange={e => setText(e.target.value)}/> : <p>{p.text}</p>}
    <div className="kg-actions">
      <button autoFocus={!p.input} className="kg-standard" onClick={() => answer(false)}>{en ? 'Cancel' : '取消'}</button>
      <button className="kg-standard" onClick={() => answer(true)}>{en ? 'Confirm' : '确认'}</button>
    </div>
  </Modal>
}

function Proposal() {
  const { state, send } = useContext(Game)
  const p = state.proposal
  const review = accept => send({ op:'review', token:p.token, accept })
  return <div className="kg-proposal">
    <b>Agent · {p.label}</b>
    <div>{p.reason}</div><Prices prices={p.prices}/>
    <div className="kg-actions">
      <button onClick={() => review(false)}>{state.language === 'en' ? 'Reject' : '驳回'}</button>
      <button onClick={() => review(true)}>{state.language === 'en' ? 'Run once' : '执行一次'}</button>
    </div>
  </div>
}

export function GamePanel({ request }) {
  const session = useSession(request)
  const { state, changeView, bindCensus, send, error, clearError } = session
  const host = useRef(null)
  const [theme, setTheme] = usePreference('theme', 'host')
  const [modal, open] = useState('')
  const [centered, center] = usePreference('centered', false)
  const [target, setTarget] = useState()
  const targetId = target?.id
  const selectTab = useCallback(tab => {
    setTarget(null)
    changeView({ tab, focus:'', totals:false, census:0 })
  }, [changeView])
  useGameKeys(host, state?.tabs, session.view.tab || state?.tab, !!modal || !!state?.prompt, selectTab)
  useEffect(() => {
    if (!targetId) return
    const onKey = event => {
      if (event.key === 'Shift' && !event.repeat) changeView({totals:event.shiftKey})
    }
    const clear = () => { setTarget(null); changeView({focus:'',totals:false}) }
    window.addEventListener('keydown',onKey)
    window.addEventListener('keyup',onKey)
    window.addEventListener('blur',clear)
    return () => {
      window.removeEventListener('keydown',onKey)
      window.removeEventListener('keyup',onKey)
      window.removeEventListener('blur',clear)
    }
  },[targetId,changeView])
  function dialog(name) {
    setTarget(null)
    changeView({ options: name === 'options', focus: '', totals:false })
    open(name)
  }
  const hover = useCallback(id => {
    function show(event) {
      const rect = (event.currentTarget.closest('.kg-action') || event.currentTarget).getBoundingClientRect()
      setTarget({ id, rect })
      changeView({ focus: id, totals:!!event.shiftKey })
    }
    function hide(event) {
      if (event.relatedTarget?.nodeType && event.currentTarget.contains(event.relatedTarget)) return
      setTarget(null)
      changeView({ focus: '', totals:false })
    }
    return { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide,
      onKeyDown: e => {
        if (e.code !== 'Space' || !e.target.matches('.kg-buy')) return
        e.preventDefault()
        e.stopPropagation()
        show(e)
      } }
  }, [changeView])
  const commands = useMemo(() => ({
    act: (id, event) => send({op:'act', id, ...modifiers(event)}), hover, changeView, selectTab, bindCensus
  }), [send, hover, changeView, selectTab, bindCensus])
  return <Commands.Provider value={commands}><Game.Provider value={{...session, ...commands}}>
    <style>{css}</style>
    <div className="kg-root" data-theme={theme} lang={state?.language} ref={host}
      onClickCapture={state && !state.prompt ? session.countClick : undefined}>
      {!state ? <Connecting/> : <>
        <Header open={dialog}/>
        <div className="kg-board" data-centered={centered} onScrollCapture={() => {
          if (targetId) { setTarget(null); changeView({focus:'',totals:false}) }
        }}>
          <Resources/><Main/><Log centered={centered} center={center}/>
        </div>
        <footer><Links>
          <External href="https://wiki.kittensgame.com/">wiki</External>
          <External href="https://discord.gg/2arBf9K">Discord</External>
          <button onClick={() => dialog('credits')}>credits</button>
        </Links></footer>
        {state.proposal && !state.prompt && <Proposal/>}
        {!modal && <Tooltip target={target} host={host}/>}
        {state.prompt ? <Prompt key={state.prompt.id}/> :
          modal === 'options' ? <Options theme={theme} setTheme={setTheme} close={() => dialog('')}/> :
          modal && <Modal title={modal === 'app' ? state.labels['menu.getTheApp'] : 'Kittens Game'} close={() => dialog('')}>
            {modal === 'app' ? <Links>
              <External href="https://play.google.com/store/apps/details?id=com.nuclearunicorn.kittensgame">Android</External>
              <External href="https://itunes.apple.com/us/app/kittens-game/id1198099725">iOS</External>
              <External href="https://store.steampowered.com/app/1097410/Kittens_Game/">Steam</External>
            </Links> : <>
              <p>Kittens Game © <External href={home}>bloodrizer</External> &amp; contributors</p>
              <p><External href={upstream+'/blob/master/index.html#L473-L538'}>Credits</External> · <External href={upstream+'/blob/master/license.txt'}>Wet Paws License</External></p>
              <p>dsh-kittens-game · {state.language === 'en' ? 'Unofficial local plugin' : '非官方本地插件'}</p>
            </>}
          </Modal>}
        {error && !modal && !state.prompt && <div role="alert" className="kg-error">{error}<button onClick={clearError}>×</button></div>}
      </>}
    </div>
  </Game.Provider></Commands.Provider>
}
