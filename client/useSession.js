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
  // Web counts clicks in its document. Scope that event to the game and
  // carry it with the next request. A dropped reply never retries a click.
  const clicks = useRef(0)
  const countClick = useCallback(() => { clicks.current++ }, [])
  const send = useCallback((cmd = { op: 'state' }) => {
    const read = cmd.op === 'state'
    const command = { ...cmd, view: viewRef.current, generation: generation.current }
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
  const changeView = useCallback(patch => {
    if (Object.keys(patch).every(k => viewRef.current[k] === patch[k])) return
    viewRef.current = { ...viewRef.current, ...patch }
    setView(viewRef.current)
    send()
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
  return { shift: event?.shiftKey, batch: event?.ctrlKey || event?.metaKey }
}
