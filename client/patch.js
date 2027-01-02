// The first response and cache misses carry a complete state. Every other
// response either updates the previous state or confirms its cursor.
export function receiveFrame(previous, { cursor, state, delta }, en = false) {
  if (typeof cursor !== 'string' || !cursor) throw new Error(en ? 'The game update has no cursor.' : '游戏状态缺少游标')
  if (state) return { cursor, state }
  if (!previous) throw new Error(en ? 'The initial game state is missing.' : '缺少游戏初始状态')
  if (delta) return { cursor, state: applyChanges(previous.state, delta) }
  if (cursor !== previous.cursor) throw new Error(en ? 'Game state is out of sync.' : '游戏状态与游标不一致')
  return previous
}

// Copy only the changed branches. Unchanged rows can skip React rendering.
function applyChanges(current, patch) {
  if (Array.isArray(patch)) return patch[0]
  const next = Array.isArray(current) ? current.slice() : {...current}
  for (const key of Object.keys(patch)) {
    if (key === '__proto__') throw new Error('Invalid snapshot field')
    const change = patch[key]
    if (Array.isArray(change) && !change.length) delete next[key]
    else next[key] = applyChanges(current[key],change)
  }
  return next
}
