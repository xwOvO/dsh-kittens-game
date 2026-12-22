import { useCallback, useEffect, useRef, useState } from 'react'
import { receiveFrame } from './patch.js'

// Switching DSH tabs unmounts the game view. Keep only durable navigation
// state so the next mount resumes its tab and census/queue filters.
const VIEW_FIELDS = {
  tab: 'string', sort: 'string', job: 'string', trait: 'string', queueType: 'string',
  census: 'number', queue: 'boolean'
}
const viewStorageKey = viewKey => 'dsh-kittens-game.view.' + encodeURIComponent(viewKey ?? 'hero')
function defaultView() {
  return { locale: Intl.Collator().resolvedOptions().locale }
}
function restoreView(viewKey) {
  const view = defaultView()
  try {
    const stored = JSON.parse(localStorage.getItem(viewStorageKey(viewKey)))
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return view
    for (const [field, type] of Object.entries(VIEW_FIELDS)) {
      const value = stored[field]
      if (typeof value === type && (type !== 'number' || Number.isSafeInteger(value) && value >= 0)) view[field] = value
    }
  } catch { /* Storage can be disabled by the host; keep the view for this mount only. */ }
  return view
}
function rememberView(viewKey, view) {
  const stored = {}
  for (const [field, type] of Object.entries(VIEW_FIELDS)) {
    if (typeof view[field] === type) stored[field] = view[field]
  }
  try { localStorage.setItem(viewStorageKey(viewKey), JSON.stringify(stored)) }
  catch { /* Storage can be disabled by the host. */ }
}

// One in-flight operation per panel. Never retry a mutation after transport failure.
export function useSession(request, viewKey) {
  const [state, setState] = useState(null)
  const [failure, setFailure] = useState(null)
  const [view, setView] = useState(() => restoreView(viewKey))
  const viewRef = useRef(view)
  const generation = useRef()
  const pageGeneration = useRef()
  const frame = useRef(null)
  const queue = useRef(Promise.resolve())
  const pending = useRef(0)
  const mounted = useRef(false)
  // Web counts clicks in its document. Scope that event to the game and
  // carry it with the next request. A dropped reply never retries a click.
  const clicks = useRef(0)
  const clickEvent = useRef(null)
  useEffect(() => { rememberView(viewKey, view) }, [view, viewKey])
  const countClick = useCallback(event => {
    // The original button links stop propagation before the document counter.
    if (!event.target.closest('[data-link],[data-game-ui-only]')) {
      clicks.current++
      clickEvent.current = event.nativeEvent
    }
  }, [])
  const send = useCallback((cmd = { op: 'state' }) => {
    const read = cmd.op === 'state'
    const command = { ...cmd, view: viewRef.current, generation: generation.current, pageGeneration:pageGeneration.current }
    if (!read && clicks.current) {
      command.clicks = clicks.current
      // Only the event still dispatching belongs *after* this handler.
      // Earlier UI-only clicks must already be present in a manual save.
      command.clicksBefore = clicks.current - (clickEvent.current?.eventPhase ? 1 : 0)
      clicks.current = 0
      clickEvent.current = null
    }
    pending.current++
    const execute = async () => {
      try {
        if (read && (!mounted.current || command.view !== viewRef.current)) return
        if (read && clicks.current && command.generation === generation.current) {
          command.op = 'clicks'
          command.clicks = clicks.current
          clicks.current = 0
          clickEvent.current = null
        }
        const previous = frame.current
        command.after = previous?.cursor || ''
        const reply = await request(command)
        const received = receiveFrame(previous, reply)
        const next = received.state
        generation.current = next.generation
        if (mounted.current && command.view === viewRef.current) {
          if (read && received === previous) return reply
          frame.current = received
          if (pageGeneration.current && pageGeneration.current !== next.pageGeneration) {
            // Reset, wipe and language changes reload the original page.
            // Ordinary imports retain the selected tab, filters and queue.
            viewRef.current = { locale:command.view.locale }
            setView(viewRef.current)
          } else if (command.view.tab && command.view.tab !== next.tab) {
            viewRef.current = { ...command.view, tab: next.tab, focus: '' }
            setView(viewRef.current)
          } else if (command.view.tab === 'Village') {
            const census = next.sections.find(section => section.census)?.census
            if (census && (command.view.census || 0) !== census.page) {
              viewRef.current = { ...command.view, census:census.page }
              setView(viewRef.current)
            }
          }
          pageGeneration.current = next.pageGeneration
          setState(next)
          if (!read || !command.generation) setFailure(null)
          else setFailure(previous => previous?.retrying ? null : previous)
        }
        return cmd.op === 'export' ? {...reply, exportName:next.options?.exportName} : reply
      } catch (err) {
        // Recover with a full read. Never resend the failed operation.
        frame.current = null
        if (mounted.current) setFailure({ message: err.message || String(err), setup: err.setup, retrying:err.retrying })
      } finally { pending.current-- }
    }
    return queue.current = queue.current.then(execute)
  }, [request])
  const announced = useRef(false)
  useEffect(() => {
    if (state && !announced.current) {
      announced.current = true
      send({op:'view', reopen:true})
    }
  }, [state, send])
  const changeView = useCallback(patch => {
    const previous = viewRef.current
    const reopen = Object.hasOwn(patch, 'tab')
    const navigation = reopen || ['sort','job','trait','census'].some(k =>
      Object.hasOwn(patch, k) && previous[k] !== patch[k])
    if (!navigation && Object.keys(patch).every(k => previous[k] === patch[k])) return
    viewRef.current = { ...previous, ...patch }
    setView(viewRef.current)
    send(navigation && generation.current ? {op:'view', reopen} : undefined)
  }, [send])
  useEffect(() => {
    mounted.current = true
    let timer
    function visibility() {
      clearInterval(timer)
      if (document.hidden) return
      if (!pending.current) send()
      timer = setInterval(() => {
        if (!pending.current && generation.current) send()
      }, 200)
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      mounted.current = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [send])
  return { state, view, changeView, send, countClick, error: failure?.message, setup: failure?.setup,
    clearError: () => setFailure(null) }
}

export function modifiers(event) {
  return { shift: event?.shiftKey, ctrl: event?.ctrlKey, meta: event?.metaKey, alt: event?.altKey }
}
