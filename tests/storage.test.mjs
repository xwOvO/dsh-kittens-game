import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { storeAt, retryFileAccess, dataDirectory } from '../host/storage.js'

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-kittens-game-'))
  t.after(() => rmSync(dir, {recursive:true,force:true}))
  return dir
}

// Persistence tests use only a temporary directory. They cover the plugin's
// own record envelope, atomic writes, backups, locking and retry policy.

test('storage refuses concurrent writes and preserves both kinds of backup', t => {
  const dir = folder(t)
  const store = storeAt(dir)
  const a = {save:'one', digest:'a'.repeat(64), version:'1.0.0', timestamp:1, language:'zh'}
  const b = {...a, save:'two',digest:'b'.repeat(64),version:'1.0.1'}
  assert.throws(() => store.commit(a))
  store.lock()
  try {
    assert.throws(() => storeAt(dir).lock(), {code:'EEXIST'})
    store.commit(a)
    store.commit(b, a)
    for (const name of ['before-update.json', 'before-change.json']) {
      assert.deepEqual(JSON.parse(readFileSync(join(dir,name),'utf8')), a)
    }
    assert.deepEqual(store.read(), b)
    assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.tmp')), [])
    writeFileSync(join(dir,'current.json'), 'private_test_marker')
    assert.throws(() => store.commit(a),{message:'本地存档记录无效，已停止写入'})
    assert.equal(readFileSync(join(dir,'current.json'),'utf8'), 'private_test_marker')
  } finally { store.unlock() }
})

test('incomplete plugin records fail without overwriting the save or its backup', t => {
  const dir = folder(t)
  const store = storeAt(dir)
  const digest = 'a'.repeat(64)
  const current = join(dir,'current.json')
  const backup = join(dir,'before-change.json')
  const record = {save:'sample', digest, version:'1.6.1.12', timestamp:1, language:'en'}
  store.lock()
  try {
    for (const key of Object.keys(record)) {
      const incomplete = JSON.stringify({...record,[key]:undefined})
      writeFileSync(current, incomplete)
      assert.throws(() => store.read(), /存档记录无效/)
      assert.throws(() => store.commit(record, record), /存档记录无效/)
      assert.equal(readFileSync(current,'utf8'),incomplete)
      assert.ok(!existsSync(backup))
    }
  } finally { store.unlock() }
})

test('only an absent bulletin preference defaults on; explicit choices and damaged settings do not revert', t => {
  const dir = folder(t)
  const file = join(dir,'bulletin-preference.json')
  const store = storeAt(dir)
  assert.equal(store.onlineBulletin(),true)
  assert.ok(!existsSync(file))
  assert.throws(() => store.setOnlineBulletin(false), /公告设置无效/)
  store.lock()
  try {
    store.setOnlineBulletin(false)
    assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),{online:false})
    assert.equal(storeAt(dir).onlineBulletin(),false)
    store.setOnlineBulletin(true)
    assert.equal(storeAt(dir).onlineBulletin(),true)
  } finally { store.unlock() }
  for (const damaged of ['{','null','{}','{"online":1}','{"online":"true"}']) {
    writeFileSync(file,damaged)
    assert.equal(storeAt(dir).onlineBulletin(),false)
    assert.equal(readFileSync(file,'utf8'),damaged)
  }
  rmSync(file)
  if (process.platform !== 'win32') {
    symlinkSync(join(dir,'missing'),file)
    assert.equal(storeAt(dir).onlineBulletin(),false)
    rmSync(file)
  }
  mkdirSync(file)
  assert.equal(storeAt(dir).onlineBulletin(),false)
})

test('a failed backup write keeps the current save, cleans up and can be retried', t => {
  const dir = folder(t)
  const store = storeAt(dir)
  const a = {save:'one', digest:'a'.repeat(64), version:'1.0.0', timestamp:1, language:'zh'}
  const b = {...a, save:'two', digest:'b'.repeat(64)}
  store.lock()
  try {
    store.commit(a)
    mkdirSync(join(dir, 'before-change.json'))
    writeFileSync(join(dir, 'before-change.json', 'blocker'), 'x')
    assert.throws(() => store.commit(b, a))
    assert.deepEqual(store.read(), a)
    assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.tmp')), [])
    rmSync(join(dir, 'before-change.json'), {recursive:true,force:true})
    store.commit(b, a)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'before-change.json'), 'utf8')), a)
    assert.deepEqual(store.read(), b)
  } finally { store.unlock() }
})

test('an invalid previous record is rejected before either file is touched', t => {
  const dir = folder(t)
  const store = storeAt(dir)
  const a = {save:'one', digest:'a'.repeat(64), version:'1.0.0', timestamp:1, language:'zh'}
  store.lock()
  try {
    store.commit(a)
    assert.throws(() => store.commit({...a, save:'two'}, {...a, save:''}), /存档记录无效/)
    assert.deepEqual(store.read(), a)
    assert.equal(existsSync(join(dir, 'before-change.json')), false)
    assert.equal(readFileSync(join(dir, 'current.json'), 'utf8').includes('one'), true)
  } finally { store.unlock() }
})

test('a lock left by a dead process is reclaimed while live or malformed locks are respected', t => {
  const dir = folder(t)
  const lock = join(dir, 'writer.lock')
  const dead = spawnSync(process.execPath, ['-e', '']).pid
  writeFileSync(lock, String(dead))
  const store = storeAt(dir)
  store.lock()
  assert.equal(readFileSync(lock, 'utf8'), String(process.pid))
  store.unlock()
  assert.equal(existsSync(lock), false)
  writeFileSync(lock, 'not a pid')
  assert.throws(() => storeAt(dir).lock(), {code:'EEXIST'})
  writeFileSync(lock, String(process.pid))
  assert.throws(() => storeAt(dir).lock(), {code:'EEXIST'})
  rmSync(lock)
  store.lock()
  store.unlock()
})

test('two DSH hosts recovering the same dead writer cannot both commit', t => {
  const dir = folder(t)
  const lock = join(dir,'writer.lock')
  const dead = spawnSync(process.execPath,['-e','']).pid
  writeFileSync(lock,String(dead))
  writeFileSync(lock+'.recover',String(dead)) // Even the previous recovery was interrupted.
  const first = storeAt(dir), second = storeAt(dir)
  const probe = process.kill
  // The second host completes startup between the first host reading the
  // dead PID and receiving ESRCH. Hold the new lock throughout the test.
  t.mock.method(process,'kill',(pid,signal) => {
    second.lock()
    return probe(pid,signal)
  },{times:1})
  try {
    assert.throws(() => first.lock(), {code:'EEXIST'})
    first.unlock()
    assert.deepEqual(readdirSync(dir),['writer.lock'])
    const record = {save:'progress', digest:'a'.repeat(64), version:'1.0.0', timestamp:1, language:'zh'}
    second.commit(record)
    assert.throws(() => first.commit({...record,save:'obsolete'}),/写入权/)
    assert.deepEqual(second.read(),record)
  } finally { second.unlock() }
  assert.deepEqual(readdirSync(dir),['current.json'])
})

test('the data directory follows DSH_HOME consistently', () => {
  const old = process.env.DSH_HOME
  try {
    delete process.env.DSH_HOME
    assert.equal(dataDirectory(), join(homedir(), '.dsh', 'dsh-kittens-game'))
    process.env.DSH_HOME = join(tmpdir(), 'dsh-kittens-game-home')
    assert.equal(dataDirectory(), join(process.env.DSH_HOME, 'dsh-kittens-game'))
  } finally {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
  }
})

test('save envelopes accept every supported language without accepting arbitrary paths', t => {
  const store = storeAt(folder(t))
  const record = {save:'example', digest:'a'.repeat(64), version:'1.6.1.12', timestamp:1, language:'ja'}
  store.lock()
  try {
    store.commit(record)
    assert.deepEqual(store.read(),record)
    assert.throws(()=>store.commit({...record,language:'../ja'}),/存档记录无效/)
    assert.deepEqual(store.read(),record)
  } finally { store.unlock() }
})

test('sharing violations retry without hiding permanent errors', () => {
  const failures = ['EPERM','EBUSY','EACCES']
  let attempts = 0
  const result = retryFileAccess(() => {
    attempts++
    if (failures.length) throw Object.assign(new Error('busy'),{code:failures.shift()})
    return 'ok'
  })
  assert.equal(result,'ok')
  assert.equal(attempts, 4)
  let calls = 0
  assert.throws(() => retryFileAccess(() => {
    calls++
    throw Object.assign(new Error('disk full'),{code:'ENOSPC'})
  }),{code:'ENOSPC'})
  assert.equal(calls,1)
  let exhausted = 0
  assert.throws(() => retryFileAccess(() => {
    exhausted++
    throw Object.assign(new Error('busy'),{code:'EBUSY'})
  }),{code:'EBUSY'})
  assert.equal(exhausted, 6)
})
