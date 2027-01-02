// Agent-facing facts. All writes still go through the game's button controllers.
// An ID has to resolve to real metadata AND a currently enabled main button.
import { buildingStage, plain } from './adapter.js'

// Only the game's own validation codes may cross the model boundary.
export class GameError extends Error {
  constructor(code,options) {
    super(code,options)
    this.code = code
  }
}

export function check(ok, code) {
  if (!ok) throw new GameError(code)
}

export const snapshotLifetime = 120_000

// Preserve valid names from 0.8.1 saves. New tasks use a generated title.
export const taskPrefix = 'kittensgame · '
const maxNameLength = 120 - taskPrefix.length
export function taskTitle(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return
  const name = value.trim().replace(/^(?:kittensgame\s*·\s*)+/i,'')
  if (name && name.length <= maxNameLength) return taskPrefix + name
}

// A pause keeps the strategy, budget and slot, but grants no game actions.
export const boundStatuses = ['active','paused','offline']
export const isBound = goal => boundStatuses.includes(goal?.status)

// Keep the same minimal watch list in the Host before and after game startup.
// It contains neither the strategy nor any executable quotes.
export function taskBindings(goals,{cold = false} = {}) {
  if (!Array.isArray(goals)) return []
  return goals.slice(0,16).filter(g => isBound(g) && !(cold && g.pending) &&
    [g.owner,g.id,g.scheduleId].every(k => typeof k === 'string' && k.length && k.length <= 256))
    .map(({owner,id,scheduleId,target,at,everyMinutes,condition,noticeVersion,strategyHash,status,revokedMessageId,watches,watch}) =>
      ({owner,id,scheduleId,target,at,everyMinutes,condition,noticeVersion,strategyHash,status,revokedMessageId,
        ...(condition && (watches?.length || watch) && {armed:true})}))
}

export function bindingStatus(row) {
  if (row.state === 'unavailable') return 'offline'
  if (row.state === 'ended' && row.delivered && (!row.final || row.executing)) return 'active'
  return row.state
}

const kinds = {
  buildings: { tab:'Bonfire', rows:g => g.bld.buildingsData, value:m => m.val },
  tech: { tab:'Science', rows:g => g.science.techs, value:m => Number(!!m.researched) },
  upgrades: { tab:'Workshop', rows:g => g.workshop.upgrades, value:m => Number(!!m.researched) },
  craft: { tab:'Workshop', rows:g => g.workshop.crafts, value:(m,g) => g.resPool.get(m.name).value },
  job: { tab:'Village', rows:g => g.village.jobs, value:m => m.value }
}

// A research delegation is an explicit, finite list at approval time. The
// tech graph alone misses side branches (e.g. mining for a workshop).
// These are ordinary main buttons. The Agent decides the order and timing.
const researchEconomy = {
  tech:'mining metal math steel machinery civil architecture acoustics chemistry',
  buildings:'field pasture aqueduct hut logHouse library academy observatory workshop barn warehouse harbor mine quarry smelter lumberMill amphitheatre chapel temple',
  job:'woodcutter farmer scholar hunter miner priest',
  craft:'wood beam slab plate steel gear scaffold parchment manuscript compedium blueprint',
  upgrades:'mineralHoes ironHoes mineralAxes ironAxes steelAxe stoneBarns reinforcedBarns reinforcedWarehouses compositeBow crossbow huntingArmor astrolabe'
}

export function researchActions(g, target, legacy = false) {
  // First-tier science does not need the late-game production chain.
  if (!legacy && (target.name === 'calendar' || target.name === 'agriculture')) {
    return ['gather','refine','buildings:field','buildings:hut','buildings:library',
      'job:woodcutter','job:scholar',...(target.name === 'agriculture' ? ['tech:calendar'] : [])]
  }
  const actions = new Set(['gather','refine','village:huntBtn'])
  function prerequisites(name) {
    for (const tech of g.science.techs) {
      const id = 'tech:' + tech.name
      if (actions.has(id) || !tech.unlocks?.tech?.includes(name)) continue
      actions.add(id)
      prerequisites(tech.name)
    }
  }
  prerequisites(target.name)
  for (const [kind,names] of Object.entries(researchEconomy)) {
    for (const name of names.split(' ')) actions.add(kind+':'+name)
  }
  actions.delete(target.id)
  return [...actions]
}

// Strategy tasks may use these main buttons as the game unlocks them.
// Explicit grants from earlier versions keep their original IDs and stages.
export function gameButton(id) {
  return /^(gather|refine|village:huntBtn|(?:buildings|tech|upgrades|craft|job):[\w-]+)$/.test(id) && id !== 'job:clear'
}

// Only main buttons can be requested for a compact quote. A watch can
// remember a lookup, never a batch size, side control or executable command.
export function routineTarget(id) {
  return typeof id === 'string' && /^(gather|refine|village:huntBtn|religion:praiseBtn|(?:craft|tradeBtn):[\w-]+)$/.test(id)
}

export function permitted(goal,id,stage) {
  return goal.noticeVersion >= 4 ? gameButton(id) : goal.allow.some(a => a.id === id && a.stage === stage)
}

function agentTab(session, tab) {
  return session.inspect(tab,gameButton)
}

// IDs include locked items. Resolve rules, costs and effects separately on
// demand so a routine inspection does not ship every definition in the game.
function directory(g,kind) {
  check(Object.hasOwn(kinds,kind),'invalid_arguments')
  const entries = {}
  for (const row of kinds[kind].rows(g)) {
    const id = kind+':'+row.name
    if (gameButton(id)) entries[id] = describeAction(g,id).label
  }
  return entries
}

export function describeAction(g, id) {
  if (id === 'village:huntBtn') {
    return {id,tab:'Village',label:plain(g.resPool.get('manpower').title),value:g.resPool.get('manpower').value,
      spent:'manpower'}
  }
  if (id === 'gather' || id === 'refine') {
    const resource = g.resPool.get(id === 'gather' ? 'catnip' : 'wood')
    return { id, tab:'Bonfire', value:resource.value, resource, label:plain(resource.title) }
  }
  check(typeof id === 'string' && /^(buildings|tech|upgrades|craft|job):[\w-]+$/.test(id) &&
    id !== 'job:clear', 'unsupported_action')
  const [kind,name] = id.split(':')
  const spec = kinds[kind]
  const meta = spec.rows(g).find(row => row.name === name)
  check(meta, 'unknown_action')
  const stage = kind === 'buildings' ? buildingStage(g,name) : undefined
  const label = plain(meta.stages?.[stage]?.label || meta.label || meta.title || name)
  return { id, kind, name, meta, tab:spec.tab, stage, label, value:spec.value(meta,g),
    resource:kind === 'craft' ? g.resPool.get(name) : undefined }
}

export function cost(g, id, amount) {
  const r = g.resPool.get(id)
  return { id, amount, available:r.value, missing:Math.max(0,amount-r.value),
    ...(r.maxValue > 0 && amount > r.maxValue && { exceedsCapacity:true }) }
}

// Early research has no permission to remove an assigned worker. Keep
// the last free kitten for science once there is a woodcutter.
function productionBlock(g,id,goal,prices) {
  if (goal?.support !== 'research') return
  if (id === 'job:woodcutter' &&
      g.village.getFreeKittens() === 1 && g.village.getJob('woodcutter').value > 0 &&
      !g.village.getJob('scholar').value) return 'reserved_for_scholar'
  if (id !== 'refine' && id !== 'craft:wood') return
  const floor = foodReserve(g,goal)
  const cost = prices.find(p => p.id === 'catnip')?.amount
  if (floor > 0 && cost > 0 && g.resPool.get('catnip').value - cost < floor) return 'winter_reserve'
}

// Before farming is available, set aside one winter's food for the
// housed population, including kittens that can arrive between checks.
// Do not count future production or assume a particular winter weather.
function foodReserve(g,goal) {
  if (!(goal?.noticeVersion >= 4) && goal?.support !== 'research' || g.science.get('agriculture').researched) return 0
  const {calendar,village} = g
  const days = calendar.daysPerSeason - (calendar.getCurSeason().name === 'winter' ? calendar.day : 0)
  const residents = Math.max(village.sim.kittens.length,village.sim.maxKittens)
  return Math.ceil(days * calendar.ticksPerDay * residents * -village.catnipPerKitten * Math.max(1,village.happiness))
}

// Include locked and already researched targets, even if the active tab hides
// them. These edges describe unlocks, not a fixed order or a purchase script.
function targetFacts(g, action, choice, goal) {
  const { id, kind, name, meta, tab, label, value, stage } = action
  const result = { id, tab, label, value, stage, visible:!!choice, enabled:choice?.enabled === true }
  if (id === 'craft:wood' && !choice) result.alternative = 'refine'
  if (goal && !permitted(goal,id,stage)) result.blocked = 'outside_goal'
  else if (choice?.enabled) result.blocked = spendingBlock(g,action,choice,goal)
  if (!meta) {
    if (choice) result.prices = choice.prices
    return result
  }
  result.unlocked = !!meta.unlocked
  if (goal?.noticeVersion >= 4) {
    const info = meta.stages?.[stage] || meta
    if (goal.noticeVersion >= 5 && meta.stages) result.stages = meta.stages.map((m,index) => ({
      index,label:plain(m.label),description:plain(m.description),unlocked:!!m.stageUnlocked,
      effects:Object.fromEntries(Object.entries(m.effects || {}).filter(([,n]) => Number.isFinite(n)))
    }))
    result.description = [info.description,info.effectDesc].filter(s => typeof s === 'string').map(plain).join(' ')
    if (info.effects) result.effects = Object.fromEntries(Object.entries(info.effects).filter(([,value]) => Number.isFinite(value)))
    if (meta.unlocks) result.unlocks = Object.fromEntries(Object.entries(meta.unlocks)
      .filter(([,ids]) => Array.isArray(ids) && ids.every(id => typeof id === 'string')))
  }
  if (kind === 'tech' || kind === 'upgrades') result.researched = !!meta.researched
  const edges = []
  const seen = new Set()
  function visit(group, key) {
    const target = group + ':' + key
    if (seen.has(target)) return
    seen.add(target)
    for (const tech of g.science.techs) {
      if (!tech.unlocks?.[group]?.includes(key)) continue
      edges.push({ id:'tech:'+tech.name, label:plain(tech.label), researched:!!tech.researched,
        unlocked:!!tech.unlocked, unlocks:target })
      if (!tech.researched && !tech.unlocked) visit('tech',tech.name)
    }
  }
  visit(({ craft:'crafts', job:'jobs' })[kind] || kind, name)
  result.unlocksFrom = edges
  let prices
  if (kind === 'tech') prices = g.science.getPrices(meta)
  if (kind === 'buildings') prices = g.bld.getPrices(name)
  if (kind === 'craft') {
    prices = g.workshop.getCraftPrice(meta)
    result.output = 1 + g.getResCraftRatio(name)
  }
  if (choice) result.prices = choice.prices
  else if (prices) result.prices = prices.map(p => cost(g,p.name,p.val))
  return result
}

export function inspectGame(session, { tab, target, catalog }, goal, page) {
  const { g } = session.runtime
  const requested = target ?? goal?.target
  const focus = requested && describeAction(g,requested)
  const state = page ? session.inspect(page.tab,gameButton,page) : agentTab(session,tab || focus?.tab || 'Bonfire')
  const choices = state.choices.map(({id,label,enabled,stage,prices}) => ({
    id, label, enabled, stage, value:describeAction(g,id).value,blocked:productionBlock(g,id,goal,prices),
    prices:prices.map(({id,amount}) => cost(g,id,amount)),
    ...(goal && { permitted:permitted(goal,id,stage) })
  }))
  if (goal?.noticeVersion >= 4) {
    if (catalog) state.catalog = directory(g,catalog)
    Object.assign(state.calendar,{weather:g.calendar.weather,daysPerSeason:g.calendar.daysPerSeason,ticksPerDay:g.calendar.ticksPerDay})
    for (const choice of choices) {
      if (choice.enabled) choice.blocked = spendingBlock(g,describeAction(g,choice.id),choice,goal)
    }
  }
  // The public inventory hides locked resources. A new game still needs a
  // numeric zero and a capacity for its very first gathering decision.
  if (!state.resources.some(r => r.id === 'catnip')) {
    const r = g.resPool.get('catnip')
    state.resources.push({ id:'catnip', label:plain(r.title), value:r.value, max:r.maxValue, perTick:0 })
  }
  const ticksPerSecond = g.getTicksPerSecondUI()
  const choice = choices.find(c => c.id === requested)
  const facts = focus && targetFacts(g,focus,choice,goal)
  // A moving estimate for the current season. Never use it as an authorization
  // or as a guarantee of future stock. Keep zero production distinct from waiting.
  function estimate(prices) {
    for (const price of prices ?? []) {
      if (!price.missing || price.exceedsCapacity) continue
      const rate = state.resources.find(r => r.id === price.id)?.perTick * ticksPerSecond
      if (rate > 0) price.estimatedSeconds = Math.ceil(price.missing / rate)
    }
  }
  for (const c of choices) estimate(c.prices)
  if (!choice) estimate(facts?.prices)
  // Avoid resending the entire science tree for each gather or craft.
  // An explicit target query always returns the full graph.
  if (facts?.unlocksFrom && !target && goal?.support === 'research') {
    facts.unlocksFrom = facts.unlocksFrom.filter(t => !t.researched && t.unlocked)
  }
  const village = { kittens:g.village.sim.kittens.length, capacity:g.village.sim.maxKittens, free:g.village.getFreeKittens(),
    woodcutters:g.village.getJob('woodcutter').value, scholars:g.village.getJob('scholar').value }
  if (goal?.noticeVersion >= 4) village.jobs = Object.fromEntries(g.village.jobs.filter(j => j.unlocked || j.value).map(j => [j.name,j.value]))
  const floor = foodReserve(g,goal)
  if (floor) village.catnipReserve = floor
  return { ...state, ticksPerSecond, village, choices, ...(facts && { target:facts }) }
}

export function actionQuote(choice) {
  return JSON.stringify([choice.stage, choice.prices.map(p => [p.id,p.amount])])
}

export function blocked(session, cloudBusy) {
  if (session.runtime.g.devMode || session.runtime.g.isReadOnly()) return 'invalid_game_mode'
  if (session.runtime.g.isPaused) return 'paused'
  if (session.runtime.signals.prompt || session.catchingUp) return 'confirmation_pending'
  if (session.proposal) return 'proposal_pending'
  if (session.saveError) return 'save_failed'
  if (cloudBusy) return 'cloud_busy'
}

export const protectedResources = new Set(['paragon','burnedParagon','karma','timeCrystal','relic','void','blackcoin',
  'necrocorn','alicorn','sorrow','elderBox','bloodstone','unicorns','tears'])

export function purchaseRisk(g,id,meta,prices) {
  if (g.ironWill && meta?.breakIronWill) return 'exit_iron_will'
  if (id === 'buildings:factory' || id === 'buildings:workshop' && meta.val >= 1) {
    const p = g.science.getPolicy('scientificCommunism')
    if (!p.blocked && !p.researched) return 'exclusive_policy'
  }
  if (id.startsWith('policies:')) return 'exclusive_policy'
  if (id.startsWith('perks:')) return 'prestige'
  if (id.startsWith('pacts:')) return 'pact'
  if (id.startsWith('chronoforge:') || id.startsWith('voidSpace:')) return 'time'
  if (id.startsWith('transcendenceUpgrades:')) return 'rare_resources'
  if (prices.some(p => p.amount > 0 && protectedResources.has(p.id))) return 'rare_resources'
}

// A live button can still consume a protected reserve or waste an output.
// Explain that to the agent before approval, and apply it again before writing.
function spendingBlock(g, action, choice, goal) {
  // Older strategy grants have no in-game approval channel. Do not let
  // them silently make a newly protected purchase.
  if (goal?.noticeVersion === 4 && purchaseRisk(g,action.id,action.meta,choice.prices)) return 'player_required'
  if (action.id === 'gather' && !g.ironWill && g.gatherClicks >= 2499) return 'gather_cooldown'
  const reserved = productionBlock(g,action.id,goal,choice.prices)
  if (reserved) return reserved
  for (const p of choice.prices) {
    const remaining = g.resPool.get(p.id).value - p.amount
    if (!Number.isFinite(remaining) || remaining < (goal?.reserves?.find(r => r.id === p.id)?.amount ?? 0)) {
      return 'reserve_limit'
    }
  }
  if (action.resource) {
    const { maxValue:max, value } = action.resource
    if (action.id === 'gather' ? !(max > 0 && value + 1 <= max) : max > 0 && value >= max) return 'capacity'
  }
}

// Re-read the quote immediately before execution. Ticks may affect prices,
// capacity and affordability without changing Session.revision.
export function validateAction(session, snapshot, id, count, goal) {
  const { g } = session.runtime
  const action = describeAction(g,id)
  const repeat = id === 'gather' || (goal?.support === 'research' || goal?.noticeVersion >= 4) && (id === 'refine' || action.kind === 'craft')
  check(Number.isSafeInteger(count) && count >= 1 && count <= (repeat ? 20 : 1), 'invalid_count')
  check(snapshot.tab === action.tab && snapshot.quotes.has(id), 'not_quoted')
  if (goal) check(permitted(goal,id,action.stage), 'outside_goal')
  const choice = agentTab(session,action.tab).choices.find(c => c.id === id)
  check(choice?.enabled, 'unavailable')
  if (action.spent) check(choice.prices.some(p => p.id === action.spent && p.amount > 0), 'unverified_cost')
  check(snapshot.quotes.get(id) === actionQuote(choice), 'quote_changed')
  const reason = spendingBlock(g,action,choice,goal)
  check(!reason,reason)
  return { action, choice }
}
