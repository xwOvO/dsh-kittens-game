import { paneKey } from '../engine/adapter.js'

// Leaves are boxed so arrays (including empty arrays) can replace old values.
// [] deletes an object field that JSON would omit. An omitted branch
// preserves its identity.
function changes(prev, next) {
  if (prev === next) return
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object' ||
      Array.isArray(prev) !== Array.isArray(next)) return [next ?? null]
  const array = Array.isArray(next)
  if (array && prev.length !== next.length) return [next]
  let patch
  if (!array) {
    // Opening options or hovering a resource adds an optional key, not a
    // reason to resend all of the late-game stock and buttons.
    for (const key of Object.keys(prev)) {
      if (prev[key] !== undefined && (!Object.hasOwn(next,key) || next[key] === undefined)) {
        (patch ??= Object.create(null))[key] = []
      }
    }
  }
  const keys = array ? next.keys() : Object.keys(next)
  for (const key of keys) {
    const before = Object.hasOwn(prev,key) ? prev[key] : undefined
    const after = Object.hasOwn(next,key) ? next[key] : undefined
    if (!array && after === undefined) continue // JSON omits undefined object fields.
    const diff = array ? changes(before ?? null,after ?? null) : changes(before,after)
    if (diff) (patch ??= Object.create(null))[key] = diff
  }
  return patch
}

// Six reusable views and six recent frames leave room for three panes whose
// reads straddle ticks, even when hover changes one of the views.
export function createUpdates(session, cloud) {
  const views = new Map()
  const recent = new Map()
  let serial = 0, epoch = 0, idleTicks = 0, generation = session.generation
  return {
    advance() { epoch++ },
    tick() {
      // A prompt queues time without changing the page. Paused games still
      // run scheduled events, undo, proposal expiry and Village aliases.
      const {g,signals,adapter} = session.runtime
      const idle = signals.prompt || g.isPaused && !g.undoChange && !session.proposal &&
        !g.timer.scheduledHandlers.length && !adapter.fractured()
      session.tick()
      // Refresh time-based labels at least once a second. Writes, cloud
      // notifications and asynchronous game data bypass this throttle.
      if (!idle || signals.dirty || ++idleTicks >= g.ticksPerSecond) {
        signals.dirty = false
        idleTicks = 0
        epoch++
      }
    },
    request(cmd) {
      let {view = {}} = cmd
      const {after} = cmd
      if (cmd.pane) view = {...view,pane:paneKey(cmd.pane)}
      const page = session.pageGeneration
      let exported
      if (cmd.op !== 'state') {
        // Always execute the original validation, even on repeated commands.
        epoch++
        exported = session.execute({...cmd,view})
      }
      if (session.pageGeneration !== page || cmd.pageGeneration && cmd.pageGeneration !== session.pageGeneration) {
        view = {}
      }
      const key = JSON.stringify([view.tab || 'Bonfire', view.focus || '', !!view.totals,
        view.job || '', view.trait || '', view.sort || '', view.census || 0,
        !!view.queue, !!view.options,
        ['Religion','Time','Trade'].includes(view.tab) ? paneKey(view.pane) : ''])
      if (generation !== session.generation) {
        views.clear()
        recent.clear()
        generation = session.generation
      }
      const last = views.get(key)
      let frame = last
      if (last?.epoch !== epoch) {
        const state = session.state(view)
        if (cloud) state.cloud = cloud.state()
        const delta = last && changes(last.state, state)
        frame = last && !delta ? {...last,epoch} : {
          epoch, state, delta, previous:last?.cursor, cursor:generation + '.' + (++serial)
        }
        if (frame.cursor !== last?.cursor && key.length <= 512) {
          recent.set(frame.cursor,frame.state)
          if (recent.size > 6) recent.delete(recent.keys().next().value)
        }
      }
      views.delete(key)
      if (key.length <= 512) views.set(key,frame)
      if (views.size > 6) views.delete(views.keys().next().value)
      const reply = {cursor:frame.cursor}
      if (exported) reply.exported = exported
      if (after === frame.cursor) return reply
      if (after === frame.previous && frame.delta) return {...reply, delta:frame.delta}
      // A focus change usually affects a single tooltip. Reuse the client's
      // previous view when it is still present, otherwise send a full frame.
      if (after) {
        const base = recent.get(after)
        if (base?.tab === frame.state.tab) return {...reply,delta:changes(base,frame.state) || {}}
        for (const prior of views.values()) {
          if (prior.cursor === after && prior.state.tab === frame.state.tab) {
            return {...reply,delta:changes(prior.state,frame.state) || {}}
          }
        }
      }
      return {...reply,state:frame.state}
    }
  }
}
