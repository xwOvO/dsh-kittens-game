import { playerError } from './errors.js'
// Only three upstream tabs declare controllers and prices inside render().
// Supply local collectors while those factories run synchronously in the VM.
// No live class, prototype, button, or manager is patched or registered.
const empty = () => {}
const extend = (base, values) => Object.assign(Object.create(base), values)

// The rendered control describes a target, not an instruction to undo an
// identical change that another pane might have just made.
export function setChecked(current, requested, change) {
  if (typeof requested !== 'boolean') throw playerError('stale')
  if (requested !== !!current) return change(requested)
}

// Some text (refund restrictions and embassy chances) exists only inside
// synchronous upstream formatters. Read their lines without creating a DOM.
export function collectLines(ctx, format) {
  const original = ctx.dojo
  const lines = []
  try {
    ctx.dojo = extend(original, {
      create(_, attrs) {
        if (attrs?.innerHTML) lines.push(attrs.innerHTML)
        return { style:{} }
      }
    })
    format()
    return lines
  } finally { ctx.dojo = original }
}

function Panel(name) {
  this.name = name
  this.visible = true
  this.render = () => ({})
  this.setVisible = visible => { this.visible = visible }
  this.update = empty
}

function Button(opts) {
  return { collected: true, opts, controller: opts.controller, render: empty, update: empty, updateEnabled: empty, updateVisible: empty }
}

export function createDeclarations(ctx) {
  const { com, classes, dojo, UIUtils } = ctx
  const original = { com, classes, dojo, UIUtils }
  const game = com.nuclearunicorn.game
  const ui = extend(game.ui, {
    Panel, CensusPanel: Panel, ButtonModern: Button, BuildingStackableBtn: Button,
    JobButton: Button, LoadoutButton: Button, TradeButton: Button
  })
  const { RacePanel, EldersPanel } = classes.diplomacy.ui
  // Stop at the base panel on these temporary instances, keeping the original
  // race title, attitude and elders' controllers. Associate text with the
  // returned container instead of searching HTML for CSS class names.
  const owners = new WeakMap()
  function racePanel(race) {
    const panel = new RacePanel(race)
    panel.terms = []
    panel.inherited = () => {
      const container = {}
      owners.set(container, panel)
      return container
    }
    panel.collapse = panel.update = empty
    return panel
  }
  function eldersPanel(race) {
    const panel = racePanel(race)
    const render = panel.render
    panel.render = function (container) {
      const content = render.call(this, container)
      this.inherited = () => content
      return EldersPanel.prototype.render.call(this, container)
    }
    return panel
  }

  const view = {
    com: extend(com, { nuclearunicorn: extend(com.nuclearunicorn, { game: extend(game, { ui }) }) }),
    classes: extend(classes, {
      village: extend(classes.village, { ui: extend(classes.village.ui, {
        MapOverviewWgt: Panel, HuntBtn: Button, FestivalButton: Button
      }) }),
      ui: extend(classes.ui, { religion: extend(classes.ui.religion, { MultiLinkBtn: Button, RefineBtn: Button }) }),
      diplomacy: extend(classes.diplomacy, { ui: extend(classes.diplomacy.ui, {
        EmbassyButton: Button, autoPinnedButton: Button, RacePanel: racePanel, EldersPanel: eldersPanel
      }) }),
      trade: extend(classes.trade, { ui: extend(classes.trade.ui, { SendExplorersButton: Button }) })
    }),
    UIUtils: extend(UIUtils, { attachTooltip: empty }),
    dojo: extend(dojo, {
      addClass: empty, style: empty, place: empty,
      create(_, attrs, parent) {
        const node = { style: {}, innerHTML: attrs?.innerHTML }
        const panel = owners.get(parent)
        if (panel) {
          owners.set(node, panel)
          if (node.innerHTML) panel.terms.push(node.innerHTML)
        }
        return node
      },
      connect(node, event, receiver, handler) {
        if (node && event === 'onclick') node.activate = dojo.hitch(receiver, handler)
      }
    })
  }

  let collecting = false
  return function declarations(tab) {
    if (collecting) throw playerError('nestedTab')
    const result = extend(tab, {
      inherited: empty, updateTab: empty, racePanels: [], children: [], buttons: []
    })
    if (tab === tab.game.religionTab) {
      // Religion.update writes visibility and recalculates solar effects for
      // display. Keep both writes on detached objects, even on a paused game.
      result.ctPanel = new Panel(tab.ctPanel.name)
      result.ptPanel = new Panel(tab.ptPanel.name)
      result.update = () => {
        const game = tab.game
        const religion = extend(game.religion, {
          getRU(id) {
            const ru = game.religion.getRU(id)
            return extend(ru, { effects: { ...ru.effects } })
          }
        })
        tab.update.call(extend(result, { game: extend(game, { religion }) }))
      }
    }
    collecting = true
    try {
      Object.assign(ctx, view)
      tab.render.call(result, {})
      return result
    } finally {
      Object.assign(ctx, original)
      collecting = false
    }
  }
}
