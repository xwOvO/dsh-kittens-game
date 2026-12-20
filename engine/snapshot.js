import { catalog } from './catalog.js'
import { identity } from './census.js'
import { describeQueue, plain } from './adapter.js'
import { resourceDetail, craftDetail, calendarDetail, pollutionNotice, toolbarDetail } from './details.js'

const labels = [
  'menu.save','menu.reset','menu.wipe','menu.getTheApp','menu.options','ui.save.tooltip','ui.autosave.tooltip',
  'ui.log.link','ui.queue.link','ui.clear.log','ui.log.filters.block','ui.pause','ui.unpause','ui.undo',
  'ui.close','ui.option.language','ui.option.notation','ui.option.scheme','ui.option.export.button',
  'ui.option.import.button','ui.option.import.warning','left.resources','left.resources.tip','left.craft',
  'left.font.inc','left.font.dec','res.show.hidden','resources.craftTable.all','queue.alphabeticalToggle',
  'queue.add','console.intro','navbar.observe','general.food.advisor.text','ui.option.export.text',
  'common.expand.all','common.collapse.all','mid.buildings.tip','village.btn.previous','village.btn.next',
  'resources.sorrow.full','village.census.btn.favorite','village.census.lbl.leader'
]
const settingExcluded = new Set(['useWorkers', 'hideBGImage', 'disableTelemetry', 'hodl', 'ksEnabled', 'useSwipeNavigation'])

export function settings(runtime) {
  const { g } = runtime
  return g.settings.settingsArr
    .filter(s => s.label && !s.devModeOnly && !s.showOnlyIfKSDetected && !settingExcluded.has(s.name))
    .map(s => ({ id: s.name, label: plain(s.label), tip: plain(s.tooltip), extra: !!s.isExtra, checked: !!g.settings.get(s) }))
}

function rate(g, t, r, modifiers) {
  // Mask production before any daily or yearly fallback (e.g. antimatter).
  if (g.calendar.day < 0) return { rate: '???', negative: false }
  const net = g.getResourcePerTick(r.name, true)
  let value = net
  let unit = ''
  let weather
  if (net && modifiers[r.name]) {
    const ratio = g.calendar.getWeatherMod(r)
    weather = ratio === 0 ? -100 : Math.max(-99, Math.round((ratio - 1) * 100))
  }
  if (g.getResourcePerTick(r.name, false) || g.getResourcePerTickConvertion(r.name)) {
    if (g.opts.usePerSecondValues) {
      value *= g.getTicksPerSecondUI()
      unit = '/' + t('unit.s')
    }
    if (g.opts.usePercentageResourceValues && r.maxValue) {
      value = (value / r.maxValue * 100).toFixed(2)
      unit = '%' + unit
    }
  } else if (r.calculatePerDay) {
    value = g.getResourcePerDay(r.name)
    unit = '/' + t('unit.d')
  } else if (r.calculateOnYear) {
    value = g.getResourceOnYearProduction(r.name)
    unit = '/' + t('unit.y')
  } else value = null
  return { rate: value === null ? '' : g.getDisplayValueExt(value, true, false) + unit,
    negative: value < 0, ...(weather && { weather }) }
}

// Apply the same unlock rules to the panel and the host's numeric inventory.
function* stock(g, workshop) {
  for (const r of [...g.resPool.resources, ...g.resPool.getPseudoResources()]) {
    if (!r.unlocked && !(r.name === 'kittens' && r.maxValue)) continue
    const recipe = r.craftable && g.workshop.getCraft(r.name)
    const primary = !recipe?.unlocked || !g.resPool.isNormalCraftableResource(r)
    const craft = workshop && recipe?.unlocked ? recipe : undefined
    if (primary || craft) yield { r, primary, craft }
  }
}

// Agent reads do not need tooltips, logs, display strings or UI actions.
export function inventory(g) {
  const main = [], crafts = []
  for (const { r, primary } of stock(g, g.bld.get('workshop').on > 0)) {
    const list = primary ? main : crafts
    list.push({
      id: r.name, label: plain(r.title || r.name), value: r.value, max: r.maxValue || 0,
      perTick: g.calendar.day < 0 ? 0 : g.getResourcePerTick(r.name, true)
    })
  }
  return main.concat(crafts)
}

function resources(runtime, actions, focus) {
  const { g, t } = runtime
  const main = [], crafts = [], pins = []
  let detail
  const workshop = g.bld.get('workshop').on > 0
  const modifiers = g.calendar.getCurSeason().modifiers
  const leaderJob = g.village.leader?.job
  const leaderBonus = leaderJob && g.village.getJob(leaderJob)?.modifiers
  for (const { r, primary, craft: recipe } of stock(g, workshop)) {
    const full = r.maxValue > 0 && r.value > r.maxValue * .95
    const row = {
      id: r.name, label: plain(r.title || r.name), full,
      ...(!full && r.maxValue > 0 && r.value > r.maxValue * .75 && { nearFull: true }),
      ...(leaderBonus && Object.hasOwn(leaderBonus, r.name) && { leaderBonus: true }),
      display: g.getDisplayValueExt(r.value), cap: r.maxValue ? g.getDisplayValueExt(r.maxValue) : '',
      rarity: r.type, color: r.color, hidden: !!r.isHidden, invisible: !r.visible,
      ...rate(g, t, r, modifiers)
    }
    if (focus === 'resource:' + r.name) detail = resourceDetail(runtime,r,row)
    if (primary) {
      main.push(row)
      actions.set('hide:' + r.name, () => g.resPool.setResourceIsHidden(r.name, !r.isHidden))
    }
    if (recipe) {
      const max = g.workshop.getCraftAllCount(r.name)
      const hidden = r.name === 'wood' ? !!r.isHiddenFromCrafting : row.hidden
      const shortcuts = []
      const multiplier = 1 + g.getResCraftRatio(r.name)
      const output = n => '+' + g.getDisplayValueExt(n * multiplier, false, false, 0)
      const recipeId = 'recipe:' + r.name
      if (focus === recipeId) detail = craftDetail(runtime,recipe,1,recipeId)
      for (const [minimum, percent] of [[1, 1], [25, 5], [100, 10]]) {
        const count = Math.max(minimum, Math.floor(max * percent / 100))
        if (max < count) continue
        const id = 'quick:' + r.name + ':' + percent
        const amount = output(count)
        shortcuts.push({ id, label: g.opts.usePercentageConsumptionValues ? percent + '%' : amount, title: percent + '% · ' + amount })
        if (focus === id) detail = craftDetail(runtime,recipe,count,id)
        actions.set(id, () => g.craft(r.name, count))
      }
      if (max > 0) {
        const id = 'quick:' + r.name + ':all'
        if (focus === id) detail = craftDetail(runtime,recipe,max,id)
        shortcuts.push({ id, label: t('resources.craftTable.all'), title: output(max) })
        actions.set(id, () => g.craftAll(r.name))
      }
      crafts.push({ ...row, hidden, shortcuts })
      actions.set('hideCraft:' + r.name, () => {
        if (r.name === 'wood') r.isHiddenFromCrafting = !r.isHiddenFromCrafting
        else g.resPool.setResourceIsHidden(r.name, !r.isHidden)
      })
    }
  }
  function pin(id, label, fn, extra) {
    actions.set(id, fn)
    pins.push({ id, label: plain(label), ...extra })
  }
  const hunts = g.village.getMaxHuntAmt()
  const times = n => ' (' + g.getDisplayValueExt(n, false, false, 0) + ' ' + t(n === 1 ? 'left.hunt.time' : 'left.hunt.times') + ')'
  if (hunts && (g.resPool.get('paragon').value > 0 || g.science.get('archery').researched) && !g.challenges.isActive('pacifism')) {
    pin('hunt', t('left.hunt') + times(hunts), () => g.village.huntAll())
  }
  const sacrifices = g.religion.getAvailableUnicornSacrifices()
  if (sacrifices && g.religion.getHasUnlockedUnicornSacrifice()) {
    pin('sacrifice', t('left.sacrifice') + times(sacrifices), () => g.religion.sacrificeAllUnicorns())
  }
  if (g.religion.faith > 0 && !g.challenges.isActive('atheism')) pin('praise', t('left.praise'), () => g.religion.praise())
  for (const race of g.diplomacy.races.filter(r => r.unlocked && r.pinned)) {
    const trade = [race.buys[0], race.sells[0]].filter(Boolean).map(({name}) =>
      ({ id:name, label:plain(g.resPool.get(name).title) }))
    pin('pinned:' + race.name, t('left.trade') + ' ' + race.title, () => g.diplomacy.tradeAll(race), {trade})
  }
  if (g.prestige.getPerk('engeneering').researched) {
    for (const l of g.village.loadoutController.loadouts) {
      if (l.pinned) pin('pinned:' + identity(l,'loadout'), t('left.loadout.do', [l.title]),
        () => l.setLoadout(true), {selected:!!l.lastSelected})
    }
  }
  const calendar = g.calendar
  const winter = calendar.daysPerSeason - (calendar.getCurSeason().name === 'winter' ? calendar.day : 0)
  const warning = g.bld.get('field').on > 0 &&
    g.resPool.get('catnip').value + winter * calendar.ticksPerDay * g.winterCatnipPerTick <= 0
  actions.set('toggle:resources', () => { g.resPool.showHiddenResources = !g.resPool.showHiddenResources })
  return { main, crafts, pins, warning, workshop, detail, showHidden: !!g.resPool.showHiddenResources }
}

function queueState(runtime, view) {
  const { g, t } = runtime
  if (!g.getFeatureFlag('QUEUE')) return null
  if (!view.queue) return { available: true }
  const q = g.time.queue
  const sources = q.queueSourcesArr.filter(s => q.queueSources[s.name]).map(s => ({ id: s.name, label: plain(s.label) }))
  const source = sources.find(s => s.id === view.queueType)?.id ?? sources[0]?.id
  const options = source ? q.getQueueOptions(source).map(o => ({ id: o.name, label: plain(o.label) })) : []
  const [days,known] = q.queueItems.length ? q.getFirstItemEtaDay() : [0,false]
  let tip
  const items = q.queueItems.map((entry, index) => {
    const item = { id: entry.name, type: entry.type, count: entry.value, label: plain(entry.label),
      focus: 'queue:' + index + ':' + entry.type + ':' + entry.name }
    tip = describeQueue(runtime, entry, item, view) || tip
    return item
  })
  return {
    eta: known && days > 0 ? plain(g.toDisplayDays(days)) : '',
    sources, source, options, sorted: !!q.alphabeticalSort, length: q.queueLength(), cap: q.cap,
    title: t('queue.length.indicator', [q.queueLength(), q.cap]),
    items, tip
  }
}

export function snapshot(runtime, view = {}) {
  const { g, t, signals, language, source } = runtime
  const { actions, page } = catalog(runtime, view)
  const resourcesState = resources(runtime, actions, view.focus)
  const cal = g.calendar
  const season = cal.getCurSeasonTitle()
  const weather = cal.weather ? ' (' + t('calendar.weather.' + cal.weather) + ')' : ''
  const year = cal.year > 100000 ? g.getDisplayValueExt(cal.year, false, false, 0) : cal.year.toLocaleString()
  const date = g.science.get('calendar').researched ?
    t('calendar.year.full', [year, season + weather, Math.floor(cal.day)]) : season
  const observe = cal.observeRemainingTime > 0
  if (observe) actions.set('observe', () => cal.observeHandler())
  const trueYear = g.science.get('paradoxalKnowledge').researched ? Math.trunc(cal.trueYear()) : null
  const fullYear = [
    ...(cal.year > 100000 ? [t('calendar.year.tooltip') + ' ' + cal.year.toLocaleString()] : []),
    ...(trueYear !== null ? [t('calendar.trueYear') + ' ' + (trueYear > 100000 ? trueYear.toLocaleString() : trueYear)] : [])
  ].join('\n')
  const filters = Object.keys(g.console.filters).sort().flatMap(id => {
    const f = g.console.filters[id]
    return f.unlocked ? [{ id, label:plain(f.title), checked:f.enabled }] : []
  })
  const prompt = signals.prompt
  const notice = g.opts.disablePollution ? '' : pollutionNotice(runtime)
  const pollution = notice && (g.bld.cathPollution > 100000 || g.science.get('ecology').researched)
  const sorrow = g.resPool.get('sorrow')
  const cycle = g.science.get('astronomy').researched && cal.cycles[cal.cycle]
  const state = {
    version: source.version.version, fingerprint: source.digest.slice(0, 12), language,
    paused: g.isPaused, undo: !!g.undoChange,
    undoDescription: g.undoChange ? plain(g.undoChange.getEventDescription(g.undoChange.events[0])) : '',
    prompt: prompt && { id: prompt.id, title: plain(prompt.title), text: plain(prompt.text), input: !!prompt.input },
    labels: runtime.labels ??= Object.fromEntries(labels.map(key => [key, plain(runtime.messages[key] || key)])),
    calendar: { date: plain(date), observe,
      fullYear: plain(fullYear),
      glyph: cycle ? plain(cycle.glyph) : '', cycle: cycle ? plain(cycle.title) + ' (' + t('calendar.year') + ' ' + cal.cycleYear + ')' : '',
      cycleColor: cycle ? cal.cycleYearColor() : '' },
    toolbar: {
      pollutionNotice:notice,
      pollution: pollution ? {
        label: plain(t('pollution.label')), value: g.science.get('ecology').researched ?
          g.getDisplayValueExt(g.bld.cathPollution / g.bld.getPollutionLevelBase() * 100) + 'ppm' : ''
      } : null,
      sorrow: sorrow.value ? t('resources.sorrow.short') + ': ' + sorrow.value.toFixed() + '%' : '',
      sorrowMax: !!sorrow.value && sorrow.value === sorrow.maxValue,
      happiness: g.village.getKittens() > 5 ? Math.floor(g.village.happiness * 100) + '%' : '',
      energyAlert: g.resPool.energyProd < g.resPool.energyCons ? 'danger' : g.resPool.energyWinterProd < g.resPool.energyCons ? 'winter' : '',
      energy: g.science.get('electricity').researched ? g.getDisplayValueExt(g.resPool.energyProd - g.resPool.energyCons) + t('unit.watt') : ''
    },
    ...page, ...resourcesState, filters, queue: queueState(runtime, view),
    rightTip: !!g.opts.tooltipsInRightColumn,
    logLimit: g.console.maxMessages,
    messages: g.console.messages.map(m => ({
      id: m.id, text: plain(m.text), type: m.type, bullet: !m.noBullet, date: m.year && m.seasonTitle ? t('calendar.year.ext', [m.year,m.seasonTitle]) : ''
    })).reverse()
  }
  if (String(view.focus).startsWith('toolbar:')) state.detail = toolbarDetail(runtime,view.focus,state.toolbar)
  if (view.focus === 'calendar:date' || view.focus === 'calendar:cycle') state.detail = calendarDetail(runtime, view.focus)
  if (view.focus === 'undo' && g.undoChange) {
    state.detail = { id:'undo', title:state.undoDescription, summary:'', lines:[] }
  }
  if (g.undoChange) state.labels = {...state.labels,'ui.undo':t('ui.undo', [Math.floor(g.undoChange.ttl / g.ticksPerSecond)])}
  if (view.options) state.options = {
    flags: settings(runtime), batchSize: g.opts.batchSize, notation: g.opts.notation,
    notations: runtime.adapter.notations,
    notationNames: Object.fromEntries(runtime.adapter.notations.map(n => [n, plain(t('opts.notation.' + n))]))
  }
  return { state, actions }
}
