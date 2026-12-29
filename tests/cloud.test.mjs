import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { createCloud } from '../host/cloud.js'
import { createSupabase, readConfig } from '../host/supabase.js'
import { testConfig } from './cloud-fixture.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'kittens-cloud-'))
  const stop = new AbortController()
  t.after(() => { stop.abort(); rmSync(dir,{recursive:true,force:true}) })
  const path = join(dir,'supabase.json')
  const configure = value => writeFileSync(path,JSON.stringify(value))
  configure(testConfig)
  return {dir,stop,path,configure}
}

test('unconfigured and invalid overrides stay offline, only public project settings are accepted', async t => {
  const {dir,stop,path,configure} = fixture(t)
  const api = () => createSupabase(dir,stop.signal,assert.fail)
  assert.deepEqual(readConfig(path),testConfig)
  configure({url:'',publishableKey:''})
  assert.equal(api().configured,false)
  await assert.rejects(api().login(),/unavailable/)
  for (const change of [
    {url:'https://example.org'}, {url:'https://x.supabase.co/extra'}, {url:'http://x.supabase.co'},
    {publishableKey:'sb_secret_' + 'x'.repeat(32)}, {publishableKey:'eyJ.test'}, {private:'no'}
  ]) {
    configure({...testConfig,...change})
    assert.equal(api().invalid,true)
    assert.throws(() => readConfig(path), /invalid-config/)
  }
  writeFileSync(path,'private_test_marker')
  assert.throws(() => readConfig(path),{message:'invalid-config'})
  assert.equal(api().invalid,true)
})

test('PKCE callback is single-use, tokens refresh in memory, requests are scoped, shutdown cancels', async t => {
  const {dir,stop} = fixture(t)
  const callbacks = [], requests = []
  const realFetch = globalThis.fetch
  t.mock.method(globalThis,'fetch', async (url,options) => {
    const {headers,redirect,body} = options
    assert.equal(redirect,'error')
    assert.equal(headers.apikey,testConfig.publishableKey)
    assert.ok(url.startsWith(testConfig.url + '/'))
    requests.push({url,headers,data:JSON.parse(body)})
    if (url.startsWith(testConfig.url + '/auth/v1/token')) {
      return Response.json({user:{id:'user1',user_metadata:{user_name:'Player'}}, access_token:'access'+requests.length,
        refresh_token:'refresh',expires_in:requests.length === 1 ? 1 : 3600})
    }
    return Response.json([])
  })
  const client = createSupabase(dir,stop.signal,result => callbacks.push(result))
  const link = new URL(await client.login())
  assert.equal(client.pending,true)
  assert.equal(link.searchParams.get('provider'),'github')
  assert.equal(link.searchParams.get('code_challenge_method'),'s256')
  const callback = link.searchParams.get('redirect_to')
  assert.match(callback,/^http:\/\/127\.0\.0\.1:47821\/kittens\/[a-f0-9]{48}$/)
  assert.equal((await realFetch(callback+'-bad?code=test')).status,404)
  assert.equal((await realFetch(callback,{method:'POST'})).status,404)
  assert.equal(requests.length,0)
  assert.ok((await realFetch(callback+'?code=one-time')).ok)
  assert.deepEqual(callbacks,[null])
  assert.equal(client.pending,false)
  assert.equal(client.name,'Player')
  assert.equal(requests[0].data.auth_code,'one-time')
  const verifier = requests[0].data.code_verifier
  assert.equal(createHash('sha256').update(verifier).digest('base64url'),link.searchParams.get('code_challenge'))
  assert.ok(!link.href.includes(verifier))
  await client.rpc('saves')
  assert.deepEqual(requests[1].data,{refresh_token:'refresh'})
  assert.equal(requests[2].headers.Authorization,'Bearer access2')
  await client.logout()
  assert.ok(requests[3].url.endsWith('/auth/v1/logout?scope=local'))
  assert.equal(client.name,undefined)
  await assert.rejects(client.rpc('saves'),/auth/)
  const newLink = new URL(await client.login())
  assert.notEqual(newLink.searchParams.get('redirect_to'),callback)
  assert.equal((await realFetch(callback+'?code=replay')).status,404)
  client.cancel()
  assert.equal(client.pending,false)
  await client.login()
  stop.abort()
  assert.equal(client.pending,false)
})

test('login, refresh and failing RPC keep credentials out of public state, errors, URLs and files', async t => {
  const {dir,stop,path} = fixture(t)
  const local = globalThis.fetch
  const marker = 'private_test_marker'
  const requests = [], visible = []
  t.mock.method(globalThis,'fetch',async (url,options) => {
    requests.push({url,options})
    if (url.startsWith(testConfig.url + '/auth/v1/token')) {
      return Response.json({user:{id:'player'},access_token:marker + requests.length,
        refresh_token:marker + 'refresh',expires_in:requests.length === 1 ? 1 : 3600})
    }
    if (requests.length === 3) return Response.json([])
    return new Response(marker,{status:502})
  })
  const session = {generation:'local'}
  const cloud = createCloud({session,dir,signal:stop.signal,changed:() => visible.push(cloud.state())})
  const run = action => cloud.run({action,actor:cloud.state().actor,generation:session.generation})
  const login = await run('login')
  const callback = new URL(login.authorizationUrl).searchParams.get('redirect_to')
  const response = await local(callback + '?code=' + marker)
  assert.equal(response.status,200)
  assert.equal(response.headers.get('cache-control'),'no-store')
  visible.push(login,await response.text())
  await setImmediate()
  assert.equal(cloud.state().name,'GitHub')
  assert.deepEqual(await run('refresh'),{problem:'network'})
  await run('logout')
  assert.equal(requests.length,5)
  const verifier = JSON.parse(requests[0].options.body).code_verifier
  for (const [i,{url,options}] of requests.entries()) {
    assert.equal(new URL(url).origin,testConfig.url)
    assert.ok(!url.includes(marker) && !url.includes(verifier))
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    assert.equal(options.referrerPolicy,'no-referrer')
    assert.equal(options.cache,'no-store')
    assert.equal(options.headers.Authorization,i < 2 ? undefined : 'Bearer ' + marker + '2')
    if (i > 1) assert.equal(options.body,'{}')
  }
  assert.deepEqual(readdirSync(dir),['supabase.json'])
  visible.push(cloud.state(),readFileSync(path,'utf8'))
  assert.ok([marker,verifier].every(value => !JSON.stringify(visible).includes(value)))
})

const payload = 'QUJDRA=='
const checksum = createHash('sha256').update(payload).digest('hex')
const row = {slot:1,label:'Main',revision:1,version:1,archived:false,year:1,day:0,bytes:8,
  saved_at:'2026-01-01T00:00:00Z',payload}
async function player(t) {
  const session = {
    generation:'local',revision:0,
    runtime:{signals:{},checkpoint:() => payload,g:{calendar:{year:1,day:0},
      _parseLSSaveData:() => ({}),compressLZData:() => payload}},
    execute(cmd) { this.imported = cmd; this.generation = 'restored' }
  }
  const uploads = []
  let login
  const api = {
    configured:true, name:'Player',
    async rpc(name,params) {
      if (name === 'load') return {save:payload,checksum}
      if (name === 'push') {
        uploads.push(params)
        return [{...row,revision:uploads.length,version:uploads.length}]
      }
      return []
    },
    async logout() { this.name = undefined }
  }
  const cloud = createCloud({session,signal:new AbortController().signal,changed(){},
    connect(dir,signal,callback) { login = callback; return api }})
  login(null)
  await setImmediate()
  const run = (action,args = {}) => cloud.run({action,actor:cloud.state().actor,generation:session.generation,
    slot:1,revision:1,...args})
  await run('push',{revision:0,label:'Main'})
  assert.equal(cloud.state().current,1)
  assert.ok(!JSON.stringify(cloud.state()).includes(payload))
  return {session,api,cloud,run,uploads,login}
}

test('switching accounts clears slots and automatic backups and rejects old panel commands', async t => {
  const {api,cloud,run,uploads,login} = await player(t)
  const actor = cloud.state().actor
  await run('auto',{enabled:true})
  assert.equal(cloud.state().auto,true)
  await run('logout')
  api.name = 'Second player'
  login(null)
  await setImmediate()
  const state = cloud.state()
  assert.ok(state.actor && state.actor !== actor)
  assert.deepEqual(state.slots,[])
  assert.equal(state.current,undefined)
  assert.equal(state.auto,false)
  assert.equal((await run('push',{actor,revision:0,label:'Old panel'})).problem,'changed')
  assert.equal(uploads.length,1)
})

test('manual writes and loads require confirmation, valid account and generation', async t => {
  const {cloud,run,session,uploads} = await player(t)
  for (const cmd of [{actor:'other'},{generation:'stale'},{confirmed:false},{slot:5}]) {
    assert.equal((await run('push',{confirmed:true,...cmd})).problem,'changed')
  }
  assert.equal(uploads.length,1)
  assert.equal((await run('load',{version:1,localRevision:0})).problem,'changed')
  assert.equal(session.imported,undefined)
  await run('logout')
  assert.equal(cloud.state().actor,null)
  assert.deepEqual(cloud.state().slots,[])
})

test('15-minute auto backup is opt-in and stops on failed or conflicting writes and local imports', async t => {
  let now = Date.now()
  t.mock.method(Date,'now',() => now)
  const {cloud,run,api,uploads,session} = await player(t)
  now += 900_000
  cloud.tick()
  assert.equal(uploads.length,1)
  await run('auto',{enabled:true})
  now += 899_999
  cloud.tick()
  assert.equal(uploads.length,1)
  now++
  cloud.tick()
  cloud.tick()
  await setImmediate()
  assert.equal(uploads.length,2)
  assert.equal(uploads[1].p_revision,1)
  api.rpc = async () => { throw new Error('network') }
  now += 900_000
  cloud.tick()
  await setImmediate()
  assert.equal(cloud.state().issue,'network')
  assert.equal(cloud.state().auto,false)
  await run('auto',{enabled:true,revision:2})
  session.generation = 'other'
  assert.equal(cloud.state().current,undefined)
  assert.equal(cloud.state().auto,false)
  api.rpc = async () => { throw new Error('conflict') }
  assert.equal((await run('push',{revision:2,confirmed:true})).problem,'conflict')
  assert.equal(cloud.state().current,undefined)
})

test('a list refresh cannot silently authorize an automatic overwrite of another device', async t => {
  const {api,run,cloud} = await player(t)
  await run('auto',{enabled:true})
  api.rpc = async () => [{...row,revision:2,version:2}]
  await run('refresh')
  assert.equal(cloud.state().issue,'conflict')
  assert.equal(cloud.state().auto,false)
  assert.equal(cloud.state().current,undefined)
})

test('corrupt, missing and interrupted downloads never replace local progress', async t => {
  const {api,run,session} = await player(t)
  const load = () => run('load',{localRevision:session.revision,confirmed:true,version:1})
  api.rpc = async () => ({save:payload,checksum:'bad'})
  assert.equal((await load()).problem,'invalid')
  api.rpc = async () => null
  assert.equal((await load()).problem,'conflict')
  const delayed = Promise.withResolvers()
  api.rpc = () => delayed.promise
  const pending = load()
  session.revision++
  assert.equal((await run('logout')).problem,'changed')
  delayed.resolve({save:payload,checksum})
  assert.equal((await pending).problem,'changed')
  assert.equal(session.imported,undefined)
  api.rpc = async () => ({save:payload,checksum})
  await load()
  assert.deepEqual(session.imported,{op:'import',generation:'local',save:payload,confirmed:true})
})
