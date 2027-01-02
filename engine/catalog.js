import { playerError } from './errors.js'
import { censusModel, identity, reserveModel } from './census.js'
import { describe, plain } from './adapter.js'
import { setChecked } from './definitions.js'

export function catalog(runtime, view = {}, quote) {
  const { g, t, adapter } = runtime
  const actions = new Map()
  const tabs = adapter.tabs()
  const tab = tabs.some(entry => entry.id === view.tab) ? view.tab : tabs[0].id
  const sections = []
  const groups = []
  const button = (id, b) => b && describe(runtime, actions, id, b, view, quote?.(id))
  const model = (id, kind, opts) => button(id, adapter.control(kind, opts))
  const list = (type, items) => items.map(item => model(type + ':' + item.name, type, { id: item.name }))
  // These upstream research controllers only read metadata and game flags
  // in updateVisible. Skip price and link construction for hidden rows.
  function research(type, items) {
    const {controller} = adapter.control(type)
    return list(type, items.filter(metadata => {
      const probe = {metadata}
      controller.updateVisible(probe)
      return probe.visible
    }))
  }
  const buttons = (prefix, controls) => controls.map(([key, b]) => button(prefix + ':' + key, b))
  const register = (id, label, handler, enabled = true, description) => {
    if (enabled) actions.set(id, handler)
    return { id, label: plain(label), enabled, prices: [], links: [],
      ...(description && { description: plain(description) }) }
  }
  const switchAction = (id,label,current,change,enabled,description) => ({
    ...register(id,label,({checked}) => setChecked(current,checked,change),enabled,description), checked:!!current
  })
  const toggle = (manager, key, label, refresh) => {
    const id = 'toggle:' + manager + ':' + key
    actions.set(id, ({checked}) => setChecked(g[manager][key],checked,value => {
      g[manager][key] = value
      refresh?.()
    }))
    return { id, label: plain(t(label)), checked: !!g[manager][key] }
  }
  function section(id, title, controls = [], extra = {}) {
    const items = controls.filter(Boolean)
    if (items.length || extra.rows?.length || extra.toggles?.length || extra.note || extra.census || extra.showEmpty) {
      sections.push({ id, title: plain(title), items, ...extra })
    }
  }

  switch (tab) {
    case 'Bonfire': {
      const layout = g.bld.getBuildingGroups(true)
      const controls = adapter.core().map(([key, b]) => button(key, b))
      for (const { id, stage, kind, opts } of adapter.buildingRows(layout)) {
        const item = model('buildings:' + id, kind, opts)
        if (item) {
          if (kind === 'stagedBuilding') item.stage = stage
          item.groups = layout.filter(group => group.buildings.includes(id)).map(group => group.name)
          item.filters = adapter.buildingFilters(id)
          controls.push(item)
        }
      }
      for (const group of layout) {
        if (group.buildings.length && !controls.some(item => item?.groups?.includes(group.name))) continue
        groups.push({ id: group.name, label: plain(group.title) })
      }
      section('buildings', '', controls)
      break
    }
    case 'Village': {
      const { jobs, management, census, loadouts, links } = adapter.village()
      if (jobs) {
        section('jobs', jobs.name, buttons('job', jobs.controls), { note: jobs.note })
        if (g.prestige.getPerk('engeneering').researched) {
          const items = loadouts.map(([entry, b]) => button(identity(entry, 'loadout'), b))
          for (const { key, label, activate } of links) {
            if (key === 'defaults') items.push(switchAction('loadout:defaults',label,
              g.village.loadoutController.loadouts.some(loadout => loadout.isDefault),() => activate()))
            else if (key !== 'clear' || loadouts.length) items.push(register('loadout:' + key, label, activate))
          }
          section('loadouts', t('village.loadout.title'), items)
        }
      }
      if (management) section('management', management.name, buttons('village', management.controls), { note: management.note })
      if (census) section('census', census, [], censusModel(runtime, view, register))
      break
    }
    case 'Science': {
      const science = g.science
      section('tech', '', research('tech', science.techs),
        { toggles: [toggle('science', 'hideResearched', 'science.toggleResearched.label')] })
      if (science.policies.some(p => p.unlocked)) {
        section('policies', t('policy.panel.label'), research('policies', science.policies),
          { note: plain(t('msg.policy.exclusivity')), toggles: ['policyToggleResearched','policyToggleBlocked']
            .filter((_,i) => science.policies.some(p => i ? p.blocked : p.researched))
            .map(key => toggle('science', key, 'science.' + key + '.label')) })
      }
      if ((science.get('metaphysics').researched && g.resPool.get('paragon').value > 0) || g.prestige.perks.some(p => p.researched)) {
        const perks = research('perks', g.prestige.perks)
        for (const [name, handler] of [
          ['burnParagon', () => g.discardParagon()],
          ['turnHGOff', () => g.religion.turnHGOff()]
        ]) perks.push(model('prestige:' + name, name, {
          name: t('prestige.btn.' + name + '.label'), description: t('prestige.btn.' + name + '.desc'), handler
        }))
        section('prestige', t('prestige.panel.label'), perks,
          { toggles: [toggle('prestige', 'hideResearched', 'prestige.toggleResearched.label')] })
      }
      break
    }
    case 'Workshop': {
      const w = g.workshop
      section('upgrades', t('workshop.upgradePanel.label'), research('upgrades', w.upgrades),
        { before: t('workshop.craft.effectiveness', [g.getDisplayValueExt(100 * g.getCraftRatio(), false, false, 0)]),
          toggles: [toggle('workshop', 'hideResearched', 'workshop.toggleResearched.label', adapter.refreshWorkshopBatches)] })
      if (g.science.get('construction').researched) {
        const items = w.crafts.filter(c => c.unlocked).map(c => model('craft:' + c.name, 'craft',
          { craft: c.name, name: c.label, prices: w.getCraftPrice(c) }))
        const note = g.science.get('mechanization').researched ?
          t('workshop.craftPanel.header.freeEngineers') + ' · ' + g.village.getFreeEngineers() + ' / ' + g.village.getWorkerKittens('engineer') : ''
        const consumption = w.getConsumptionEngineers()
        const tables = [
          { title:t('workshop.craftPanel.counts.label'), rows:g.resPool.resources.filter(r => r.craftable && r.value)
            .map(r => [plain(r.title),g.getDisplayValueExt(r.value)]) },
          { title:t('workshop.craftPanel.consumption.label'), rows:g.resPool.resources.filter(r => consumption[r.name])
            .map(r => [plain(r.title),g.getDisplayValueExt(consumption[r.name],false,true)]) }
        ].filter(table => table.rows.length)
        section('craft', t('workshop.craftPanel.label'), items, {
          note, tables, noteTip: note ? plain(t('workshop.craftPanel.header.tooltip')) : ''
        })
      }
      if (g.bld.getBuildingExt('zebraWorkshop').meta.val > 0) {
        section('zebra', t('workshop.zebraUpgradesPanel.label'), research('zebraUpgrades', w.zebraUpgrades))
      }
      break
    }
    case 'Trade': {
      const { bonus, races, explore } = adapter.trade()
      section('effectiveness', '', [], { note: bonus })
      actions.set('trade:expandAll', () => { for (const { race } of races) race.collapsed = false })
      actions.set('trade:collapseAll', () => { for (const { race } of races) race.collapsed = true })
      for (const panel of races) {
        const { race, terms, title } = panel
        const controls = panel.controls.map(([key, b]) => button(key + ':' + race.name, b))
        const count = g.diplomacy.getMaxTradeAmt(race)
        const trade = controls[0]
        if (trade) {
          for (const ratio of [20,50,100]) {
            const amount = ratio === 100 ? count : Math.floor(count / (100 / ratio))
            const id = trade.id + '/' + ratio
            const perform = ({quantity}) => {
              if (ratio === 100) return g.diplomacy.tradeAll(race)
              // Fraction links bind the shown number; tradeMultiple checks
              // if that same number is still affordable. All stays live.
              if (quantity !== null) return g.diplomacy.tradeMultiple(race,quantity)
            }
            if (ratio < 100 && !g.opts.showNonApplicableButtons && !g.diplomacy.hasMultipleResources(race, ratio === 20 ? 25 : 50)) {
              actions.set(id,perform) // An older, issued quantity may still be affordable.
              continue
            }
            const qty = 'x' + g.getDisplayValueExt(amount, false, false, 0)
            const label = ratio === 100 ? t('btn.all.minor') : g.opts.usePercentageConsumptionValues ? ratio + '%' : qty
            // A shown Web link is clickable even when one affordable caravan
            // rounds down to zero. tradeImpl may still unlock a resource/policy.
            // Undefined max (cannot trade at all) must not become a zero trade.
            const link = register(id, label, perform)
            const tip = ratio === 100 || g.opts.usePercentageConsumptionValues ? qty : ratio + '%'
            trade.links.push({ ...link, disabled: !link.enabled, tip,
              ...(ratio !== 100 && {quantity:Number.isInteger(amount) && amount >= 0 ? amount : null}) })
          }
        }
        const embassy = controls.find(c => c && /^(embassyButton|autoPinnedButton):/.test(c.id))
        if (embassy) {
          const enabled = !!race.embassyLevel || race.name === 'leviathans'
          const pin = switchAction(embassy.id + '/pin', race.pinned ? '[v]' : '[ ]',race.pinned,value => { race.pinned = value },enabled)
          embassy.links.push({ ...pin, disabled: !enabled, tip: t(race.pinned ? 'trade.embassy.pinned' : 'trade.embassy.unpinned') })
        }
        const collapseAction = 'trade:collapse:' + race.name
        actions.set(collapseAction, ({checked}) => setChecked(race.collapsed,checked,value => { race.collapsed = value }))
        section(race.name, title, controls, { terms, quote: panel.quote, offers:panel.offers,
          race: plain(race.title), collapsed: !!race.collapsed, collapseAction })
      }
      section('explore', '', [button('explore', explore)])
      break
    }
    case 'Religion': {
      const { transforms, ziggurat, faith, theology, pacts } = adapter.religion()
      section('ziggurat', t('religion.panel.ziggurat.label'), [
        ...buttons('religion', transforms), ...buttons('zigguratUpgrades', ziggurat)
      ])
      if (faith) section('faith', t('religion.panel.orderOfTheSun.label'), buttons('religion', faith.controls), { note: faith.note })
      if (theology) section('cryptotheology', theology.title, buttons('transcendenceUpgrades', theology.controls))
      if (pacts) {
        const manager = g.religion.pactsManager
        const note = [manager.getPactsTextSum(), manager.getPactsTextDeficit(), manager.getPactsTextKarmaPunishment()].map(plain).filter(Boolean).join('\n')
        section('pacts', pacts.title, buttons('pacts', pacts.controls), {note})
      }
      break
    }
    case 'Space':
      section('missions', t('space.ground.control.label'), list('spaceMission', g.space.programs),
        { toggles: [toggle('space', 'hideResearched', 'space.tab.hide.complete.missions')] })
      if (g.space.getProgram('rorschachMission').on) section('rorshach', t('space.panel.rorshach.label'), [], {showEmpty:true})
      for (const p of g.space.planets.filter(p => p.unlocked)) {
        const items = p.buildings.map(b => model('spaceBuilding:' + b.name, 'spaceBuilding', { id: b.name, planet: p }))
        const cycle = g.prestige.getPerk('numerology').researched &&
          g.calendar.cycles.find(c => c.name === (p.name === 'moon' ? 'redmoon' : p.name))
        const eta = !p.reached && p.routeDays > 0 ? ' | ETA: ' + g.toDisplayDays(Math.round(p.routeDays / (g.getEffect('routeSpeed') || 1))) : ''
        section(p.name, (cycle ? cycle.glyph + ' ' : '') + p.label + eta, items, {showEmpty:true})
      }
      break
    case 'Time': {
      for (const { key, name, controls } of adapter.time()) {
        let note = '', hint, meters
        if (key === 'time') {
          const flux = g.resPool.get('temporalFlux')
          const meter = (label, value, cap, rate, capText = g.getDisplayValueExt(cap)) => {
            const duration = n => rate > 0 ? plain(g.toDisplaySeconds(n / rate)) : '∞'
            return { label:t(label), value:g.getDisplayValueExt(value) + ' / ' + capText,
              time:duration(value) + ' / ' + duration(cap), warning:value > cap }
          }
          meters = [meter('time.flux',flux.value,flux.maxValue,g.ticksPerSecond,String(flux.maxValue))]
          hint = plain(t('time.flux.desc'))
          if (g.workshop.get('chronoforge').researched) {
            meters.push(meter('time.heat',g.time.heat,g.getEffect('heatMax'),g.getEffect('heatPerTick') * g.ticksPerSecond))
            hint += '\n' + plain(t('time.chronoheat'))
          }
        }
        if (key === 'reset') {
          const reward = g.getResetPrestige()
          const karma = Math.floor((g.getUnlimitedDR(reward.karmaKittens, 5) - g.getUnlimitedDR(g.karmaKittens, 5))*100)/100
          const bonus = g.prestige.getResetBonusBreakdown(reward.paragonPoints,karma)
          const effect = key => t('time.reset.bonus.'+key,[g.getDisplayValueExt(bonus[key]*100)])
          note = plain(t('time.reset.instructional')) + '\n' + t('time.reset.karma') + ': ' + karma +
            ' (' + effect('happiness') + ')\n' + t('time.reset.paragon') + ': ' + reward.paragonPoints +
            ' (' + effect('storage') + ', ' + effect('production') + ')'
          if (g.ironWill) note += '\n' + t('time.reset.zebra') + ': ' + g._getBonusZebras()
        }
        section(key, name, buttons(key, controls), { note, meters, hint })
      }
      break
    }
    case 'Challenges': {
      const ch = g.challenges
      const items = list('challenge', ch.challenges)
      const selected = ch.challenges.filter(challenge => challenge.pending)
      const count = selected.length
      const pending = count ? t('challendge.panel.pending', [count]) +
        (g.bld.get('chronosphere').val ? t('challendge.btn.chronosphere.desc') : '') : ''
      section('challenges', t('challendge.panel.label'), items, { note: plain(pending) })
      // The original keeps the apply button outside the collapsible challenge panel.
      if (count) {
        const selection = selected.map(challenge => challenge.name).join(',')
        section('challenge-actions', '', [{ ...register('challenge:apply',t('challendge.applyPending.label', [count]),
          event => {
            if (event.selection !== selection) throw playerError('challenge')
            return ch.applyPending()
          }, true, t('challendge.applyPending.desc')), selection }])
      }
      const reserves = ch.reserves
      if (reserves.reservesExist() || g.science.get('chronophysics').researched) {
        const { locked, rows, note } = reserveModel(runtime, plain)
        const claim = reserves.reservesExist() && !locked ? register('reserve:claim',t('challendge.reclaimReserves.label'),() => reserves.addReserves(), true, t('challendge.reclaimReserves.desc')) : null
        section('reserves', t('challendge.reserves.panel.label'), [claim], {rows,note})
      }
      const effects = []
      for (const challenge of ch.challenges.filter(c => c.unlocked)) {
        const rows = []
        for (const name of Object.keys(challenge.effects ?? {})) {
          const display = g.getEffectDisplayParams(name, challenge.totalEffectsCached[name], false)
          if (display) rows.push({label:plain(display.displayEffectName),value:plain(display.displayEffectValue)})
        }
        if (rows.length) effects.push({challenge,rows})
      }
      if (effects.length) {
        const show = !!g.detailedChallengeInfo
        section('details','',[switchAction('challenge:effects',t(show ? 'challendge.effects.hide.label' : 'challendge.effects.show.label'),
          show,value => { g.detailedChallengeInfo = value },true,t('challendge.effects.toggle.desc'))])
        if (show) for (const {challenge,rows} of effects) {
          section('effects-'+challenge.name,t('challendge.effects.panel.label',[challenge.label]),[],{rows})
        }
      }
      break
    }
    case 'Achievements': {
      const a = g.achievements
      for (const key of ['achievements', 'badges']) {
        const badges = key === 'badges'
        const visible = a[key].filter(row => badges ? !row.fullyHidden : !row.hidden || row.unlocked)
        const counted = badges ? visible : visible.filter(row => !row.unethical)
        const earned = counted.filter(row => row.unlocked).length
        const stars = counted.filter(row => row.starCondition != null)
        const filled = stars.filter(row => row.starUnlocked).length
        const rows = visible.map(row => ({
          label: row.unlocked ? plain(row.title) : '???',
          ...(row.unlocked && row.name === 'fantasticFurColor' && g.village.leader && adapter.badgeAppearance(g.village.leader)),
          value: row.unlocked ? plain(row.description) : '', dim: !row.unlocked,
          unethical: !!row.unlocked && !!row.unethical,
          star: row.starCondition ? { earned: !!row.starUnlocked, tip: row.starUnlocked ? plain(row.starDescription) : '???' } : undefined
        }))
        section(key, t(key + '.panel.label'), [], {
          rows, note: plain(t(key + '.header', [earned, counted.length])),
          stars: stars.length ? '★'.repeat(filled) + '☆'.repeat(stars.length - filled) : ''
        })
      }
      break
    }
    case 'Stats':
      for (const [index, group] of g.stats.statGroups.entries()) {
        const rows = group.group.map(stat => {
          const v = stat.calculate ? stat.calculate(g) : stat.val
          const unlocked = stat.unlocked || !!v
          const value = typeof v === 'number' ? g.getDisplayValueExt(stat.name === 'totalResets' ? v + 1 : v) : plain(v)
          return { label: unlocked ? plain(stat.title) : '???', value: unlocked ? value : '' }
        })
        section('stats' + index, group.title, [], { rows })
      }
      break
    default: throw playerError('tab', tab)
  }
  return { page: { tabs, tab, sections, groups }, actions }
}
