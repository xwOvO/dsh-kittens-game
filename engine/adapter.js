import { playerError } from './errors.js'
import { collectLines, createDeclarations, setChecked } from './definitions.js'
import { censusPage } from './census.js'

// The pane identity is advisory, bounded and never persisted in a save.
export const paneKey = pane => typeof pane === 'string' && /^[\w-]{1,48}$/.test(pane) ? pane : ''

function required(value, name) {
  if (!value) throw playerError('adapter', name)
  return value
}

// This is the boundary between version-specific controller/widget layouts and
// the catalog. None of these references are sent to a client.
export function createAdapter(ctx, g, config, viewRandom = fn => fn()) {
  const ui = ctx.com.nuclearunicorn.game.ui
  const types = ctx.classes.ui
  const controllers = {
    building: types.btn?.BuildingBtnModernController,
    stagedBuilding: types.btn?.StagingBldBtnController,
    tech: ui.TechButtonController,
    policies: types.PolicyBtnController,
    perks: types.PrestigeBtnController,
    burnParagon: types.BurnParagonBtnController,
    turnHGOff: types.turnHGOffButtonController,
    upgrades: ui.UpgradeButtonController,
    craft: ui.CraftButtonController,
    zebraUpgrades: ui.ZebraUpgradeButtonController,
    spaceMission: ui.SpaceProgramBtnController,
    spaceBuilding: types.space?.PlanetBuildingBtnController,
    challenge: types.ChallengeBtnController
  }
  // Fail before accepting a binding/save, including APIs of still locked tabs.
  for (const [kind, Ctor] of Object.entries(controllers)) {
    for (const method of ['fetchModel', 'fetchExtendedModel', 'buyItem']) {
      required(typeof Ctor?.prototype?.[method] === 'function', kind + '.' + method)
    }
  }
  const census = types.village?.Census?.prototype
  required(typeof ctx.ButtonModernHelper?.getSellTooltip === 'function', 'ButtonModernHelper.getSellTooltip')
  required(typeof ctx.EmbassyButtonHelper?.renderResourceChances === 'function', 'EmbassyButtonHelper.renderResourceChances')
  if (g.getFeatureFlag('QUEUE')) {
    for (const method of ['getQueueElementControllerAndModel', 'getQueueOptions', 'getQueueOptionsUnsorted', 'toggleAlphabeticalSort']) {
      required(typeof g.time.queue?.[method] === 'function', 'Queue.' + method)
    }
  }
  for (const method of ['getGovernmentInfo', 'getSkillInfo', '_applyJobFilter', '_applyTraitFilter']) {
    required(typeof census?.[method] === 'function', 'Census.' + method)
  }
  const maxReserved = types.ReservesPanel?.prototype?.statics?.maxKittensToDisplayIndividually
  required(Number.isSafeInteger(maxReserved) && maxReserved > 0, 'ReservesPanel')
  for (const key of ['villageTab', 'diplomacyTab', 'religionTab', 'timeTab']) {
    for (const method of ['render', 'update']) required(typeof g[key]?.[method] === 'function', key + '.' + method)
  }
  const declarations = createDeclarations(ctx)
  const text = node => plain(node?.textContent ?? node?.innerHTML)
  const controls = (owner, keys) => keys.filter(key => owner[key]).map(key => [key, owner[key]])
  // Keep action IDs stable if upstream moves an anonymous button. Never let
  // a different controller inherit the identity of a purchase or a reset.
  const coreIds = new Map([
    [ctx.classes.game.ui.GatherCatnipButtonController, 'gather'],
    [ctx.classes.game.ui.RefineCatnipButtonController, 'refine']
  ])
  const anonymous = new Map([
    [types.time?.AccelerateTimeBtnController, ['time', 0]],
    [ui.ButtonModernController, ['reset', 0]],
    [types.time?.ShatterTCBtnController, ['chronoforge', 0]],
    [types.time?.UseHeatBtnController, ['chronoforge', 1]],
    [types.time?.FixCryochamberBtnController, ['voidSpace', 0]]
  ])
  function panelButtons(panel, section) {
    const seen = new Set()
    return panel.children.flatMap(group => group.children.map(button => {
      let id = button.opts.id
      if (!id) {
        const alias = anonymous.get(button.controller.constructor)
        required(section && alias?.[0] === section, panel.name + ' · ' + button.controller.declaredClass)
        id = alias[1]
      }
      if (seen.has(String(id))) throw playerError('duplicateAction', panel.name + ' · ' + id)
      seen.add(String(id))
      return [id, button]
    }))
  }

  // Advance the upstream aliases on UI updates, including paused ticks.
  // Other panels can read a stable preview without using the game's RNG.
  const masks = new WeakMap()
  const reserveRanks = new WeakMap()
  let renderedCensus
  const rememberName = (kitten, display, html) => {
    const entry = { html, color:display.fakeColor, variety:display.fakeVariety }
    masks.set(kitten, entry)
    return entry
  }
  const advanceName = (kitten, leaderPanel) => rememberName(kitten, kitten, g.village.getStyledName(kitten, leaderPanel))
  const randomRank = rand => 2 * rand(4) + Number(rand(100) < 25)
  function styledName(kitten) {
    if (!fractured()) return g.village.getStyledName(kitten)
    let entry = masks.get(kitten)
    if (!entry) {
      const copy = Object.create(kitten)
      entry = rememberName(kitten, copy, viewRandom(() => g.village.getStyledName(copy)))
    }
    return entry.html
  }
  function fractured() {
    return !!g.getFeatureFlag('MAUSOLEUM_PACTS') && !!g.religion.getPact('fractured').val
  }
  const village = Object.assign(Object.create(g.village), { getStyledName: styledName })
  const censusView = Object.assign(Object.create(census), { game: Object.assign(Object.create(g), { village }) })
  const matches = (k, filter) => censusView._applyJobFilter(k, filter.job) && censusView._applyTraitFilter(k, filter.trait)
  function governmentAlias() {
    if (g.village.leader && !g.challenges.isActive('anarchy')) advanceName(g.village.leader, true)
  }
  function updateCensusNames() {
    if (!fractured() || !renderedCensus) return
    governmentAlias()
    for (const kitten of renderedCensus.page.kittens) advanceName(kitten)
  }
  function updateMap() {
    const map = g.village.map
    map.updateSquadStats()
    // The Web map widget updates this even when hidden. Combat accuracy,
    // damage and experience use it; refreshing just ATK and DEF is not enough.
    map.squad.efficiency = map.energy / map.getMaxEnergy()
    if (fractured() && g.village.leader) advanceName(g.village.leader, true)
  }
  function appearance(k, color, variety) {
    return { color:color ? k.colors?.[color+1]?.color : undefined,
      pattern:variety ? k.varieties?.[variety+1]?.style : undefined }
  }
  function buildingRows(layout) {
    return g.bld.unrollBuildingGroups(layout).flatMap(id => {
      // BuildingMeta caches a stage's merged values, not live unlock state.
      const raw = g.bld.get(id)
      if (!raw.unlocked) return []
      const meta = g.bld.getBuildingExt(id).getMeta()
      return [{ id, stage:raw.stage, kind:raw.stages ? 'stagedBuilding' : 'building',
        opts:{ key:id, type:'buildings', building:id, name:meta.label, description:meta.description } }]
    })
  }
  // The original filters aggregate building groups only while it rebuilds the
  // tab; rendered rows stay put until the next full render.
  let buildingFilters
  const outsideFilter = { available:false, allEnabled:false, togglable:false }
  function captureBuildingFilters(keepExisting = false) {
    const filters = new Map()
    for (const { id, stage, kind, opts } of buildingRows(g.bld.getBuildingGroups(true))) {
      const prior = keepExisting && buildingFilters.get(id)
      if (prior && prior.stage === stage) {
        filters.set(id,prior)
        continue
      }
      const m = new controllers[kind](g).fetchModel(opts)
      if (!m.visible) continue
      filters.set(id,{stage,flags:{available:!m.resourceIsLimited,allEnabled:!!m.enabled,togglable:!!m.togglable}})
    }
    buildingFilters = filters
  }
  captureBuildingFilters()
  let jobsBatches, engineerBatches
  // The Web constructs these links when the tab renders. A birth or a new
  // engineer updates the counts, but doesn't silently replace a shown action.
  function captureJobBatches() {
    const c = new ui.JobButtonController(g)
    jobsBatches = new Map(g.village.jobs.map(job => {
      const { assignLinks, unassignLinks } = c.fetchModel({job:job.name, name:job.title})
      return [job.name,{assignLinks,unassignLinks}]
    }))
  }
  function captureEngineerBatches() {
    const c = new ui.CraftButtonController(g)
    engineerBatches = new Map(g.workshop.crafts.map(craft => {
      const { assignCraftLinks, unassignCraftLinks } = c.fetchModel({
        craft:craft.name, name:craft.label, prices:g.workshop.getCraftPrice(craft)
      })
      return [craft.name,{assignCraftLinks,unassignCraftLinks}]
    }))
  }
  // Web reuses the elders panel until it rebuilds the list of trade partners.
  // Keep its actual exchange controls when a sale empties a carried balance.
  let exchange
  function rememberExchange() {
    const races = g.diplomacy.races.filter(r => r.unlocked)
    if (exchange && (races.length !== exchange.count || !races.includes(exchange.race))) exchange = undefined
    if (exchange || !g.diplomacy.get('leviathans').unlocked ||
        g.science.get('blackchain').researched || !g.resPool.get('blackcoin').value) return
    const panel = declarations(g.diplomacyTab).racePanels.find(p => p.buyBcoin)
    if (panel) exchange = {count:races.length, race:panel.race, buyBcoin:panel.buyBcoin, sellBcoin:panel.sellBcoin}
  }
  // An ordinary Web update changes visibility but doesn't replace a link
  // closure, except for a changed dynamic title. DSH panes enter their tabs
  // independently, even though their stock and clock are shared.
  const panes = new Map()
  const timeBatchButtons = panelButtons(g.timeTab.cfPanel,'chronoforge').filter(([key]) => typeof key === 'number')
  function updateBatchAnchors(rebuild,onlyPane) {
    let timeModels, tears
    for (const [key,pane] of panes) {
      if (onlyPane !== undefined && onlyPane !== key) continue
      if (pane.tab === 'Time' && g.timeTab.visible) {
        timeModels ??= timeBatchButtons.map(([key,b]) => ['chronoforge:'+key,b.controller.fetchModel(b.opts)])
        for (const [id,m] of timeModels) {
          const prior = !rebuild && pane.anchors[id]
          pane.anchors[id] = captureAnchors(g,id,m,prior)
        }
      }
      if (pane.tab === 'Religion' && g.religionTab.visible && rebuild) {
        if (tears === undefined) {
          const button = declarations(g.religionTab).refineBtn
          tears = button ? button.controller.fetchModel(button.opts) : null
        }
        pane.anchors['religion:refineBtn'] = tears && captureAnchors(g,'religion:refineBtn',tears)
      }
    }
  }
  function observePane(id,tab,reopen) {
    id = paneKey(id)
    const prior = panes.get(id)
    if (tab !== 'Time' && tab !== 'Religion') { panes.delete(id); return }
    if (prior?.tab === tab && !reopen) return
    panes.delete(id)
    panes.set(id,{tab,anchors:{}})
    if (panes.size > 8) panes.delete(panes.keys().next().value)
    updateBatchAnchors(true,id)
  }
  return {
    notations: [...config.notations],
    census: {
      sortOptions: censusView.sortOptions,
      matches,
      updateNames: updateCensusNames,
      renderedPage(selected, requested) {
        const page = requested || 0
        if (renderedCensus && (renderedCensus.requested === page || renderedCensus.page.page === page) &&
            Object.keys(selected).every(key => selected[key] === renderedCensus.selected[key])) {
          return renderedCensus.page
        }
      },
      skills(k) {
        const lines = censusView.getSkillInfo(k).split(/<br\s*\/?>/i).filter(Boolean)
        return lines.map(line => ({
          label: plain(line), active: /font-weight:\s*bold/.test(line),
          xp: line.match(/\btitle=['"]([\d.]+)['"]/)?.[1]
        }))
      },
      appearance(k) {
        if (fractured()) styledName(k)
        const mask = fractured() && masks.get(k)
        const color = mask ? mask.color : k.color
        const variety = mask ? mask.variety : k.variety
        return appearance(k,color,variety)
      },
      government() {
        const info = censusView.getGovernmentInfo()
        return [info.leaderInfo, info.expInfo, info.jobBonusInfo].filter(Boolean).map(plain)
      }
    },
    maxReserved, fractured,
    observePane, updateBatchAnchors,
    clearRenderedControls() {
      exchange = undefined
      for (const pane of panes.values()) pane.anchors = {}
    },
    batchIntent(id,key,entry,model,pane,quantity) {
      const anchor = panes.get(paneKey(pane))?.anchors[id]?.[key]
      return anchor?.title === entry.title ? {quantity:anchor.quantity,selection:anchor.enabled}
        : {quantity,selection:!!model.enabled}
    },
    buildingRows, buildingFilters: id => buildingFilters.get(id)?.flags ?? outsideFilter,
    refreshWorkshopBatches: captureEngineerBatches,
    batchLinks(id) {
      if (id.startsWith('job:')) return jobsBatches?.get(id.slice(4))
      if (id.startsWith('craft:')) return engineerBatches?.get(id.slice(6))
    },
    badgeAppearance: k => appearance(k, fractured() ? k.fakeColor : k.color, fractured() ? k.fakeVariety : k.variety),
    updateView(view, rebuild, refreshed, censusOnly = false) {
      if (view.tab === 'Trade' && rebuild) rememberExchange()
      // A second DSH pane can still be showing Bonfire. Newly unlocked or
      // restaged rows need membership even when another tab caused the render,
      // but the affordability of its already-rendered rows stays frozen.
      if (rebuild && !censusOnly) captureBuildingFilters(view.tab !== 'Bonfire')
      if (view.tab === 'Workshop' && rebuild) captureEngineerBatches()
      if (view.tab === 'Village') {
        if (rebuild && !censusOnly) captureJobBatches()
        if (refreshed || !renderedCensus) {
          const selected = {
            sort:view.sort,
            job:view.job,
            trait:view.trait
          }
          renderedCensus = { selected, requested:view.census || 0,
            page:censusPage(g.village.sim.kittens,{matches},selected,view.census) }
          // The original clamps the starting row when the filtered herd shrinks.
          view.census = renderedCensus.page.page
        }
        // The order of getStyledName calls matters: a reroll consumes the
        // same random stream as hunting. A census render builds government,
        // then updates government and rows. Each village update runs map first.
        if (!rebuild) updateMap()
        if (rebuild || refreshed) {
          if (fractured()) governmentAlias()
          updateCensusNames()
        }
        if (censusOnly) return
        if (rebuild) {
          // Village.render ends with Village.update; the top-level UI then
          // updates once more after rendering all the tabs.
          updateMap()
          updateCensusNames()
          updateMap()
        }
        updateCensusNames()
        return
      }
      renderedCensus = undefined
      if (fractured() && view.tab === 'Challenges' && rebuild && g.prestige.getPerk('ascoh').researched) {
        for (const kitten of g.challenges.reserves.reserveKittens.slice(0,maxReserved)) {
          advanceName(kitten)
          reserveRanks.set(kitten, randomRank(n => g.rand(n)))
        }
      }
    },
    reserveRank(kitten) {
      if (!reserveRanks.has(kitten)) reserveRanks.set(kitten, randomRank(n => Math.floor(Math.random() * n)))
      return reserveRanks.get(kitten)
    },
    kittenName: kitten => plain(styledName(kitten)),
    tabs() {
      for (const tab of [g.villageTab, g.workshopTab, g.diplomacyTab]) tab.updateTab()
      // Upstream marks the tab affected by the leader's trait with
      // traitLeaderBonus plus the trait name. Keep that mapping in the tab
      // state so the client can show the same relationship.
      const leaderTrait = g.village.leader?.trait?.name
      const leaderTab = { engineer:'Workshop', metallurgist:'Workshop', chemist:'Workshop',
        merchant:'Trade', manager:'Village', scientist:'Science', wise:'Religion' }[leaderTrait]
      return g.tabs.flatMap((tab, slot) => tab.visible ? [{
        id: tab.tabId, slot, label: plain(tab.tabName),
        warning: /genericWarning/.test(tab.tabName) ? plain(ctx.$I('common.warning')) : '',
        ...(leaderTab === tab.tabId ? { leaderTrait,
          leaderTip: plain(g.village.leader.trait.title + ' · ' + ctx.$I('village.bonus.desc.' + leaderTrait)) } : {})
      }] : [])
    },
    control(kind, opts) { return { controller: new controllers[kind](g), opts } },
    core() {
      const core = Object.assign(Object.create(g.bldTab), { children: [] })
      core.addCoreBtns()
      const entries = core.children.map(button => [required(coreIds.get(button.controller.constructor), 'Bonfire.controller'), button])
      required(entries.length === 2 && new Set(entries.map(([key]) => key)).size === 2, 'Bonfire.actions')
      return entries
    },
    village() {
      const tab = declarations(g.villageTab)
      const links = { new: 'createLoadoutHref', defaults: 'toggleDefaultLoadoutHref', clear: 'deleteAllLoadoutHref' }
      return {
        jobs: tab.jobsPanel.visible && {
          name: tab.jobsPanel.name, note: text(tab.tdTop),
          controls: tab.buttons.filter(b => !b.opts.loadout).map(b => [b.opts.job ?? 'clear', b])
        },
        loadouts: tab.buttons.filter(b => b.opts.loadout).map(b => [b.opts.loadout, b]),
        links: Object.entries(links).map(([key, field]) => ({
          key, label: text(tab[field]), activate: required(tab[field]?.activate, 'Village.' + field)
        })),
        management: tab.statisticsPanel.visible && {
          name: tab.statisticsPanel.name, note: text(tab.happinessStats),
          controls: controls(tab, ['huntBtn', 'festivalBtn', 'optimizeJobsBtn', 'promoteKittensBtn', 'redeemGiftBtn'])
        },
        census: tab.censusPanel.visible && tab.censusPanel.name
      }
    },
    trade() {
      const tab = declarations(g.diplomacyTab)
      const races = tab.racePanels.map(panel => {
        const terms = panel.terms.map(plain)
        const offers = panel.terms.map((html, i) => {
          const amount = plain(html.match(/class=['"]tradeAmount['"]>([^<]*)/)?.[1])
          const prefix = plain(html.match(/class=['"](?:buys|sells)['"]>([^<]*)/)?.[1])
          return { type: html.includes('buys') ? 'buy' : 'sell', prefix, amount,
            resource: terms[i].slice(prefix.length, amount ? -amount.length : undefined).trim() }
        })
        required(panel.tradeBtn && terms.length, 'Trade.' + panel.race.name)
        let quote
        if (panel.feedBtn) {
          if (!panel.buyBcoin && exchange?.race === panel.race && exchange.count === tab.racePanels.length) {
            panel.buyBcoin = exchange.buyBcoin
            panel.sellBcoin = exchange.sellBcoin
          }
          const info = required(text(tab.leviathansInfo), 'Trade.leviathansInfo').split(/\n\s*/)
          terms.unshift(...info)
          if (g.science.get('antimatter').researched) quote = { line: info.length - 1, value: String(g.calendar.getCryptoPrice()) }
        }
        return {
          race: panel.race, title: panel.name, terms, quote, offers,
          controls: controls(panel, ['tradeBtn', 'embassyButton', 'feedBtn', 'buyBcoin', 'sellBcoin', 'crashBcoin', 'autoPinnedButton'])
        }
      })
      return { races, explore: required(tab.exploreBtn, 'Trade.exploreBtn'),
        bonus: [tab.tradeRatioSpan, tab.sharkMerchantsSpan].filter(Boolean).map(text).join(' · ') }
    },
    religion() {
      const tab = declarations(g.religionTab)
      return {
        transforms: controls(tab, ['sacrificeBtn', 'sacrificeAlicornsBtn', 'refineBtn', 'refineTCBtn']),
        ziggurat: tab.zgUpgradeButtons.map(b => [b.opts.id, b]),
        faith: tab.praiseBtn && {
          note: text(tab.faithCount),
          controls: [...controls(tab, ['praiseBtn', 'adoreBtn']), ...tab.rUpgradeButtons.flatMap(b =>
            b.opts.id === 'transcendence' ? [[b.opts.id, b], ...controls(tab, ['transcendBtn'])] : [[b.opts.id, b]])]
        },
        theology: tab.ctPanel.visible && { title: tab.ctPanel.name, controls: panelButtons(g.religionTab.ctPanel) },
        pacts: tab.ptPanel.visible && { title: tab.ptPanel.name, controls: panelButtons(g.religionTab.ptPanel) }
      }
    },
    time() {
      const tab = g.timeTab
      const visibility = {}
      const probe = key => ({ setVisible(value) { visibility[key] = !!value } })
      tab.update.call({ game: g, inherited() {}, cfPanel: probe('chronoforge'), vsPanel: probe('voidSpace') })
      const named = new Map([[tab.resetPanel,'reset'], [tab.cfPanel,'chronoforge'], [tab.vsPanel,'voidSpace']])
      required(tab.children.length === 4 && [...named.keys()].every(panel => tab.children.includes(panel)), 'Time.panels')
      return tab.children.flatMap(panel => {
        const key = named.get(panel) ?? 'time'
        const controls = panelButtons(panel, key)
        if (key === 'voidSpace' || key === 'chronoforge') required(typeof visibility[key] === 'boolean', 'Time.' + key)
        return visibility[key] === false ? [] : [{ key, name: panel.name, controls }]
      })
    }
  }
}

// Treat every upstream label (including imported names) as text, never as markup.
export function plain(value) {
  if (typeof value === 'string' && !/[<&]/.test(value)) return value.trim()
  const entities = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', infin: '∞', times: '×', hellip: '…' }
  return String(value ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/div>/gi, ' ')
    .replace(/<[^>]*>/g, '').replace(/&(#\d+|\w+);/g, (match, key) => {
      if (key[0] === '#' && +key.slice(1) <= 0x10ffff) return String.fromCodePoint(+key.slice(1))
      return Object.hasOwn(entities, key) ? entities[key] : match
    }).trim()
}

function priceLines(prices = []) {
  return prices.flatMap(p => [{
    id: p.name, name: plain(p.title), amount: p.val, display: plain(p.displayValue),
    missing: p.hasResources === false, limited: !!p.hasLimitIssue, indent: p.indent || 0
  }, ...priceLines(p.children)])
}

function extended(runtime, controller, model, view) {
  const { ctx, g, t } = runtime
  const embassy = controller instanceof ctx.classes.diplomacy.ui.EmbassyButtonController
  if (embassy && model.options.recalculateCheapestRace) {
    const race = g.diplomacy.get(g.diplomacy.getCheapestEmbassy())
    if (race) model = controller.fetchModel({ ...model.options, race, prices:race.embassyPrices })
  }
  const solar = g.religion.getRU('solarRevolution')
  if (model.metadata === solar) {
    const metadata = { ...solar, effects:{...solar.effects} }
    metadata.calculateEffects(metadata, g)
    model = { ...model, metadata }
  }
  runtime.signals.totals = view.totals === true
  try { controller.fetchExtendedModel(model) } finally { runtime.signals.totals = false }
  const effects = (model.effectModels ?? []).map(e => [plain(e.displayEffectName), plain(e.displayEffectValue)])
  const hints = []
  if (embassy) {
    if (g.stats.getStatCurrent('totalTrades').val < 50) effects.length = 0
    else hints.push(...collectLines(ctx, () => ctx.EmbassyButtonHelper.renderResourceChances(null,g,model.options.race)).map(plain))
  } else {
    if (model.metadata?.effects?.cathPollutionPerTickProd > 0 && g.science.get('chemistry').researched && !g.opts.disablePollution) {
      hints.push(plain(t('btn.pollution.tooltip')))
    }
    if (model.metadata?.almostLimited) hints.push(plain(t('btn.almostlimited.tooltip')))
  }
  return {
    prices: priceLines(model.priceModels), effects, flavor: plain(model.flavor),
    ...(model.tooltipName && { heading:plain(model.name) }),
    ...(hints.length && { hints }),
    automation: plain(model.toggleAutomationLink?.tooltip),
    ...(model.multiplyEffects && effects.length ? { totals: !!view.totals } : {})
  }
}

// A queue entry can be visible long after its purchase button has disappeared.
// Ask its own controller for the estimate. A tooltip must never register an action.
export function describeQueue(runtime, entry, item, view) {
  const { g } = runtime
  const focused = view.focus === item.focus
  if (!focused && !g.opts.highlightUnavailable) return
  const info = g.time.queue.getQueueElementControllerAndModel(entry)
  item.limited = !!g.opts.highlightUnavailable && (!info?.model || g.resPool.isStorageLimited(info.model.prices))
  if (!focused || !info?.model) return
  return { id: item.focus, label: item.label, description: plain(info.model.description),
    ...extended(runtime, info.controller, info.model, view) }
}

// Upstream's sell controllers register the undo entry after the (blocking)
// confirm returns. Emulate that continuation when the plugin's prompt is
// answered later.
function sellUndo(runtime, controller, model, event) {
  const { g, ctx, signals } = runtime
  const types = ctx.classes.ui
  let undo
  if (controller instanceof types.btn.BuildingBtnModernController) undo = { manager: g.bld.id, action: 'sell' }
  else if (controller instanceof types.space.PlanetBuildingBtnController) undo = { manager: g.space.id, action: 'sell' }
  else if (controller instanceof ctx.com.nuclearunicorn.game.ui.ReligionBtnController) undo = { manager: g.religion.id, action: 'sellRU' }
  if (!undo) return controller.sell(event, model)
  const before = model.metadata.val
  const previous = signals.prompt
  const result = controller.sell(event, model)
  const prompt = signals.prompt
  if (prompt && prompt !== previous) prompt.after.push(accepted => {
    if (!accepted) return
    const sold = before - model.metadata.val
    if (sold <= 0) return
    const change = g.registerUndoChange()
    change.addEvent(undo.manager, { action: undo.action, metaId: model.metadata.name, val: sold },
      ctx.$I('ui.undo.bld.sell', [sold, model.metadata.label]))
  })
  return result
}

// Single-link batch fields are created in ascending order, while the Web
// view inserts its right-floating anchors in the opposite order. The client
// lays links out with row-reverse, so restore the Web view's DOM order.
const batchLinkOrder = [
  ['allLink', 'halfLink', 'fifthLink'],
  ['x100Link', 'x10Link'],
  ['hundredLink', 'twentyFiveLink', 'fiveLink'],
  ['tenErasLink', 'previousCycleLink', 'nextCycleLink']
]

export function buildingStage(g, name) {
  const raw = g.bld.get(name)
  return raw?.stages ? raw.stage : undefined
}

function batchAmounts(g,id) {
  if (id === 'religion:refineBtn') return {fiveLink:5,twentyFiveLink:25,hundredLink:100}
  if (id === 'chronoforge:1') return {
    useAllLink:Math.max(2,Math.floor(g.time.getCFU('blastFurnace').heat/100)),
    customLink:g.getEffect('shatterYearBoost')
  }
  if (id === 'chronoforge:0') {
    const {yearsPerCycle,cyclesPerEra} = g.calendar
    return {nextCycleLink:yearsPerCycle,previousCycleLink:yearsPerCycle*(cyclesPerEra-1),
      tenErasLink:yearsPerCycle*cyclesPerEra*10,customLink:g.getEffect('shatterYearBoost')}
  }
}

function captureAnchors(g,id,model,prior) {
  const anchors = {}
  for (const [key,quantity] of Object.entries(batchAmounts(g,id))) {
    if (!model[key]) continue
    const title = model[key].title
    // Different integral amounts can share an abbreviated x9.00K title.
    anchors[key] = prior?.[key]?.title === title ? prior[key] : {title,quantity,enabled:!!model.enabled}
  }
  return anchors
}

export function describe(runtime, actions, id, button, view, quote) {
  const { g, ctx } = runtime
  const focus = view.focus
  const { controller: c, opts } = button
  const m = c.fetchModel(opts)
  if (!m.visible) return
  const receiver = { game: g, controller: c, opts, model: m, update() {} }
  // A few callbacks read their owning button's current model. Only temporary
  // declarations may hold it. Never write it into a live panel.
  if (button.collected) button.model = m
  // The village supplies a plain name including both "> name <" markers.
  // Parsing the wrapped model HTML would swallow the trailing < with </span>.
  const item = {
    id, label: opts.loadout ? opts.name : plain(m.name), enabled: !!m.enabled, limited: !!m.resourceIsLimited,
    togglable: !!m.togglable, links: [], prices: []
  }
  const stackable = c instanceof ctx.com.nuclearunicorn.game.ui.BuildingStackableBtnController
  if (!item.enabled && stackable) item.refreshTab = view.tab || 'Bonfire'
  if (id === 'time:0') item.checked = !!g.time.isAccelerated
  if (id.startsWith('autoPinnedButton:')) item.checked = !!opts.race.autoPinned
  if (id.startsWith('challenge:') && id !== 'challenge:ironWill') item.checked = !!m.metadata.pending
  if (opts.loadout) item.selected = !!opts.loadout.lastSelected
  if (quote) {
    item.prices = (m.prices ?? []).map(p => ({
      id: p.name, name: plain(g.resPool.get(p.name).title), amount: p.val,
      display: g.getDisplayValueExt(p.val), missing: g.resPool.get(p.name).value < p.val
    }))
  }
  if (m.hasSellLink && (m.metadata?.val > 9 || m.metadata?.name?.length > 10)) item.small = true
  if (String(m.name).includes('genericWarning')) item.warning = plain(ctx.$I('common.warning'))
  if (m.stageLinks?.some(link => link.title === '^')) item.upgrade = plain(ctx.$I('common.upgrade.available'))
  if ((m.togglable || m.togglableOnOffLink) && m.metadata.on > 0) {
    item.activity = m.metadata.lackResConvert ? 'blocked' : 'active'
  }
  if (m.craft?.value > 0) item.activity = m.craft.isLimitedAmt ? 'blocked' : 'active'
  if (m.job?.value > 0 && typeof m.job.lackResConvert === 'boolean') {
    item.activity = m.job.lackResConvert ? 'blocked' : 'active'
  }
  if (focus === id) {
    item.description = plain(m.description)
    Object.assign(item, extended(runtime, c, m, view))
  }
  if (item.enabled) actions.set(id, event => {
    ctx.event = event
    // The adore handler registers its undo entry with the pre-callback
    // faithRatio because window.confirm used to run the callback before it
    // continued. Repair that value after the deferred callback has run.
    const adore = id === 'religion:adoreBtn' ? { prompt: runtime.signals.prompt, ratio: g.religion.faithRatio } : null
    try {
      const buy = () => c.buyItem(m, event)
      const result = item.checked === undefined ? buy() : setChecked(item.checked,event.checked,buy)
      const prompt = runtime.signals.prompt
      // The original stackable *button* (not the purchase controller) forces
      // a full render after a click. For buy-all it runs after the blocking
      // confirm returns, on cancel too. Don't change passive filter membership.
      if (stackable) {
        if (prompt) prompt.after.push(() => g.render())
        else g.render()
      }
      if (adore && prompt && prompt !== adore.prompt) prompt.after.push(accepted => {
        if (!accepted) return
        const entry = g.undoChange?.events?.find(e => e.managerId === g.religion.id && e.data?.action === 'adore')
        if (entry) entry.data.epiphanyGained = g.religion.faithRatio - adore.ratio
      })
      if (id === 'religion:transcendBtn' && prompt) prompt.after.push(accepted => {
        if (!accepted) return
        // The Web button checks locks after its synchronous confirmation.
        // The React prompt completes later, so revisit the engine's unlocks.
        const unlocks = g.religion.transcendenceUpgrades
          .filter(upgrade => !upgrade.unlocked && upgrade.tier <= g.religion.transcendenceTier)
          .map(upgrade => upgrade.name)
        g.unlock({ transcendenceUpgrades: unlocks })
      })
      return result
    } finally { delete ctx.event }
  })
  function link(key, label, handler, tip, disabled = false, group, style, intent) {
    const linkId = id + '/' + key
    item.links.push({ id: linkId, label: plain(label), tip: plain(tip), disabled, group, style, ...intent })
    if (!disabled) actions.set(linkId, handler)
  }
  if (m.showSellLink) {
    link('sell', ctx.$I('btn.sell.minor'), e => sellUndo(runtime, c, m, e))
    if (focus === id + '/sell') {
      const lines = collectLines(ctx, () => ctx.ButtonModernHelper.getSellTooltip(g,m))
      item.sell = { id:focus, label:item.label, description:lines.map(plain).join('\n'), prices:[] }
    }
  }
  if (m.togglable) {
    const count = m.metadata.val
    for (const [dir,sign,disabled] of [['off','−',!count || !m.on], ['on','+',!count || m.on === count]]) {
      const all = () => c[dir+'All'](m)
      // The small +/- links always change one unit. Modifiers apply to the
      // main purchase button, while 25/all have their own explicit links.
      link(dir, sign, () => c[dir](m), '', disabled, dir)
      link(dir+'25', sign+'25', () => c[dir](m,25), '', disabled, dir)
      link(dir+'All', sign+ctx.$I('btn.all.minor'), all, '', disabled, dir)
    }
  }
  const anchored = batchAmounts(g,id)
  if (anchored) for (const [key,quantity] of Object.entries(anchored)) {
    const entry = m[key]
    const perform = ({ quantity:requested, selection }) => {
      // Match the shown anchor and use today's price/stock, even if its label
      // has since changed or Temporal Press removed the custom anchor.
      if (!selection) return
      const model = { ...m, enabled:true }
      if (id === 'religion:refineBtn') c.buyItem(model,null,requested)
      else c.doShatterAmt(model,requested)
    }
    if (entry && entry.visible !== false) {
      const intent = runtime.adapter.batchIntent(id,key,entry,m,view.pane,quantity)
      link(key+'0',entry.title,perform,entry.tooltip,false,key,entry.cssClass,intent)
    } else actions.set(id+'/'+key+'0',perform)
  }
  const batches = runtime.adapter.batchLinks(id)
  for (const [key, values] of Object.entries(m)) {
    if ((key !== 'toggle' && !/Links?$/.test(key)) || !values || anchored && Object.hasOwn(anchored,key)) continue
    const options = batches?.[key] ?? (Array.isArray(values) ? values : [values])
    for (const [index, entry] of options.entries()) {
      if (!entry || typeof entry.handler !== 'function' || !entry.title) continue
      const stage = key === 'stageLinks'
      // An old click must never change from All to +5, or from an upgrade to
      // a downgrade, while the client is waiting for the next snapshot.
      const action = stage ? key + '/' + (entry.title === '^' ? 'upgrade' : 'downgrade') + '/' + m.metadata.stage :
        Array.isArray(values) && entry.id ? key + '/' + entry.id : key + index
      if (entry.visible !== false) {
        const checked = key === 'toggle' && id === 'time:0' ? !!g.time.isAccelerated :
          key === 'toggleAutomationLink' ? !!(m.metaAccessor?.meta ?? m.metadata).isAutomationEnabled :
          key === 'togglableOnOffLink' ? !!m.metadata.on :
          key === 'pinLink' && opts.loadout ? !!opts.loadout.pinned : undefined
        const perform = event => {
          const run = () => entry.handler.call(receiver,event,() => {})
          return checked === undefined ? run() : setChecked(checked,event.checked,run)
        }
        link(action, entry.title, perform, entry.tooltip, false, stage ? undefined : key, entry.cssClass,
          checked === undefined ? undefined : {checked})
      }
    }
  }
  for (const order of batchLinkOrder) {
    const slots = []
    item.links.forEach((entry, index) => { if (order.includes(entry.group)) slots.push(index) })
    if (slots.length < 2) continue
    const links = slots.map(index => item.links[index])
      .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group))
    slots.forEach((slot, index) => { item.links[slot] = links[index] })
  }
  return item
}
