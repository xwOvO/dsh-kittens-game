import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createService, endpoint } from '../host/service.js'
import { checkUpstreamVersion, commit, digest, linkSource, prepareLanguage, prepareSource, readSourcePin,
  resolveSource, sourceDirectory, unlinkSource } from '../host/upstream.js'
import { languageFiles, sourceFiles } from '../engine/source.js'
import { integration, source } from './source.mjs'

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

test('a valid checkout in the old plugin kittens folder is adopted into the digest cache', integration, async t => {
  const dir = folder(t)
  const legacy = folder(t)
  for (const [name, text] of source.contents) {
    const path = join(legacy, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  let requested = 0
  t.mock.method(globalThis, 'fetch', async () => { requested++; throw new Error('must not download') })
  const loaded = await resolveSource(new AbortController().signal, dir, { legacyRoot: legacy })
  assert.equal(loaded.root, sourceDirectory(dir))
  assert.equal(loaded.digest, source.digest)
  assert.equal(requested, 0)
  assert.equal(existsSync(join(sourceDirectory(dir), 'game.js')), true)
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

test('upstream version notices compare version and revision using only public metadata', async t => {
  const signal = new AbortController().signal
  const requests = []
  let version = '1.6.1.12', revision = 180
  t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.ok(url.startsWith('https://kittensgame.com/web/'))
    assert.equal(options.redirect,'error')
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

test('Worker uses an explicit verified source, retries failed startup and recovers progress on restart', integration, async t => {
  const dir = folder(t)
  const run = createService({dir, source: source.root})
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
    const other = createService({dir, source: source.root})
    try { assert.match(await rpc(other,{op:'state'},false), /另一实例/) }
    finally { await other.close() }
    await run.agent.propose({...first,id:'gather'})
    const {proposal} = (await rpc(run,{op:'state'})).state
    await rpc(run,{op:'review',token:proposal.token,accept:true,generation})
  } finally { await run.close() }
  assert.equal(existsSync(join(dir,'writer.lock')), false)
  const next = createService({dir, source: source.root})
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
