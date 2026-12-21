import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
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

function readJSON(path) {
  return JSON.parse(retryFileAccess(() => readFileSync(path, 'utf8')).replace(/^\uFEFF/, ''))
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
    throw new Error('本地存档记录无效，已停止写入')
  }
  return record
}

export function storeAt(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const current = join(dir, 'current.json')
  const lock = join(dir, 'writer.lock')
  let locked = false
  return {
    lock() {
      if (existsSync(lock)) {
        const pid = Number(retryFileAccess(() => readFileSync(lock, 'utf8')))
        if (Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0) } catch (error) {
            if (error.code === 'ESRCH') retryFileAccess(() => unlinkSync(lock))
          }
        }
      }
      const handle = openSync(lock, 'wx', 0o600)
      try { writeFileSync(handle, String(process.pid)); locked = true } finally { closeSync(handle) }
    },
    unlock() {
      if (locked) { retryFileAccess(() => unlinkSync(lock)); locked = false }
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
      if (!locked || typeof online !== 'boolean') throw new Error('公告设置无效')
      atomic(join(dir,'bulletin-preference.json'),{online})
    },
    read() {
      if (!existsSync(current)) return
      return validateRecord(readJSON(current))
    },
    commit(record, previous) {
      if (!locked) throw new Error('当前实例没有存档写入权')
      validateRecord(record)
      const old = this.read()
      if (previous) atomic(join(dir, 'before-change.json'), validateRecord(previous))
      if (old && old.digest !== record.digest) atomic(join(dir, 'before-update.json'), old)
      atomic(current, record)
    }
  }
}
