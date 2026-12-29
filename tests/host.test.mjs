import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createService, endpoint } from '../host/service.js'
import { Session } from '../engine/session.js'
import { storeAt } from '../host/storage.js'
import { checkUpstreamVersion, commit, createBulletins, digest, linkSource, prepareLanguage, prepareSource, readSourcePin,
  resolveSource, sourceDirectory, unlinkSource } from '../host/upstream.js'
import { languageFiles, sourceFiles } from '../engine/source.js'
import { offlineWorker } from './offline-worker.mjs'
import { advancedSave, integration, source } from './source.mjs'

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
