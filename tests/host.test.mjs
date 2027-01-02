import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createService, endpoint } from '../host/service.js'
import { Session } from '../engine/session.js'
import { storeAt } from '../host/storage.js'
import { checkUpstreamVersion, commit, createBulletins, digest, importSourceZip, linkSource, prepareLanguage, prepareSource, readSourcePin,
  resolveSource, sourceDirectory, unlinkSource } from '../host/upstream.js'
import { languageFiles, languages, readLanguage, readSource, sourceFiles } from '../engine/source.js'
import { offlineWorker } from './offline-worker.mjs'
import { advancedSave, integration, source } from './source.mjs'
import { sourceZip, zipFixture } from './zip-fixture.mjs'

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-kittens-game-'))
  t.after(() => rmSync(dir, {recursive:true,force:true}))
  return dir
}

async function rpc(service, payload, ok = true) {
  const response = await service.fetch(new Request('http://localhost/api/' + endpoint, {
    method:'POST', headers:{ 'content-type':'application/json' },
    body: JSON.stringify({type:'client-request', rpcId:'1', method:endpoint, payload:{after:'', ...payload}})
  }))
  const body = await response.json()
  assert.equal(body.type, 'server-response')
  assert.equal(body.rpcId, '1')
  assert.equal(body.result.ok, ok, body.result.error?.message)
  if (!ok) return body.result.error.message
  assert.ok(body.result.value.cursor)
  return body.result.value
}

// Worker-level integration: these calls use the real Kittens Game engine and
// the real worker thread. Game-free service, storage and protocol tests live
// in storage.test.mjs, rpc.test.mjs and protocol.test.mjs.

test('first use downloads into the digest-named user-data cache and reuses it offline', integration, async t => {
  const dir = folder(t)
  const root = sourceDirectory(dir)
  const signal = new AbortController().signal
  const prepare = () => resolveSource(signal, dir)
  const base = `https://raw.githubusercontent.com/nuclear-unicorn/kittensgame/${commit}/`
  const files = []
  let interrupt = false
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.startsWith(base))
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials,'omit')
    assert.equal(options.headers,undefined)
    const name = url.slice(base.length)
    files.push(name)
    if (interrupt) {
      interrupt = false
      return new Response(null, {status:503})
    }
    return new Response(source.contents.get(name))
  })
  assert.equal(root, join(dir, 'sources', digest))
  assert.equal((await prepare()).digest, source.digest)
  assert.deepEqual(readdirSync(dir), ['sources'])
  assert.ok(existsSync(join(root, 'game.js')))
  assert.equal((await prepare()).digest, source.digest)
  assert.deepEqual(files, sourceFiles)

  writeFileSync(join(root, 'other-file'), 'keep')
  rmSync(join(root, 'res/i18n/zh.json'))
  interrupt = true
  assert.equal((await prepare()).digest, source.digest)
  assert.deepEqual(files.slice(sourceFiles.length), ['res/i18n/zh.json', 'res/i18n/zh.json'])
  assert.equal(readFileSync(join(root, 'other-file'), 'utf8'), 'keep')
  const count = files.length
  writeFileSync(join(root, 'game.js'), 'modified')
  await assert.rejects(prepare(), /变化/)
  assert.equal(files.length, count)
})

test('a free download slot starts the sixth file before a slow first file finishes', integration, async t => {
  const dir = folder(t)
  let live = 0, peak = 0, started = 0
  const first = Promise.withResolvers()
  t.mock.method(globalThis,'fetch',async url => {
    const n = ++started
    peak = Math.max(peak,++live)
    if (n === 1) await first.promise
    else await Promise.resolve()
    live--
    return new Response(source.contents.get(url.split(commit+'/')[1]))
  })
  const pending = resolveSource(new AbortController().signal,dir)
  await delay(0)
  const filled = started
  first.resolve()
  assert.equal((await pending).digest,digest)
  assert.ok(filled > 5)
  assert.equal(started,sourceFiles.length)
  assert.equal(peak,5)
})

test('a failed download cancels all peers before clearing the staging directory', integration, async t => {
  const dir = folder(t)
  let count = 0, finished = 0
  t.mock.method(globalThis,'fetch',async (url,{signal}) => {
    if (++count === 5) return new Response(null,{status:404})
    try { await delay(1000,undefined,{signal}) }
    finally {
      await delay(1)
      if (signal.aborted && readdirSync(join(dir,'sources')).length === 1) finished++
    }
    return new Response(null,{status:500})
  })
  await assert.rejects(resolveSource(new AbortController().signal,dir),/HTTP 404/)
  assert.equal(count,5)
  assert.equal(finished,4)
  assert.deepEqual(readdirSync(join(dir,'sources')),[])
})

test('long confirmations yield progress to another pane and finish every scheduled tick', integration, async t => {
  const dir = folder(t)
  const seed = new Session(source,{save:advancedSave()})
  const store = storeAt(dir)
  store.lock()
  try { store.commit(seed.record()) } finally { store.unlock(); seed.runtime.dispose() }
  const promptTicks = 3000
  const service = createService({dir,source:source.root,workerFactory:options =>
    offlineWorker({...options,workerData:{...options.workerData,promptTicks}})})
  t.after(() => service.close())
  const {generation} = (await rpc(service,{op:'state'})).state
  const {prompt} = (await rpc(service,{op:'wipe',generation})).state
  const inspect = () => service.agent.inspect('Bonfire')
  const before = await inspect()
  const answer = await rpc(service,{op:'answer',generation,id:prompt.id,accept:false})
  assert.equal(answer.state.prompt,null)
  assert.ok(answer.state.catchingUp > 0 && answer.state.catchingUp < promptTicks)
  const peer = () => rpc(service,{op:'state',pane:'other',generation})
  const first = await peer()
  assert.ok(first.state.catchingUp > 0)
  assert.match(await rpc(service,{op:'act',generation,id:'gather'},false),/补算/)
  let current = first
  for (let i=0; current.state.catchingUp && i<250; i++) {
    await delay(20)
    current = await peer()
  }
  assert.equal(current.state.catchingUp,undefined)
  assert.equal(current.state.revision,answer.state.revision)
  const after = await inspect()
  assert.equal(after.generation,generation)
  assert.ok(after.tick >= before.tick + promptTicks)
  assert.ok(current.state.lastSaved > first.state.lastSaved)
})

test('setup filesystem errors hide private paths and keep existing files intact', async t => {
  const dir = folder(t)
  const blocked = join(dir,'sources')
  writeFileSync(blocked,'keep')
  const service = createService({dir,workerFactory:offlineWorker})
  try {
    const error = await rpc(service,{op:'state'},false)
    assert.match(error,/读写权限/)
    assert.ok(!error.includes(dir) && !error.includes(digest))
    assert.equal(readFileSync(blocked,'utf8'),'keep')
  } finally { await service.close() }
})

test('verified ZIP repairs a partial cache without touching the save or extracting unrelated files', integration, async t => {
  const dir = folder(t), root = sourceDirectory(dir)
  mkdirSync(root,{recursive:true})
  writeFileSync(join(root,'game.js'),'old partial file')
  writeFileSync(join(dir,'current.json'),'untouched save')
  const entries = sourceFiles.map(name => [name,name === 'game.js' ? 'untrusted' : source.contents.get(name)])
  assert.throws(() => importSourceZip(zipFixture(entries).toString('base64'),dir),/版本不匹配/)
  assert.deepEqual(readdirSync(join(dir,'sources')),[digest])
  assert.equal(readFileSync(join(root,'game.js'),'utf8'),'old partial file')
  assert.equal(readFileSync(join(dir,'current.json'),'utf8'),'untouched save')
  const imported = importSourceZip(sourceZip(source.root).toString('base64'),dir,'ja')
  assert.equal(imported.root,realpathSync(root))
  assert.equal(readSource(root,digest).digest,digest)
  assert.equal(readFileSync(join(dir,'current.json'),'utf8'),'untouched save')
  for (const language of languages) assert.doesNotThrow(() => readLanguage(root,language))
  const backups = readdirSync(join(dir,'sources')).filter(name => name.startsWith(digest+'.previous-'))
  assert.equal(backups.length,1)
  assert.equal(readFileSync(join(dir,'sources',backups[0],'game.js'),'utf8'),'old partial file')
  assert.ok(!existsSync(join(root,'index.html')))
})

test('a cold Worker imports ZIP after a failed network setup, starts once, and restarts offline', integration, async t => {
  const dir = folder(t)
  const seed = new Session(source,{language:'ja'})
  try {
    seed.runtime.g.resPool.get('catnip').value = 42
    writeFileSync(join(dir,'current.json'),JSON.stringify(seed.record()))
  } finally { seed.runtime.dispose() }
  const before = readFileSync(join(dir,'current.json'),'utf8')
  const makeService = () => createService({dir,workerFactory:offlineWorker,getSchedule:()=>undefined})
  let service = makeService()
  t.after(() => service.close())
  assert.match(await rpc(service,{op:'state'},false),/GitHub/)
  assert.match(await rpc(service,{op:'importSource',zip:'invalid'},false),/ZIP/)
  assert.match(await rpc(service,{op:'importSource',zip:'invalid',uiLanguage:'en'},false),/Could not read this ZIP/)
  const minimal = zipFixture(sourceFiles.map(name => [name,source.contents.get(name)])).toString('base64')
  assert.match(await rpc(service,{op:'importSource',zip:minimal},false),/缺少当前存档的语言文件/)
  assert.ok(!existsSync(sourceDirectory(dir)))
  assert.equal(readFileSync(join(dir,'current.json'),'utf8'),before)
  const zip = sourceZip(source.root).toString('base64')
  const [frame,other] = await Promise.all([rpc(service,{op:'importSource',zip,uiLanguage:'en'}),rpc(service,{op:'importSource',zip})])
  assert.ok(frame.state.generation)
  assert.equal(frame.state.generation,other.state.generation)
  assert.equal(frame.state.language,'ja')
  assert.equal(readSource(sourceDirectory(dir),digest).digest,digest)
  await rpc(service,{op:'importSource',zip},true)
  assert.deepEqual(readdirSync(join(dir,'sources')),[digest],'live game is not replaced')
  await service.close()
  service = makeService()
  const restarted = (await rpc(service,{op:'state'})).state
  assert.ok(restarted.generation)
  assert.equal(restarted.language,'ja')
  const record = storeAt(dir).read()
  const restored = new Session(source,record)
  try { assert.equal(restored.runtime.g.resPool.get('catnip').value,42) }
  finally { restored.runtime.dispose() }
})

test('the first panel seeds the language once, with or without DSH scheduling', integration, async t => {
  for (const getSchedule of [undefined, () => undefined]) {
    const dir = folder(t)
    const open = () => createService({dir,source:source.root,workerFactory:offlineWorker,getSchedule})
    let service = open()
    try {
      const first = (await rpc(service,{op:'state',uiLanguage:'en'})).state
      assert.equal(first.language,'en')
      assert.equal(first.labels['menu.save'],'Save')
      const peer = (await rpc(service,{op:'state',uiLanguage:'zh'})).state
      assert.equal(peer.language,'en')
      assert.equal(peer.generation,first.generation)
      assert.match(await rpc(service,{op:'save',generation:'old',uiLanguage:'en'},false),/expired/)
      assert.match(await rpc(service,{op:'save',generation:'old',uiLanguage:'zh'},false),/过期/)
      const changed = await rpc(service,{op:'language',language:'zh',generation:first.generation,uiLanguage:'en'})
      assert.equal(changed.state.language,'zh')
      await service.close()
      service = open()
      assert.equal((await rpc(service,{op:'state',uiLanguage:'en'})).state.language,'zh')
    } finally { await service.close() }
  }
})

test('a linked local source is digest-validated and used without a network request', integration, async t => {
  const dir = folder(t)
  assert.equal(linkSource(source.root, dir).digest, source.digest)
  assert.equal(readSourcePin(dir).root, source.root)
  let requested = 0
  t.mock.method(globalThis, 'fetch', async () => { requested++; throw new Error('must not download') })
  const loaded = await resolveSource(new AbortController().signal, dir)
  assert.equal(loaded.root, source.root)
  assert.equal(requested, 0)
  assert.equal(unlinkSource(dir), true)
  assert.equal(readSourcePin(dir), null)
})

test('additional language files are independently verified, downloaded only when needed and reused offline', integration, async t => {
  const dir = folder(t)
  const root = join(dir,'kittens')
  const signal = new AbortController().signal
  const base = `https://raw.githubusercontent.com/nuclear-unicorn/kittensgame/${commit}/`
  const requests = []
  let corrupt = false
  t.mock.method(globalThis,'fetch',async url => {
    assert.ok(url.startsWith(base))
    const name = url.slice(base.length)
    requests.push(name)
    return new Response(corrupt ? '{}' : readFileSync(join(source.root,name)))
  })
  assert.equal((await prepareSource(signal,root)).digest,source.digest)
  assert.deepEqual(requests,sourceFiles)
  requests.length = 0
  await prepareLanguage(signal,root,'zh')
  await prepareLanguage(signal,root,'en')
  assert.deepEqual(requests,[])
  const names = languageFiles('ja')
  await prepareLanguage(signal,root,'ja')
  assert.deepEqual(requests,names)
  await prepareLanguage(signal,root,'ja')
  assert.deepEqual(requests,names)
  assert.equal((await prepareSource(signal,root)).digest,source.digest)
  await assert.rejects(prepareLanguage(signal,root,'../en'),/语言/)
  corrupt = true
  await assert.rejects(prepareLanguage(signal,root,'fr'),/校验/)
  assert.ok(languageFiles('fr').every(name => !existsSync(join(root,name))))
})

test('the badge syncs the official bulletin by default, anonymously and with a durable opt-out', integration, async t => {
  const dir = mkdtempSync(join(tmpdir(),'dsh-kittens-bulletin-')), store = storeAt(dir), stop = new AbortController()
  store.lock()
  t.after(() => { stop.abort(); store.unlock(); rmSync(dir,{recursive:true,force:true}) })
  const requests = []
  let reply = JSON.stringify({showMotd:true,motdTitle:'Official',motdContent:'not empty',telemetryUrl:'not used'})
  let unblock
  const request = async (url,options) => {
    requests.push({url,options})
    if (unblock === false) await new Promise(resolve => { unblock=resolve })
    if (reply === null) throw new Error('offline')
    return new Response(reply)
  }
  const provider = createBulletins(store,stop.signal,request)
  assert.equal(provider.online,true)
  const s = new Session(source,undefined,()=>{},provider)
  t.after(()=>s.runtime.dispose())
  const opt = value => s.execute({op:'option',id:'onlineBulletin',value,generation:s.generation})
  const g = s.runtime.g, badge = g.achievements.getBadge('silentHill')
  assert.equal(requests.length,0)
  assert.equal(s.state({options:true}).options.onlineBulletin,true)
  s.tick() // the original timer refreshes the bulletin on its first tick
  assert.equal(requests.length,1,'the default refresh does not need an option change')
  await g.server.refresh()
  assert.equal(requests.length,1,'overlapping reads are coalesced')
  assert.equal(g.server.motdContent,'not empty')
  const {url,options} = requests[0]
  assert.equal(url,'https://kittensgame.com/web/server.json')
  assert.deepEqual(Object.keys(options).sort(),['cache','credentials','method','redirect','referrerPolicy','signal'])
  assert.equal(options.method,'GET');assert.equal(options.redirect,'error')
  assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer')
  assert.equal(options.cache,'no-store')
  assert.ok(!existsSync(join(dir,'bulletin-preference.json')),'reading the default does not persist an explicit choice')
  for (const invalid of [null,'{','{}','{"motdContent":null}',' '.repeat(16385),JSON.stringify({motdContent:' ',x:'X'.repeat(16385)})]) {
    reply=invalid
    await g.server.refresh();g.achievements.update()
    assert.equal(g.server.motdContent,'not empty')
    assert.ok(!badge.unlocked)
  }
  reply = '{"motdContent":""}'
  unblock=false
  const stale = g.server.refresh()
  opt(false)
  assert.equal(requests.at(-1).options.signal.aborted,true)
  unblock(); await stale; g.achievements.update()
  assert.ok(!badge.unlocked,'a stale empty reply must not unlock a badge after opting out')
  assert.equal(s.state({options:true}).options.onlineBulletin,false)
  const restarted = createBulletins(storeAt(dir),stop.signal,request)
  assert.equal(restarted.online,false)
  const disabledReads = requests.length
  assert.equal(await restarted.read(),null)
  await g.server.refresh()
  assert.equal(requests.length,disabledReads)
  unblock=undefined
  opt(true);await g.server.refresh();g.achievements.update()
  assert.equal(storeAt(dir).onlineBulletin(),true)
  assert.equal(g.server.motdContent,'')
  assert.ok(badge.unlocked)
  assert.equal(JSON.stringify(g.save()).includes('onlineBulletin'),false)
  assert.throws(()=>opt('true'))
})

test('upstream version notices compare version and revision using only public metadata', async t => {
  const signal = new AbortController().signal
  const requests = []
  let version = '1.6.1.12', revision = 180
  t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.ok(url.startsWith('https://kittensgame.com/web/'))
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    assert.equal(options.headers,undefined)
    requests.push(url)
    return Response.json(url.endsWith('/version.json') ? {version,platform:'web'} : {buildRevision:revision})
  })
  const check = () => checkUpstreamVersion('1.6.1.12',signal)
  assert.equal(await check(),null)
  revision = 181
  assert.deepEqual(await check(),{version,revision})
  version = '1.6.1.13'
  revision = 1
  assert.deepEqual(await check(),{version,revision})
  version = '1.6.1.9'
  revision = 999
  assert.equal(await check(),null)
  version = 'invalid'
  await assert.rejects(check(),/metadata/)
  assert.deepEqual(new Set(requests),new Set([
    'https://kittensgame.com/web/version.json','https://kittensgame.com/web/build.version.json'
  ]))
})

test('Worker routes the HODL quote to the existing elder trade panel and native save', integration, async t => {
  const dir = folder(t)
  const seed = new Session(source,{save:advancedSave()})
  try {
    const {g} = seed.runtime
    g.opts.hodl = true
    g.server.bcoinPrice = 62000
    g.science.get('antimatter').researched = true
    writeFileSync(join(dir,'current.json'), JSON.stringify(seed.record()))
  } finally { seed.runtime.dispose() }
  const run = createService({dir,source:source.root,workerFactory:offlineWorker})
  try {
    const view = {tab:'Trade',options:true}
    const price = async () => {
      const {state} = await rpc(run,{op:'state',view})
      assert.equal(state.options.flags.find(f => f.id === 'hodl').checked,true)
      return state.sections.find(p => p.id === 'leviathans').quote.value
    }
    let actual = await price()
    for (let i=0; i<40 && actual === '62000'; i++) {
      await delay(50)
      actual = await price()
    }
    assert.equal(actual,'3210.12345')
  } finally { await run.close() }
  const copy = new Session(source,storeAt(dir).read())
  try { assert.equal(copy.runtime.g.calendar.getCryptoPrice(),3210.12345) }
  finally { copy.runtime.dispose() }
})

test('a crashed game Worker releases only its own lock and restarts from the last save', integration, async t => {
  const dir = folder(t)
  let worker
  const start = () => createService({dir,source:source.root,workerFactory:data => worker = offlineWorker(data)})
  const game = start()
  try {
    const {generation} = await game.agent.inspect('Bonfire')
    const first = worker
    await rpc(game,{op:'act',id:'gather',generation})
    await rpc(game,{op:'save',generation})
    const other = start()
    try { assert.match(await rpc(other,{op:'state'},false),/另一实例/) }
    finally { await other.close() }
    assert.ok(existsSync(join(dir,'writer.lock')))
    await first.terminate()
    assert.ok(!existsSync(join(dir,'writer.lock')))
    const next = await game.agent.inspect('Bonfire')
    assert.notEqual(next.generation,generation)
    assert.match(await rpc(game,{op:'act',id:'gather',generation},false),/过期/)
    const exported = await rpc(game,{op:'export',generation:next.generation})
    const copy = new Session(source,{save:exported.exported})
    try { assert.equal(copy.runtime.g.resPool.get('catnip').value,1) }
    finally { copy.runtime.dispose() }
  } finally { await game.close() }
})

test('Worker uses an explicit verified source, retries failed startup and recovers progress on restart', integration, async t => {
  const dir = folder(t)
  const create = () => createService({dir, source: source.root, workerFactory:offlineWorker})
  const run = create()
  try {
    writeFileSync(join(dir, 'current.json'), '{}')
    assert.match(await rpc(run,{op:'state'},false), /存档记录无效/)
    assert.equal(existsSync(join(dir, 'writer.lock')), false)
    rmSync(join(dir, 'current.json'))
    const [initial, inspector] = await Promise.all([rpc(run,{op:'state'}), run.agent.inspect('Bonfire')])
    const {generation} = initial.state
    assert.equal(inspector.generation, generation)
    assert.deepEqual(readdirSync(dir), ['writer.lock'])
    assert.equal(initial.generation,undefined)
    assert.equal(initial.state.tick,undefined)
    await Promise.all(Array.from({length:13}, () => rpc(run,{op:'act',id:'gather',generation})))
    const first = await run.agent.inspect('Bonfire')
    assert.equal(first.revision,13)
    assert.equal(first.save,undefined)
    const other = create()
    try { assert.match(await rpc(other,{op:'state'},false), /另一实例/) }
    finally { await other.close() }
    await run.agent.propose({...first,id:'gather'})
    const {proposal} = (await rpc(run,{op:'state'})).state
    await rpc(run,{op:'review',token:proposal.token,accept:true,generation})
  } finally { await run.close() }
  assert.equal(existsSync(join(dir,'writer.lock')), false)
  const next = create()
  try {
    // The engine unlocks new resource rows in its first unpaused tick.
    let current = await next.agent.inspect('Bonfire')
    for (let i=0; i<20 && !current.resources.some(r => r.id === 'catnip'); i++) {
      await delay(50)
      current = await next.agent.inspect('Bonfire')
    }
    assert.equal(current.resources.find(r => r.id === 'catnip')?.value,14)
    assert.equal(current.revision,0)
  } finally { await next.close() }
})
