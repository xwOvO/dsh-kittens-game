import { plain } from './adapter.js'

// Use the engine's row formatter hook. The game still chooses the relevant
// stack, computes all modifiers and formats its own cap/depletion forecasts.
export function resourceDetail(runtime, resource, row) {
  const {g, signals} = runtime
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

export function toolbarDetail({g,t,language}, id, toolbar) {
  const v = g.village
  const pool = g.resPool
  const lines = []
  const line = (label,value,depth = 0) => lines.push({label:plain(label).replace(/[:：]$/,''),value:plain(value),depth})
  const percent = value => g.getDisplayValueExt(value,true) + '%'
  if (id === 'toolbar:energy') {
    const watts = value => g.getDisplayValueExt(value,true) + t('unit.watt')
    line(t('navbar.energy.prod.short'), watts(pool.energyProd))
    line(t('navbar.energy.cons.short'), watts(-pool.energyCons))
    line(language === 'en' ? 'Winter' : '冬季结余', watts(pool.energyWinterProd - pool.energyCons))
    if (pool.energyCons > pool.energyProd) line(t('navbar.energy.penalty'), percent((pool.getEnergyDelta()-1)*100))
    return {id, title:language === 'en' ? 'Energy' : '能量', summary:toolbar.energy, lines}
  }
  if (id === 'toolbar:pollution' && toolbar.pollution) {
    return {id, title:toolbar.pollution.label, lines, note:plain(g.bld.getDetailedPollutionInfo())}
  }
  if (id === 'toolbar:happiness') {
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
    return {id, title:t('village.census.lbl.happiness'), summary:toolbar.happiness, lines}
  }
}
