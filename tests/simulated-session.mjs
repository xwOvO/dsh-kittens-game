// Deterministic in-memory stand-in for Session. It implements the state(),
// execute() and generation surface that createUpdates consumes, so protocol
// and performance tests run without a Kittens Game checkout.
export function simulatedSession({ resources = 48, detailLines = 24, pad = 0 } = {}) {
  let generation = 'sim-1'
  let nextGeneration = 1
  let ticks = 0
  let actions = 0
  let gathered = 0
  let clicks = 0
  let stateCalls = 0
  const blocks = pad ? Array.from({ length: pad }, (_, i) => 'block-' + i + '-' + 'x'.repeat(160)) : undefined

  function state(view = {}) {
    stateCalls++
    const tab = view.tab || 'Bonfire'
    const main = Array.from({ length: resources }, (_, i) => ({
      id: 'resource-' + i, label: 'Resource ' + i,
      value: i === 0 ? gathered : i, display: String(i === 0 ? gathered : i)
    }))
    const focus = view.focus || ''
    return {
      tab, tick: ticks, revision: actions, clicks, main,
      detail: focus ? { focus, lines: Array.from({ length: detailLines }, (_, i) => ({
        text: 'focus:' + focus + ' line ' + i + ' ' + 'y'.repeat(64), depth: i % 2
      })) } : null,
      queue: view.queue ? { length: actions % 3 } : null,
      ...(view.options ? { options: { flags: [] } } : {}),
      ...(view.totals ? { totalsOpen: true } : {}),
      ...(tab === 'Village' ? { village: Array.from({ length: detailLines }, (_, i) => ({
        id: 'kitten-' + i, name: 'Kitten ' + i
      })) } : {}),
      ...(blocks ? { blocks } : {})
    }
  }

  function execute(command) {
    switch (command.op) {
      case 'act': actions++; gathered++; clicks++; return undefined
      case 'clicks': clicks += command.clicks; return undefined
      case 'export': actions++; return 'simulated-export-' + actions
      case 'boom': throw new Error('simulated action failure')
      case 'reset': nextGeneration++; generation = 'sim-' + nextGeneration; ticks = 0; gathered = 0; actions++; return undefined
      default: throw new Error('unsupported simulated operation: ' + command.op)
    }
  }

  return {
    get generation() { return generation },
    get stateCalls() { return stateCalls },
    get ticks() { return ticks },
    get actions() { return actions },
    state, execute,
    tick(n = 1) { ticks += n },
    advanceGeneration() { nextGeneration++; generation = 'sim-' + nextGeneration }
  }
}
