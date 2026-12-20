// Stable identities survive sorting, filtering and new arrivals. Never send an
// engine object, function, or user-supplied kitten name as an action identifier.
const identities = new WeakMap()
const reserveRanks = new WeakMap()
let sequence = 0
export function identity(entity, type = 'kitten') {
  if (!identities.has(entity)) identities.set(entity, ++sequence)
  return type + ':' + identities.get(entity)
}

export function sortCensus(sim, sort) {
  switch (sort) {
    case 'favorite': return sim.sortKittensByFavorite()
    case 'color': return sim.sortKittensByColor()
    case 'variety': return sim.sortKittensByVariety()
    default: return sim.sortKittensByExp()
  }
}

export function censusModel({g,t,adapter}, view, register) {
  const village = g.village
  const sim = village.sim
  const census = adapter.census
  const options = list => list.map(o => ({id:o.name,label:o.title}))
  const jobs = [
    {id:'',label:t('village.census.filter.all')}, ...options(village.jobs.filter(j => j.unlocked)),
    {id:'unemployed',label:t('village.census.filter.unemployed')}
  ]
  const filters = {
    job: jobs,
    trait: [{id:'',label:t('village.trait.filter.all')}, ...options(village.traits)],
    sort: options(census.sortOptions)
  }
  const selected = Object.fromEntries(Object.entries(filters).map(([key,list]) =>
    [key, list.find(item => item.id === view[key])?.id ?? list[0].id]))
  const sort = () => sortCensus(sim, selected.sort)
  register('census:sort', '', sort)
  // Display sorting stays read-only. The session handles actual census renders
  // and the actions below reproduce the corresponding upstream row refreshes.
  const display = Object.assign(Object.create(sim), { kittens: sim.kittens.slice() })
  sortCensus(display, selected.sort)
  const kittens = display.kittens.filter(k => census.matches(k, selected)).reverse()
  const page = Math.max(0, Math.min(Number.isSafeInteger(view.census) ? view.census : 0, Math.ceil(kittens.length / 10) - 1))
  function management(k, government = false) {
    const controls = []
    if (sim.canPromote(k)) {
      const label = government ? t('village.census.leader.propmote',
        [g.getDisplayValueExt(village.getRankExp(k.rank).toFixed()), 25 * (k.rank + 1)]) : t('village.census.btn.promote')
      // The government shortcut only updates its display; the row control
      // triggers an upstream census re-render and sorts the simulation.
      controls.push(register(identity(k) + (government ? '/promoteLeader' : '/promote'), label, () => {
        sim.promote(k)
        if (!government) sort()
      }))
    }
    if (k.job) controls.push(register(identity(k) + '/unassign', t(government ? 'village.btn.unassign' : 'village.btn.unassign.job'), () => {
      village.unassignJob(k)
      village.updateResourceProduction()
      sort()
    }))
    return controls
  }
  const hidden = adapter.fractured()
  const rows = kittens.slice(page * 10, page * 10 + 10).map(k => {
    const id = identity(k)
    const controls = management(k)
    if (!k.isLeader && !g.challenges.isActive('anarchy')) {
      controls.push(register(id + '/leader', t('village.census.btn.leader'), () => {
        village.makeLeader(k)
        sort()
      }))
    }
    controls.push(register(id + '/favorite', k.favorite ? '★' : '☆', () => { k.favorite = !k.favorite; sort() }))
    const age = (hidden ? '???' : k.age) + ' ' + t('village.census.age')
    const trait = hidden ? '???' : k.trait?.title
    const rank = k.rank ? t('village.census.rank') + ' ' + k.rank : ''
    return { id, skills: census.skills(k), label: adapter.kittenName(k), ...census.appearance(k),
      leader: !!k.isLeader, info: age + ', ' + trait + (rank ? ' (' + rank + ')' : ''), value: [
      age, trait, k.job ? village.getJob(k.job).title : '', rank,
      g.getDisplayValueExt(k.exp) + ' XP'
    ].filter(Boolean).join(' · '), controls }
  })
  const leader = village.leader
  const lines = census.government()
  const head = leader ? { name: adapter.kittenName(leader), ...census.appearance(leader),
    experience: t('village.census.exp.desc') + '\n' + t(Math.floor(village.getRankExp(leader.rank)) > leader.exp
      ? 'village.census.exp.notready' : 'village.census.exp.ready') } : null
  return { note: lines.join('\n'), rows, census: { page, total: kittens.length, filters, selected,
    head, leader:leader ? management(leader, true) : [] } }
}

// A reserve is not an inventory until the corresponding perk is unlocked.
// Filter here so hidden values never cross the Worker boundary.
export function reserveModel({ g, t, adapter }, plain) {
  const { reserveKittens, reserveResources, reserveCryochambers } = g.challenges.reserves
  const detailed = g.prestige.getPerk('ascoh').researched
  const count = Object.keys(reserveResources).length
  const notes = [t('challendge.reserves.panel.summary')]
  const locked = g.challenges.anyChallengeActive() || g.ironWill
  if (locked && g.challenges.reserves.reservesExist()) notes.push(t('challendge.reserves.panel.reclaim.instructions'))
  const rows = []
  if (!count) notes.push(t('challendge.reserves.resources.none'))
  else {
    const heading = t('challendge.reserves.resources.label')
    if (!detailed) {
      const band = [30, 20, 10].find(n => count >= n)
      notes.push(heading + ' ' + t('challendge.reserves.resources.' + (band ? band + 'orMore' : 'lessThan10')))
    } else {
      notes.push(heading)
      const crafted = []
      for (const res of g.resPool.resources) {
        const amount = reserveResources[res.name]
        if (!amount) continue
        const group = res.craftable && res.name !== 'wood' ? crafted : rows
        group.push({ label: plain(res.title || res.name), value: g.getDisplayValueExt(amount) })
      }
      rows.push(...crafted)
    }
  }
  if (reserveCryochambers) rows.push({ label: t('challendge.reserves.cryochambers.label', [reserveCryochambers]) })
  if (detailed && reserveKittens.length) {
    const hidden = adapter.fractured()
    for (const k of reserveKittens.slice(0, adapter.maxReserved)) {
      // Cosmetic decoy ranks belong to the view. Never change a kitten's
      // actual rank or consume gameplay randomness on each refresh.
      if (hidden && !reserveRanks.has(k)) reserveRanks.set(k, 2 * Math.floor(Math.random() * 4) + Number(Math.random() < .25))
      const rank = hidden ? reserveRanks.get(k) : k.rank
      rows.push({ label: adapter.kittenName(k), value: (hidden ? '???' : k.trait.title) +
        (rank ? ' (' + t('village.census.rank') + ' ' + rank + ')' : '') })
    }
    if (reserveKittens.length > adapter.maxReserved) rows.push({ label: '...', value: '...' })
  }
  return { locked, rows, note: notes.map(plain).join('\n') }
}
