import assert from 'node:assert/strict'
import { Session } from '../engine/session.js'
import { source, advancedSave } from '../tests/source.mjs'

// Operation mapping test: sample every distinct action family exposed on the
// advanced fixture and confirm its ID reaches an upstream controller. Each
// family runs in a fresh disposable engine; no save directory is opened and
// no action touches a running DSH instance.
assert.ok(source, 'Place the full pinned Web checkout in kittens/')
const save = advancedSave()
const probe = new Session(source, {save})
probe.tick()
const families = new Set()
const categories = {}
let count = 0
try {
  for (const {id:tab} of probe.state().tabs) {
    const page = probe.state({tab})
    const actions = page.sections.flatMap(s => s.items.flatMap(i => [
      i.enabled && i, ...i.links.filter(l => !l.disabled).map(l => ({...l,stage:i.stage}))
    ]).filter(Boolean))
    const seen = new Set()
    for (const {id,checked,quantity,selection,stage} of actions) {
      const [operation, link] = id.split('/')
      const family = operation.split(':')[0]
      const key = (['village','religion','prestige'].includes(family) ? operation : family) +
        (link ? '/' + link.replace(/\d+/, '') : '')
      if (seen.has(key)) continue
      seen.add(key)
      const trial = new Session(source, {save})
      const send = command => trial.execute({...command,generation:trial.generation})
      try {
        trial.tick()
        trial.state({tab})
        const before = trial.revision
        send({op:'act',id,view:{tab},checked:checked === undefined ? undefined : !checked, quantity, selection, stage})
        assert.ok(trial.revision > before, 'operation was not handled: ' + tab + ' / ' + id)
        for (let i=0; i<3; i++) {
          const {prompt} = trial.state({tab})
          if (!prompt) break
          send({op:'answer',id:prompt.id,accept:true,text:'test'})
        }
        trial.tick()
        JSON.stringify(trial.state({tab}))
        families.add(key)
        const kind = key.split(/[:/]/)[0]
        categories[kind] = (categories[kind] || 0) + 1
        count++
      } catch (error) {
        throw new Error(tab + ' / ' + id, {cause:error})
      } finally { trial.runtime.dispose() }
    }
  }
} finally { probe.runtime.dispose() }

for (const key of ['gather','refine','buildings','buildings/sell','craft','job','job/assignLinks',
  'challenge','time/toggle','spaceBuilding','tradeBtn','buyBcoin','sellBcoin',
  'village:festivalBtn','religion:praiseBtn','upgrades','perks','policies','loadout','zigguratUpgrades']) {
  assert.ok(families.has(key), 'missing action mapping: ' + key)
}
console.log('Operation mappings passed · ' + count + ' actions across ' + families.size + ' families')
console.log(Object.entries(categories).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => k+':'+v).join(', '))
