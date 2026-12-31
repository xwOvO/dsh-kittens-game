import { catalog } from './catalog.js'
import { identity } from './census.js'
import { buildingStage, describeQueue, plain } from './adapter.js'
import { cooldownEnd } from './watches.js'
import { timingLabel, watchLabel } from './timing.js'
import { taskPrefix } from './agent.js'
import { setChecked } from './definitions.js'
import { resourceDetail, craftDetail, calendarDetail, pollutionNotice, toolbarDetail } from './details.js'

const labels = [
  'menu.kgnet','ui.kgnet.login','ui.kgnet.online','ui.kgnet.logout','ui.kgnet.sync',
  'ui.kgnet.save.current','ui.kgnet.save.save','ui.kgnet.save.load',
  'menu.save','menu.reset','menu.wipe','menu.getTheApp','menu.options','ui.save.tooltip','ui.autosave.tooltip',
  'ui.log.link','ui.queue.link','ui.clear.log','ui.log.filters.block','ui.pause','ui.unpause','ui.undo',
  'ui.close','ui.option.language','ui.option.language.apply','ui.option.notation','ui.option.scheme','ui.option.export.button',
  'ui.option.import.button','ui.option.import.warning','left.resources','left.resources.tip','left.craft',
  'left.font.inc','left.font.dec','res.show.hidden','resources.craftTable.all','queue.alphabeticalToggle',
  'queue.add','console.intro','navbar.observe','general.food.advisor.text','ui.option.export.text',
  'common.expand.all','common.collapse.all','mid.buildings.tip','village.btn.previous','village.btn.next',
  'resources.sorrow.full','village.census.btn.favorite','village.census.lbl.leader',
  'left.trade','calendar.msg.event','ui.option.scheme.tip','ui.option.scheme.relock','ui.option.more',
  'ui.option.batch.size','ui.option.export.simple.file','ui.option.export.full.file'
]
const settingExcluded = new Set(['useWorkers', 'disableTelemetry', 'ksEnabled', 'useSwipeNavigation'])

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

// Share the exact thresholds of the game's quick-craft buttons with
// authorized batch quotes. Their minimums can exceed the displayed percent.
export function craftBatches(g,name) {
  const max = g.workshop.getCraftAllCount(name)
  const batches = []
  for (const [minimum,percent] of [[1,1],[25,5],[100,10]]) {
    const count = Math.max(minimum,Math.floor(max * percent / 100))
    if (max >= count) batches.push({percent,count})
  }
  if (max > 0) batches.push({percent:'all',count:max})
  return batches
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

const specialStock = {
  42:'cosmic', 69:'nice', 404:'notfound', 420:'blaze', 666:'hail',
  777:'pray', 7777:'pray', 888:'lucky', 8888:'lucky', 1337:'leet'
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
      ...(specialStock[r.value] && {special: specialStock[r.value]}),
      ...rate(g, t, r, modifiers)
    }
    if (focus === 'resource:' + r.name) detail = resourceDetail(runtime,r,row)
    if (primary) {
      main.push(row)
      actions.set('hide:' + r.name, ({checked}) => setChecked(r.isHidden,checked,value => g.resPool.setResourceIsHidden(r.name,value)))
    }
    if (recipe) {
      const hidden = r.name === 'wood' ? !!r.isHiddenFromCrafting : row.hidden
      const shortcuts = []
      const multiplier = 1 + g.getResCraftRatio(r.name)
      const output = n => '+' + g.getDisplayValueExt(n * multiplier, false, false, 0)
      const recipeId = 'recipe:' + r.name
      if (focus === recipeId) detail = craftDetail(runtime,recipe,1,recipeId)
      for (const {percent,count} of craftBatches(g,r.name)) {
        const id = 'quick:' + r.name + ':' + percent
        if (percent === 'all') {
          if (focus === id) detail = craftDetail(runtime,recipe,count,id)
          shortcuts.push({id,label:t('resources.craftTable.all'), title:output(count)})
          actions.set(id, () => g.craftAll(r.name))
          continue
        }
        const amount = output(count)
        shortcuts.push({ id, label: g.opts.usePercentageConsumptionValues ? percent + '%' : amount, title: percent + '% · ' + amount })
        if (focus === id) detail = craftDetail(runtime,recipe,count,id)
        actions.set(id, () => g.craft(r.name, count))
      }
      crafts.push({ ...row, hidden, shortcuts, engineered: g.workshop.getEffectEngineer(r.name) !== 0 })
      actions.set('hideCraft:' + r.name, ({checked}) => setChecked(hidden,checked,value => {
        if (r.name === 'wood') r.isHiddenFromCrafting = value
        else g.resPool.setResourceIsHidden(r.name,value)
      }))
    }
  }
  function pin(id, label, fn, {literal = false, ...extra} = {}) {
    actions.set(id, fn)
    pins.push({ id, label: literal ? String(label ?? '') : plain(label), ...extra })
  }
  const hunts = g.village.getMaxHuntAmt()
  const times = n => ' (' + g.getDisplayValueExt(n, false, false, 0) + ' ' + t(n === 1 ? 'left.hunt.time' : 'left.hunt.times') + ')'
  if (hunts && (g.resPool.get('paragon').value > 0 || g.science.get('archery').researched) && !g.challenges.isActive('pacifism')) {
    pin('hunt', t('left.hunt') + times(hunts), () => g.village.huntAll())
  }
  const map = g.village.map
  if (map.lastBiome && !map.currentBiome && map.squad.hp >= map.getMaxHP()) {
    const biome = g.village.getBiome(map.lastBiome)
    if (biome) pin('explore:last', t('left.explore', [biome.title]), () => { map.currentBiome = map.lastBiome })
  }
  const sacrifices = g.religion.getAvailableUnicornSacrifices()
  if (sacrifices && g.religion.getHasUnlockedUnicornSacrifice()) {
    pin('sacrifice', t('left.sacrifice') + times(sacrifices), () => g.religion.sacrificeAllUnicorns())
  }
  if (g.religion.faith > 0) pin('praise', t('left.praise'), () => g.religion.praise())
  for (const race of g.diplomacy.races.filter(r => r.pinned)) {
    const trade = [race.buys[0], race.sells[0]].filter(Boolean).map(({name}) =>
      ({ id:name, label:plain(g.resPool.get(name).title) }))
    pin('pinned:' + race.name, t('left.trade') + ' ' + race.title, () => g.diplomacy.tradeAll(race), {trade})
  }
  for (const l of g.village.loadoutController.loadouts) {
    // Player names are text, not upstream markup. Keep names distinguishable.
    if (l.pinned) pin('pinned:' + identity(l,'loadout'), t('left.loadout.do', [l.title]),
      () => l.setLoadout(true), {literal:true, selected:!!l.lastSelected})
  }
  const calendar = g.calendar
  const winter = calendar.daysPerSeason - (calendar.getCurSeason().name === 'winter' ? calendar.day : 0)
  const warning = g.bld.get('field').on > 0 &&
    g.resPool.get('catnip').value + winter * calendar.ticksPerDay * g.winterCatnipPerTick <= 0
  actions.set('toggle:resources', ({checked}) => setChecked(g.resPool.showHiddenResources,checked,value => {
    g.resPool.showHiddenResources = value
  }))
  return { main, crafts, pins, warning, workshop, detail, showHidden: !!g.resPool.showHiddenResources }
}

export function queueState(runtime, view) {
  const { g, t } = runtime
  if (!g.getFeatureFlag('QUEUE')) return null
  if (!view.queue) return { available: true }
  const q = g.time.queue
  // Keep the two selectors in one frame. Switching types and immediately
  // pressing Add must never enqueue an item from the previous type.
  const sources = q.queueSourcesArr.filter(s => q.queueSources[s.name]).map(s => ({
    id:s.name, label:plain(s.label),
    options:q.getQueueOptionsUnsorted(s.name).map(o => ({ id:o.name, label:plain(o.label),
      ...(s.name === 'buildings' && {stage:buildingStage(g,o.name)}) }))
  }))
  let tip
  const items = q.queueItems.map((entry, index) => {
    if (!entry || typeof entry !== 'object') return { invalid:true, label:'???', focus:'queue:' + index + ':invalid' }
    const token = identity(entry,'queue')
    const item = { id: entry.name, type: entry.type, count: entry.value, label: plain(entry.label),
      token, focus:token + ':' + index }
    tip = describeQueue(runtime, entry, item, view) || tip
    return item
  })
  return {
    sources, sorted: !!q.alphabeticalSort, length: q.queueLength(), cap: q.cap,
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
  const today = new Date()
  const aprilFools = today.getMonth() === 3 && today.getDate() === 1
  const state = {
    version: source.version.version, fingerprint: source.digest.slice(0, 12), language,
    scheme: g.colorScheme, hideBackground: !!g.opts.hideBGImage,
    ...(aprilFools && { aprilFools: plain(t('console.intro.zebra')) }),
    paused: g.isPaused, undo: g.undoChange ? identity(g.undoChange,'undo') : null,
    undoDescription: g.undoChange ? plain(g.undoChange.getEventDescription(g.undoChange.events[0])) : '',
    prompt: prompt && { id: prompt.id, title: plain(prompt.title),
      text: prompt.input ? String(prompt.text ?? '') : plain(prompt.text), input: !!prompt.input },
    labels: runtime.labels ??= Object.fromEntries(labels.map(key => [key, plain(runtime.messages[key] || key)])),
    calendar: { date: plain(date), observe, ironWillEvent: observe && g.ironWill,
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
  if (page.tab === 'Village') {
    const census = state.sections.find(section => section.census)?.census
    if (census && (view.census || 0) !== census.page) (state.viewPatch ??= {}).census = census.page
    if (view.trait && !g.village.traits.some(trait => trait.name === view.trait)) (state.viewPatch ??= {}).trait = ''
  }
  if (view.options) state.options = {
    flags: settings(runtime), batchSize: g.opts.batchSize, notation: g.opts.notation,
    notations: runtime.adapter.notations,
    notationNames: Object.fromEntries(runtime.adapter.notations.map(n => [n, plain(t('opts.notation.' + n))])),
    languages: runtime.ctx.i18nLang.getAvailableLocales().map(id => ({
      id, label: runtime.ctx.i18nLang.getAvailableLocaleLabels()[id]
    })),
    schemes: g.ui.allSchemes.map(id => ({
      id, label:plain(t('opts.theme.' + id)), unlocked:g.unlockedSchemes.includes(id)
    })),
    exportName: 'Kittens Game - Run ' + (g.stats.getStat('totalResets').val + 1) + ' - ' +
      plain(t('calendar.year.full', [cal.year, season, Math.floor(cal.day)]))
  }
  return { state, actions }
}

// A small, localized projection. Keep session IDs, scheduling receipts,
// snapshots and the private Worker protocol out of browser frames.
const goalLabels = {
  ended:['本轮已结束','Turn ended'],
  active:['已开启','Active'], completed:['已完成','Completed'], cancelled:['已取消','Cancelled'],
  paused:['已暂停','Paused'], offline:['调度暂不可用，已暂停执行','Scheduler unavailable, execution suspended'],
  deleted:['DSH 任务已删除，授权已撤销','DSH task deleted, authorization revoked'],
  changed:['DSH 任务已变更，授权已撤销','DSH task changed, authorization revoked'],
  missed:['已错过','Missed'], unavailable:['到点时条件不满足','Unavailable at the scheduled time'],
  budget_exhausted:['已用完操作额度','Action limit reached'],
  stage_changed:['建筑阶段已变化','Building stage changed'], uncertain:['请先核对存档','Check the save before retrying']
}
export function automationPanel({language,g},{goals,reviews,schedules}) {
  const zh = ['zh','zht'].includes(language)
  const date = time => new Date(time).toLocaleString(zh ? 'zh-CN' : 'en')
  return {
    title:zh ? 'Agent 委托' : 'Agent tasks',
    pending:reviews.size ? (zh ? '待确认操作 · ' : 'Pending approvals · ')+reviews.size : undefined,
    rows:goals.map(goal => {
      const {id,title:taskTitle,allow,targetValue,status,used,maxActions,last,at,noticeVersion,strategy,condition,watches} = goal
      let interval = timingLabel(goal,!zh)
      if (condition) {
        interval = zh ? '资源条件' : 'Resource condition'
        if (watches) {
          interval = watches.map(rule => {
            const r = g.resPool.get(rule.id)
            const edge = goal.edges?.find(e => e.id === rule.id)
            const text = watchLabel(rule,plain(r.title || r.name),!zh)
            if (status !== 'active') return text
            if (edge?.held) return text+(edge.fired ? (zh ? ' · 已触发' : ' · Triggered') :
              (zh ? ' · 等待恢复' : ' · Awaiting recovery'))
            if (rule.cooldownMinutes && edge && cooldownEnd(rule,edge) > Date.now()) {
              return text+(zh ? ' · 冷却至 ' : ' · Ready after ')+date(cooldownEnd(rule,edge))
            }
            return text+(zh ? ' · 监测中' : ' · Watching')
          }).join('\n')
        } else if (status === 'active') interval += zh ? ' · 等待模型设置' : ' · Awaiting setup'
      }
      const summary = strategy?.trim().replace(/\s+/g,' ')
      const name = summary ? summary.slice(0,60) + (summary.length > 60 ? '…' : '') :
        allow[0].label + (targetValue ? ' ≥ ' + targetValue : '')
      const title = taskTitle ? taskTitle.slice(taskPrefix.length) : name
      const limit = (zh ? '操作 ' : 'Actions ') + used + ' / ' + maxActions
      const change = last ? '\n' + date(last.time) + ' · ' + last.label + ' × ' + (last.batch || last.count) : ''
      const legacy = status === 'active' && ![3,4,5,6].includes(noticeVersion) ? (zh ?
        '\n旧版委托 · 如原会话无法恢复，请取消后重新创建。' :
        '\nLegacy task · If its session cannot resume, cancel and recreate it.') : ''
      const task = strategy && !taskTitle ? ' · Kittens · ' + id.slice(0,8) : ''
      const details = (taskTitle ? name + '\n' : '') + (at ? date(at) : interval) + ' · ' + limit + task + change + legacy
      const canPause = status === 'active' && schedules.get(goal)?.state !== 'ended'
      const canEdit = noticeVersion >= 4 && !goal.pending && (canPause || status === 'paused')
      return {id,status,title,label:goalLabels[status][zh ? 0 : 1],canPause,canEdit,review:reviews.get(id)?.panel,details}
    })
  }
}
