// A capability is constructed from a live control, never from a caller's
// command. Closures below stay inside the single writer for one synchronous
// inspection or execution. Snapshots keep only scalar quotes and view keys.
import { plain } from './adapter.js'
import { check, cost, describeAction, gameButton, inspectGame, protectedResources, purchaseRisk, routineTarget } from './agent.js'
import { catalog } from './catalog.js'
import { identity } from './census.js'
import { craftBatches, queueState, snapshot } from './snapshot.js'

const groups = {
  policies:['Science',g => g.science.policies],
  perks:['Science',g => g.prestige.perks],
  zebraUpgrades:['Workshop',g => g.workshop.zebraUpgrades],
  spaceMission:['Space',g => g.space.programs],
  spaceBuilding:['Space',g => g.space.planets.flatMap(p => p.buildings)],
  religion:['Religion',g => g.religion.religionUpgrades],
  zigguratUpgrades:['Religion',g => g.religion.zigguratUpgrades],
  transcendenceUpgrades:['Religion',g => g.religion.transcendenceUpgrades],
  pacts:['Religion',g => g.religion.pactsManager.pacts],
  chronoforge:['Time',g => g.time.chronoforgeUpgrades],
  voidSpace:['Time',g => g.time.voidspaceUpgrades],
  challenge:['Challenges',g => g.challenges.challenges],
  tradeBtn:['Trade',g => g.diplomacy.races]
}
const special = {
  Bonfire:['observe','undo'],
  Village:['loadout:new','loadout:defaults','loadout:clear','job:clear','village:festivalBtn','village:optimizeJobsBtn','village:promoteKittensBtn','village:redeemGiftBtn','explore:last'],
  Science:['prestige:burnParagon','prestige:turnHGOff'],
  Trade:['explore','feedBtn:leviathans','buyBcoin:leviathans','sellBcoin:leviathans','crashBcoin:leviathans'],
  Religion:['religion:sacrificeBtn','religion:sacrificeAlicornsBtn','religion:refineBtn','religion:refineTCBtn',
    'religion:praiseBtn','religion:adoreBtn','religion:transcendBtn'],
  Time:['time:0','reset:0','chronoforge:0','chronoforge:1','voidSpace:0'],
  Challenges:['challenge:apply','reserve:claim']
}
const number = x => Number(x || 0)
const up = (before,after) => after > before
const down = (before,after) => after < before
const changed = (before,after) => after !== before
const pending = g => g.challenges.challenges.filter(c => c.pending).map(c => c.name)
const label = meta => plain(meta.label || meta.title || meta.name)
const resource = (g,id) => () => g.resPool.get(id).value
const live = m => m.val ?? Number(!!m.researched)

function metadata(g,id) {
  if (gameButton(id)) return describeAction(g,id)
  const [kind,name] = id.split(':')
  const tab = Object.keys(special).find(key => special[key].includes(id))
  if (tab) return {id,tab}
  if (/^(kitten|loadout):\d+$/.test(id)) return {id,tab:'Village'}
  if (/^queue:/.test(id)) return {id,tab:'Queue'}
  const type = kind === 'embassyButton' ? 'tradeBtn' : kind
  check(Object.hasOwn(groups,type) && id === kind+':'+name,'unsupported_action')
  const [page,rows] = groups[type]
  const meta = rows(g).find(m => m.name === name)
  check(meta,'unknown_action')
  return {id,kind,name,tab:page,meta,label:label(meta)}
}

// Never replay a controller or expose an imported string to restore a receipt.
// A particular kitten, queue entry or upgrade may no longer be present.
export function receiptLabel(g,id) {
  check(typeof id === 'string' && /^[\w-]+(?::[\w-]+)*(?:\/[\w-]+)*$/.test(id) && id.length <= 180,'invalid_goal')
  const base = id.split('/')[0]
  const action = metadata(g,base)
  return id === base ? action.label || id : id
}

function extraFacts(g,focus,choice) {
  const {meta,id,tab,kind} = focus
  const info = {id,tab,visible:!!choice,enabled:!!choice?.enabled,...choice}
  if (!meta) return info
  info.label ??= label(meta)
  info.unlocked = !!meta.unlocked
  info.description = [meta.description,meta.effectDesc].filter(s => typeof s === 'string').map(plain).join(' ')
  if (meta.effects) info.effects = Object.fromEntries(Object.entries(meta.effects).filter(([,n]) => Number.isFinite(n)))
  if (meta.unlocks) info.unlocks = Object.fromEntries(Object.entries(meta.unlocks)
    .filter(([,ids]) => Array.isArray(ids) && ids.every(id => typeof id === 'string')))
  for (const key of ['researched','val','on','active','pending','requiredLeaderJob','tier','faith','embassyLevel','energy','duration']) {
    if (['boolean','string','number'].includes(typeof meta[key])) info[key] = meta[key]
  }
  if (meta.blocks) info.excludes = meta.blocks.map(name => 'policies:'+name)
  if (meta.blocked) info.excluded = true
  if (!choice && meta.prices) info.basePrices = meta.prices.map(p => ({id:p.name,amount:p.val}))
  info.unlocksFrom = []
  for (const [group,rows] of [['tech',g.science.techs],['upgrades',g.workshop.upgrades],['perks',g.prestige.perks],
    ['spaceMission',g.space.programs],['policies',g.science.policies],['zigguratUpgrades',g.religion.zigguratUpgrades]]) {
    for (const row of rows) if (row.unlocks?.[kind]?.includes(meta.name)) {
      info.unlocksFrom.push({id:group+':'+row.name,label:label(row),value:live(row)})
    }
  }
  if (kind === 'spaceBuilding') info.planet = g.space.planets.find(p => p.buildings.includes(meta))?.name
  return info
}

function limits(g,meta) {
  if (meta?.requiredLeaderJob && g.village.leader && g.village.leader.job !== meta.requiredLeaderJob) return 'leader_job'
  if (meta?.blocked || meta?.blocks?.some(n => g.science.getPolicy(n).researched)) return 'exclusive_policy'
  if (meta?.name === 'transkittenism' && g.bld.getBuildingExt('aiCore').meta.effects.aiLevel >= 15) return 'ai_level'
}

function villageState(g) {
  return JSON.stringify(g.village.sim.kittens.map(k => [identity(k),k.job,k.engineerSpeciality,!!k.isLeader]))
}

// Main controls returning the counter/effect to check after a click. A
// controller reporting "handled" alone is not evidence of a successful buy.
function mainPlan(g,item,base) {
  const {id} = item
  const {meta,kind,name} = base
  const risk = purchaseRisk(g,id,meta,item.prices)
  const spend = (spent,confirmation,amount) => ({spent,read:resource(g,spent),verify:down,confirmation,
    ...(amount !== undefined && {prices:[{id:spent,amount}]})})
  const stateChange = read => {
    const original = read()
    return () => Number(read() !== original)
  }
  if (gameButton(id)) {
    const action = describeAction(g,id)
    return {read:() => describeAction(g,id).value,verify:action.spent ? down : up,spent:action.spent,confirmation:risk,
      repeat:!risk && (id === 'gather' || id === 'refine' || kind === 'craft')}
  }
  if (kind === 'tradeBtn') return {...spend('manpower',risk),identity:name}
  if (kind === 'embassyButton') return {read:() => number(meta.embassyLevel),confirmation:risk}
  if (id === 'challenge:ironWill' || id === 'challenge:apply' || id === 'reset:0') {
    return {read:() => g.stats.getStat('totalResets').val,confirmation:'reset',identity:pending(g),selection:item.selection}
  }
  if (kind === 'challenge') return {read:() => Number(!!meta.pending),verify:changed}
  if (id === 'pacts:payDebt') return {read:() => g.religion.pactsManager.necrocornDeficit,verify:down,confirmation:'pact'}
  if (meta) {
    const plan = {read:() => live(meta),confirmation:risk}
    if (kind === 'policies') {
      plan.blocked = limits(g,meta)
      plan.identity = meta.blocks
      if (name === 'upfrontPayment') {
        const extra = meta.effects.pactNecrocornUpfrontCost * g.religion.pactsManager.countActivePacts()
        plan.prices = item.prices.map(p => p.id === 'necrocorn' ? {...p,amount:p.amount+extra} : p)
      }
    }
    return plan
  }
  const religion = g.religion
  if (id.startsWith('loadout:')) {
    const list = g.village.loadoutController.loadouts
    if (id === 'loadout:new') return {read:() => list.length,confirmation:'loadout'}
    if (id === 'loadout:defaults') return {read:() => Number(list.some(row => row.isDefault)),verify:changed,confirmation:'loadout'}
    if (id === 'loadout:clear') return {read:() => list.length,verify:down,confirmation:'clear_loadouts',
      identity:list.map(row => identity(row,'loadout'))}
    const entry = list.find(row => identity(row,'loadout') === id)
    if (!entry) return
    return {read:stateChange(() => villageState(g)+entry.lastSelected),confirmation:'reassign',identity:id,allowNoChange:true}
  }
  switch (id) {
    case 'job:clear': return {read:() => g.village.getFreeKittens(),confirmation:'reassign',
      blocked:!g.village.jobs.some(j => j.value) && 'no_workers'}
    case 'village:festivalBtn': return {read:() => g.calendar.festivalDays,
      blocked:!g.prestige.getPerk('carnivals').researched && g.calendar.festivalDays >= g.calendar.daysPerSeason*g.calendar.seasonsPerYear && 'festival_active'}
    case 'village:optimizeJobsBtn': return {read:stateChange(() => villageState(g)),allowNoChange:true}
    case 'village:promoteKittensBtn': return {read:() => g.village.sim.kittens.reduce((n,k) => n+k.rank,0),
      confirmation:'promote_all',blocked:!g.village.sim.kittens.some(k => g.village.sim.canPromote(k)) && 'no_candidates'}
    case 'village:redeemGiftBtn': return spend('elderBox','rare_resources',1)
    case 'explore': return spend('manpower')
    case 'feedBtn:leviathans': return {...spend('necrocorn','sacrifice',1),
      blocked:g.diplomacy.get('leviathans').energy >= g.diplomacy.getMarkerCap() && 'capacity'}
    case 'buyBcoin:leviathans': return {...spend('relic','exchange_all',resource(g,'relic')()),identity:g.calendar.getCryptoPrice()}
    case 'sellBcoin:leviathans': return {...spend('blackcoin','exchange_all',resource(g,'blackcoin')()),identity:g.calendar.getCryptoPrice()}
    case 'crashBcoin:leviathans': return spend('timeCrystal','exchange_all')
    case 'prestige:burnParagon': return spend('paragon','burn_paragon',resource(g,'paragon')())
    case 'prestige:turnHGOff': return {read:() => religion.activeHolyGenocide,verify:down,confirmation:'prestige'}
    case 'religion:praiseBtn': return {...spend('faith'),blocked:resource(g,'faith')() <= 0.0001 && 'no_faith',all:'faith'}
    case 'religion:adoreBtn': return {read:() => religion.faith,verify:down,confirmation:'adore',blocked:religion.faith <= 0.01 && 'no_faith'}
    case 'religion:transcendBtn': return {read:() => religion.transcendenceTier,confirmation:'transcend',
      blocked:religion.faithRatio <= religion._getTranscendNextPrice() && 'insufficient_epiphany'}
    case 'religion:sacrificeBtn': return spend('unicorns','sacrifice')
    case 'religion:sacrificeAlicornsBtn': return spend('alicorn','sacrifice')
    case 'religion:refineTCBtn': return spend('timeCrystal','rare_resources')
    case 'religion:refineBtn': return {...spend('tears','rare_resources'),blocked:g.resPool.get('sorrow').value >= g.resPool.get('sorrow').maxValue && 'capacity'}
    case 'time:0': return {read:() => Number(g.time.isAccelerated),verify:changed}
    case 'chronoforge:0':
    case 'chronoforge:1': return {read:() => g.calendar.year,confirmation:'skip_time'}
    case 'voidSpace:0': return {read:() => g.time.getVSU('usedCryochambers').val,verify:down,confirmation:'time'}
    case 'reserve:claim': return {read:() => Number(g.challenges.reserves.reservesExist()),verify:down,confirmation:'claim'}
  }
}

// One native batch is one click. Resolve the amount and full price here
// and again just before clicking. Never synthesize a modifier, repeat an
// unbounded number of calls, or accept a quantity supplied by the model.
function batchPlans(g,item,base,view,village,add) {
  const {id,kind,name,meta} = base
  if (!item.enabled) return
  const offer = (key,batch,prices,plan) => {
    if (!Number.isSafeInteger(batch) || batch <= 0 || !prices.length ||
        prices.some(p => !Number.isFinite(p.amount) || p.amount < 0) || !prices.some(p => p.amount > 0)) return
    const risk = purchaseRisk(g,id,meta,prices)
    add({id:id+'/'+key,label:item.label,enabled:true,buttonLink:kind !== 'craft'},{...plan,prices,batch,confirmation:risk})
  }
  const spend = (key,batch,prices) => {
    const charge = prices.find(p => p.amount > 0)
    if (!charge) return
    offer(key,batch,prices,{spent:charge.id,read:resource(g,charge.id),
      verify:(before,after) => after < before &&
        Math.abs(before-after-charge.amount) <= 1e-8 * Math.max(1,before)})
  }
  if (id === 'village:huntBtn') {
    const price = 100 - g.getEffect('huntCatpowerDiscount')
    if (!(price > 0) || g.challenges.isActive('pacifism')) return
    for (const [key,divisor] of [['allLink0',1],['halfLink0',2],['fifthLink0',5]]) {
      if (!item.links.some(l => l.id === id+'/'+key && !l.disabled)) continue
      const n = Math.floor(g.village.getMaxHuntAmt()/divisor)
      spend(key,n,[{id:'manpower',amount:price*n}])
    }
  } else if (kind === 'tradeBtn' && item.links.some(l => l.id === id+'/100' && !l.disabled)) {
    const d = g.diplomacy
    const n = d.getMaxTradeAmt(meta)
    if (!meta.unlocked || !n || !d.hasMultipleResources(meta,n)) return
    spend('100',n,[{id:'manpower',amount:d.getManpowerCost()*n},{id:'gold',amount:d.getGoldCost()*n},
      {id:meta.buys[0].name,amount:meta.buys[0].val*n*d.getTradeVolume()}])
  } else if (kind === 'craft' && meta.unlocked && g.bld.get('workshop').on > 0) {
    const r = g.resPool.get(name)
    if (!r.unlocked || !r.craftable) return
    for (const {percent,count} of craftBatches(g,name)) {
      const prices = g.workshop.getCraftPrice(meta).map(p => ({id:p.name,amount:p.val*count}))
      const output = count*(1+g.getResCraftRatio(name))
      const food = prices.find(p => p.id === 'catnip')?.amount
      const blocked = !Number.isFinite(output) || output <= 0 || r.maxValue > 0 && r.value+output > r.maxValue ?
        'capacity' : food && g.resPool.get('catnip').value-food < (village.catnipReserve || 0) ? 'winter_reserve' : undefined
      offer(percent,count,prices,{read:resource(g,name),amount:output,blocked,
        command:{op:'act',id:'quick:'+name+':'+percent,view}})
    }
  }
}

// Ignore cosmetic switches and unbounded buy-all shortcuts. All amounts and
// directions come from the actual control, including the original stage.
function sidePlan(g,base,link) {
  const {id,kind,meta,name} = base
  const key = link.id.slice(id.length+1)
  if (id.startsWith('loadout:')) {
    const list = g.village.loadoutController.loadouts
    const entry = list.find(row => identity(row,'loadout') === id)
    if (!entry) return
    if (key === 'editLinks/delete') return {read:() => Number(list.includes(entry)),verify:down,confirmation:'clear_loadouts'}
    if (key === 'editLinks/save') {
      const config = () => JSON.stringify([entry.jobs,entry.engineerJobs,entry.leaderJob,entry.leaderTrait?.name])
      const prior = config()
      return {read:() => Number(config() !== prior),confirmation:'loadout',allowNoChange:true}
    }
    return
  }
  if (kind === 'job' || kind === 'craft') {
    const match = /^(un)?assign(Craft)?Links\/(?:un)?assign(5|25|100|all)?$/i.exec(key)
    if (!match || !!match[2] !== (kind === 'craft')) return
    const remove = !!match[1]
    const free = kind === 'craft' ? g.village.getFreeEngineers() : Math.min(g.village.getFreeKittens(),g.village.getJobLimit(name)-meta.value)
    const amount = Math.min(remove ? meta.value : free,Number(match[3] || 1) || Infinity)
    return {read:() => meta.value,verify:remove ? down : up,amount,blocked:amount <= 0 && 'no_workers',
      identity:meta.value,confirmation:kind === 'craft' && !remove && meta.prices.some(p => protectedResources.has(p.name)) ? 'rare_resources' : undefined}
  }
  if (!['buildings','spaceBuilding','religion','chronoforge','voidSpace','transcendenceUpgrades','zigguratUpgrades','pacts'].includes(kind)) return
  if (key === 'sell') return {read:() => meta.val,verify:down,confirmation:'sell',identity:meta.val}
  if (kind === 'buildings' && /^stageLinks\/(upgrade|downgrade)\/\d+$/.test(key)) {
    const stage = meta.stage+(key.includes('/upgrade/') ? 1 : -1)
    return {read:() => meta.stage,verify:changed,confirmation:'stage',identity:meta.val,
      destination:plain(meta.stages[stage]?.label)}
  }
  if (key === 'toggleAutomationLink0') {
    return {read:() => Number(!!meta.isAutomationEnabled),verify:changed,confirmation:kind === 'chronoforge' ? 'time' : undefined}
  }
  if (key === 'togglableOnOffLink0' || /^(on|off)(25|All)?$/.test(key)) {
    return {read:() => meta.on,verify:changed,identity:[meta.val,meta.on],
      confirmation:name === 'holyGenocide' ? 'prestige' : undefined}
  }
}

function censusPlans(g,section,add) {
  const {village} = g
  const kittens = new Map(village.sim.kittens.map(k => [identity(k),k]))
  for (const row of section.rows) {
    const k = kittens.get(row.id)
    if (!k) continue
    for (const item of row.controls) {
      const action = item.id.split('/')[1]
      const label = row.label+' · '+item.label
      const player = {identity:[row.id,k.job,k.rank,!!k.isLeader]}
      if (action === 'leader' && !k.isLeader) {
        const policy = g.science.getPolicy('theocracy')
        add({...item,label},{...player,read:() => Number(village.leader === k),
          blocked:policy.researched && k.job !== policy.requiredLeaderJob && 'leader_job'})
      }
      if (action === 'unassign') add({...item,label},{...player,read:() => Number(!!k.job),verify:down})
      if (action === 'promote') add({...item,label},{...player,read:() => k.rank,
        prices:[{id:'gold',amount:25*(k.rank+1)}]})
      if (action === 'favorite') add({...item,label},{...player,read:() => Number(!!k.favorite),verify:changed})
    }
  }
}

function queuePlans(runtime,args,add) {
  const data = queueState(runtime,{queue:true})
  if (!data) return
  const queue = runtime.g.time.queue
  const {sources,length,cap} = data
  const items = data.items.map(({type,id,count,label}) => ({type,id,count,label}))
  const order = () => JSON.stringify(queue.queueItems.map(i =>
    i && typeof i === 'object' ? [identity(i,'queue'),i.type,i.name,i.value] : null))
  const initial = order()
  function edit(command,id,label,enabled) {
    const estimate = command.change === 'add' ? queue.getQueueElementControllerAndModel({type:command.type,name:command.id})
      ?.model?.prices?.map(p => ({id:p.name,amount:p.val})) : undefined
    add({id,label,enabled,prices:[]},{identity:initial,confirmation:'queue',command:{op:'queue',...command},
      estimate,read:() => Number(order() !== initial)})
  }
  for (const [index,item] of data.items.entries()) {
    if (item.invalid) continue
    const {type,id,count,token,label} = item
    for (const change of ['up','down','remove','drop']) {
      if (change === 'up' && !index || change === 'down' && index === items.length-1 || change === 'drop' && count === 1) continue
      edit({change,index,type,id,count,token},'queue:'+change+':'+index,label+' × '+count,true)
    }
  }
  const source = args.queueSource || args.target?.match(/^queue:add:([\w-]+):/)?.[1]
  for (const {id:type,options} of sources) {
    if (type !== source) continue
    for (const {id,label,stage} of options) {
      const duplicate = items.at(-1)?.id === id && queue.queueNonStackable.includes(type)
      edit({change:'add',type,id,stage},'queue:add:'+type+':'+id,label,length < cap && !duplicate)
    }
  }
  return {sources:sources.map(s => s.id),items,length,cap}
}

function details(runtime,page) {
  const {g} = runtime
  const sections = page.sections
  switch (page.tab) {
    case 'Village': {
      const section = sections.find(s => s.census)
      if (!section) return {}
      const {page:offset,total,filters,selected} = section.census
      return {census:{page:offset,total,traits:filters.trait.map(t => t.id),selected,government:section.note,
        rows:section.rows.map(({id,label,value,skills,leader}) => ({id,label,value,skills,leader}))}}
    }
    case 'Workshop': return {engineers:{free:g.village.getFreeEngineers(),
      crafts:Object.fromEntries(g.workshop.crafts.filter(c => c.value).map(c => [c.name,c.value])),
      consumption:g.workshop.getConsumptionEngineers()}}
    case 'Trade': return {trade:sections.filter(s => s.race).map(s => {
      const r = g.diplomacy.get(s.id)
      return {id:s.id,race:s.race,terms:s.terms,blackcoinPrice:s.quote?.value,embassy:r.embassyLevel,standing:r.standing,energy:r.energy,duration:r.duration}
    })}
    case 'Religion': {
      const r = g.religion
      return {religion:{worship:r.faith,epiphany:r.faithRatio,tier:r.transcendenceTier,
        nextTranscend:r._getTranscendNextPrice(),corruption:r.corruption,deficit:r.pactsManager.necrocornDeficit,
        notes:sections.flatMap(s => s.note ? [s.note] : [])}}
    }
    case 'Space': return {space:{planets:g.space.planets.filter(p => p.unlocked).map(p => ({
      id:p.name,label:label(p),reached:!!p.reached,routeDays:p.routeDays,buildings:p.buildings.filter(b => b.val).map(b => [b.name,b.on,b.val])
    })),routeSpeed:g.getEffect('routeSpeed') || 1,missions:g.space.programs.filter(p => p.val).map(p => p.name)}}
    case 'Time': return {time:{accelerated:g.time.isAccelerated,heat:g.time.heat,maxHeat:g.getEffect('heatMax'),
      cooling:g.getEffect('heatPerTick'),furnaceHeat:g.time.getCFU('blastFurnace').heat,
      reset:sections.find(s => s.id === 'reset')?.note}}
    case 'Challenges': return {challenges:g.challenges.challenges.filter(c => c.unlocked || c.active).map(c =>
      ({id:c.name,pending:c.pending,active:c.active,completions:c.on,
        effects:Object.fromEntries(Object.entries(c.totalEffectsCached || {}).filter(([,n]) => Number.isFinite(n) && n !== 0))})),
      reserves:sections.filter(s => s.id === 'reserves').map(({note,rows}) => ({note,rows}))}
    case 'Stats':
    case 'Achievements': return {reports:sections.map(({title,note,rows}) => ({title,note,rows:rows.filter(r => r.label !== '???')}))}
    default: return {}
  }
}

function commonFacts(runtime,state,args) {
  const {g} = runtime
  const cal = g.calendar
  Object.assign(state.calendar,{festivalDays:cal.festivalDays,observeTicks:cal.observeRemainingTime,
    ...(g.science.get('astronomy').researched && {cycle:cal.cycles[cal.cycle]?.name,cycleYear:cal.cycleYear})})
  Object.assign(state.village,{happiness:g.village.happiness,leader:g.village.leader && identity(g.village.leader),
    winterCatnipPerTick:g.winterCatnipPerTick})
  state.world = {ironWill:g.ironWill,challenges:g.challenges.challenges.filter(c => c.active).map(c => c.name),
    energy:{production:g.resPool.energyProd,consumption:g.resPool.energyCons,winter:g.resPool.energyWinterProd},
    pollution:g.opts.disablePollution ? undefined : g.bld.cathPollution,queue:g.getFeatureFlag('QUEUE') ? g.time.queue.queueLength() : undefined}
  if (args.resource) {
    check(state.resources.some(r => r.id === args.resource),'invalid_resource')
    state.resource = snapshot(runtime,{tab:state.tab,focus:'resource:'+args.resource}).state.detail
  }
}

// Build the same projection for discovery and final validation. A target
// narrows a long page to one button and its side controls. Never pass a
// model-supplied view, command, selection, count modifier or handler through.
export function gameplay(session,args,goal,validating = false,routinePages) {
  check([5,6].includes(goal?.noticeVersion),'outside_goal')
  const {runtime} = session
  const {g,t} = runtime
  const target = args.target?.split('/')[0]
  const focus = target && metadata(g,target)
  const tab = args.tab || focus?.tab || (args.queueSource ? 'Queue' : 'Bonfire')
  const overview = !args.tab && !target && tab === 'Bonfire'
  const census = !target || !/^(village|job):/.test(target) ||
    args.census !== undefined || args.job || args.trait
  const view = {tab:tab === 'Queue' ? 'Bonfire' : tab}
  if (tab === 'Village') Object.assign(view,{census:args.census,job:args.job,trait:args.trait})
  // Only a synchronous list of routine targets shares this projection.
  // No controller, plan or inventory survives a write or a yield.
  const cached = routinePages?.get(tab)
  const page = cached?.page ?? catalog(runtime,view,() => true).page
  const extra = Object.hasOwn(groups,args.catalog)
  const state = cached ? {...cached.state} : inspectGame(session,{tab:view.tab,target:!routinePages && gameButton(target) ? target : undefined,
    catalog:extra ? undefined : args.catalog},goal,page)
  if (extra) state.catalog = Object.fromEntries(groups[args.catalog][1](g).map(row => [args.catalog+':'+row.name,label(row)]))
  const basics = cached?.basics ?? new Map(state.choices.map(c => [c.id,c]))
  if (routinePages && !cached) routinePages.set(tab,{page,basics,state:{...state}})
  const plans = new Map()
  state.choices = []
  const add = (item,plan) => {
    if (!plan) return
    const {id,label,enabled,checked,stage} = item
    const basic = basics.get(id)
    const prices = (plan.prices || !basic) ? (plan.prices || item.prices || []).map(p => cost(g,p.id,p.amount)) : basic.prices
    const value = plan.read()
    const confirmation = plan.confirmation
    const refused = goal.declined?.includes(id) || plan.batch && goal.declined?.includes(id.split('/')[0]) ||
      id.startsWith('queue:add:') && goal.declined?.includes(id.slice('queue:add:'.length))
    const reason = refused && 'player_declined' || basic?.blocked || plan.blocked || (plan.spent && !plan.all && !prices.some(p => p.id === plan.spent && p.amount > 0) && 'unverified_cost') ||
      (prices.some(p => !Number.isFinite(p.amount) || p.amount < 0 || p.missing > 0) && 'reserve_limit')
    const choice = {id,label,enabled:!!enabled,permitted:true,stage,value,prices,checked,
      blocked:reason || undefined,requiresConfirmation:confirmation,batch:plan.batch,amount:plan.amount,all:plan.all,estimate:plan.estimate}
    state.choices.push(choice)
    if (!enabled || !Number.isFinite(value)) return
    const command = plan.command ?? {op:'act',id,stage,view,selection:plan.selection,
      checked:checked === undefined ? undefined : !checked}
    // Only button links stop propagation to Web's document click counter.
    // Quick crafting uses the resource table, even for a whole batch.
    if (!item.buttonLink) command.clicks = 1
    const key = JSON.stringify([id,command,plan.identity,plan.batch,plan.amount,plan.estimate,confirmation,choice.blocked,
      prices.map(p => [p.id,p.amount])])
    plans.set(id,{...plan,key,choice,command,value,label,verify:plan.verify || up})
  }
  if (tab === 'Queue') {
    state.tab = 'Queue'
    state.queue = queuePlans(runtime,args,add)
  } else {
    if (!validating && (page.tab !== 'Village' || census)) Object.assign(state,details(runtime,page))
    for (const section of page.sections) {
      if (section.census && census) censusPlans(g,section,add)
      for (const item of section.items) {
        if (target && item.id !== target) continue
        // Only quote actions included in this projection. Explicit tab or
        // target queries still expose the full set and all prices.
        if (overview && item.id !== 'gather' && item.id !== 'refine') continue
        if (/^(autoPinnedButton:|challenge:effects)/.test(item.id)) continue
        const base = metadata(g,item.id)
        const plan = mainPlan(g,item,base)
        if (!plan) continue
        add(item,plan)
        const main = state.choices.at(-1)
        if (goal.noticeVersion === 6 && (item.id === 'village:huntBtn' || ['craft','tradeBtn'].includes(base.kind))) {
          if (target) batchPlans(g,item,base,view,state.village,add)
          else main.controls = true
        }
        if (base.meta?.on !== undefined) main.on = base.meta.on
        if (item.activity) main.activity = item.activity
        for (const link of item.links) {
          const side = sidePlan(g,base,link)
          if (!side) continue
          if (!target) { main.controls = true; break }
          add({id:link.id,label:item.label+' · '+(side.destination || link.label),enabled:!link.disabled,stage:item.stage,
            checked:link.checked,buttonLink:true},side)
        }
      }
    }
    if (page.tab === 'Bonfire') {
      if (g.calendar.observeRemainingTime > 0) add({id:'observe',label:t('navbar.observe'),enabled:true},
        {read:() => g.stats.getStat('eventsObserved').val})
      if (g.undoChange) {
        const entry = g.undoChange
        add({id:'undo',label:plain(entry.getEventDescription(entry.events[0])),enabled:true},
          {read:() => Number(g.undoChange !== entry),confirmation:'undo',command:{op:'undo',token:identity(entry,'undo')}})
      }
    }
    const map = g.village.map
    if (page.tab === 'Village' && map.lastBiome && !map.currentBiome && map.squad.hp >= map.getMaxHP() && g.village.getBiome(map.lastBiome)) {
      add({id:'explore:last',label:t('left.explore',[g.village.getBiome(map.lastBiome).title]),enabled:true},
        {read:() => Number(!!map.currentBiome),identity:map.lastBiome})
    }
  }
  if (target) {
    state.choices = state.choices.filter(c => c.id.split('/')[0] === target)
    for (const id of plans.keys()) if (id.split('/')[0] !== target) plans.delete(id)
    if (routinePages) {
      if (focus.kind === 'craft') state.target = {output:1 + g.getResCraftRatio(focus.name)}
      return {state,plans}
    }
    const choice = state.choices.find(c => c.id === args.target)
    if (state.target && target === args.target) Object.assign(state.target,choice)
    else state.target = extraFacts(g,focus,choice)
    if (args.target !== target && !choice) check(false,'unavailable')
    if (!validating && choice && !state.target.description && !args.target.includes('/') && tab !== 'Queue') {
      const info = catalog(runtime,{...view,focus:target}).page.sections.flatMap(s => s.items).find(i => i.id === target)
      if (info?.description) state.target.description = info.description
    }
  }
  if (!validating) commonFacts(runtime,state,args)
  return {state,plans}
}

// A short shopping list can share one snapshot across tabs. Only offer the
// requested main buttons and their native batches, never assignment links.
export const maxTargets = 8

export function routineGameplay(session,targets,goal,activeResources) {
  check(goal?.noticeVersion === 6,'outside_goal')
  check(Array.isArray(targets) && targets.length && targets.length <= maxTargets &&
    new Set(targets).size === targets.length && targets.every(routineTarget),'invalid_arguments')
  const choices = [], plans = new Map(), unavailable = []
  const pages = new Map()
  const relevant = new Set(activeResources ?? goal.watches?.map(rule => rule.id))
  let inventory, catnipReserve
  for (const target of targets) {
    // Reuse the exact controller/pricing path used at execution, without
    // assembling a whole tab's explanatory text or a second focused view.
    const {state,plans:live} = gameplay(session,{target},goal,true,pages)
    inventory ??= state.resources
    catnipReserve ??= state.village.catnipReserve
    if (!state.choices.length) unavailable.push(target)
    if (target.startsWith('craft:')) relevant.add(target.slice(6))
    if (target === 'refine') relevant.add('wood')
    if (target === 'gather') relevant.add('catnip')
    for (const item of state.choices) {
      const {id,enabled,permitted,blocked,requiresConfirmation,batch,amount,all,prices} = item
      if (id !== target && !batch) continue
      if (live.has(id)) plans.set(id,live.get(id))
      for (const price of prices) relevant.add(price.id)
      if (all) relevant.add(all)
      choices.push({id,enabled,permitted,blocked,requiresConfirmation,batch,
        amount:amount ?? (id === target ? state.target?.output : undefined),all,
        prices:prices.map(({id,amount,missing,exceedsCapacity}) => ({id,amount,missing:missing || undefined,exceedsCapacity}))})
    }
  }
  const resources = inventory.filter(r => relevant.has(r.id)).map(({id,value,max}) => ({id,value,max}))
  return {state:{resources,choices,catnipReserve,unavailable:unavailable.length ? unavailable : undefined},plans}
}

export function validatePlay(session,quote,id,count,goal,routinePages) {
  check(quote.quotes.has(id),'not_quoted')
  const query = quote.query.targets ? {target:id.split('/')[0]} : {...quote.query,catalog:undefined}
  const plan = gameplay(session,query,goal,true,routinePages).plans.get(id)
  check(plan,'unavailable')
  check(Number.isSafeInteger(count) && count >= 1 && count <= (plan.repeat ? 20 : 1),'invalid_count')
  check(!plan.choice.blocked,plan.choice.blocked)
  check(quote.quotes.get(id) === plan.key,'quote_changed')
  return plan
}
