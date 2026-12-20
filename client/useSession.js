import { useCallback, useEffect, useRef, useState } from 'react'
import { receiveFrame } from './patch.js'

// One in-flight operation per panel. Never retry a mutation after transport failure.
export function useSession(request) {
  const [state, setState] = useState(null)
  const [failure, setFailure] = useState(null)
  const [view, setView] = useState({})
  const viewRef = useRef(view)
  const generation = useRef()
  const frame = useRef(null)
  const queue = useRef(Promise.resolve())
  const pending = useRef(0)
  const mounted = useRef(false)
  const census = useRef({ node:null, panel:null, open:false })
  // Web counts clicks in its document. Scope that event to the game and
  // carry it with the next request. A dropped reply never retries a click.
  const clicks = useRef(0)
  const countClick = useCallback(event => {
    // The original button links stop propagation before the document counter.
    if (!event.target.closest('[data-link]')) clicks.current++
  }, [])
  const send = useCallback((cmd = { op: 'state' }) => {
    const read = cmd.op === 'state'
    const command = { ...cmd, view: viewRef.current, generation: generation.current }
    if (census.current.open || cmd.op === 'census') command.censusPanel = census.current.panel
    if (!read && clicks.current) {
      command.clicks = clicks.current
      clicks.current = 0
    }
    pending.current++
    const execute = async () => {
      try {
        if (read && (!mounted.current || command.view !== viewRef.current)) return
        if (read && clicks.current && command.generation === generation.current) {
          command.op = 'clicks'
          command.clicks = clicks.current
          clicks.current = 0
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
          if (command.view.tab && command.view.tab !== next.tab) {
            viewRef.current = { ...command.view, tab: next.tab, focus: '', census: 0 }
            setView(viewRef.current)
          }
          setState(next)
          if (!read || !command.generation) setFailure(null)
        }
        return reply
      } catch (err) {
        // Recover with a full read. Never resend the failed operation.
        frame.current = null
        if (mounted.current) setFailure({ message: err.message || String(err), setup: err.setup })
      } finally { pending.current-- }
    }
    return queue.current = queue.current.then(execute)
  }, [request])
  const syncCensus = useCallback((resort = false) => {
    const entry = census.current
    const { node } = entry
    const open = !!(viewRef.current.tab === 'Village' && !document.hidden &&
      node?.getClientRects().length && !node.closest('[hidden],[inert]'))
    if (entry.open === open && (!open || !resort)) return false
    entry.open = open
    entry.panel ??= crypto.getRandomValues(new Uint32Array(4)).join('-')
    send({op:'census', open})
    return true
  }, [send])
  const bindCensus = useCallback(node => {
    census.current.node = node
    syncCensus()
  }, [syncCensus])
  const changeView = useCallback(patch => {
    if (Object.keys(patch).every(k => viewRef.current[k] === patch[k])) return
    const previous = viewRef.current
    viewRef.current = { ...previous, ...patch }
    setView(viewRef.current)
    const resort = ['sort','job','trait','census'].some(k =>
      Object.hasOwn(patch, k) && previous[k] !== patch[k])
    if (!syncCensus(resort)) send()
  }, [send, syncCensus])
  useEffect(() => {
    mounted.current = true
    let timer
    function visibility() {
      clearInterval(timer)
      syncCensus()
      if (document.hidden) return
      if (!pending.current) send()
      timer = setInterval(() => {
        if (!pending.current && generation.current && !syncCensus()) send()
      }, 200)
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      mounted.current = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [send, syncCensus])
  return { state, view, changeView, bindCensus, send, countClick, error: failure?.message, setup: failure?.setup,
    clearError: () => setFailure(null) }
}

export function modifiers(event) {
  return { shift: event?.shiftKey, batch: event?.ctrlKey || event?.metaKey }
}
