import React, { memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { modifiers } from './useSession.js'
import { usePreference, webEnter } from './navigation.js'
import { Awards, Census, Statistics } from './Records.jsx'
import { ThemePalette } from './theme.js'

export const Game = React.createContext(null)
export const Commands = React.createContext(null)

const intent = ({checked, quantity, selection, stage}) => ({
  ...(checked !== undefined && {checked:!checked}),
  ...(quantity !== undefined && {quantity}), ...(selection !== undefined && {selection}),
  ...(stage !== undefined && {stage})
})

export function Modal({ title, close, cancel = close, visualOnly, textInput, children, className = '', actions, iconClose }) {
  const { state, error, clearError, en } = useContext(Game)
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    // React's autoFocus runs while the dialog is still closed.
    if (textInput?.current) {
      textInput.current.focus()
      textInput.current.select()
    }
    return () => dialog.close()
  }, [textInput])
  const dismiss = fn => {
    if (visualOnly) ref.current?.close()
    fn()
  }
  const closeLabel = state.labels['ui.close']
  return <dialog ref={ref} className={('kg-modal '+className).trim()} data-game-ui-only={visualOnly ? '' : undefined}
    onCancel={e => { e.preventDefault(); if (cancel) dismiss(cancel) }} aria-label={title}>
    <div className="kg-modal-heading">
      <strong tabIndex={iconClose ? -1 : undefined}>{title}</strong>
      {actions}
      {close && <button className={iconClose ? 'kg-close' : undefined} onClick={() => dismiss(close)} aria-label={closeLabel}>
        {iconClose ? <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
          <path d="M3 3l12 12M15 3L3 15" fill="none" stroke="currentColor" strokeWidth="1.3"/>
        </svg> : closeLabel}
      </button>}
    </div>
    {children}
    {error && <div role="alert" className="kg-negative">{error} <button aria-label={en ? 'Dismiss error' : '关闭错误提示'} onClick={clearError}>×</button></div>}
  </dialog>
}

export function Links({ children, separator = ' | ', wrap = false }) {
  const Item = wrap ? 'span' : React.Fragment
  return React.Children.toArray(children).map((child, i) =>
    <Item key={child.key || i}>{i > 0 && <span className="kg-sep">{separator}</span>}{child}</Item>)
}

export function External({ href, children }) {
  return <a href={href} target="_blank" rel="noreferrer">{children}</a>
}

export function Prices({ prices }) {
  return prices?.map((p, i) => <div className={'kg-pair' + (p.missing ? ' kg-missing' : '')}
    key={i} style={{ paddingInlineStart: (p.indent || 0) * 12 }}>
    <span>{p.name}</span><span>{p.limited && '⚠ '}{p.display}</span>
  </div>)
}

function tipData(state, id) {
  if (state.detail?.id === id) return { detail:state.detail }
  if (state.queue?.tip?.id === id) return { current:state.queue.tip }
  const item = state.sections.flatMap(s => s.items).find(x => x.id === id || x.sell?.id === id)
  if (item) return { current:item.sell?.id === id ? item.sell : item }
}

export function TooltipReader({ id }) {
  const { state } = useContext(Game)
  let data = tipData(state,id)
  // A resource with no production has no breakdown, even after a full read.
  if (!data && id.startsWith('resource:')) {
    const name = id.slice('resource:'.length)
    const row = state.main.find(r => r.id === name) || state.crafts.find(r => r.id === name)
    if (row) data = {detail:{title:row.label, summary:row.display + (row.cap ? ' / ' + row.cap : ''), lines:[]}}
  }
  const en = !['zh','zht'].includes(state.language)
  return data ? <div className="kg-tip-reader"><TipContent {...data} en={en}/></div> :
    <p role="status">{en ? 'Loading details…' : '正在加载说明……'}</p>
}

export function Tooltip({ target, host }) {
  const { state } = useContext(Game)
  const owner = target?.owner
  const reader = !!target?.reader
  const [, measure] = useState(0)
  useLayoutEffect(() => {
    if (!owner || reader || !host.current) return
    const observer = new ResizeObserver(() => measure(v=>v+1))
    observer.observe(host.current)
    observer.observe(owner.closest('.kg-action') || owner)
    return () => observer.disconnect()
  }, [owner, reader, host])
  if (!owner || reader || !host.current?.contains(owner) || state.prompt) return null
  const data = tipData(state,target.id)
  if (!data) return null
  const box = host.current.getBoundingClientRect()
  const anchor = (owner.closest('.kg-action') || owner).getBoundingClientRect()
  const rightSpace = box.right - anchor.right - 12
  const leftSpace = anchor.left - box.left - 12
  const onRight = rightSpace >= 292 || rightSpace >= leftSpace
  let width = Math.max(1, Math.min(292, Math.max(rightSpace, leftSpace), box.width - 12))
  let left = onRight ? anchor.right - box.left + 6 : anchor.left - box.left - width - 6
  let top = anchor.top - box.top
  if (state.rightTip) {
    const log = host.current.querySelector('.kg-log')?.getBoundingClientRect()
    if (log) {
      // The log becomes too narrow to fit long explanations in small DSH
      // panes. Anchor the edge here, not the width of the text.
      width = Math.min(292, box.width - 12)
      left = log.right - box.left - width - 6
      top = log.top - box.top + 68
    }
  }
  const en = !['zh','zht'].includes(state.language)
  // Translate by the actual tooltip height, including prices received after
  // the initial hover, so even a bottom-row tooltip stays inside the panel.
  const style = {
    width, left: Math.max(6, Math.min(left, box.width - width - 6)),
    top: 6, transform: `translateY(clamp(0px, ${top - 6}px, calc(${box.height - 12}px - 100%)))`
  }
  return <FloatingTip id={target.id} style={style} canRead={target.canRead} en={en} data={data}/>
}

function FloatingTip({id, style, canRead, en, data}) {
  const tip = useRef(null)
  const content = useRef(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    if (!canRead) return
    const box = tip.current
    const body = content.current
    const check = () => setClipped(body.offsetHeight > box.clientHeight - 11)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(body)
    observer.observe(box)
    return () => observer.disconnect()
  }, [canRead])
  return <div ref={tip} className="kg-tooltip" role="tooltip" style={style} data-tip-for={id}>
    <div ref={content}><TipContent en={en} {...data}/></div>
    {canRead && clipped && <div className="kg-tip-hint">
      <span className="kg-tip-desktop">{en ? 'Space or right-click for full details' : '按空格或右键查看完整说明'}</span>
      <span className="kg-tip-touch">{id.startsWith('resource:') ? (en ? 'Tap the resource name for full details' : '点资源名查看完整说明') :
        (en ? 'Tap ⓘ for full details' : '点 ⓘ 查看完整说明')}</span>
    </div>}
  </div>
}

function TipContent({ detail, current, en }) {
  return detail ? <>
      {(detail.title || detail.summary) && <div className="kg-pair"><b>{detail.title}</b><span>{detail.summary}{detail.fill && ' (' + detail.fill + ')'}</span></div>}
      {detail.rate && <div className="kg-net">{detail.rate}</div>}
      {!!detail.lines.length && <div className="kg-rule">{detail.lines.map((line,i) =>
        <div key={i} className="kg-pair" style={{paddingLeft: (line.depth || 0)*10}}>
          <span>{!!line.depth && '↳ '}{line.label}</span>
          <span className={line.missing || line.value.startsWith('-') ? 'kg-negative' : ''}>{line.value}</span>
        </div>)}</div>}
      {detail.note && <div className="kg-rule">{detail.note}</div>}
    </> : <>
      {current.heading && <div className="kg-tip-title">{current.heading}</div>}
      <div className="kg-tip-title">{current.description || current.label}</div>
      {current.automation && <div className="kg-tip-title"><small>{current.automation}</small></div>}
      {!!current.prices.length && <div className="kg-rule"><Prices prices={current.prices} /></div>}
      {!!current.effects?.length && <div className="kg-rule kg-effects">{current.effects.map(([name,value], i) =>
        <div className="kg-pair" key={i}><span>{name}</span><span>{value}</span></div>)}</div>}
      {current.totals !== undefined && <div className="kg-tip-title" data-totals={current.totals}><small>
        {current.totals ? (en ? 'Total effects' : '总效果') : (en ? 'Hold Shift for total effects' : '按住 Shift 查看总效果')}
      </small></div>}
      {current.hints && <div className="kg-rule">{current.hints.map((line,i) => <div key={i}>{line}</div>)}</div>}
      {current.flavor && <div className="kg-flavor">{current.flavor}</div>}
    </>
}

function SideGroup({ group, target, stage, en }) {
  const { act, hover } = useContext(Commands)
  const root = useRef(null)
  const toggle = useRef(null)
  const focusOption = useRef(false)
  const menuId = useId()
  const [open, setOpen] = useState(false)
  const [pointer, setPointer] = useState(false)
  const multi = group.length > 1
  const shown = multi && (open || pointer)
  function restoreFocus() {
    const visibleToggle = toggle.current?.getClientRects().length
    ;(visibleToggle ? toggle.current : root.current?.querySelector('button'))?.focus({preventScroll:true})
  }
  useLayoutEffect(() => {
    if (!shown) return
    const el = root.current
    const frame = el.closest('.kg-frame')
    const menu = el.querySelector('.kg-more')
    const box = el.getBoundingClientRect()
    const area = frame.getBoundingClientRect()
    const below = area.bottom - box.bottom - 1
    const above = box.top - area.top - 1
    const flip = below < menu.scrollHeight + 2 && above > below
    el.dataset.above = flip
    menu.style.maxHeight = Math.max(30,flip ? above : below) + 'px'
    if (open && focusOption.current) {
      focusOption.current = false
      menu.querySelector('button:enabled')?.focus({preventScroll:true})
    }
    // A moved/hidden anchor must not leave a logically opened but
    // unreachable menu behind, including a DSH pane resize without a
    // browser-window resize and a scroll while the game is paused.
    const dismiss = () => {
      if (menu.contains(el.ownerDocument.activeElement)) restoreFocus()
      setOpen(false)
      setPointer(false)
    }
    const observer = new ResizeObserver(() => {
      const now = frame.getBoundingClientRect()
      if (now.width !== area.width || now.height !== area.height) dismiss()
    })
    observer.observe(frame)
    frame.addEventListener('scroll',dismiss)
    return () => {
      observer.disconnect()
      frame.removeEventListener('scroll',dismiss)
    }
  }, [multi,open,pointer,shown])
  useEffect(() => {
    if (!open) return
    const el = root.current
    const closeOutside = event => {
      if (!el.contains(event.target)) setOpen(false)
    }
    el.ownerDocument.addEventListener('pointerdown',closeOutside)
    return () => el.ownerDocument.removeEventListener('pointerdown',closeOutside)
  }, [open])
  function choose(link, event) {
    if (open) {
      setOpen(false)
      if (event.detail === 0 && link !== group[0]) restoreFocus()
    }
    act(link.id, event, intent({...link,stage}))
  }
  const option = link => <button key={link.id} data-link={link.id} data-style={link.style} disabled={link.disabled} title={link.tip}
    aria-pressed={link.checked} onClick={e => choose(link,e)}>{link.label}</button>
  const tip = hover(target)
  return <div ref={root} className="kg-side-links" {...tip}
    data-open={shown || undefined}
    onPointerEnter={event => {
      if (multi && event.pointerType !== 'touch') setPointer(true)
    }} onPointerLeave={() => setPointer(false)} onPointerCancel={() => setPointer(false)}
    onBlur={event => {
      tip.onBlur(event)
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}
    onKeyDown={event => {
      if (!multi || event.isComposing || event.nativeEvent.isComposing) return
      if (shown && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        setPointer(false)
        restoreFocus()
      } else if (event.key === 'ArrowDown' && !event.target.closest('.kg-more') &&
          !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault()
        if (open) root.current.querySelector('.kg-more button:enabled')?.focus({preventScroll:true})
        else {
          focusOption.current = true
          setOpen(true)
        }
      }
    }}>
    {option(group[0])}
    {multi && <>
      <button type="button" ref={toggle} className="kg-more-toggle" data-web-keys="native" data-game-ui-only=""
        aria-controls={menuId} aria-expanded={shown} aria-label={(en ? 'More actions: ' : '更多操作：') + group[0].label}
        onClick={() => {
          if (shown) {
            setOpen(false)
            setPointer(false)
          } else setOpen(true)
        }}><span aria-hidden="true">⌄</span></button>
      <div id={menuId} className="kg-more">{group.slice(1).map(option)}</div>
    </>}
  </div>
}

function SideLinks({ links, parent, stage }) {
  const { en } = useContext(Commands)
  const sets = new Map()
  for (const link of links) {
    const type = link.group || link.id
    if (!sets.has(type)) sets.set(type, [])
    sets.get(type).push(link)
  }
  return Array.from(sets, ([id, group]) => <SideGroup key={id} group={group} stage={stage} en={en}
    target={id === parent + '/sell' ? id : parent}/>)
}

const ActionButton = memo(function ActionButton({ item }) {
  const { act, hover, readDetails, changeView, en } = useContext(Commands)
  function activate(event) {
    if (item.enabled) act(item.id, event, intent(item))
    // Web rebuilds the tab even when a stackable purchase is unavailable.
    else if (item.refreshTab) changeView({tab:item.refreshTab})
  }
  return <div data-activity={item.activity} data-small={item.small} className={'kg-action' + (item.enabled ? '' : ' kg-disabled') + (item.limited ? ' kg-limited' : '')}>
    <button className="kg-buy" aria-disabled={!item.enabled} aria-pressed={item.checked ?? item.selected} data-action={item.id} {...hover(item.id,true)}
      onClick={activate} onKeyPress={webEnter(activate)}>
      {item.upgrade ? <><b className="kg-positive">{item.upgrade}</b> {item.label.slice(item.upgrade.length).trim()}</> :
        item.warning && item.label.endsWith(item.warning) ? <>{item.label.slice(0,-item.warning.length)} <span className="kg-negative">{item.warning}</span></> : item.label}
    </button>
    <button type="button" className="kg-action-detail" data-game-ui-only="" aria-haspopup="dialog"
      aria-label={(en ? 'Full details: ' : '完整说明：') + item.label} onClick={e => readDetails(item.id,e)}>
      <span aria-hidden="true">ⓘ</span>
    </button>
    {!!item.links.length && <div className="kg-side" data-web-keys="link"><SideLinks parent={item.id} links={item.links} stage={item.stage}/></div>}
  </div>
})

function Loadouts({ section, act }) {
  const links = section.items.filter(i => ['loadout:new','loadout:defaults','loadout:clear'].includes(i.id))
  const link = item => item && <button key={item.id} data-web-keys="link" data-action={item.id}
    aria-pressed={item.checked} onClick={e => act(item.id,e,intent(item))}>{item.label}</button>
  return <div className="kg-loadouts" data-section={section.id}>
    <div className="kg-loadout-head">{section.title}{link(links[0])}</div>
    <div className="kg-loadout-links">{links.slice(1).map(link)}</div>
    <div className="kg-buttons kg-single">
      {section.items.filter(i => !links.includes(i)).map(item => <ActionButton key={item.id} item={item}/>)}
    </div>
  </div>
}

const Section = memo(function Section({ section, group, tab, labels, collapsed, toggle, loadouts }) {
  const { act, changeView } = useContext(Commands)
  const { title, note, items, toggles, rows, census, terms, meters, tables } = section
  if (tab === 'Stats') return <Statistics section={section}/>
  const multi = tab === 'Bonfire' && ['all','iw'].includes(group)
  const before = ['upgrades','missions'].includes(section.id)
  const flags = !!toggles?.length && <div className="kg-toggles">{toggles.map(toggle =>
    <label key={toggle.id}><input type="checkbox" checked={toggle.checked}
      onChange={e => act(toggle.id,e,{checked:e.target.checked})}/>{toggle.label}</label>)}</div>
  const status = section.race && title.startsWith(section.race) && title.slice(section.race.length).trim()
  const ordered = terms ? items.slice().sort((a,b) => {
    const priority = item => ['feedBtn','tradeBtn','embassyButton','autoPinnedButton','buyBcoin','sellBcoin','crashBcoin'].indexOf(item.id.split(':')[0])
    return priority(a)-priority(b)
  }) : items
  const toggleSection = () => toggle([section],!collapsed)
  function filter(item) {
    if (tab !== 'Bonfire' || !item.groups) return tab !== 'Bonfire' || ['all','iw','available','allEnabled','togglable'].includes(group)
    switch (group) {
      case 'all': return true
      case 'iw': return item.groups.some(g => g !== 'population')
      case 'available': return !!item.filters?.available
      case 'allEnabled': return !!item.filters?.allEnabled
      case 'togglable': return !!item.filters?.togglable
      default: return item.groups.includes(group)
    }
  }
  return <>
    {before && <div className="kg-before">{section.before}{flags}</div>}
    <section className={title ? 'kg-section' : 'kg-plain'} data-section={section.id}>
    {title && <button className="kg-heading" data-web-keys="link" aria-expanded={!collapsed} onClick={toggleSection} onKeyPress={webEnter(toggleSection)}>
      <span>{status ? <>{section.race} <small>({status})</small></> : title}</span><span>{collapsed ? '+' : '−'}</span>
    </button>}
    {!collapsed && <>
      {!before && flags}
      {loadouts && <Loadouts section={loadouts} act={act}/>}
      {note && !census && <div className="kg-note" title={section.noteTip || undefined}
        tabIndex={section.noteTip ? 0 : undefined}>{note}{section.noteTip && <span className="kg-help" aria-hidden="true">?</span>}
        {section.stars && <span className="kg-stars"> {section.stars}</span>}</div>}
      {meters && <div className="kg-note" title={section.hint}>{meters.map(m =>
        <div key={m.label}>{m.label} <span className={m.warning ? 'kg-negative' : ''}>{m.value}</span> ({m.time})</div>)}</div>}
      {!!tables?.length && <div className="kg-materials">{tables.map(table => <div key={table.title}>
        <b>{table.title}</b>{table.rows.map(([name,amount]) =>
          <div key={name} className="kg-pair"><span>{name}</span><span>{amount}</span></div>)}
      </div>)}</div>}
      {terms && <div className="kg-terms">{terms.map((line,i) => {
        const offer = section.offers[i - terms.length + section.offers.length]
        return <div key={i} title={section.quote?.line === i ? section.quote.value : undefined}>
          {offer?.amount ? <><span data-type={offer.type}>{offer.prefix}</span>{offer.resource} <small>({offer.amount})</small></> : line}
        </div>
      })}</div>}
      {!!items.length && <div className={'kg-buttons' + (multi && !terms ? '' : ' kg-single')}>
        {ordered.filter(filter).map(item => <ActionButton key={item.id} item={item}/>)}
      </div>}
      {census ? <Census section={section} act={act} changeView={changeView} labels={labels}/> :
        tab === 'Achievements' ? <Awards rows={rows}/> :
        rows?.map((row,i) => <div key={row.id || i} className="kg-data"><span>{row.label}</span><span>{row.value}</span></div>)}
    </>}
    </section>
  </>
})

export function Main() {
  const { state } = useContext(Game)
  return <Panel tab={state.tab} tabs={state.tabs} sections={state.sections} groups={state.groups} labels={state.labels}/>
}

// Only a remount of this same game page and tab should resume its scroll.
let lastFrame
const Panel = memo(function Panel(state) {
  const { selectTab, act, changeView, en } = useContext(Commands)
  const { view, state:{pageGeneration} } = useContext(Game)
  const frame = useRef(null)
  useLayoutEffect(() => {
    const node = frame.current
    if (lastFrame && lastFrame.page === pageGeneration && lastFrame.tab === state.tab) node.scrollTop = lastFrame.top
    return () => { lastFrame = {page:pageGeneration,tab:state.tab,top:node.scrollTop} }
  },[pageGeneration,state.tab])
  const [closed, setClosed] = usePreference('panels', {})
  const toggle = React.useCallback((sections, collapse) => {
    if (state.tab === 'Trade') {
      for (const section of sections) {
        if (section.collapseAction && collapse !== !!section.collapsed) act(section.collapseAction,undefined,{checked:collapse})
      }
      return
    }
    const next = {...closed}
    for (const section of sections) {
      const key = state.tab + '/' + section.id
      if (collapse !== !!section.collapsed) next[key] = collapse
      else delete next[key]
    }
    setClosed(next)
  }, [closed, setClosed, state.tab, act])
  const allRaces = collapse => act(collapse ? 'trade:collapseAll' : 'trade:expandAll')
  const group = state.groups.some(g => g.id === view.group) ? view.group : 'all'
  return <div className="kg-middle">
    <nav className="kg-tabs" data-web-keys="link" aria-label={en ? 'Game' : '游戏'}>
      <Links wrap>{state.tabs.map(tab =>
        <button key={tab.id} aria-pressed={state.tab === tab.id}
          data-tab={tab.id} data-leader-trait={tab.leaderTrait || undefined} title={tab.leaderTip || undefined}
          className={tab.leaderTrait ? 'traitLeaderBonus ' + tab.leaderTrait : undefined}
          onClick={() => selectTab(tab.id)}>
          {tab.warning && tab.label.endsWith(tab.warning) ?
            <>{tab.label.slice(0,-tab.warning.length)} <b className="kg-negative">{tab.warning}</b></> : tab.label}
        </button>)}</Links>
    </nav>
    <div key={state.tab} ref={frame} className="kg-frame">
      {state.tab === 'Trade' && <div className="kg-expand" data-web-keys="link">
        <button onClick={() => allRaces(false)}>{state.labels['common.expand.all']}</button>
        <button onClick={() => allRaces(true)}>{state.labels['common.collapse.all']}</button>
      </div>}
      {!!state.groups.length && <nav className="kg-groups" data-web-keys="link">
        <span className="kg-help" tabIndex={0} title={state.labels['mid.buildings.tip']}>?</span>
        <Links wrap separator=" · ">{state.groups.map(g =>
          <button key={g.id} aria-pressed={g.id === group} onClick={() => changeView({group:g.id})}>{g.label}</button>)}</Links>
      </nav>}
      {state.sections.map(section => section.id !== 'loadouts' && <Section tab={state.tab} section={section} group={group} key={section.id}
        labels={state.labels} collapsed={state.tab === 'Trade' ? !!section.collapsed : closed[state.tab+'/'+section.id] ?? !!section.collapsed} toggle={toggle}
        loadouts={section.id === 'jobs' ? state.sections.find(s => s.id === 'loadouts') : null}/>)}
    </div>
  </div>
})

const StockRow = memo(function StockRow({row:r, craft, edit, required}) {
  const {act,hover,readDetails} = useContext(Commands)
  const palette = useContext(ThemePalette)
  // Upstream attaches the resource tooltip to the value cell of craft rows
  // too: it shows engineer output, consumption and depletion predictions.
  const tipId = 'resource:' + r.id
  const focus = hover(tipId,true)
  const setHidden = (e,checked) => act((craft ? 'hideCraft:' : 'hide:') + r.id,e,{checked})
  return <tr data-resource={r.id} data-hidden={r.invisible} data-engineered={r.engineered || undefined}
    className={required ? 'kg-required' : ''}>
    <td className={'kg-res-name kg-' + r.rarity}
      style={r.color ? {'--kg-resource-color':r.color,...palette?.accent('resource',r.color)} : undefined}>
      {edit && <input type="checkbox" aria-label={r.label} checked={!r.hidden} onChange={e => setHidden(e,!e.target.checked)}/>}
      <button data-web-keys="pointer" title={r.label + ' · ' + r.display + (r.cap ? ' / ' + r.cap : '')}
        onClick={e => {
          if (edit || e.ctrlKey || !craft && e.metaKey) setHidden(e,!r.hidden)
          else {
            const src = e.nativeEvent
            const touch = src.pointerType === 'touch' || src.sourceCapabilities?.firesTouchEvents ||
              !src.pointerType && e.detail > 0 && e.currentTarget.ownerDocument.defaultView.matchMedia('(pointer: coarse) and (hover: none)').matches
            if (touch) readDetails(tipId,e)
          }
        }} {...focus}>{r.label}</button>
    </td>
    <td data-special={craft ? undefined : r.special}
      className={craft ? '' : r.full ? 'kg-full' : r.nearFull ? 'kg-near-full' : ''} {...focus}>{r.display}</td>
    {craft ? <td className="kg-quick" data-web-keys="pointer">{r.shortcuts.map(shortcut =>
      <button key={shortcut.id} aria-label={shortcut.title} {...hover(shortcut.id)} onClick={() => act(shortcut.id)}>
        {shortcut.label}
      </button>)}</td> : <>
      <td className="kg-cap" {...focus}>{r.cap && '/' + r.cap}</td>
      <td {...focus} className={r.negative ? 'kg-negative' : r.leaderBonus ? 'kg-leader-rate' : ''}>{r.rate}</td>
      <td {...focus} className={r.weather < 0 ? 'kg-negative' : 'kg-positive'}>
        {r.weather && '[' + (r.weather > 0 ? '+' : '') + r.weather + '%]'}
      </td>
    </>}
  </tr>
})

function Table({ craft = false, zoom, setZoom }) {
  const { state, act, view } = useContext(Game)
  const key = craft ? 'craft' : 'stock'
  const [collapsed, collapse] = usePreference(key+'.closed',false)
  const [edit, setEdit] = useState(false)
  const editTable = () => { setEdit(!edit); collapse(false) }
  const l = state.labels
  const title = l[craft ? 'left.craft' : 'left.resources']
  const current = state.queue?.tip || (view.focus ? state.sections.flatMap(s => s.items).find(i => i.id === view.focus) : null)
  const rows = (craft ? state.crafts : state.main).filter(r => (edit || !r.hidden) && (craft || !r.invisible || state.showHidden))
  return <div className="kg-stock">
    <div data-web-keys="link" className={'kg-stock-tools' + (edit || collapsed ? ' kg-edit' : '')}>
      <button onClick={() => collapse(!collapsed)} title={title} aria-expanded={!collapsed}>{collapsed ? '▸ ' + title : '▾'}</button>
      <span>
        <button title={title} aria-pressed={edit} onClick={editTable} onKeyDown={webEnter(editTable)}>⚙</button>
        {!craft && <span tabIndex={0} className="kg-help" title={l['left.resources.tip']}>?</span>}
      </span>
    </div>
    {!collapsed && <>
      {edit && <div className="kg-font" data-web-keys="pointer">
        <button disabled={zoom >= 1.8} onClick={() => setZoom(Math.min(1.8, zoom + .1))}>{l['left.font.inc']}</button>
        <button disabled={zoom <= .7} onClick={() => setZoom(Math.max(.7, zoom - .1))}>{l['left.font.dec']}</button>
      </div>}
      <table aria-label={title}><tbody>
        {rows.map(r => <StockRow key={r.id} row={r} craft={craft} edit={edit}
          required={!!current?.prices.some(p => p.id === r.id)}/>)}
      </tbody></table>
      {!craft && edit && <label><input type="checkbox" checked={state.showHidden}
        onChange={e => act('toggle:resources',e,{checked:e.target.checked})}/>{l['res.show.hidden']}</label>}
    </>}
  </div>
}

// Small monochrome glyphs drawn for the plugin. No game assets or image requests.
const tradeGlyphs = {
  minerals: 'M1 9 3 5 5 7 6 14H3ZM6 5 9 1 12 5 10 14H7ZM12 9 15 6 14 12 11 14Z',
  iron: 'M1 8 6 3H13L15 8 10 13H2ZM3 8 4 11H9L8 8ZM4 7H8L11 4H7Z',
  wood: 'M2 6 10 2Q15 1 15 9L7 14C3 17-2 9 2 6ZM3 7C.4 8 4 15 6 13S5 6 3 7ZM3 9Q4 7 5.5 11T3 9ZM7 7 12 4 13 5 8 8Z',
  catnip: 'M2 14 5 10 2 9 4 7 1 5 6 4 5 1 9 3 14 1 13 6 15 9 12 9 12 13 8 12 6 11 3 15ZM6 9 7 10 12 4Z',
  titanium: 'M8 1 14 4V12L8 15 2 12V4ZM4 5 8 7 12 5 8 3ZM8 9V13L12 11V7Z',
  coal: 'M1 10 3 6 7 5 9 8 7 13 3 14ZM5 4 8 1 13 3 15 7 10 7 8 4ZM10 8 15 9 13 14 8 14Z',
  uranium: 'M6.5 8a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M1 8a7 7 0 0 1 3.5-6L7 5.8A2.5 2.5 0 0 0 5.5 8ZM15 8a7 7 0 0 0-3.5-6L9 5.8A2.5 2.5 0 0 1 10.5 8ZM4.5 14a7 7 0 0 0 7 0L9 10.3a2.5 2.5 0 0 1-2 0Z',
  ivory: 'M2 2Q6 0 9 2C9 8 10 11 15 14Q4 15 2 2ZM4 3Q5 9 10 12Q6.5 8 6 3Z'
}

function TradeIcons({ trade }) {
  const icons = trade.map(({id}) => id === 'slab' ? 'minerals' : id === 'scaffold' ? 'wood' : id)
    .filter(id => Object.hasOwn(tradeGlyphs,id))
  if (!icons.length) return null
  const label = trade.map(r => r.label).join(' → ')
  return <span className="kg-trade-icons" role="img" aria-label={label} title={label}>
    {icons.map((icon,i) => <React.Fragment key={i}>
      {i > 0 && <span>··</span>}
      <svg data-icon={icon} viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
        <path fillRule="evenodd" d={tradeGlyphs[icon]}/>
      </svg>
    </React.Fragment>)}
  </span>
}

export function Resources() {
  const { state, act } = useContext(Game)
  const [zoom, setZoom] = usePreference('left.zoom', 1)
  const [pinsClosed, setPinsClosed] = usePreference('pins.closed', false)
  const pinned = state.pins.filter(p => p.id.startsWith('pinned:'))
  const quick = state.pins.filter(p => !p.id.startsWith('pinned:'))
  const renderPin = p => <div className="kg-pin" key={p.id}>
    <button data-web-keys="link" data-pin={p.id} aria-pressed={p.selected} onClick={() => act(p.id)}>
      {p.trade && <TradeIcons trade={p.trade}/>}{p.label}
    </button>
  </div>
  return <aside className="kg-resources" style={{'--kg-left-zoom':zoom}}>
    <Table zoom={zoom} setZoom={setZoom}/>
    {state.warning && <p className="kg-negative">{state.labels['general.food.advisor.text']}</p>}
    {quick.map(renderPin)}
    {!!pinned.length && <div className="kg-pins">
      <button className="kg-pins-toggle" aria-expanded={!pinsClosed} onClick={() => setPinsClosed(!pinsClosed)}>
        {pinsClosed ? '▸ ' : '▾ '}{state.labels['left.trade']}
      </button>
      {!pinsClosed && pinned.map(renderPin)}
    </div>}
    {state.workshop && <Table craft zoom={zoom} setZoom={setZoom}/>}
  </aside>
}

function Queue() {
  const { state, view, changeView, send, hover, en } = useContext(Game)
  const q = state.queue
  const source = q.sources.find(s => s.id === view.queueType) ?? q.sources[0]
  const options = useMemo(() => {
    const list = source?.options ?? []
    return q.sorted ? [...list].sort((a,b) => a.label.localeCompare(b.label)) : list
  }, [source,q.sorted])
  // Web keeps the selected position when sorting changes the option order.
  const index = view.queueIndex < options.length ? view.queueIndex : 0
  const option = options[index]
  const enqueue = e => send({ op:'queue', change:'add', type:source.id, id:option.id, stage:option.stage, ...modifiers(e) })
  return <div className="kg-queue">
    <div className="kg-enqueue">
    <select value={source?.id ?? ''} onChange={e => changeView({ queueType:e.target.value, queueIndex:0 })} aria-label={en ? 'Queue type' : '类型'}>
      {q.sources.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
    </select>
    <select value={option ? index : ''} onChange={e => changeView({queueIndex:Number(e.target.value)})} aria-label={en ? 'Queue item' : '项目'}>
      {!option && <option value="">-</option>}
      {options.map((o,i) => <option key={o.id} value={i}>{o.label}</option>)}
    </select>
    <button disabled={!option || q.length >= q.cap} onClick={enqueue}>{state.labels['queue.add']}</button>
    </div>
    <div><label><input type="checkbox" checked={q.sorted} onChange={e => send({ op:'queue', change:'sort', checked:e.target.checked })}/>
      {state.labels['queue.alphabeticalToggle']}</label></div>
    <div className={q.length >= q.cap ? 'kg-negative' : ''}>{q.title}</div>
    {q.items.map((item, i) => <div key={item.token ?? item.focus} className="kg-slot"
      data-queue-slot={item.token} data-limited={item.limited}>
      <span tabIndex={0} {...hover(item.focus)}>{item.label}</span> {item.count || ''}
      {!item.invalid && Object.entries({ remove:'-', drop:'x', down:'↓', up:'↑' }).map(([change, glyph]) =>
        (change === 'up' && !i || change === 'down' && i === q.items.length-1 || change === 'drop' && !item.count)
          ? null : <button key={change} data-web-keys="link" data-change={change}
            aria-label={en ? {remove:'Remove one',drop:'Remove group',down:'Move down',up:'Move up'}[change] :
              {remove:'移除一个',drop:'移除整组',down:'下移',up:'上移'}[change]}
            onClick={() => send({ op:'queue', change, index:i, id:item.id, type:item.type,
              count:item.count, token:item.token })}>[{glyph}]</button>)}
    </div>)}
  </div>
}

function historyRows(messages, fallback) {
  const groups = []
  for (const message of messages) {
    const last = groups.at(-1)
    if (last && last.date === message.date) last.messages.push(message)
    else groups.push({date:message.date, messages:[message]})
  }
  return groups.flatMap(({date,messages}) => [
    // Adding a newer message under the same date should not remount the header.
    {id:'stamp-'+messages.at(-1).id, stamp:true, text:date || fallback}, ...messages
  ])
}

function LogHistory({ messages, limit, label }) {
  const rows = useMemo(() => historyRows(messages,label).slice(0, limit), [messages,label,limit])
  // The original leaves the newest rows unchanged and dims the final 15.
  // Count the rendered date bars as part of the visible history limit.
  const tail = 16
  const fadeStart = limit - tail
  return <div className="kg-entries" role="log" tabIndex={0} aria-label={label}>
    {rows.map((row,i) => {
      const style = i > fadeStart ? {'--kg-log-opacity':Math.max(1/tail,1-(i-fadeStart)/tail)} : undefined
      return row.stamp ? <div key={row.id} className="kg-log-row kg-stamp" style={style}>{row.text}</div> :
        <div key={row.id} className="kg-log-row kg-msg" data-tone={row.type || 'normal'}
          data-bullet={row.bullet} style={style}>{row.text}</div>
    })}
  </div>
}

export function Log({ centered, center }) {
  const { state, send, act, changeView, view, hover } = useContext(Game)
  const palette = useContext(ThemePalette)
  const [filters, setFilters] = useState(false)
  const l = state.labels
  const cal = state.calendar
  return <aside className="kg-log">
    <div className="kg-date">
      <button className="kg-center" aria-pressed={centered} title={!['zh','zht'].includes(state.language) ? 'Toggle centered view' : '切换居中视图'}
        onClick={() => center(!centered)}>{centered ? '◂' : '▸'}</button>
      {cal.glyph && <span {...hover('calendar:cycle')} tabIndex={0} aria-label={cal.cycle}
        style={palette?.accent('cycle',cal.cycleColor) || (cal.cycleColor ? {color:cal.cycleColor} : undefined)}>{cal.glyph} </span>}
      <span {...hover('calendar:date')} tabIndex={0}>{cal.date}</span>
    </div>
    <nav data-web-keys="link">
      <button aria-pressed={!view.queue} onClick={() => changeView({ queue:false })}>{l['ui.log.link']}</button>
      {state.queue && <button aria-pressed={!!view.queue} onClick={() => changeView({ queue:true })}>{l['ui.queue.link']}</button>}
    </nav>
    <div className="kg-observe">{cal.observe && <button data-iron-will={cal.ironWillEvent || undefined}
      title={cal.ironWillEvent ? l['calendar.msg.event'] : undefined} onClick={() => act('observe')}>{l['navbar.observe']}</button>}</div>
    {view.queue && state.queue?.items ? <Queue/> : <div className="kg-log-panel">
      <div className="kg-intro" data-april-fools={!!state.aprilFools}>{state.aprilFools || l['console.intro']}</div>
      <div className="kg-log-links" data-web-keys="link">
        <button onClick={() => send({ op:'clear' })}>{l['ui.clear.log']}</button>
        {!!state.filters.length && <button aria-expanded={filters}
          onClick={() => setFilters(!filters)}>[{filters ? '−' : '+'}] {l['ui.log.filters.block']}</button>}
        <small><button onClick={() => send({ op:'pause', checked:!state.paused })}>{l[state.paused ? 'ui.unpause' : 'ui.pause']}</button>
          {state.undo && <button {...hover('undo')} onClick={() => send({ op:'undo', token:state.undo })}>{l['ui.undo']}</button>}</small>
      </div>
      {filters && !!state.filters.length && <div className="kg-filter-list">{state.filters.map(f =>
        <label key={f.id}><input type="checkbox" checked={f.checked}
          onChange={e => send({ op:'filter', id:f.id, enabled:e.target.checked })}/>{f.label}</label>)}</div>}
      <LogHistory messages={state.messages} limit={state.logLimit} label={l['ui.log.link']}/>
    </div>}
  </aside>
}
