import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInContext } from 'node:vm'
import { readSource } from '../engine/source.js'
import { Session } from '../engine/session.js'
import { readGoldPrice } from '../host/market.js'
import { root, source, integration, advancedSave } from './source.mjs'

function game(t, record, persist, readGold) {
  const s = new Session(source, record, persist, undefined, readGold)
  t.after(() => s.runtime.dispose())
  const send = (op, fields) => {
    s.execute({ op, generation:s.generation, ...fields })
    return s.state(fields?.view)
  }
  const tick = n => { for (let i = 0; i < n; i++) s.tick() }
  return { s, send, tick, gather(n) { for (let i = 0; i < n; i++) send('act', {id:'gather'}) } }
}

function checkout(t) {
  const dir = mkdtempSync(join(tmpdir(),'游戏 & test (100%) !-'))
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:4}))
  return dir
}

// These tests cover the plugin boundary: source binding, engine startup,
// action forwarding, save management and the host-only agent API. Game rules
// such as offline production, year limits and challenge effects are covered
// only where the plugin has to read or display their results (parity tests).

test('only selected upstream files are read and changes reject the pin', integration, () => {
  assert.match(source.digest, /^[0-9a-f]{64}$/)
  assert.throws(() => readSource(root, '0'.repeat(64)), /变化/)
  assert.equal(readSource(root, source.digest).version.version, source.version.version)
  for (const file of ['index.html', 'js/ui.js', 'js/toolbar.js', 'test/res/save.js']) {
    assert.equal(source.contents.has(file), false)
  }
})

test('Bonfire filters include newly unlocked buildings in another pane without refiltering existing rows', integration, t => {
  const {s,send}=game(t)
  const {g}=s.runtime
  const row=name=>s.state({tab:'Bonfire'}).sections[0].items.find(i=>i.id==='buildings:'+name)
  const fresh=tab=>send('view',{view:{tab},reopen:true})
  g.bld.get('field').unlocked=true
  g.resPool.get('catnip').value=11
  fresh('Bonfire')
  assert.equal(row('field').filters.allEnabled,true)
  assert.equal(row('library'),undefined)
  g.villageTab.visible=true
  fresh('Village')
  g.resPool.get('catnip').value=1
  g.resPool.get('wood').value=25
  g.bld.update() // The unlock causes a render while the other pane is active.
  assert.equal(s.runtime.activeView.tab,'Village')
  assert.equal(row('field').enabled,false)
  assert.equal(row('field').filters.allEnabled,true)
  assert.equal(row('library').enabled,true)
  assert.equal(row('library').filters.allEnabled,true)
  assert.equal(row('library').filters.available,true)
  fresh('Bonfire')
  assert.equal(row('field').filters.allEnabled,false)
})

test('research visibility probes agree with full upstream models as filters change', integration, t => {
  const {s,tick} = game(t,{save:advancedSave()})
  tick(1)
  const {g,adapter} = s.runtime
  const control = t.mock.method(adapter,'control')
  for (const hidden of [true,false]) {
    g.science.hideResearched = g.workshop.hideResearched = g.prestige.hideResearched = hidden
    g.science.policyToggleBlocked = g.science.policyToggleResearched = hidden
    for (const [tab,types] of [
      ['Workshop',{upgrades:g.workshop.upgrades}],
      ['Science',{tech:g.science.techs,policies:g.science.policies,perks:g.prestige.perks}]
    ]) {
      control.mock.resetCalls()
      const items = s.state({tab}).sections.flatMap(section => section.items)
      const constructed = control.mock.calls.map(c => c.arguments[0])
      for (const [kind,rows] of Object.entries(types)) {
        const expected = rows.filter(({name:id}) => adapter.control(kind,{id}).controller.fetchModel({id}).visible)
        assert.deepEqual(items.filter(i => i.id.startsWith(kind+':')).map(i => i.id),
          Array.from(expected,entry => kind+':'+entry.name))
        assert.ok(constructed.filter(k => k === kind).length <= expected.length+1)
      }
    }
  }
})

test('a delayed job menu click still means All, never an inserted batch or the wrong assignment', integration, t => {
  for (const [before,after,label,want] of [[9,10,'[+全部]',10],[10,9,'[+5]',0]]) {
    const {s,send}=game(t)
    const {g}=s.runtime, view={tab:'Village'}, job='woodcutter'
    g.ironWill=false
    g.villageTab.visible=true
    g.village.getJob(job).unlocked=true
    while (g.village.getKittens()<before) g.village.sim.addKitten()
    const reopen=()=>send('view',{view,reopen:true})
    const links=state=>state.sections.find(s=>s.id==='jobs').items.find(i=>i.id==='job:'+job).links
    const old=links(reopen()).find(l=>l.label===label)
    if (after>before) g.village.sim.addKitten()
    else g.village.sim.killKittens(1)
    // Without an actual tab render, the old layout and its meanings survive.
    g.ui.update()
    assert.deepEqual(links(s.state(view)).find(l=>l.id===old.id),old)
    const now=links(reopen()).find(l=>l.id===old.id)
    const click=()=>send('act',{id:old.id,view})
    if (want) {
      assert.equal(now?.label,label)
      click()
    } else {
      assert.equal(now,undefined)
      assert.throws(click)
    }
    assert.equal(g.village.getKittens(),after)
    assert.equal(g.village.getJob(job).value,want)
  }
})

test('a delayed stage-upgrade click cannot become a downgrade', integration, t => {
  const {s,send}=game(t)
  const {g}=s.runtime, view={tab:'Bonfire'}
  const lib=g.bld.get('library')
  lib.unlocked=true
  g.unlock({stages:[{bld:lib.name,stage:1}]})
  const links = state => state.sections[0].items.find(i=>i.id==='buildings:library').links
  const upgrade=links(s.state(view)).find(l=>l.label==='^')
  const upgraded=send('act',{id:upgrade.id,view})
  assert.equal(lib.stage,1)
  assert.notEqual(links(upgraded).find(l=>l.label==='v').id,upgrade.id)
  assert.throws(()=>send('act',{id:upgrade.id,view}))
  assert.equal(lib.stage,1)
})

test('Silent Hills requires an explicitly empty local bulletin; unavailable data is not empty', integration, t => {
  const root = realpathSync(checkout(t)) // readSource returns a canonical root
  const path = join(root,'server.json')
  const s = new Session({...source,root})
  t.after(() => s.runtime.dispose())
  const g = s.runtime.g
  const badge = g.achievements.getBadge('silentHill')
  function refresh() {
    g.server.refresh()
    g.achievements.update()
    return [g.server.motdContent, !!badge.unlocked]
  }
  assert.deepEqual(refresh(),[null,false])
  for (const invalid of ['{','null','{}','{"motdContent":null}','{"motdContent":false}']) {
    writeFileSync(path,invalid)
    assert.deepEqual(refresh(),[null,false])
  }
  writeFileSync(path,JSON.stringify({motdContent:'Praise the sun!',showMotd:true}))
  assert.deepEqual(refresh(),['Praise the sun!',false])
  writeFileSync(path,'{')
  assert.deepEqual(refresh(),['Praise the sun!',false])
  writeFileSync(path,JSON.stringify({motdContent:''}))
  assert.deepEqual(refresh(),['',true])
})

test('upstream engine starts from a CRLF checkout with a space and Unicode in its path', integration, t => {
  const dir = checkout(t)
  for (const [file,text] of source.contents) {
    const path = join(dir,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,text.replaceAll('\n','\r\n'))
  }
  const other = readSource(dir,source.digest)
  const first = new Session(other)
  t.after(() => first.runtime.dispose())
  first.execute({op:'act',id:'gather',generation:first.generation})
  first.tick()
  const copy = new Session(source,first.record())
  t.after(() => copy.runtime.dispose())
  assert.equal(copy.runtime.g.resPool.get('catnip').value,1)
  assert.equal(copy.source.digest,other.digest)
})

test('native snapshots, prices, construction, production, undo and pause', integration, t => {
  const {s, tick, gather, send} = game(t)
  const {g, ctx} = s.runtime
  assert.equal(ctx.document.createElement, undefined)
  assert.equal(ctx.React, undefined)
  assert.equal(s.state().tab, 'Bonfire')
  assert.throws(() => send('act', {id:'buildings:field'}))
  gather(15)
  tick(12)
  const current = s.state({focus:'buildings:field'})
  const field = current.sections[0].items.find(i => i.id === 'buildings:field')
  assert.ok(field.enabled && field.prices.length)
  const before = g.resPool.get('catnip').value
  const built = send('act', {id:field.id})
  assert.ok(built.undo)
  assert.doesNotMatch(built.labels['ui.undo'], /\{\d+\}/)
  assert.equal(g.bld.get('field').val, 1)
  assert.equal(g.resPool.get('catnip').value, before - field.prices[0].amount)
  send('undo',{token:built.undo})
  assert.equal(g.bld.get('field').val, 0)
  send('act', {id:field.id})
  tick(30)
  const stock = g.resPool.get('catnip').value
  assert.ok(stock > before - field.prices[0].amount)
  assert.ok(send('pause',{checked:true}).paused)
  tick(10)
  assert.equal(g.resPool.get('catnip').value, stock)
  assert.equal(send('pause',{checked:false}).paused, false)
  tick(1000)
  assert.ok(g.resPool.get('catnip').value > stock)
})

test('undo is bound to the shown transaction even when both descriptions match', integration, t => {
  const {s,send} = game(t)
  const {g} = s.runtime
  g.resPool.get('catnip').value = 100
  g.bld.get('field').unlocked = true
  const purchase = () => send('act',{id:'buildings:field'})
  const first = purchase(), second = purchase()
  assert.equal(first.undoDescription,second.undoDescription)
  assert.notEqual(first.undo,second.undo)
  assert.throws(() => send('undo',{token:first.undo}), /已变化/)
  assert.equal(g.bld.get('field').val,2)
  assert.equal(s.state().undo,second.undo)
  assert.equal(send('undo',{token:second.undo}).undo,null)
  assert.equal(g.bld.get('field').val,1)
})

test('shutting down with a queued confirmation saves a whole tick without approving it', integration, t => {
  let saved
  const {s,tick}=game(t,undefined,record=>{saved=record})
  const {g}=s.runtime
  g.science.get('archery').researched=true
  g.ironWill=true;g.opts.enableRedshift=false
  g.resPool.get('wood').value=100
  g.bld.get('hut').unlocked=true
  g.calendar.day=0.9
  g.timer.handlers.at(-1).phase=1
  g.time.queue.addToQueue('hut','buildings','Hut')
  tick(1)
  assert.ok(s.runtime.signals.prompt)
  assert.equal(g.calendar.day,0.9)
  tick(3)
  s.close()
  const {g:restored}=game(t,saved).s.runtime
  assert.equal(restored.calendar.day,1)
  assert.equal(restored.bld.get('hut').val,0)
  assert.equal(restored.time.queue.queueLength(),1)
  assert.equal(restored.ironWill,true)
})

test('a pending time batch is an issued quantity, not an arbitrary action size', integration, t => {
  const {s,send}=game(t,{save:advancedSave()})
  const {g}=s.runtime,view={tab:'Time'}
  g.workshop.get('tachyonModerator').researched=true
  const furnace=g.time.getCFU('blastFurnace')
  furnace.heat=250
  const state=s.state(view)
  const link=state.sections.flatMap(x=>x.items).find(i=>i.id==='chronoforge:1').links.find(l=>l.id.endsWith('/useAllLink0'))
  assert.equal(link.quantity,2)
  const year=g.calendar.year
  furnace.heat=550
  assert.throws(()=>send('act',{view,id:link.id,quantity:3}),/数量已过期/)
  assert.throws(()=>send('act',{view,id:link.id}),/数量已过期/)
  assert.equal(g.calendar.year,year)
  assert.throws(()=>send('act',{view,id:link.id,quantity:2,selection:false}),/数量已过期/)
  send('act',{view,id:link.id,quantity:link.quantity,selection:link.selection})
  assert.equal(g.calendar.year,year+2)
  assert.equal(furnace.heat,350)
})

test('queue validates target and count before removal', integration, t => {
  const {s, tick, gather, send} = game(t)
  gather(5)
  tick(12)
  const view = {queue:true}
  const q = s.state(view).queue
  const [source] = q.sources
  const result = send('queue', {view, change:'add', type:source.id, id:source.options[0].id})
  assert.equal(result.queue.length, 1)
  const remove = {view, change:'remove', index:0, ...result.queue.items[0]}
  assert.throws(() => send('queue', {...remove,count:22}))
  assert.equal(send('queue', remove).queue.length, 0)
})

test('a stage change invalidates an old purchase, sale or new queue item, not the existing queue', integration, t => {
  const {s,send}=game(t)
  const {g}=s.runtime,view={tab:'Bonfire',queue:true},id='buildings:pasture'
  const pasture=g.bld.get('pasture'),ti=g.resPool.get('titanium')
  Object.assign(pasture,{unlocked:true,stage:0,val:1,on:1})
  pasture.stages[1].stageUnlocked=true
  Object.assign(g.opts,{noConfirm:true,hideSell:false})
  for (const name of ['catnip','wood','titanium']) Object.assign(g.resPool.get(name),{value:1000,maxValue:1000})
  const old=s.state(view)
  const option=old.queue.sources[0].options.find(o=>o.id==='pasture')
  const item=old.sections.flatMap(p=>p.items).find(i=>i.id===id)
  assert.equal(option.stage,0)
  assert.equal(item.stage,0)
  const buy=stage=>send('act',{view,id,stage})
  const sell=stage=>send('act',{view,id:id+'/sell',stage})
  const queue=stage=>send('queue',{view,change:'add',type:'buildings',id:'pasture',stage})
  assert.equal(queue(option.stage).queue.length,1)
  send('act',{view,id:item.links.find(l=>l.id.includes('/upgrade/')).id})
  assert.equal(pasture.stage,1)
  assert.equal(g.time.queue.queueItems[0].label,pasture.stages[1].label)
  assert.throws(()=>buy(item.stage),/阶段/)
  assert.throws(()=>queue(option.stage),/阶段/)
  assert.equal(ti.value,1000)
  assert.equal(pasture.val,0)
  assert.equal(g.time.queue.queueLength(),1)
  const active=s.state(view).queue.sources[0].options.find(o=>o.id==='pasture')
  assert.equal(active.stage,1)
  assert.equal(queue(active.stage).queue.length,2)
  buy(active.stage)
  assert.equal(pasture.val,1)
  assert.throws(()=>sell(item.stage),/阶段/)
  assert.equal(ti.value,750)
  sell(active.stage)
  assert.equal(pasture.val,0)
})

test('a late queue edit cannot remove an identical group that moved into its index', integration, t => {
  const {s,send}=game(t)
  const q=s.runtime.g.time.queue, view={queue:true}
  q.queueItems=['field','hut','field','library'].map(name=>({name,type:'buildings',label:name,value:1}))
  const state=()=>s.state(view).queue.items
  const [a,h,b,l]=state()
  assert.notEqual(a.token,b.token)
  const edit=(change,index,item)=>send('queue',{view,change,index,...item})
  // The other window moved the two indistinguishable fields past one another.
  edit('up',2,b)
  edit('up',1,b)
  edit('down',1,a)
  assert.throws(()=>edit('drop',2,b),/过期/)
  assert.deepEqual(state().map(item=>item.token),[b,h,a,l].map(item=>item.token))
  assert.equal(state()[0].id,state()[2].id)
  edit('drop',0,b)
  assert.deepEqual(state().map(item=>item.token),[h,a,l].map(item=>item.token))
})

test('pinned loadouts and rename defaults retain literal user text', integration, t => {
  const {s,send}=game(t,{save:advancedSave()})
  const {g}=s.runtime, view={tab:'Village'}
  g.prestige.getPerk('engeneering').researched=true
  const titles=['Build <Wood>','Build <Food> & supplies']
  const presets=state=>state.sections.find(s=>s.id==='loadouts').items.filter(i=>i.links.length)
  const rename=item=>send('act',{view,id:item.links.find(l=>l.id.endsWith('/editLinks/rename')).id}).prompt
  const accept=(prompt,text)=>send('answer',{view,id:prompt.id,accept:true,text})
  for (const title of titles) {
    const item=presets(send('act',{view,id:'loadout:new'})).at(-1)
    const prompt=rename(item)
    assert.equal(prompt.input,true)
    accept(prompt,title)
    send('act',{view,id:item.links.find(l=>l.id.endsWith('/pinLink0')).id,checked:true})
  }
  const state=s.state(view)
  assert.deepEqual(state.pins.filter(pin=>pin.id.startsWith('pinned:loadout:')).map(pin=>pin.label),
    titles.map(title=>s.runtime.t('left.loadout.do',[title])))
  for (const [i,item] of presets(state).entries()) {
    const prompt=rename(item)
    assert.equal(prompt.text,titles[i])
    accept(prompt,prompt.text)
    assert.equal(g.village.loadoutController.loadouts[i].title,titles[i])
  }
})

test('imports are validated in isolation, backups keep the previous save and stale actions fail', integration, t => {
  const writes = []
  const {s, tick, gather, send} = game(t, undefined, (...args) => writes.push(args))
  gather(7)
  tick(3)
  const generation = s.generation
  const exported = s.execute({op:'export',generation})
  const before = writes.length
  const localRevision = s.revision
  gather(2)
  assert.throws(() => send('import',{confirmed:true,save:exported,localRevision}), /重新确认/)
  assert.throws(() => send('import', {confirmed:true, save:'{}'}), /存档/)
  assert.throws(() => send('import', {confirmed:true, save:'$badcode!'}), /存档/)
  assert.throws(() => send('import', {save:exported}))
  assert.equal(s.generation, generation)
  assert.equal(writes.length, before)
  assert.equal(s.runtime.g.resPool.get('catnip').value, 9)
  send('import', {confirmed:true, save:exported})
  assert.notEqual(s.generation, generation)
  assert.equal(s.runtime.g.resPool.get('catnip').value, 7)
  const previous = game(t, writes.at(-1)[1])
  assert.equal(previous.s.runtime.g.resPool.get('catnip').value, 9)
  assert.throws(() => send('act', {id:'gather', generation}), /过期/)
  const en = send('language', {language:'en', view:{options:true}})
  assert.equal(en.language, 'en')
  assert.equal(s.runtime.g.opts.hodl, true)
  assert.equal(en.labels['menu.save'], 'Save')
  assert.ok(en.options.flags.length)
  assert.equal(s.runtime.g.resPool.get('catnip').value, 7)
})

test('reset and wipe require explicit answers and keep recoverable backups', integration, t => {
  for (const op of ['reset', 'wipe']) {
    let backup
    const {s, tick, gather, send} = game(t, undefined, (_, previous) => { if (previous) backup = previous })
    gather(5)
    tick(3)
    const generation = s.generation
    let response = send(op)
    assert.ok(response.prompt)
    assert.throws(() => send('act', {id:'gather'}))
    const before = s.runtime.g.ticks
    tick(4)
    send('answer', {id:response.prompt.id, accept:false})
    assert.equal(s.generation, generation)
    assert.equal(s.runtime.g.ticks, before + 4, 'cancel resumes the same game')
    response = send(op)
    for (let i = 0; response.prompt && i < 3; i++) {
      tick(12)
      response = send('answer', {id:response.prompt.id, accept:true})
    }
    assert.notEqual(s.generation, generation)
    assert.equal(s.runtime.g.ticks,0)
    assert.equal(s.runtime.g.calendar.day,0)
    assert.equal(s.runtime.g.resPool.get('catnip').value, 0)
    assert.equal(s.runtime.g.opts.hodl, true)
    assert.equal(game(t, backup).s.runtime.g.resPool.get('catnip').value, 5)
  }
})

test('a sliced answer preserves tick order, saves and the next prompt across panes', integration, t => {
  const writes = []
  const {s,send,tick} = game(t,undefined,() => writes.push(g.ticks))
  const {g} = s.runtime
  s.backlogSliceMs = 0 // one complete tick per slice, independent of machine speed
  g.opts.enableRedshift = true
  g.ticksBeforeSave = 2
  const initial = send('wipe').prompt
  tick(6)
  assert.equal(s.state().catchingUp,undefined)
  const second = send('answer',{id:initial.id,accept:true}).prompt
  assert.ok(second)
  assert.equal(g.ticks,0)
  tick(1)
  const answer = {id:second.id,accept:false}
  assert.equal(send('answer',answer).catchingUp,6)
  assert.equal(g.ticks,1)
  assert.throws(() => send('answer',answer),/补算/)
  assert.throws(() => send('act',{id:'gather'}),/补算/)
  assert.throws(() => send('import',{save:advancedSave(),confirmed:true}),/补算/)
  assert.throws(() => s.propose({id:'gather'}),/补算/)
  assert.equal(send('view',{view:{pane:'other'}}).catchingUp,6)
  tick(1)
  assert.equal(s.backlog,7)
  s.drainBacklog()
  assert.deepEqual(writes,[2])
  const original = g.updateModel.bind(g)
  t.mock.method(g,'updateModel',() => { original(); g.wipe() },{times:1})
  s.drainBacklog()
  assert.equal(s.backlog,5)
  assert.ok(s.state().prompt)
  assert.equal(s.state().catchingUp,undefined)
  s.drainBacklog()
  assert.equal(s.backlog,5)
  send('answer',{id:s.state().prompt.id,accept:false})
  assert.equal(s.backlog,4)
  s.close()
  assert.equal(g.ticks,8)
  assert.deepEqual(writes,[2,8])
})

test('sliced and synchronous ticks match through redshift, production and autosaves', integration, t => {
  const run = budget => {
    const saves = []
    const {s,tick,send} = game(t,undefined,() => saves.push(g.ticks))
    const {g} = s.runtime
    runInContext('Math.random = () => 0.5',s.runtime.ctx)
    g.opts.enableRedshift = true
    g.bld.get('field').val = g.bld.get('field').on = 2
    tick(3)
    const {prompt} = send('wipe')
    tick(900)
    g.time.timestamp = Date.now()-60000
    s.backlogSliceMs = budget
    send('answer',{id:prompt.id,accept:false})
    while (s.catchingUp) s.drainBacklog()
    assert.equal(g.ticks,903)
    assert.equal(saves.length,2)
    assert.ok(g.resPool.get('catnip').value > 0)
    return [g.calendar.year,g.calendar.season,g.calendar.day,g.resPool.get('catnip').value,g.ticksBeforeSave,saves]
  }
  assert.deepEqual(run(0),run(Infinity))
})

test('paused backlog stops on a failed replacement and resumes on the restored game', integration, t => {
  let fail = true
  const {s,send,tick} = game(t,undefined,() => { if (fail) throw new Error('disk') })
  s.backlogSliceMs = 0
  const {g} = s.runtime
  send('pause',{checked:true})
  const prompt = send('reset').prompt
  tick(10)
  assert.throws(() => send('answer',{id:prompt.id,accept:true}),/disk/)
  assert.equal(s.runtime.g,g)
  assert.equal(s.state().catchingUp,9)
  fail = false
  s.drainBacklog(Infinity)
  assert.equal(g.isPaused,true)
  assert.equal(g.ticks,0)
  assert.equal(s.backlog,0)
  const wipe = send('wipe').prompt
  tick(10)
  const final = send('answer',{id:wipe.id,accept:true}).prompt
  const restarted = send('answer',{id:final.id,accept:true})
  assert.equal(s.backlog,0)
  assert.equal(restarted.catchingUp,undefined)
  assert.notEqual(s.runtime.g,g)
})

test('unavailable storage leaves the clock and export running and retries only fresh progress', integration, t => {
  const writes = []
  let blocked = false
  const {s,send,gather,tick} = game(t,undefined,record => {
    if (blocked) throw new Error('disk unavailable')
    writes.push(record)
  })
  const {g} = s.runtime
  gather(2)
  const {lastSaved} = send('save')
  blocked = true
  gather(3)
  g.ticksBeforeSave = 1
  tick(4)
  assert.equal(g.ticks,4)
  assert.equal(s.state().saveError,s.runtime.t('save.fail'))
  assert.equal(s.lastSaved,lastSaved)
  assert.throws(()=>send('save'),/无法保存/)
  tick(2)
  const save = s.execute({op:'export',generation:s.generation})
  assert.equal(game(t,{save}).s.runtime.g.resPool.get('catnip').value,5)
  assert.equal(writes.length,1)
  blocked = false
  gather(1)
  tick(1)
  assert.equal(writes.length,1)
  assert.equal(send('save').saveError,undefined)
  assert.equal(game(t,writes.at(-1)).s.runtime.g.resPool.get('catnip').value,6)
})

test('failed resets, wipes and challenge starts cannot replay on a later tick or destroy reserves', integration, t => {
  for (const op of ['reset','wipe','challenge']) {
    let blocked = true
    const {s,send,tick} = game(t,{save:advancedSave()},() => {
      if (blocked) throw new Error('backup failed')
    })
    const {g} = s.runtime
    const {generation} = s
    const view = {tab:'Challenges'}
    if (op === 'challenge') send('act',{id:'challenge:anarchy',checked:true,view})
    send('pause',{checked:true})
    g.pauseTimestamp -= 600000
    g.resPool.get('temporalFlux').value = 0
    g.time.getCFU('blastFurnace').isAutomationEnabled = true
    g.time.queue.alphabeticalSort = true
    const read = () => [g.calendar.year,g.village.getKittens(),g.village.leader?.name,
      g.time.getVSU('cryochambers').val,g.bld.get('chronosphere').val,g.challenges.reserves.reserveKittens.length,
      g.challenges.getChallenge('anarchy').pending,g.time.getCFU('blastFurnace').isAutomationEnabled,
      g.pauseTimestamp,g.isPaused,g.resPool.get('temporalFlux').value,g.time.queue.alphabeticalSort,g.ticksBeforeSave]
    const before = read()
    const start = op==='challenge' ? send('act',{id:'challenge:apply',selection:'anarchy',view}) : send(op)
    const accept = response => send('answer',{id:response.prompt.id,accept:true})
    const last = op === 'wipe' ? accept(start) : start
    assert.throws(()=>accept(last),/backup failed/)
    tick(2)
    blocked = false
    tick(2)
    assert.equal(s.generation,generation)
    assert.deepEqual(read(),before)
    assert.equal(s.state().prompt,null)
    send('save')
    assert.equal(s.generation,generation)
  }
})

test('waiting to reset cannot starve the kittens carried into a new run', integration, t => {
  const {s,send,tick} = game(t,{save:advancedSave()})
  const {g} = s.runtime
  g.opts.enableRedshift = false
  g.resPool.get('catnip').value = 235 / g.getEffect('resStasisRatio')
  const {prompt} = send('reset')
  tick(25)
  send('answer',{id:prompt.id,accept:true})
  const next = s.runtime.g
  assert.equal(next.village.getKittens(),20)
  assert.equal(next.resPool.get('catnip').value,235)
  tick(10)
  assert.equal(next.ticks,10)
  assert.equal(next.resPool.get('catnip').value,65)
})

test('agent inventory and prices agree with the panel without sharing presentation data', integration, t => {
  const {s, gather, tick} = game(t)
  gather(15)
  tick(12)
  const id = 'buildings:field'
  const panel = s.state({focus:id})
  const agent = s.inspect('Bonfire')
  const cost = prices => Array.from(prices.filter(p => !p.indent), p => [p.id,p.amount])
  const item = panel.sections.flatMap(s => s.items).find(i => i.id === id)
  assert.deepEqual(cost(agent.choices.find(i => i.id === id).prices), cost(item.prices))
  assert.equal(agent.tick,s.runtime.g.ticks)
  assert.equal(agent.resources.find(r => r.id === 'catnip').value,15)
  assert.equal(panel.tick,undefined)
  assert.equal(panel.main[0].value,undefined)
  assert.equal(agent.messages,undefined)
  assert.equal(agent.queue,undefined)
})

test('agent proposals require approval, reject dangerous or stale actions, and expire', integration, t => {
  const {s, send, tick} = game(t)
  const propose = id => s.propose({...s.inspect('Bonfire'), id, reason:'test'})
  const old = s.inspect('Bonfire')
  assert.throws(() => propose('wipe'))
  assert.throws(() => propose('buildings:field/sell'))
  assert.equal(propose('gather').pending, true)
  assert.equal(s.runtime.g.resPool.get('catnip').value, 0)
  const {token} = s.state().proposal
  assert.throws(() => send('review', {token:'wrong',accept:true}))
  send('review', {token,accept:true})
  assert.equal(s.runtime.g.resPool.get('catnip').value, 1)
  assert.throws(() => send('review', {token,accept:true}))
  assert.throws(() => s.propose({...old, id:'gather'}))
  propose('gather')
  s.proposal.expires = Date.now() - 1
  tick(1)
  assert.equal(s.state().proposal, null)
})

test('advanced save exposes every tab as a serializable model with unique action ids', integration, t => {
  const {s,tick} = game(t, {save:advancedSave()})
  tick(11)
  const tabs = s.state().tabs.map(tab => tab.id)
  assert.equal(tabs.length, 11)
  for (const tab of tabs) {
    const state = structuredClone(s.state({tab,queue:true,options:true}))
    assert.equal(state.tab, tab)
    assert.ok(state.sections.length)
    const ids = state.sections.flatMap(section => section.items.map(i => i.id))
    assert.equal(new Set(ids).size, ids.length)
  }
  assert.ok(s.state().crafts.some(item => item.shortcuts.length))
})

test('both compressed local saves and exported saves restore advanced progress', integration, t => {
  const {s,send,tick} = game(t,{save:advancedSave()})
  tick(1)
  for (const id of ['forceLZ','compressSaveFile']) {
    const state = send('option',{id,value:true,view:{options:true}})
    assert.ok(state.options.flags.find(f => f.id === id).checked)
  }
  const expected = s.runtime.g.village.getKittens()
  for (const record of [s.record(), {save:s.execute({op:'export',generation:s.generation})}]) {
    const copy = game(t,record)
    assert.equal(copy.s.runtime.g.village.getKittens(),expected)
  }
})

test('carried blackcoin controls are scoped to the rendered trade panel and save', integration, t => {
  const {s,send} = game(t,{save:advancedSave()})
  const {g} = s.runtime
  const view = {tab:'Trade'}
  const canBuy = state => state.sections.some(section=>section.items.some(i=>i.id==='buyBcoin:leviathans'))
  g.science.get('blackchain').researched=false
  g.diplomacy.get('leviathans').unlocked=true
  g.resPool.get('blackcoin').value=0
  const empty = s.runtime.exportSave()
  assert.equal(canBuy(send('view',{view})),false)
  g.resPool.get('blackcoin').value=3
  assert.equal(canBuy(send('view',{view,reopen:true})),true)
  assert.equal(canBuy(send('act',{view,id:'sellBcoin:leviathans'})),true)
  assert.equal(canBuy(send('import',{view,save:empty,confirmed:true})),false)
  assert.throws(()=>send('act',{view,id:'buyBcoin:leviathans'}))
})

test('HODL follows Web defaults, preserves imported holdings and settles only on a change', integration, t => {
  const fresh = game(t)
  const flags = fresh.s.state({options:true}).options.flags
  assert.deepEqual(Array.from(flags.slice(-2),f => f.id),['compressSaveFile','hodl'])
  assert.deepEqual(flags.at(-1), {
    id:'hodl', label:fresh.s.runtime.t('ui.option.hodl'), tip:fresh.s.runtime.t('ui.option.hodl.tip'),
    extra:true, checked:true
  })
  const legacy = game(t, {save:advancedSave()})
  const old = legacy.s.runtime.g
  assert.equal(old.opts.hodl,false,'saves predating HODL keep the simulated market')
  old.opts.hodl = true
  old.server.bcoinPrice = 12345.125
  old.resPool.get('blackcoin').value = 2
  old.resPool.get('relic').value = 7
  const save = legacy.s.runtime.exportSave()
  const loaded = game(t,{save})
  fresh.send('import',{confirmed:true,save})
  for (const {s,send} of [loaded,fresh]) {
    const {g} = s.runtime
    const held = () => [g.resPool.get('blackcoin').value,g.resPool.get('relic').value]
    const toggle = value => send('option',{id:'hodl',value})
    assert.equal(g.opts.hodl,true)
    assert.equal(g.calendar.getCryptoPrice(),12345.125)
    assert.deepEqual(held(),[2,7])
    toggle(true)
    assert.deepEqual(held(),[2,7])
    toggle(false)
    assert.deepEqual(held(),[0,7 + 2 * 12345.125])
    assert.equal(g.calendar.getCryptoPrice(),g.calendar.cryptoPrice)
    g.calendar.cryptoPrice = 975
    g.resPool.get('blackcoin').value = 3
    toggle(true)
    assert.deepEqual(held(),[0,7 + 2 * 12345.125 + 3 * 975])
    assert.throws(() => toggle('false'))
  }
})

test('HODL displays, trades and saves the full XAU/USD price per blackcoin', integration, async t => {
  let price = 3200
  const read = signal => readGoldPrice(signal,async () => Response.json({symbol:'XAU',currency:'USD',price}))
  const {s,send} = game(t,{save:advancedSave()},undefined,read)
  const {g} = s.runtime
  g.opts.hodl = true
  g.science.get('antimatter').researched = true
  const relics = g.resPool.get('relic'), coins = g.resPool.get('blackcoin')
  relics.value = 6400
  coins.value = 0
  const view = {tab:'Trade'}
  await g.server.fetchBcoinPrice()
  assert.equal(s.state(view).sections.find(row => row.id === 'leviathans').quote.value,'3200')
  send('act',{view,id:'buyBcoin:leviathans'})
  assert.deepEqual([relics.value,coins.value],[0,2])
  price = 3300.125
  await g.server.fetchBcoinPrice()
  send('act',{view,id:'sellBcoin:leviathans'})
  assert.deepEqual([relics.value,coins.value],[6600.25,0])
  const data = g._parseLSSaveData(s.runtime.exportSave())
  assert.equal(data.server.bcoinPrice,price)
})

test('only Web HODL requests fetch gold on the original clock, with callbacks and save fallback', integration, async t => {
  const quote = 3210.12345
  let calls = 0, price = quote
  const {s,send,tick} = game(t,undefined,undefined,async () => { calls++; return price })
  const {g,ctx} = s.runtime
  assert.equal(Object.hasOwn(g.server,'fetchBcoinPrice'),false)
  ctx.$.ajax({type:'GET',url:'https://example.invalid/'}).done(assert.fail)
  assert.equal(calls,0)
  tick(1)
  assert.equal(calls,1)
  const results = []
  await g.server.fetchBcoinPrice(value => results.push(value))
  assert.equal(calls,1,'overlapping reads share a request')
  assert.deepEqual(results,[quote])
  assert.equal(g.calendar.getCryptoPrice(),quote)
  const data = g._parseLSSaveData(s.runtime.exportSave())
  assert.equal(data.server.bcoinPrice,quote)
  assert.equal(data.game.opts.hodl,true)

  price = null
  const period = 5 * 60 * g.ticksPerSecond
  const advance = count => { for (let i=0;i<count;i++) g.timer.update() }
  advance(period-1)
  assert.equal(calls,1)
  advance(1)
  assert.equal(calls,2)
  await g.server.fetchBcoinPrice(value => results.push(value))
  assert.deepEqual(results,[quote])
  assert.equal(g.calendar.getCryptoPrice(),quote)
  send('option',{id:'hodl',value:false})
  advance(period)
  assert.equal(calls,2)
  send('option',{id:'hodl',value:true})
  assert.equal(calls,2,'turning on HODL does not reset the Web timer')
  price = 3500
  advance(period)
  assert.equal(calls,3)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(g.calendar.getCryptoPrice(),price)
})

test('late gold responses cannot overwrite a toggled market, imported save or replacement runtime', integration, async t => {
  const pending = []
  const read = signal => new Promise(resolve => pending.push({signal,resolve}))
  const {s,send} = game(t,undefined,undefined,read)
  const {g} = s.runtime
  g.server.bcoinPrice = 12000
  const save = s.runtime.exportSave()
  g.server.bcoinPrice = 3600
  const first = g.server.fetchBcoinPrice()
  send('option',{id:'hodl',value:false})
  send('option',{id:'hodl',value:true})
  const second = g.server.fetchBcoinPrice()
  send('import',{confirmed:true,save})
  assert.equal(s.runtime.g,g)
  const third = g.server.fetchBcoinPrice()
  send('language',{language:'en'})
  assert.notEqual(s.runtime.g,g)
  assert.equal(pending.length,3)
  for (const {signal,resolve} of pending) {
    assert.equal(signal.aborted,true)
    resolve(999)
  }
  await Promise.all([first,second,third])
  assert.equal(g.server.bcoinPrice,12000)
  assert.equal(s.runtime.g.server.bcoinPrice,12000)
  const last = s.runtime.g.server.fetchBcoinPrice()
  pending.at(-1).resolve(3200)
  await last
  assert.equal(s.runtime.g.calendar.getCryptoPrice(),3200)
})

test('import tolerates Base64 whitespace and preserves pause, old messages and gift balance', integration, t => {
  const writes = []
  const { s, send, tick } = game(t, undefined, (...args) => writes.push(args))
  const target = game(t)
  target.s.runtime.g.calendar.year = 111
  target.s.runtime.g.resPool.get('elderBox').value = 0
  const exported = target.s.runtime.exportSave()
  const pasted = '\uFEFF' + exported.slice(0,33) + ' \n\t' + exported.slice(33)

  tick(7)
  const old = s.runtime.g
  old.msg('Prior event')
  send('pause',{checked:true})
  s.runtime.g.ticksBeforeSave = 17
  const initialGeneration = s.generation
  assert.throws(() => send('import',{confirmed:true,save:'{}'}))
  assert.equal(s.generation,initialGeneration)
  assert.equal(s.runtime.g.ticksBeforeSave,17)
  assert.equal(writes.length,0)
  const state = send('import',{confirmed:true,save:pasted})
  const { g } = s.runtime
  assert.equal(g,old,'the validated save is loaded through the existing game')
  assert.equal(g.ticksBeforeSave,17)
  assert.equal(g.calendar.year,111)
  assert.equal(g.resPool.get('elderBox').value,0)
  assert.equal(state.paused,true)
  assert.ok(g.pauseTimestamp > 0)
  assert.equal(state.messages[0].text,s.runtime.t('save.import.msg'))
  assert.ok(state.messages.some(message => message.text === 'Prior event'))
  assert.equal(new Set(state.messages.map(message => message.id)).size,state.messages.length)
  assert.ok(writes.at(-1)[1], 'the original save is still backed up')
  tick(10)
  assert.equal(g.ticks,7)
  send('pause',{checked:false})
  tick(1)
  assert.equal(g.ticks,8)

  const startup = game(t,{save:exported}).s.runtime.g
  if (startup.isEldermass()) assert.equal(startup.resPool.get('elderBox').value,1)
})

test('a pasted Web export is limited by payload, not whitespace, and oversized data cannot replace a valid save', integration, t => {
  const {s,send} = game(t)
  const donor = game(t)
  donor.s.runtime.g.resPool.get('catnip').value = 37
  const data = donor.s.runtime.exportSave()
  const padded = data.slice(0,10)+' \n'.repeat(8_000_001)+data.slice(10)
  send('import',{confirmed:true,save:padded})
  assert.equal(s.runtime.g.resPool.get('catnip').value,37)
  for (const invalid of ['A'.repeat(16_000_001),' '.repeat(16_000_001),'%'.repeat(16_000_001)]) {
    assert.throws(()=>send('import',{confirmed:true,save:invalid}),/过大/)
    assert.equal(s.runtime.g.resPool.get('catnip').value,37)
  }
})

test('import preserves the queue clock and accepts entries the upstream queue will skip', integration, t => {
  const {s, tick, send} = game(t)
  const target = game(t)
  const {g} = target.s.runtime
  g.resPool.get('catnip').value = 100
  g.time.queue.addToQueue('field','buildings',g.bld.get('field').label,{})
  g.time.queue.queueItems.unshift(null,1)
  const save = target.s.runtime.exportSave()
  tick(4)
  const live = s.runtime.g
  const phase = live.timer.handlers.at(-1).phase
  assert.ok(phase > 1)
  const existingTicks = live.ticks
  const state = send('import',{confirmed:true,save,view:{queue:true}})
  assert.equal(s.runtime.g,live)
  assert.equal(live.ticks,existingTicks)
  assert.equal(live.timer.handlers.at(-1).phase,phase)
  assert.deepEqual(Array.from(state.queue.items.slice(0,2),entry=>entry.invalid),[true,true])
  tick(phase - 1)
  assert.equal(live.time.queue.queueItems.length,3)
  tick(1)
  assert.equal(live.time.queue.queueItems.length,2)
  tick(10)
  assert.equal(live.time.queue.queueItems.length,1)
  assert.equal(live.bld.get('field').val,0)
  tick(10)
  assert.equal(live.bld.get('field').val,1)
  assert.equal(live.time.queue.queueLength(),0)
})

test('a failed import write leaves the live game and its timers intact', integration, t => {
  const {s,gather,send,tick} = game(t,undefined,()=>{ throw new Error('disk write failed') })
  const target = game(t)
  gather(4)
  tick(7)
  const old = s.runtime
  const {g} = old
  const clock = [g.ticks,g.ticksBeforeSave,g.timer.handlers.at(-1).phase]
  assert.throws(()=>send('import',{confirmed:true,save:target.s.runtime.exportSave()}),/disk write failed/)
  assert.equal(s.runtime,old)
  assert.equal(g.resPool.get('catnip').value,4)
  assert.deepEqual([g.ticks,g.ticksBeforeSave,g.timer.handlers.at(-1).phase],clock)
})

test('an error in the live importer recovers the already validated and stored target', integration, t => {
  const {s,send,tick} = game(t)
  const target = game(t)
  target.gather(10)
  tick(4)
  const old = s.runtime
  old.g.msg('Existing log entry')
  send('pause',{checked:true})
  const phase = old.g.timer.handlers.at(-1).phase
  old.loadImport = () => { throw new Error('live load failed') }
  send('import',{confirmed:true,save:target.s.runtime.exportSave()})
  assert.notEqual(s.runtime,old)
  assert.equal(s.runtime.g.resPool.get('catnip').value,10)
  assert.equal(s.runtime.g.ticks,4)
  assert.equal(s.runtime.g.timer.handlers.at(-1).phase,phase)
  assert.equal(s.runtime.g.isPaused,true)
  assert.ok(s.runtime.g.console.messages.some(m=>m.text === 'Existing log entry'))
})

test('language reload uses the last saved progress and backs up the current game', integration, t => {
  const writes = []
  const {s, send, gather} = game(t,undefined,(...args)=>writes.push(args))
  gather(5)
  send('save')
  gather(3)
  send('language',{language:'en'})
  assert.equal(s.runtime.g.resPool.get('catnip').value,5)
  const backup = game(t,writes.at(-1)[1])
  assert.equal(backup.s.runtime.g.resPool.get('catnip').value,8)
  assert.equal(s.runtime.language,'en')
})

test('batch size follows the upstream input clamping, including fractional inputs', integration, t => {
  const {s, send} = game(t)
  for (const [value,expected] of [[10000,9999],[0,1],[2.5,2.5]]) {
    send('option',{id:'batchSize',value})
    assert.equal(s.runtime.g.opts.batchSize,expected)
  }
  assert.throws(()=>send('option',{id:'batchSize',value:'invalid'}))
})

test('game theme choices respect unlocks, relock, saved scheme and background setting', integration, t => {
  const { s, send } = game(t)
  const view = { options:true }
  const { g } = s.runtime
  const options = () => s.state(view).options.schemes
  assert.equal(options().length,28)
  assert.ok(options().find(scheme => scheme.id === 'default').unlocked)
  assert.equal(options().find(scheme => scheme.id === 'gold').unlocked,false)
  assert.throws(() => send('option',{view,id:'scheme',value:'gold'}))
  const before = g.console.messages.length
  g.ui.unlockScheme('gold')
  g.ui.unlockScheme('gold')
  assert.equal(g.console.messages.length,before+1)
  assert.equal(options().find(scheme=>scheme.id==='gold').unlocked,true)
  assert.ok(!g.ui.defaultSchemes.includes('gold'))
  send('option',{view,id:'scheme',value:'gold'})
  assert.equal(s.state().scheme,'gold')
  assert.equal(send('option',{view,id:'hideBGImage',value:true}).hideBackground,true)
  const copy = game(t,s.record())
  assert.equal(copy.s.state().scheme,'gold')
  assert.ok(copy.s.state(view).options.schemes.find(scheme=>scheme.id==='gold').unlocked)
  send('option',{view,id:'relockSchemes',value:true})
  assert.equal(s.state().scheme,'default')
  assert.equal(options().find(scheme=>scheme.id==='gold').unlocked,false)
})

test('all Web game languages load with the selected dictionaries and can round-trip a save', integration, t => {
  const {s,send} = game(t,{save:advancedSave()})
  const view = {options:true}
  const languages = s.state(view).options.languages.map(locale=>locale.id)
  assert.equal(languages.length,19)
  for (const language of languages) {
    const state = send('language',{view,language})
    assert.equal(state.language,language)
    assert.ok(state.labels['menu.save'])
    assert.ok(!state.labels['menu.save'].startsWith('$'))
    assert.equal(s.record().language,language)
    for (const tab of state.tabs) assert.equal(s.state({tab:tab.id}).tab,tab.id)
  }
  assert.throws(() => send('language',{language:'../en'}))
})

test('a furnace anchor keeps its exact year count while the formatted title does not change', integration, t => {
  const {s,send}=game(t,{save:advancedSave()})
  const {g}=s.runtime, view={tab:'Time'}
  g.workshop.get('chronoforge').researched=true
  g.workshop.get('tachyonModerator').researched=true
  g.opts.notation='si'
  const furnace=g.time.getCFU('blastFurnace')
  const stateLink=()=>s.state(view).sections.flatMap(x=>x.items)
    .find(i=>i.id==='chronoforge:1').links.find(l=>l.id.endsWith('/useAllLink0'))
  furnace.heat=900100
  send('view',{view,reopen:true})
  const initial=stateLink()
  assert.equal(initial.quantity,9001)
  furnace.heat=900200
  g.ui.update()
  const retained=stateLink()
  assert.deepEqual(retained,initial)
  let shatters
  g.time.shatter=years=>{shatters=years}
  send('act',{view,id:retained.id,quantity:retained.quantity,selection:retained.selection})
  assert.equal(shatters,9001)
  assert.equal(furnace.heat,100)
})
