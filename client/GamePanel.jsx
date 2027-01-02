import React, { useEffect, useRef, useState, useContext, useCallback, useMemo } from 'react'
import { Game, Commands, External, Links, Log, Main, Modal, Prices, Resources, Tooltip, TooltipReader } from './Controls.jsx'
import { Automation } from './Automation.jsx'
import { Cloud } from './Cloud.jsx'
import { modifiers, useSession } from './useSession.js'
import { useGameKeys, usePreference, webControlKeys } from './navigation.js'
import { paletteCSS, ThemePalette, useHostPalette } from './theme.js'
const upstream = 'https://github.com/nuclear-unicorn/kittensgame'
const home = 'https://kittensgame.com/'

const chinese = language => ['zh','zht'].includes(language)

function Connecting() {
  const { en, error, setup, downloadFailed, retry, importSource } = useContext(Game)
  const selectZip = en ? 'Choose ZIP file' : '选择 ZIP 文件'
  const repository = en ? 'Original repository' : '原版仓库'
  const input = useRef(null)
  const installing = useRef(false)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [fileError, setFileError] = useState('')
  async function install(files) {
    if (installing.current) return
    const file = files?.[0]
    if (!file) return
    if (files.length !== 1 || !/\.zip$/i.test(file.name) || !file.size || file.size > 16 * 1024 * 1024) {
      setFileError(en ? 'Choose one valid ZIP file up to 16 MB.' : '请选择一个有效的 ZIP 文件（最大 16 MB）。')
      return
    }
    installing.current = true
    setFileError('')
    setBusy(true)
    try {
      const zip = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.onerror = reader.onabort = reject
        reader.readAsDataURL(file)
      })
      await importSource(zip)
    } catch { setFileError(en ? 'Could not read the ZIP file. Select it again.' : '无法读取 ZIP 文件，请重新选择。') }
    finally { installing.current = false; setBusy(false) }
  }
  const ready = setup && error && !busy
  const summary = setup && downloadFailed
    ? (en ? 'Could not download the game files from GitHub.' : '从 GitHub 下载游戏文件失败。')
    : error
  // DSH opens its chat attachment overlay as soon as dragenter bubbles up.
  function drag(event) {
    event.preventDefault(); event.stopPropagation()
    event.dataTransfer.dropEffect = ready ? 'copy' : 'none'
    if (ready) setDragging(true)
  }
  return <div className="kg-setup" onDragEnter={drag} onDragOver={drag} onDragLeave={event => {
    event.stopPropagation()
    if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false)
  }} onDrop={event => {
    event.preventDefault(); event.stopPropagation(); setDragging(false)
    if (ready) void install(event.dataTransfer.files)
  }}>
    <div className="kg-connect" aria-busy={busy}>
      <strong>Kittens Game</strong>
      {!error ? <p role="status">{en
        ? 'Preparing Kittens Game… Missing files will download from GitHub automatically. You don’t need Git.'
        : '正在准备原版游戏… 缺少的文件会从 GitHub 自动下载，无需安装 Git。'}</p> : <>
        <div className="kg-setup-row">
          <p role="alert">{busy ? (en ? 'Importing Kittens Game…' : '正在导入原版游戏…') : fileError || summary}</p>
          <button className="kg-standard" disabled={busy} onClick={() => {setFileError(''); retry()}}>{en ? 'Retry' : '重试'}</button>
        </div>
        {setup ? <>
          <div className="kg-setup-links">
            <External href={upstream+'/archive/'+setup.commit+'.zip'}>{en ? 'Download original ZIP' : '下载原版 ZIP'}</External>
            <details>
              <summary>{en ? 'Details' : '详细信息'}</summary>
              {downloadFailed && <p>{error}</p>}
              <p>{repository} <External href={upstream}>{upstream}</External></p>
              <External href={upstream+'/blob/'+setup.commit+'/license.txt'}>Wet Paws License</External>
            </details>
          </div>
          <div className="kg-zip" data-dragging={dragging}>
            {busy ? <span role="status">{en ? 'Verifying and installing game files…' : '正在校验并安装游戏文件…'}</span> : <>
              <button className="kg-standard kg-zip-select" onClick={() => input.current.click()}>{selectZip}</button>
              <small>{en ? 'Or drop the ZIP here without extracting it.' : '也可将 ZIP 拖入游戏面板，无需解压'}</small>
            </>}
            <input ref={input} type="file" accept=".zip" aria-label={selectZip} hidden disabled={busy}
              onChange={event => {void install(event.target.files); event.target.value = ''}}/>
          </div>
        </> : <p><External href={upstream}>{repository}</External> <External href={upstream+'/blob/master/license.txt'}>Wet Paws License</External></p>}
      </>}
    </div>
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

function Header({ open, cloud }) {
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
    <div className="kg-tools">
      <div className="kg-summary">
        {pollutionNotice && <Pollution key={state.generation} icon={pollution} notice={pollutionNotice}
          reading={view.focus === 'toolbar:pollution'} hover={hover}/>}
        {happiness && <span tabIndex={0} data-mood="" {...hover('toolbar:happiness')}><i aria-hidden="true"/> {happiness}</span>}
        {energy && <span tabIndex={0} data-alert={energyAlert} {...hover('toolbar:energy')}>⚡︎ {energy}</span>}
        {sorrow && <span className={sorrowMax ? 'kg-stars' : ''} title={l['resources.sorrow.full']}>{sorrow}</span>}
        {state.calendar.ironWillEvent && <b data-event-alert="" title={l['calendar.msg.event']} aria-live="polite">[EVENT!]</b>}
        <span role="status">{saved && !state.saveError && l[state.saveKind === 'auto' ? 'ui.autosave.tooltip' : 'ui.save.tooltip']}</span>
      </div>
      {state.cloud && <Cloud shown={cloud} open={open}/>}
    </div>
    <div className="kg-menu" data-web-keys="link"><Links>
      <button onClick={() => send({ op: 'save' })} title={state.saveError} className={state.saveError && 'kg-negative'}>
        {l['menu.save']}{state.saveError && ' ⚠'}</button>
      <button onClick={() => open('options')}>{l['menu.options']}</button>
      <button onClick={() => send({ op: 'reset' })}>{l['menu.reset']}</button>
      <button onClick={() => send({ op: 'wipe' })}>{l['menu.wipe']}</button>
      <button className="kg-store" onClick={() => open('app')}>{l['menu.getTheApp']}</button>
      <External href="https://store.steampowered.com/app/1097410/Kittens_Game/">Steam</External>
      <External href={upstream+'/blob/master/changelog.txt'}>Ver {state.version}</External>
      {state.availableUpdate && <a className="kg-update" target="_blank" rel="noreferrer"
        href={home+'web/changelog.txt'} title={chinese(state.language) ?
          '原版有更新，请等待插件验证并升级引擎' : 'Upstream update available. The plugin stays on its verified engine until updated.'}>
        {chinese(state.language) ? '原版更新' : 'Game update'} {state.availableUpdate.version}.r{state.availableUpdate.revision}
      </a>}
    </Links></div>
  </header>
}

function BatchSize({ value, change }) {
  const field = useRef(null), shared = useRef(value)
  const pending = useRef(0), editing = useRef(false)
  const sync = useCallback(() => {
    if (field.current && !editing.current && !pending.current) field.current.value = String(shared.current)
  }, [])
  useEffect(() => { shared.current = value; sync() }, [value,sync])
  return <input ref={field} type="number" min="1" max="9999" defaultValue={value}
    onBlur={() => { editing.current = false; sync() }}
    onInput={event => {
      const input = event.currentTarget
      editing.current = input === input.ownerDocument.activeElement
      const next = Math.max(1, Math.min(9999, Number(input.value)))
      if (input.value !== String(next)) input.value = String(next)
      pending.current++
      const done = () => { pending.current--; sync() }
      // A reply for an older keystroke must not replace an in-progress edit.
      change(next).then(done,done)
    }}/>
}

function Options({ theme, setHostTheme, close, cancel }) {
  const { state, send } = useContext(Game)
  const [mode, setMode] = useState('')
  const [save, setSave] = useState('')
  const [approval, setApproval] = useState()
  const confirmed = approval?.generation === state.generation && approval?.revision === state.revision
  const pendingFile = useRef(null)
  const [fileState, setFileState] = useState('')
  const [copy, setCopy] = useState('')
  const [filename, setFilename] = useState('')
  const [loadingLanguage, setLoadingLanguage] = useState(false)
  const [language, selectLanguage] = useState(state.language)
  useEffect(() => selectLanguage(state.language), [state.language])
  const opts = state.options
  const l = state.labels
  const en = !chinese(state.language)
  const update = (id,value) => send({op:'option',id,value})
  function changeDraft(value) {
    pendingFile.current = null
    setFileState('')
    setApproval()
    setSave(value)
  }
  async function readFile(event) {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = '' // Allow retrying the same path after a read error.
    pendingFile.current = file
    setApproval()
    setFileState('reading')
    try {
      const text = await file.text()
      if (pendingFile.current === file) changeDraft(text)
    } catch {
      if (pendingFile.current === file) {
        pendingFile.current = null
        setFileState('error')
      }
    }
  }
  function exportFilename(result) {
    const name = (result.exportName || opts.exportName || 'Kittens Game').replace(/[<>:"/\\|?*\x00-\x1f]/g,'-')
      .slice(0,180).replace(/[. ]+$/g,'')
    return name + '.txt'
  }
  async function exportGame() {
    const result = await send({op:'export'})
    if (result?.exported) {
      setSave(result.exported)
      setFilename(exportFilename(result))
      setMode('export')
      setCopy('')
    }
  }
  async function downloadGame(event, full) {
    event.preventDefault()
    const result = await send({op:'export'})
    if (!result?.exported) return
    const filename = full ? exportFilename(result) : 'Kittens Game.txt'
    const url = URL.createObjectURL(new Blob([result.exported], {type:'text/plain'}))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  async function changeLanguage(language) {
    setLoadingLanguage(true)
    try { await send({op:'language',language}) }
    finally { setLoadingLanguage(false) }
  }
  async function changeTheme(value) {
    if (value === 'host') return setHostTheme(true)
    if (await update('scheme', value)) setHostTheme(false)
  }
  function flags(extra) {
    return <div className="kg-flags">{opts.flags.filter(f => f.extra === extra).map(f =>
      <div key={f.id}>
        <label><input type="checkbox" checked={f.checked} onChange={e => update(f.id, e.target.checked)}/>{f.label}</label>
        {f.tip && <> <span className="kg-help" tabIndex={0} aria-label={f.tip}>(?)</span>
          <span className="kg-tooltip" role="tooltip">{f.tip}</span></>}
      </div>)}</div>
  }
  // Keep the draft in this component while an in-game confirmation takes
  // over the dialog. Never send the import until the user submits it.
  if (state.prompt || state.catchingUp) return null
  const isImport = mode === 'import'
  if (mode) return <Modal title={l['ui.option.' + mode + '.button']} close={() => {
    changeDraft('')
    setMode('')
  }}>
    {isImport && <p>{l['ui.option.import.warning']}</p>}
    <textarea aria-label={mode} autoFocus readOnly={!isImport} value={save} spellCheck={false}
      onFocus={event => { if (!isImport) event.target.select() }}
      onChange={e => changeDraft(e.target.value)}/>
    {isImport ? <>
      <input type="file" accept=".txt,.json,.sav" onChange={readFile}/>
      {fileState === 'error' && <p role="alert">{en ? 'Could not read the file. The text above is unchanged.' : '无法读取文件，已保留上方的内容。'}</p>}
      <p><label><input type="checkbox" disabled={!save.trim() || fileState === 'reading'} checked={confirmed}
        onChange={e => setApproval(e.target.checked ? {generation:state.generation,revision:state.revision} : undefined)}/>
        {en ? 'Replace the plugin save after making a backup' : '备份并替换插件当前存档'}</label></p>
      <button className="kg-standard" disabled={!confirmed}
        onClick={async () => {
          if (await send({op:'import',save,confirmed:true,localRevision:approval.revision})) cancel()
        }}>{l['ui.option.import.button']}</button>
    </> : <div className="kg-actions">
      <button className="kg-standard" onClick={async () => {
        try { await navigator.clipboard.writeText(save); setCopy('✓') }
        catch { setCopy(en ? 'Select the text to copy' : '请选中文字复制') }
      }}>{en ? 'Copy' : '复制'} {copy}</button>
      <a download="Kittens Game.txt" href="#" onClick={e => downloadGame(e,false)}>
        {l['ui.option.export.simple.file']}</a>
      <a download={filename} href="#" onClick={e => downloadGame(e,true)}>
        {l['ui.option.export.full.file']}</a>
    </div>}
  </Modal>
  return <Modal title={l['menu.options']} close={close} cancel={cancel}>
    {opts && <>
      <div className="kg-settings">
        <label>{l['ui.option.language']} <select value={language} disabled={loadingLanguage}
          onChange={e => selectLanguage(e.target.value)}>
          {opts.languages.map(locale => <option key={locale.id} value={locale.id}>{locale.label}</option>)}
        </select>{language !== state.language && <button type="button" className="kg-standard" disabled={loadingLanguage}
          title={en ? 'Reload the last save' : '重新载入上次存档'}
          onClick={() => changeLanguage(language)}>{l['ui.option.language.apply']}</button>}</label>
        <label className="kg-scheme" title={l['ui.option.scheme.tip']}>{l['ui.option.scheme']}
          <select value={theme} onChange={e => changeTheme(e.target.value)}>
          <option value="host">DSH</option>
          {opts.schemes.map(scheme => <option key={scheme.id} disabled={!scheme.unlocked}
            value={scheme.id}>{scheme.label}{!scheme.unlocked && (en ? ' (locked)' : '（未解锁）')}</option>)}
        </select></label>
        <label>{l['ui.option.notation']} <select value={opts.notation} onChange={e => update('notation', e.target.value)}>
          {opts.notations.map(n => <option key={n} value={n}>{opts.notationNames[n]}</option>)}
        </select></label>
      </div>
      {loadingLanguage ? <div role="status">{en ? 'Preparing language…' : '正在准备语言……'}</div> :
        language !== state.language && <div role="status" className="kg-muted">
          {!en && <div>切换语言会重新载入上次存档。请先保存，以免丢失最近的进度。</div>}
          {(en || language === 'en') && <div lang="en">Changing language reloads your last save. Save first to keep recent progress.</div>}
        </div>}
      {flags(false)}
      <details><summary>{l['ui.option.more']}</summary>
        {flags(true)}
        <div><label><BatchSize value={opts.batchSize} change={n => update('batchSize',n)}/> {l['ui.option.batch.size']}</label></div>
        <div><button className="kg-relock" onClick={() => update('relockSchemes',true)}>{l['ui.option.scheme.relock']}</button></div>
        {typeof opts.onlineBulletin === 'boolean' && <label data-game-ui-only="">
          <input type="checkbox" checked={opts.onlineBulletin} onChange={e => update('onlineBulletin',e.target.checked)}/>
          {en ? 'Sync the official bulletin for the Silent Hills badge (anonymous read from kittensgame.com)'
            : '同步官网公告，用于判定 Silent Hills 徽章（匿名读取 kittensgame.com）'}
        </label>}
        <p className="kg-muted">{en ? 'The plugin runs in a background Worker. Game telemetry is disabled.' :
          '插件使用独立后台线程运行，游戏遥测已关闭。'}</p>
      </details>
      <div className="kg-actions">
        <button className="kg-standard" onClick={exportGame}>{l['ui.option.export.button']}</button>
        <button className="kg-standard" onClick={() => { setSave(''); setMode('import') }}>{l['ui.option.import.button']}</button>
        <small>{state.lastSaved ? new Date(state.lastSaved).toLocaleString() : ''}</small>
      </div>
      <small>KG {state.version} · {en ? 'Local plugin save' : '插件独立存档'}</small>
    </>}
  </Modal>
}

function Prompt() {
  const { state, send } = useContext(Game)
  const p = state.prompt
  const [text, setText] = useState(p.input ? p.text : '')
  const input = useRef(null)
  const answer = accept => send({op:'answer', id:p.id, accept, text})
  const en = !chinese(state.language)
  return <Modal title={p.title || 'Kittens Game'} close={() => answer(false)} textInput={input}>
    {p.input ? <input ref={input} value={text} onKeyDown={e => {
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
      <button data-game-ui-only="" onClick={() => review(false)}>{chinese(state.language) ? '驳回' : 'Reject'}</button>
      <button onClick={() => review(true)}>{chinese(state.language) ? '执行一次' : 'Run once'}</button>
    </div>
  </div>
}

export function GamePanel({ request, css }) {
  const session = useSession(request)
  const { state, changeView, send, error, clearError } = session
  const host = useRef(null)
  const [hostTheme, setHostTheme] = usePreference('hostTheme', true)
  const activeTheme = hostTheme ? 'host' : state?.scheme || 'default'
  const palette = useHostPalette(host,activeTheme === 'host')
  const [modal, open] = useState('')
  const [centered, center] = usePreference('centered', false)
  const [target, setTarget] = useState()
  const tooltip = useRef(null)
  const pointer = useRef(null)
  const setTooltip = useCallback(next => {
    tooltip.current = next
    setTarget(next)
  }, [])
  useEffect(() => {
    open('')
    setTooltip(null)
  },[state?.pageGeneration,setTooltip])
  const selectTab = useCallback(tab => {
    setTooltip(null)
    changeView({ tab, focus:'', totals:false })
  }, [changeView,setTooltip])
  const blocked = !!(state?.prompt || state?.catchingUp)
  useGameKeys(host, state?.tabs, session.view.tab || state?.tab, blocked || target?.reader || modal, selectTab)
  useEffect(() => {
    const root = host.current
    if (!target || !root) return
    const onKey = event => {
      if (event.key === 'Shift' && !event.repeat) changeView({totals:event.shiftKey})
    }
    const clear = () => {
      if (tooltip.current !== target) return
      setTooltip(null)
      changeView({focus:'',totals:false})
    }
    // Filtering or collapsing a section can detach the owner without a
    // mouse-leave event, even when the engine still has its details cached.
    const ownerRemoved = () => { if (!root.contains(target.owner)) clear() }
    const observer = new MutationObserver(ownerRemoved)
    observer.observe(root,{childList:true,subtree:true})
    ownerRemoved()
    window.addEventListener('keydown',onKey)
    window.addEventListener('keyup',onKey)
    if (!target.reader) window.addEventListener('blur',clear)
    return () => {
      observer.disconnect()
      window.removeEventListener('keydown',onKey)
      window.removeEventListener('keyup',onKey)
      window.removeEventListener('blur',clear)
    }
  },[target,changeView,setTooltip])
  function dialog(name, rerender = true) {
    setTooltip(null)
    const closeOptions = rerender && modal === 'options' && !name
    changeView({ options: name === 'options', focus: '', totals:false }, closeOptions)
    open(name)
  }
  const endTooltip = useCallback(() => {
    setTooltip(null)
    changeView({focus:'',totals:false})
  },[changeView,setTooltip])
  const endReader = useCallback(() => {
    const anchor = tooltip.current?.owner
    endTooltip()
    // Focus is no longer trapped in the native dialog. A keyboard reader
    // must resume at the exact resource/action, not the top of the panel.
    if (anchor?.isConnected && anchor.tabIndex >= 0) anchor.focus({preventScroll:true})
  },[endTooltip])
  const showTooltip = useCallback((event, id, canRead, reader = false) => {
    if (tooltip.current?.reader && !reader) return
    const hovered = event.type === 'mouseenter'
    if (hovered) pointer.current = [event.clientX,event.clientY]
    setTooltip({ id, owner:event.currentTarget, reader, canRead, hovered })
    changeView({ focus: id, totals:!!event.shiftKey })
  },[changeView,setTooltip])
  const readDetails = useCallback((id,event) => {
    event.preventDefault()
    event.stopPropagation()
    showTooltip(event,id,true,true)
  },[showTooltip])
  const hover = useCallback((id, canRead = false) => {
    const show = event => showTooltip(event,id,canRead)
    function hide(event) {
      if (tooltip.current?.reader || tooltip.current?.owner !== event.currentTarget ||
          event.relatedTarget?.nodeType && event.currentTarget.contains(event.relatedTarget)) return
      endTooltip()
    }
    return { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide, ...(canRead && {
      // macOS Ctrl+left-click also emits contextmenu. Don't interrupt the
      // player's modified action or replace the native browser menu.
      onContextMenu:e => {
        if (e.button === 2 && !e.ctrlKey && !e.metaKey && !e.altKey) readDetails(id,e)
      },
      onKeyDown:e => {
        if (e.key !== ' ' && e.code !== 'Space' || e.isComposing || e.nativeEvent.isComposing) return
        e.preventDefault()
        if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
        const preview = host.current?.querySelector('.kg-tooltip')
        // Preserve the normal Space preview → Enter action sequence.
        // Only take keyboard focus when the passive preview is clipped.
        if (preview?.dataset.tipFor === id && preview.querySelector('.kg-tip-hint')) readDetails(id,e)
        else show(e)
      }
    }) }
  }, [showTooltip,readDetails,endTooltip])
  const language = state?.language ?? session.initialLanguage
  const en = !chinese(language)
  const commands = useMemo(() => ({
    act: (id, event, intent) => send({op:'act', id, ...intent, ...modifiers(event)}), hover, readDetails, changeView, selectTab, en
  }), [send, hover, readDetails, changeView, selectTab, en])
  function scrollBoard(event) {
    const current = tooltip.current
    if (!current || current.reader || !event.target.contains?.(current.owner)) return
    const owner = current.owner
    const doc = owner.ownerDocument
    if (current.hovered && pointer.current) {
      // A scroll notification can arrive after the first mouseenter, even
      // though the pointer really is still on the revealed control.
      if (owner.contains(doc.elementFromPoint(...pointer.current))) {
        setTooltip({...current})
        return
      }
    } else if (owner.contains(doc.activeElement)) {
      const anchor = owner.getBoundingClientRect()
      const scroll = event.target.getBoundingClientRect()
      if (anchor.bottom > scroll.top && anchor.top < scroll.bottom &&
          anchor.right > scroll.left && anchor.left < scroll.right) {
        setTooltip({...current})
        return
      }
    }
    endTooltip()
  }
  return <ThemePalette.Provider value={palette}><Commands.Provider value={commands}><Game.Provider value={{...session, ...commands}}>
    <style>{css+'\n'+paletteCSS}</style>
    <div className="kg-root" data-theme={activeTheme} data-hide-background={state?.hideBackground}
      lang={language === 'zht' ? 'zh-Hant' : language === 'br' ? 'pt-BR' : language === 'cz' ? 'cs' : language}
      ref={host}
      onKeyDownCapture={webControlKeys}
      onMouseMoveCapture={e => { pointer.current = [e.clientX,e.clientY] }}
      onClickCapture={state && !blocked ? session.countClick : undefined}>
      {!state ? <Connecting/> : <>
        <Header open={dialog} cloud={modal === 'cloud' && !blocked}/>
        <div className="kg-board" data-centered={centered} onScrollCapture={scrollBoard}>
          <Resources/><React.Fragment key={state.pageGeneration}><Main/><Log centered={centered} center={center}/></React.Fragment>
        </div>
        <footer><Links>
          {state.automation && <button data-game-ui-only="" className={state.automation.pending && 'kg-pending'}
            title={state.automation.pending} onClick={() => dialog('automation')}>Agent</button>}
          <External href="https://wiki.kittensgame.com/">wiki</External>
          <External href="https://discord.gg/2arBf9K">Discord</External>
          <button onClick={() => dialog('credits')}>credits</button>
        </Links></footer>
        {state.proposal && !blocked && <Proposal/>}
        {!modal && <Tooltip target={target} host={host}/>}
        {!modal && !blocked && target?.reader && <Modal title={chinese(state.language) ? '完整说明' : 'Full details'}
          visualOnly close={endReader}><TooltipReader id={target.id}/></Modal>}
        {modal === 'options' && <Options theme={activeTheme} setHostTheme={setHostTheme} close={() => dialog('')} cancel={() => dialog('', false)}/>}
        {state.prompt ? <Prompt key={state.prompt.id}/> :
          state.catchingUp ? <Modal title={en ? 'Catching up…' : '正在补算进度…'}>
            <span role="status">{en ? state.catchingUp+' ticks remaining' : '剩余 '+state.catchingUp+' 步'}</span>
          </Modal> :
          modal === 'automation' ? state.automation && <Automation key={state.generation} close={() => dialog('')}/> :
          modal && modal !== 'cloud' && modal !== 'options' && <Modal title={modal === 'app' ? state.labels['menu.getTheApp'] : 'Kittens Game'} close={() => dialog('')}>
            {modal === 'app' ? <Links>
              <External href="https://play.google.com/store/apps/details?id=com.nuclearunicorn.kittensgame">Android</External>
              <External href="https://itunes.apple.com/us/app/kittens-game/id1198099725">iOS</External>
              <External href="https://store.steampowered.com/app/1097410/Kittens_Game/">Steam</External>
            </Links> : <>
              <p>Kittens Game © <External href={home}>bloodrizer</External> &amp; contributors</p>
              <p><External href={upstream+'/blob/master/index.html#L473-L538'}>Credits</External> · <External href={upstream+'/blob/master/license.txt'}>Wet Paws License</External></p>
              <p>dsh-kittens-game · {chinese(state.language) ? '非官方本地插件' : 'Unofficial local plugin'}</p>
            </>}
          </Modal>}
        {error && !modal && !blocked && <div role="alert" className="kg-error">{error}<button aria-label={en ? 'Dismiss error' : '关闭错误提示'} onClick={clearError}>×</button></div>}
      </>}
    </div>
  </Game.Provider></Commands.Provider></ThemePalette.Provider>
}
