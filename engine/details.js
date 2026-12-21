import { plain } from './adapter.js'

// Use the engine's row formatter hook. The game still chooses the relevant
// stack, computes all modifiers and formats its own cap/depletion forecasts.
export function resourceDetail(runtime, resource, row) {
  const {g, signals} = runtime
  const name = resource.name
  const hasDetail = g.getResourcePerTick(name, false) !== 0 || g.getResourcePerTickConvertion(name) !== 0 ||
    g.workshop.getEffectEngineer(name) !== 0 || g.getResourcePerDay(name) !== 0 ||
    g.getResourceOnYearProduction(name) !== 0 || name === 'antimatter' ||
    name === 'kittens' && g.village.sim.kittens.length < g.village.sim.maxKittens ||
    !!g.workshop.getConsumptionEngineers()[name]
  if (!hasDetail) return
  const lines = []
  let note = ''
  if (g.resPool.resources.includes(resource)) {
    signals.stack = (label, value) => {
      const name = plain(label)
      const prefix = name.match(/^(?:\|->\s*)+/)?.[0] ?? ''
      lines.push({label:name.slice(prefix.length).replace(/:$/, ''), value:plain(value),
        depth:prefix.split('|->').length-1})
    }
    try { note = plain(g.getDetailedResMap(resource)) }
    finally { delete signals.stack }
  }
  const fill = resource.maxValue > 0 ? Math.round(100 * resource.value / resource.maxValue) + '%' : ''
  return {id:'resource:'+row.id, title:row.label, fill, summary:row.display + (row.cap ? ' / ' + row.cap : ''),
    rate:row.rate, lines, note}
}

export function craftDetail({g,t}, recipe, count, id) {
  const lines = g.workshop.getCraftPrice(recipe).map(price => {
    const source = g.resPool.get(price.name)
    const cost = count * price.val
    return {label:plain(source.title), value:g.getDisplayValueExt(-cost,true), missing:source.value < cost}
  })
  const gain = g.getResCraftRatio(recipe.name)
  const title = plain(g.resPool.get(recipe.name).title)
  return {id, title, summary:g.getDisplayValueExt(count * (1 + gain),true), lines,
    note:plain(t('workshop.craft.effectiveness',[g.getDisplayValueExt(gain*100)]))}
}

// The calendar's date and cycle marker each have their own tooltip upstream.
// They are plain hover details rather than button models, so reproduce the
// upstream visibility and text rules directly from the calendar state.
export function calendarDetail(runtime, id) {
  const { g, t } = runtime
  const cal = g.calendar
  if (id === 'calendar:date') {
    const lines = []
    if (cal.year > 100000) lines.push({label:plain(t('calendar.year.tooltip')), value:cal.year.toLocaleString()})
    if (g.science.get('paradoxalKnowledge').researched) {
      const trueYear = Math.trunc(cal.trueYear())
      lines.push({label:plain(t('calendar.trueYear')),
        value:trueYear > 100000 ? trueYear.toLocaleString() : String(trueYear)})
    }
    return lines.length ? {id, title:'', lines} : undefined
  }
  if (id === 'calendar:cycle') {
    const cycle = cal.cycles[cal.cycle]
    if (!cycle || !g.science.get('astronomy').researched) return
    const lines = []
    const percent = value => (value > 1 ? '+' : '') + ((value - 1) * 100).toFixed(0) + '%'
    const effects = (heading, list) => {
      lines.push({label:plain(heading), value:''})
      for (const [effect, value] of Object.entries(list)) {
        lines.push({label:plain(g.getEffectMeta(effect).title) + ':', value:percent(value)})
      }
    }
    if (g.prestige.getPerk('numerology').researched) effects(t('cycle.effects.title') + ':', cycle.effects)
    if (g.prestige.getPerk('numeromancy').researched && cal.festivalDays) {
      effects(t('cycle.effects.festival.title'), cycle.festivalEffects)
    }
    return {id, title:plain(cycle.title) + ' (' + t('calendar.year') + ' ' + cal.cycleYear + ')', lines}
  }
}

export function pollutionNotice({g,t}) {
  // The original's unread state changes with the warning, not with the ppm.
  const bld = g.bld
  const pollution = bld.cathPollution
  const eqPol = bld.getEquilibriumPollution()
  const eqLvl = bld.getPollutionLevel(eqPol)
  const level = bld.getPollutionLevel()
  const shown = bld.getPollutionLevel(pollution * 2)
  const warnings = []
  if (level >= 4) {
    warnings.push(t('pollution.level1'), t('pollution.level2'),
      t('pollution.level3', [g.villageTab.getVillageTitle()]), t('pollution.level4'))
  } else if (shown === 3 || level === 3) {
    warnings.push(t('pollution.level1'), t('pollution.level2'),
      t('pollution.level3', [g.villageTab.getVillageTitle()]))
  } else if (shown === 2) warnings.push(t('pollution.level1'), t('pollution.level2'))
  else if (shown === 1) warnings.push(t('pollution.level1'))
  else warnings.push(t('pollution.level0'))
  const warnLevel = bld.getPollutionLevel(pollution * 4)
  if (warnLevel >= 1 && warnLevel <= 4 && warnLevel > shown && warnLevel <= eqLvl) {
    warnings.push(t('pollution.level' + warnLevel + '.warning'))
  }
  if (pollution * 1.5 < eqPol || eqLvl > level) warnings.push(t('pollution.increasing'))
  else if (pollution >= 0 && bld.cathPollutionPerTick <= 0 && eqLvl < level) warnings.push(t('pollution.cleaning'))
  else if (eqLvl === level && eqPol > 0) warnings.push(t('pollution.equilibrium'))
  else warnings.push(t('pollution.pristine'))
  return warnings.map(plain).join('\n')
}

export function toolbarDetail({g,t}, id, toolbar) {
  const v = g.village
  const pool = g.resPool
  const lines = []
  const line = (label,value,depth = 0) => lines.push({label:plain(label).replace(/[:：]$/,''),value:plain(value),depth})
  if (id === 'toolbar:energy' && toolbar.energy) {
    line(t('navbar.energy.prod.short'), g.getDisplayValueExt(pool.energyProd,true,false) + t('unit.watt'))
    line(t('navbar.energy.cons.short'), '-' + g.getDisplayValueExt(pool.energyCons) + t('unit.watt'))
    if (pool.energyCons > pool.energyProd) {
      line(t('navbar.energy.penalty'), '-' + Math.floor((1-pool.getEnergyDelta())*100) + '%')
    }
    return {id, title:'', lines}
  }
  if (id === 'toolbar:pollution' && toolbar.pollution) {
    const ppm = toolbar.pollution.value || t('pollution.unspecified')
    return {id, title:'', lines, note:toolbar.pollutionNotice + '\nCO₂: ' + ppm}
  }
  if (id === 'toolbar:happiness' && toolbar.happiness) {
    const part = (label, amount, sign = '', depth = 0) =>
      line(t('village.happiness.' + label), sign + g.getDisplayValueExt(amount,false,false,0) + '%',depth)
    part('base',100 + g.getEffect('challengeHappiness'))
    part('buildings',Math.floor(g.getEffect('happiness')),'+')
    const luxuries = pool.resources.filter(r => r.type !== 'common' && r.value > 0)
    const nonStacking = pool.get('elderBox').value && pool.get('wrappingPaper').value ? 1 : 0
    part('rare.resources',(luxuries.length - nonStacking) * (10 + g.getEffect('luxuryHappinessBonus')) +
      luxuries.filter(r => r.type === 'uncommon').length * g.getEffect('consumableLuxuryHappiness'),'+')
    const karma = v.getHappinessFromKarma()
    if (karma > 0) part('karma',karma,'+')
    if (g.calendar.festivalDays > 0) part('festival',30 * (1 + g.getEffect('festivalRatio')),'+')
    const population = v.getUnhappiness() / (1 + g.getEffect('unhappinessRatio'))
    const reduction = population * g.getEffect('unhappinessRatio',true)
    part('penalty',population + reduction,'-')
    part('penalty.base',population,'-',1)
    part('penalty.mitigated',-reduction,'',1)
    part('environment',v.getEnvironmentEffect())
    if (v.getOverpopulation() > 0) part('overpopulation',2 * v.getOverpopulation(),'-')
    return {id, title:'', lines}
  }
}
