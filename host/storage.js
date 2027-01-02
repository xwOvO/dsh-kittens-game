import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { threadId } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { playerError } from '../engine/errors.js'
import { isLanguage } from '../engine/source.js'

export function dataDirectory(home = process.env.DSH_HOME || join(homedir(), '.dsh')) {
  return join(home, 'dsh-kittens-game')
}

// Windows indexers can hold a file briefly after a write. Retry only
// transient failures and never delete the current save to force a rename.
// This runs on the storage Worker (or the one-shot CLI), never in React.
const delay = new Int32Array(new SharedArrayBuffer(4))
export function retryFileAccess(action) {
  for (let attempt = 0; ; attempt++) {
    try { return action() } catch (error) {
      if (attempt >= 5 || !['EPERM','EACCES','EBUSY'].includes(error.code)) throw error
      Atomics.wait(delay, 0, 0, 10 * 2 ** attempt)
    }
  }
}

function atomic(file, record) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: true })
    retryFileAccess(() => renameSync(tmp, file))
  } finally {
    if (existsSync(tmp)) retryFileAccess(() => unlinkSync(tmp))
  }
}

function parseJSON(text) {
  // SyntaxError messages can contain a fragment of the file.
  try { return JSON.parse(text.replace(/^\uFEFF/, '')) }
  catch { throw playerError('invalidRecord') }
}

function readJSON(path) {
  return parseJSON(retryFileAccess(() => readFileSync(path, 'utf8')))
}

// Startup only. A host with no local game should not create a directory,
// acquire the save lock, download files or run the game for a schedule check.
export async function savedAutomation(dir) {
  let text
  try { text = await readFile(join(dir,'current.json'),'utf8') }
  catch (error) { if (error.code === 'ENOENT') return; throw error }
  return validateRecord(parseJSON(text)).automation
}

function hasSourceInfo(record) {
  return typeof record?.version === 'string' && record.version.length > 0 &&
    typeof record.digest === 'string' && /^[a-f0-9]{64}$/.test(record.digest)
}

// Only the plugin envelope is validated here. The original engine handles
// the enclosed save, including imports from a different game version.
function validateRecord(record) {
  if (!hasSourceInfo(record) || !Number.isSafeInteger(record.timestamp) || record.timestamp <= 0 ||
      !isLanguage(record.language) || typeof record.save !== 'string' || !record.save.length) {
    throw playerError('invalidRecord')
  }
  return record
}

const writer = id => id ? process.pid + ':' + id : String(process.pid)

function owner(file) {
  try { return readFileSync(file,'utf8') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

function abandoned(value) {
  // Earlier versions recorded just the PID. Leave malformed locks alone.
  const pid = Number(/^(\d+)(?::\d+)?$/.exec(value)?.[1])
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid,0); return false }
  catch (error) { return error.code === 'ESRCH' }
}

function takeLock(file) {
  const prior = retryFileAccess(() => owner(file))
  if (abandoned(prior)) {
    // Two hosts can observe the same dead PID. Serialize removal and check
    // again before unlinking. An interrupted recovery uses the same protocol.
    const claim = file + '.recover'
    takeLock(claim)
    try {
      if (retryFileAccess(() => owner(file)) === prior) retryFileAccess(() => unlinkSync(file))
    } finally { retryFileAccess(() => unlinkSync(claim)) }
  }
  const handle = openSync(file,'wx',0o600)
  try { writeFileSync(handle,writer(threadId)) }
  catch (error) {
    closeSync(handle)
    retryFileAccess(() => unlinkSync(file))
    throw error
  }
  closeSync(handle)
}

// A terminated Worker shares the still-live DSH PID. Only its parent can
// confirm its exit. A different Worker in the same process may own the file.
export function releaseExitedWorker(dir,id) {
  if (!Number.isSafeInteger(id) || id <= 0) return
  let file = join(dir,'writer.lock')
  while (existsSync(file)) {
    if (owner(file) === writer(id)) unlinkSync(file)
    file += '.recover'
  }
}

export function storeAt(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const current = join(dir, 'current.json')
  const lock = join(dir, 'writer.lock')
  let locked = false
  const ownsLock = () => locked && retryFileAccess(() => owner(lock)) === writer(threadId)
  return {
    lock() {
      takeLock(lock)
      locked = true
    },
    unlock() {
      if (ownsLock()) retryFileAccess(() => unlinkSync(lock))
      locked = false
    },
    onlineBulletin() {
      const file = join(dir,'bulletin-preference.json')
      try { return readJSON(file)?.online === true }
      catch (error) {
        // Only an absent preference uses the official default. A damaged file
        // (including a dangling link) must not silently override an opt-out.
        if (error.code !== 'ENOENT') return false
        try { lstatSync(file); return false }
        catch (statError) { return statError.code === 'ENOENT' }
      }
    },
    setOnlineBulletin(online) {
      if (!ownsLock() || typeof online !== 'boolean') throw playerError('bulletin')
      atomic(join(dir,'bulletin-preference.json'),{online})
    },
    read() {
      if (!existsSync(current)) return
      return validateRecord(readJSON(current))
    },
    commit(record, previous) {
      if (!ownsLock()) throw playerError('writeLock')
      validateRecord(record)
      const old = this.read()
      if (previous) atomic(join(dir, 'before-change.json'), validateRecord(previous))
      if (old && old.digest !== record.digest) atomic(join(dir, 'before-update.json'), old)
      atomic(current, record)
    }
  }
}
