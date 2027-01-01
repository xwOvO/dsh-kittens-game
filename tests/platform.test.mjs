import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join, win32 } from 'node:path'
import { tmpdir } from 'node:os'
import { invocation, windowsDsh } from '../scripts/platform.mjs'
import { containsCredential } from '../scripts/credentials.mjs'
import { sourceFiles, readSource } from '../engine/source.js'
import { commit, prepareSource } from '../host/upstream.js'
import { readZip } from '../host/zip.js'
import { zipFixture } from './zip-fixture.mjs'

function directory(t) {
  const path = mkdtempSync(join(tmpdir(),'游戏 & test (100%) !-'))
  t.after(() => rmSync(path,{recursive:true,force:true,maxRetries:4}))
  return path
}

// This uses text fixtures only. No upstream code or save is bundled.
function writeCheckout(directory, transform) {
  const raw = createHash('sha256')
  for (const name of sourceFiles) {
    const input = name === 'version.json' ? '{"version":"1.6.1.12","platform":"web"}\n' : '行 1\nline 2\n'
    const bytes = Buffer.from(transform(input))
    const path = join(directory,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,bytes)
    raw.update(name).update('\0').update(String(bytes.length)).update('\0').update(bytes)
  }
  return raw.digest('hex')
}

test('release checks recognise credentials without rejecting public keys or variable references', () => {
  const value = 'a'.repeat(32)
  for (const text of [
    ...['sk-','ghp_','github_pat_','npm_','sb_secret_','sbp_','AKID','Bearer '].map(prefix => prefix + value),
    'eyJ' + [value,value,value].join('.'), '-----BEGIN RSA ' + 'PRIVATE KEY-----',
    'https://user:' + value + '@example.org', 'DEEPSEEK_API_KEY=' + value, 'export PROVIDER_TOKEN=' + value,
    JSON.stringify({apiKey:value}), JSON.stringify({refresh_token:value}), 'client_secret: "' + value + '"'
  ]) assert.ok(containsCredential(text))
  for (const text of ['sb_publishable_' + value,'apikey:config.publishableKey','token:data.access_token',
    'const key = process.env.PROVIDER_API_KEY','TOKEN=$PROVIDER_API_KEY']) assert.ok(!containsCredential(text))
})

test('portable UTF-8 fingerprints ignore BOM, CRLF and installation paths but detect code and license changes', t => {
  const mac = directory(t), pc = directory(t)
  const lf = writeCheckout(mac, text => text)
  const crlf = writeCheckout(pc, text => '\ufeff' + text.replaceAll('\n','\r\n'))
  assert.notEqual(lf, crlf)
  assert.throws(() => readSource(pc,crlf), /变化/)
  const first = readSource(mac,lf), second = readSource(pc,lf)
  assert.equal(first.digest,second.digest)
  assert.deepEqual(readSource(pc,first.digest).contents,first.contents)
  for (const file of ['license.txt','game.js','res/i18n/en.json']) {
    const path = join(pc,file), raw = readFileSync(path)
    writeFileSync(path,Buffer.concat([raw, Buffer.from(' ')]))
    assert.throws(() => readSource(pc,lf), /变化/)
    writeFileSync(path,raw)
  }
  writeFileSync(join(pc,'game.js'),Buffer.from([0xff]))
  assert.throws(() => readSource(pc),/utf-?8/i)
})

test('automatic setup uses the CI revision and never publishes failed or unverified downloads', async t => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  assert.ok(workflow.includes('KITTENS_COMMIT: ' + commit))
  const dir = directory(t)
  const shutdown = new AbortController()
  const prepare = () => prepareSource(shutdown.signal, join(dir,'kittens'))
  let fail = true
  t.mock.method(globalThis, 'fetch', async url => {
    if (fail && url.endsWith('/game.js')) return new Response(null, {status:503})
    return new Response(url.endsWith('/version.json') ? '{"version":"1.6.1.12"}' : 'untrusted')
  })
  await assert.rejects(prepare(), /GitHub.*503/)
  assert.deepEqual(readdirSync(dir), [])
  fail = false
  await assert.rejects(prepare(), /校验/)
  assert.deepEqual(readdirSync(dir), [])
})

test('ZIP reads only selected files from a single root, with bounded and checked decompression', () => {
  const read = entries => readZip(zipFixture(entries).toString('base64'), ['game.js','version.json'], ['locale.json'])
  for (const prefix of ['', 'kittensgame-revision/']) {
    const files = read([[prefix+'game.js','script'],[prefix+'version.json','{}',{method:0}],
      [prefix+'locale.json','{}'],[prefix+'ignored.js','never load']])
    assert.deepEqual([...files].map(([name,bytes]) => [name,bytes.toString()]),
      [['game.js','script'],['version.json','{}'],['locale.json','{}']])
  }
  const good = [['game.js','script'],['version.json','{}']]
  for (const extra of [
    ['../outside','bad'], ['/absolute','bad'], ['C:/outside','bad'], ['x\\outside','bad'],
    ['nested/game.js','ambiguous'], ['version.json','duplicate']
  ]) assert.throws(() => read([...good,extra]), /ZIP/)
  for (const options of [
    {flags:1}, {attributes:0xa1ff0000}, {crc:0}, {size:1}, {size:1024*1024+1}, {method:99}
  ]) assert.throws(() => read([good[0],['version.json','{}',options]]), /ZIP/)
  assert.throws(() => read([good[0]]), /缺少/)
  assert.throws(() => readZip('garbage',['game.js']), /ZIP/)
  assert.throws(() => readZip(zipFixture(good).subarray(0,-2).toString('base64'),['game.js']), /ZIP/)
})

test('setup errors never reflect transport diagnostics into the game panel', async t => {
  const dir = directory(t)
  const shutdown = new AbortController()
  t.mock.method(globalThis,'fetch',async () => {
    throw new Error('private_test_marker',{cause:{code:'private_test_marker'}})
  })
  await assert.rejects(prepareSource(shutdown.signal,join(dir,'kittens')),
    error => /GitHub/.test(error.message) && !error.message.includes('private_test_marker'))
})

test('closing during a download cancels pending requests and cleans the staging directory', async t => {
  const dir = directory(t)
  const shutdown = new AbortController()
  const requests = []
  t.mock.method(globalThis, 'fetch', (_, {signal}) => new Promise((resolve, reject) => {
    requests.push(signal)
    signal.addEventListener('abort', () => reject(signal.reason), {once:true})
  }))
  const pending = prepareSource(shutdown.signal, join(dir,'kittens'))
  assert.ok(requests.length > 0)
  shutdown.abort()
  await assert.rejects(pending)
  assert.ok(requests.every(signal => signal.aborted))
  assert.deepEqual(readdirSync(dir), [])
})

test('a Windows path to the official desktop CLI resolves without a shell', () => {
  const app = 'D:\\应用 & Programs (64)\\DeepSeek Harness'
  const bin = win32.join(app,'resources/runtime/cli/bin')
  const cmd = win32.join(bin,'dsh.cmd')
  const files = new Set([cmd, win32.join(app,'DeepSeek Harness.exe'), win32.join(app,'resources/app.asar')])
  for (const env of [{Path:'C:\\test;"'+bin+'"'},{DSH_BIN:cmd},{ProgramFiles:win32.dirname(app)}]) {
    const launch = windowsDsh(env, file => files.has(file))
    const plan = invocation(launch,['web','--patch','C:\\工作区 !\\A&B.yml'])
    assert.equal(plan.file, win32.join(app,'DeepSeek Harness.exe'))
    assert.equal(plan.args[0],'--expose-internals')
    assert.equal(plan.args[1],win32.join(app,'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'))
    assert.equal(plan.args.at(-1),'C:\\工作区 !\\A&B.yml')
    assert.equal(plan.options.env.ELECTRON_RUN_AS_NODE,'1')
    assert.equal(plan.options.shell,undefined)
  }
})

test('standalone Windows CLI and batch shims preserve individual arguments', () => {
  const exe = 'C:\\Tools\\dsh.exe'
  const args = ['plugin','--profile','web','add','file:../../packages/kittens.tgz']
  assert.deepEqual(invocation(windowsDsh({DSH_BIN:exe},v=>v===exe),args).args,args)
  const cmd = 'C:\\程序 & dev\\dsh.cmd'
  const launcher = windowsDsh({DSH_BIN:cmd},v=>v===cmd)
  const plan = invocation(launcher,['web','--patch','C:\\work & %USERPROFILE% !\\a.yml'])
  assert.equal(plan.file,'cmd.exe')
  assert.doesNotMatch(plan.args.at(-1), /work|程序|&|USERPROFILE/)
  assert.equal(plan.options.env.KITTENS_DSH_ARG_0,cmd)
  assert.equal(plan.options.env.KITTENS_DSH_ARG_3,'C:\\work & %USERPROFILE% !\\a.yml')
  assert.throws(() => invocation(launcher,['test"\n']))
  assert.throws(() => windowsDsh({},()=>false),/DSH_BIN/)
})
