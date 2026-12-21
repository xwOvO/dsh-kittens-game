// Leaves are boxed so arrays (including empty arrays) can replace old values.
// [] deletes an object field that JSON would omit. An omitted branch
// preserves its identity.
function changes(prev, next) {
  if (prev === next) return
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object' ||
      Array.isArray(prev) !== Array.isArray(next)) return [next ?? null]
  if (Array.isArray(next)) {
    if (prev.length !== next.length) return [next]
  } else if (Object.keys(prev).length !== Object.keys(next).length) return [next]
  let patch
  for (const key in next) {
    if (!Object.hasOwn(prev, key)) return [next]
    const diff = next[key] === undefined && prev[key] !== undefined && !Array.isArray(next)
      ? [] : changes(prev[key], next[key])
    if (diff) (patch ??= {})[key] = diff
  }
  return patch
}

// Six reusable views plus a short, shared history for clients whose timers
// straddle a tick. Only snapshots enter either cache, never actions or exports.
export function createUpdates(session) {
  const views = new Map()
  const recent = new Map()
  let serial = 0, epoch = 0, generation = session.generation
  return {
    advance() { epoch++ },
    request(cmd) {
      let {view = {}} = cmd
      const {after} = cmd
      const page = session.pageGeneration
      let exported
      if (cmd.op !== 'state') {
        // Always execute the original validation, even on repeated commands.
        epoch++
        exported = session.execute(cmd)
      }
      if (session.pageGeneration !== page || cmd.pageGeneration && cmd.pageGeneration !== session.pageGeneration) {
        view = { locale:view.locale }
      }
      const key = JSON.stringify([view.tab || 'Bonfire', view.focus || '', !!view.totals,
        view.job || '', view.trait || '', view.sort || '', view.census || 0,
        !!view.queue, view.queueType || '', view.queue ? view.locale || '' : '', !!view.options])
      if (generation !== session.generation) {
        views.clear()
        recent.clear()
        generation = session.generation
      }
      const last = views.get(key)
      let frame = last
      if (last?.epoch !== epoch) {
        const state = session.state(view)
        const delta = last && changes(last.state, state)
        frame = last && !delta ? {...last,epoch} : {
          epoch, state, delta, previous:last?.cursor, cursor:generation + '.' + (++serial)
        }
        if (frame.cursor !== last?.cursor && key.length <= 512) {
          recent.set(frame.cursor,frame.state)
          if (recent.size > 4) recent.delete(recent.keys().next().value)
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
