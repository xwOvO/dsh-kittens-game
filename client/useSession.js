import { useCallback, useEffect, useRef, useState } from 'react'
import { receiveFrame } from './patch.js'

// DSH sets the document language from its own locale preference.
export function hostLanguage() {
  return /^zh(?:[-_]|$)/i.test(document.documentElement.lang || navigator.language) ? 'zh' : 'en'
}

// DSH unmounts the game view when switching conversations. Navigation is a
// property of the one shared game instance, not of the conversation, so every
// panel remembers and synchronizes the same durable view.
const VIEW_FIELDS = {
  tab: 'string', sort: 'string', job: 'string', trait: 'string', queueType: 'string',
  census: 'number', queue: 'boolean', queueIndex: 'number', group: 'string'
}
const viewStorageKey = 'dsh-kittens-game.view'
const viewListeners = new Set()
let sharedView = {}
function viewFields(stored) {
  const view = {}
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return view
  for (const [field, type] of Object.entries(VIEW_FIELDS)) {
    const value = stored[field]
    if (typeof value === type && (type !== 'number' || Number.isSafeInteger(value) && value >= 0)) view[field] = value
  }
  return view
}
function notifyView(view) {
  for (const listener of [...viewListeners]) listener(view)
}
function restoreView() {
  const view = {}
  try {
    Object.assign(view, viewFields(JSON.parse(localStorage.getItem(viewStorageKey))))
  } catch { Object.assign(view, sharedView) }
  return view
}
function rememberView(view) {
  const stored = viewFields(view)
  const serialized = JSON.stringify(stored)
  if (serialized === JSON.stringify(sharedView)) return
  sharedView = stored
  try { localStorage.setItem(viewStorageKey, serialized) }
  catch { /* Storage can be disabled by the host; live panels still share the view. */ }
  notifyView(stored)
}
function subscribeView(listener) {
  viewListeners.add(listener)
  return () => viewListeners.delete(listener)
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', event => {
    if (event.key !== viewStorageKey) return
    let stored = {}
    try { stored = viewFields(JSON.parse(event.newValue)) } catch { /* Treat a corrupt value as empty. */ }
    sharedView = stored
    notifyView(stored)
  })
}

// Game commands are ordered per panel. Never retry a mutation after transport failure.
export function useSession(request) {
  const [state, setState] = useState(null)
  const [failure, setFailure] = useState(null)
  const [view, setView] = useState(restoreView)
  const [pane] = useState(() => crypto.getRandomValues(new Uint32Array(2)).join("-"))
  const seq = useRef(0)
  const viewRef = useRef(view)
  const [initialLanguage] = useState(hostLanguage)
  const uiLanguage = useRef(initialLanguage)
  const generation = useRef()
  const startupFailed = useRef(false)
  const pageGeneration = useRef()
  const frame = useRef(null)
  const queue = useRef(Promise.resolve())
  const pending = useRef(0)
  const mounted = useRef(false)
  // Web counts clicks in its document. Scope that event to the game and
  // carry it with the next request. A dropped reply never retries a click.
  const clicks = useRef(0)
  const clickEvent = useRef(null)
  useEffect(() => { rememberView(view) }, [view])
  const countClick = useCallback(event => {
    // The original button links stop propagation before the document counter.
    if (!event.target.closest('[data-link],[data-game-ui-only]')) {
      clicks.current++
      clickEvent.current = event.nativeEvent
    }
  }, [])
  const send = useCallback((cmd = { op: 'state' }, manual = false) => {
    if (!generation.current && startupFailed.current && !manual) return Promise.resolve()
    const read = cmd.op === 'state'
    const cloud = cmd.op === 'cloud'
    const command = { ...cmd, pane, seq:++seq.current, view: viewRef.current, generation: generation.current, pageGeneration:pageGeneration.current }
    if (!read && clicks.current) {
      command.clicks = clicks.current
      // Only the event still dispatching belongs *after* this handler.
      // Earlier UI-only clicks must already be present in a manual save.
      command.clicksBefore = clicks.current - (clickEvent.current?.eventPhase ? 1 : 0)
      clicks.current = 0
      clickEvent.current = null
    }
    if (!cloud) pending.current++
    const execute = async () => {
      try {
        if (!generation.current && startupFailed.current && !manual) return
        if (!generation.current && manual) command.view = viewRef.current
        if (read && (!mounted.current || command.view !== viewRef.current)) return
        if (read && clicks.current && command.generation === generation.current) {
          command.op = 'clicks'
          command.clicks = clicks.current
          clicks.current = 0
          clickEvent.current = null
        }
        const previous = frame.current
        command.after = previous?.cursor || ''
        command.uiLanguage = uiLanguage.current
        const reply = await request(command)
        if (cloud) {
          // A slow cloud reply may predate many local actions or a new save.
          // Only consume its operation result. Read the current game in order.
          if (mounted.current) await send()
          return reply
        }
        const received = receiveFrame(previous, reply, command.uiLanguage === 'en')
        const next = received.state
        const sameView = command.view === viewRef.current
        // A successful cold recovery must still attach to the game if
        // another panel changed the shared navigation during installation.
        if (mounted.current && (sameView || !generation.current && manual)) {
          if (read && received === previous) return reply
          // A superseded view must not authorize clicks on the old UI to
          // mutate a replacement save the player hasn't seen yet.
          generation.current = next.generation
          uiLanguage.current = ['zh','zht'].includes(next.language) ? 'zh' : 'en'
          startupFailed.current = false
          frame.current = received
          if (pageGeneration.current && pageGeneration.current !== next.pageGeneration) {
            // Reset, wipe and language changes reload the original page.
            // Ordinary imports retain the selected tab, filters and queue.
            viewRef.current = {}
            setView(viewRef.current)
          } else if (sameView && command.view.tab && command.view.tab !== next.tab) {
            viewRef.current = { ...command.view, tab: next.tab, focus: '' }
            setView(viewRef.current)
          } else if (sameView && next.viewPatch) {
            viewRef.current = { ...command.view, ...next.viewPatch }
            setView(viewRef.current)
          }
          pageGeneration.current = next.pageGeneration
          setState(next)
          if (!read || !command.generation) setFailure(null)
          else setFailure(previous => previous?.retrying ? null : previous)
        }
        return cmd.op === 'export' ? {...reply, exportName:next.options?.exportName} : reply
      } catch (err) {
        // Recover with a full read. Never resend the failed operation.
        if (!cloud) frame.current = null
        if (!generation.current) startupFailed.current = true
        if (mounted.current) setFailure(previous => ({ message: err.message || String(err),
          setup: err.setup || (!generation.current ? previous?.setup : undefined),
          downloadFailed:err.downloadFailed, retrying:err.retrying }))
      } finally { if (!cloud) pending.current-- }
    }
    // Start cloud work after prior clicks, without blocking play or polling.
    // The Worker checks the local revision again before applying a download.
    const result = queue.current.then(execute)
    if (!cloud) queue.current = result
    return result
  }, [request,pane])
  const announced = useRef(false)
  useEffect(() => {
    if (state && !announced.current) {
      announced.current = true
      // Attach this pane without re-rendering the already active Village.
      send({op:'view'})
    }
  }, [state, send])
  const changeView = useCallback((patch, closeOptions) => {
    const previous = viewRef.current
    const reopen = closeOptions ? 'options' : Object.hasOwn(patch, 'tab') || Object.hasOwn(patch, 'group')
    const navigation = reopen || ['sort','job','trait','census'].some(k =>
      Object.hasOwn(patch, k) && previous[k] !== patch[k])
    if (!navigation && Object.keys(patch).every(k => previous[k] === patch[k])) return
    viewRef.current = { ...previous, ...patch }
    setView(viewRef.current)
    send(navigation && generation.current ? {op:'view', reopen} : undefined)
  }, [send])
  const adoptSharedView = useCallback(shared => {
    const previous = viewRef.current
    const next = { ...previous }
    let changed = false
    for (const [field, type] of Object.entries(VIEW_FIELDS)) {
      const value = shared[field]
      if (typeof value === type && (type !== 'number' || Number.isSafeInteger(value) && value >= 0) &&
          next[field] !== value) {
        next[field] = value
        changed = true
      }
    }
    if (!changed) return
    const navigation = next.tab !== previous.tab ||
      ['sort','job','trait','census'].some(key => next[key] !== previous[key])
    if (next.tab !== previous.tab) { next.focus = ''; next.totals = false }
    viewRef.current = next
    setView(next)
    send(navigation ? {op:'view'} : undefined)
  }, [send])
  useEffect(() => {
    mounted.current = true
    const unsubscribe = subscribeView(adoptSharedView)
    let timer
    function visibility() {
      clearInterval(timer)
      if (document.hidden) return
      if (!pending.current && !startupFailed.current) send()
      timer = setInterval(() => {
        if (!pending.current && generation.current) send()
      }, 200)
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      unsubscribe()
      mounted.current = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [send, adoptSharedView])
  return { state, initialLanguage, downloadFailed:failure?.downloadFailed, view, changeView, send, countClick, error: failure?.message, setup: failure?.setup,
    retry: () => { setFailure(previous => previous && {...previous,message:null}); return send({op:'state'}, true) },
    importSource: zip => send({op:'importSource',zip}, true),
    clearError: () => setFailure(null) }
}

export function modifiers(event) {
  return { shift: event?.shiftKey, ctrl: event?.ctrlKey, meta: event?.metaKey, alt: event?.altKey }
}
