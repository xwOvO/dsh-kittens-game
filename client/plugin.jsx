import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { hostLanguage } from './useSession.js'
import { GamePanel } from './GamePanel.jsx'
import { useHostPalette } from './theme.js'

export const inject = ['slots', 'connection', 'uiConversation']
const id = 'kittens'
let stylesheet

// The chat shortcut also works when an IME reports Backquote as a composition
// key or sends a middle dot. Editable fields and modified shortcuts retain priority.
function GameView({ request, back }) {
  const panel = useRef(null)
  const [css,setCSS] = useState(stylesheet)
  useEffect(() => {
    if (css !== undefined) return
    let mounted = true
    request({op:'stylesheet',after:''}).then(text => {
      if (typeof text === 'string' && text) stylesheet = text
      if (mounted) setCSS(stylesheet || null)
    }, () => { if (mounted) setCSS(null) })
    return () => { mounted = false }
  },[request,css])
  useLayoutEffect(() => {
    const node = panel.current
    const win = node.ownerDocument.defaultView
    function onKey(event) {
      if ((event.code !== 'Backquote' && event.key !== '`' && event.key !== '·') || event.repeat ||
          event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      if (!node.getClientRects().length || node.closest('[hidden],[inert]')) return
      const target = event.target
      if (target?.isContentEditable || target?.closest?.('textarea:not([readonly]),input:not([type=checkbox]),[role=textbox]')) return
      const conversation = target?.closest?.('[data-conversation-content]')
      if (conversation && !conversation.contains(node)) return
      if (target?.closest?.('dialog,[role=dialog]') && !node.contains(target)) return
      event.preventDefault()
      event.stopPropagation()
      back()
    }
    win.addEventListener('keydown', onKey, true)
    return () => win.removeEventListener('keydown', onKey, true)
  }, [back])
  return <div ref={panel} className="kg-view" data-conversation-composer-overlay="">
    {css ? <GamePanel request={request} css={css}/> : css === null ?
      <button onClick={() => setCSS(undefined)}>{hostLanguage() === 'en' ?
        'Could not load game styles. Retry' : '游戏样式加载失败，点击重试'}</button> :
      <span role="status">Kittens Game…</span>}
  </div>
}

// Empty conversations have no conversation.view slot on screen. Preserve
// the host's mounted composer and unsent draft underneath the local view.
function EmptyConversation({ request, children }) {
  const [playing, play] = useState(false)
  const tabs = useRef(null)
  useHostPalette(tabs,true)
  const back = useCallback(() => play(false), [])
  return <>
    <style>{emptyStyle}</style>
    <div className="kg-empty-tabs" role="tablist" ref={tabs}>
      <button role="tab" aria-selected={!playing} onClick={back}>{hostLanguage() === 'en' ? 'Chat' : '对话'}</button>
      <button role="tab" aria-selected={playing} onClick={() => play(true)}>kittens</button>
    </div>
    {children}
    {playing && <GameView request={request} back={back}/>}
  </>
}

const emptyStyle = `
.kg-empty-tabs{display:flex;gap:32px;padding:0 24px;border-bottom:1px solid var(--dsw-alias-border-l2,#ddd);background:var(--kg-ad-base-bg,transparent)}
.kg-empty-tabs button{font:inherit;font-size:13px;line-height:33px;cursor:pointer;padding:0;background:none;color:var(--kg-ad-base-muted,var(--dsw-alias-label-secondary,#666));border:0;border-bottom:2px solid transparent}
.kg-empty-tabs button[aria-selected=true]{color:var(--kg-ad-base-active,var(--dsw-alias-state-business-primary,#2463cc));border-color:currentColor}
.kg-empty-tabs button:focus-visible{outline:2px solid var(--kg-ad-base-focus,currentColor);outline-offset:-2px}
[data-conversation-content]:has(.kg-empty-tabs):has(.kg-view) [data-conversation-scroll]{display:none}
`

export function apply(ctx) {
  // All sessions and workspaces reach the same host endpoint. Neither their
  // ids nor any transcript data ever enter a game request.
  async function request(command) {
    // The Connection's unary call accepts a signal but does not have a
    // deadline of its own. A lost reply must not hold the panel's queue forever.
    const abort = new AbortController()
    const long = ['language','import','export','cloud'].includes(command.op)
    const timer = setTimeout(() => abort.abort(), !command.generation ? 120_000 : long ? 45_000 : 8_000)
    try {
      const result = await ctx.connection.rpc.call('/api', 'kittens/run', command, abort.signal)
      if (!result.ok) {
        const { setup, downloadFailed } = result.error.details
        throw Object.assign(new Error(result.error.message), { setup, downloadFailed })
      }
      return result.value
    } catch (error) {
      if (!abort.signal.aborted) throw error
      const reading = command.op === 'state'
      const en = command.uiLanguage === 'en'
      if (!command.generation) throw new Error(en ? 'Connection timed out. Please retry.' : '连接超时，请重试。')
      const message = reading
        ? (en ? 'Connection timed out. Syncing the game…' : '连接超时，正在同步游戏')
        : (en ? 'No response. Check the game before retrying. The action won’t be sent again automatically.' :
          '没收到操作结果，请同步后核对；不会自动重发')
      throw Object.assign(new Error(message), { retrying:reading })
    } finally { clearTimeout(timer) }
  }
  function Panel({ sessionId, actions }) {
    const back = useCallback(() => {
      ctx.uiConversation.binding(sessionId).activate('chat')
      actions.setView('chat')
    }, [sessionId, actions])
    return <GameView request={request} back={back}/>
  }
  ctx.slots.inject('conversation.view', () => {
    // Reuse the exact same session-scoped view store as DSH's tab strip.
    const entry = ctx.slots.entries('conversation.session').find(entry => entry.store)
    if (!entry) throw new Error('DSH conversation view store unavailable')
    return ctx.slots.register({name:'conversation.view', id, order:11, label:() => id, store:entry.store}, Panel)
  })
  ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
    name:'conversation.hero.frame', id, order:10
  }, function Frame({hero, children}) {
    return hero ? <EmptyConversation request={request}>{children}</EmptyConversation> : children
  }))
}
