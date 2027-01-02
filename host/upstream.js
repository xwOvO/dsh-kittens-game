import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { playerError } from '../engine/errors.js'
import { fingerprintFormat, languageFiles, languages, parseBulletin, readLanguage, readSource, sourceFiles, sourcePath } from '../engine/source.js'
import { dataDirectory, retryFileAccess } from './storage.js'
import { readZip } from './zip.js'

// Neither the installed folder nor the revision can be set through RPC.
export const commit = 'd67497d5bf9306720825f9f255a687abbbdee59b'
export const digest = 'dd621cd3697001f402c0cfb0fd44a7e659d8d5d9002bd8fa86c9208e14b9d4bc'
const base = `https://raw.githubusercontent.com/nuclear-unicorn/kittensgame/${commit}/`

// Verified game files belong in the user's data directory: plugin updates and
// reinstalls replace the installation folder, not this directory. The digest
// names the directory, so a new engine cannot collide with an old checkout
// whose files would fail the new digest check.
export function sourceDirectory(dataDir = dataDirectory()) {
  return join(dataDir, 'sources', digest)
}

export function sourcePinFile(dataDir = dataDirectory()) {
  return join(dataDir, 'source.json')
}

// An explicitly linked local checkout (npm run source -- link <dir>) is kept
// in source.json. It always has to pass the same pinned digest check as a
// download before any of its code is loaded.
export function readSourcePin(dataDir = dataDirectory()) {
  let text
  try { text = readFileSync(sourcePinFile(dataDir), 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  let pin
  try { pin = JSON.parse(text.replace(/^\uFEFF/, '')) } catch {
    throw playerError('sourceLink')
  }
  if (typeof pin?.root !== 'string' || !isAbsolute(pin.root)) {
    throw playerError('sourceLink')
  }
  return pin
}

export function linkSource(folder, dataDir = dataDirectory()) {
  const root = resolve(folder)
  const source = readSource(root, digest)
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const file = sourcePinFile(dataDir)
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, JSON.stringify({ root, digest, format: fingerprintFormat, version: source.version.version }),
      { mode: 0o600, flag: 'wx', flush: true })
    retryFileAccess(() => renameSync(tmp, file))
  } finally {
    if (existsSync(tmp)) retryFileAccess(() => unlinkSync(tmp))
  }
  return source
}

export function unlinkSource(dataDir = dataDirectory()) {
  try { unlinkSync(sourcePinFile(dataDir)); return true } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function downloadFile(name, signal, retry = true) {
  try {
    const response = await fetch(base + name, { signal, redirect:'error', credentials:'omit', referrerPolicy:'no-referrer' })
    if (!response.ok) {
      await response.body?.cancel()
      throw Object.assign(new Error('HTTP ' + response.status), { status: response.status })
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 1024 * 1024) throw new Error('文件超过大小限制')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  } catch (error) {
    if (retry && !signal.aborted && (error instanceof TypeError || error.status >= 500 || error.status === 408)) {
      await delay(500, undefined, { signal })
      return downloadFile(name, signal, false)
    }
    const status = Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 ? ' · HTTP ' + error.status : ''
    throw Object.assign(new Error(`从 GitHub 下载原版游戏失败（${name}${status}）。请检查网络后重试。`), {
      english:`Could not download ${name}${status} from GitHub. Check your connection and retry.`,
      downloadFailed:true
    })
  }
}

// Never replace a user's complete Web checkout or follow directory links
// when filling gaps in a partial download.
function installMissing(stage, root, missing) {
  if (!lstatSync(root).isDirectory()) throw playerError('sourceDirectory')
  for (const name of missing) {
    let dir = root
    for (const part of name.split('/').slice(0, -1)) {
      dir = join(dir, part)
      if (!existsSync(dir)) mkdirSync(dir)
      if (!lstatSync(dir).isDirectory()) throw playerError('writeSource')
    }
    const target = join(root, name)
    if (!existsSync(target)) copyFileSync(join(stage, name), target, constants.COPYFILE_EXCL)
  }
}

async function download(root, shutdown, names, verify) {
  const cancel = new AbortController()
  const signal = AbortSignal.any([shutdown, cancel.signal, AbortSignal.timeout(90_000)])
  const existing = existsSync(root) && realpathSync(root)
  mkdirSync(dirname(root), { recursive: true, mode: 0o700 })
  const stage = mkdtempSync(join(dirname(root), '.kittens-'))
  try {
    const missing = []
    for (const name of names) {
      const path = join(stage, name)
      mkdirSync(dirname(path), { recursive: true })
      if (existing && existsSync(join(existing, name))) copyFileSync(sourcePath(existing, name), path)
      else missing.push(name)
    }
    let cursor = 0
    async function takeFiles() {
      while (cursor < missing.length) {
        signal.throwIfAborted()
        const name = missing[cursor++]
        const data = await downloadFile(name, signal)
        signal.throwIfAborted()
        writeFileSync(join(stage, name), data, { flag: 'wx' })
      }
    }
    const workers = Array.from({length:Math.min(5,missing.length)}, takeFiles)
    try { await Promise.all(workers) }
    catch (error) {
      // Finish cancellation before the staging directory is removed.
      cancel.abort()
      await Promise.allSettled(workers)
      throw error
    }
    signal.throwIfAborted()
    verify(stage)
    if (existsSync(root)) installMissing(stage, root, missing)
    else retryFileAccess(() => renameSync(stage, root))
    return verify(root)
  } finally {
    cancel.abort()
    rmSync(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function prepareSource(signal, root = sourceDirectory()) {
  try {
    return readSource(root, digest)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return download(root, signal, sourceFiles, path => readSource(path, digest))
  }
}

// Resolve the verified source for one data directory. A linked local
// checkout wins, then the digest-addressed cache. Network download is the
// last resort for a first install, writing into the same digest-addressed cache.
export async function resolveSource(signal, dataDir = dataDirectory()) {
  let pinError
  try {
    const pin = readSourcePin(dataDir)
    if (pin) {
      try { return readSource(pin.root, digest) } catch (error) { pinError = error }
    }
  } catch (error) { pinError = error }

  const root = sourceDirectory(dataDir)
  try { return readSource(root, digest) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  try { return await download(root, signal, sourceFiles, path => readSource(path, digest)) }
  catch (error) {
    if (pinError) {
      if (error.english) error.english += ' The linked local game files are also unavailable.'
      error.message += ' 已配置的本地游戏源也无法使用。'
    }
    throw error
  }
}

// Called by the game Worker while it holds the save lock, before any
// engine is loaded. Archive names never become filesystem paths.
export function importSourceZip(encoded, dataDir = dataDirectory(), language = 'en') {
  const files = readZip(encoded, sourceFiles, languages.flatMap(languageFiles))
  const root = sourceDirectory(dataDir)
  mkdirSync(dirname(root), {recursive:true, mode:0o700})
  const stage = mkdtempSync(join(dirname(root), '.kittens-'))
  try {
    const write = (name, bytes) => {
      const path = join(stage, name)
      mkdirSync(dirname(path), {recursive:true})
      writeFileSync(path, bytes, {flag:'wx'})
    }
    for (const name of sourceFiles) write(name, files.get(name))
    let source
    try { source = readSource(stage, digest) }
    catch { throw playerError('zipMismatch') }
    for (const locale of languages) {
      const names = languageFiles(locale)
      if (!names.length) continue
      if (names.every(name => files.has(name))) {
        for (const name of names) write(name, files.get(name))
        try { readLanguage(stage, locale) }
        catch { throw playerError('zipLanguage') }
      } else {
        // A runtime-only archive may omit translations already installed.
        let installed
        try { installed = readLanguage(root, locale) } catch {}
        if (installed) for (const [name, text] of installed) write(name, text)
        else if (locale === language) throw playerError('zipMissingLanguage')
      }
    }
    // Preserve any earlier cache (including manually installed content).
    // A failed verification never reaches this point. Roll back if the
    // directory rename fails, including on Windows.
    let backup
    let existing
    try { existing = lstatSync(root) } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (existing) {
      if (!existing.isDirectory()) throw playerError('zipInstall')
      backup = root + '.previous-' + randomUUID()
      retryFileAccess(() => renameSync(root, backup))
    }
    try { retryFileAccess(() => renameSync(stage, root)) }
    catch (error) {
      if (backup) retryFileAccess(() => renameSync(backup, root))
      throw error
    }
    return {...source, root:realpathSync(root)}
  } finally {
    rmSync(stage, {recursive:true, force:true, maxRetries:3})
  }
}

export async function prepareLanguage(signal, root, language) {
  const names = languageFiles(language)
  if (!names.length) return
  try {
    readLanguage(root, language)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    await download(root, signal, names, path => readLanguage(path, language))
  }
}

// Per-install setting, never part of an imported/shared save. When enabled
// (the default), the only request is a fixed anonymous GET. No
// caller-controlled URL, credentials or redirects; discard stale responses.
export function createBulletins(store, shutdown, request = fetch) {
  let online = store.onlineBulletin()
  let pending
  return {
    get online() { return online },
    set(enabled) {
      if (enabled === online) return
      store.setOnlineBulletin(enabled)
      online = enabled
      pending?.cancel.abort()
      pending = undefined
    },
    read() {
      if (!online || shutdown.aborted) return Promise.resolve(null)
      if (pending) return pending.result
      const cancel = new AbortController()
      const signal = AbortSignal.any([shutdown,cancel.signal,AbortSignal.timeout(8000)])
      const entry = {cancel}
      pending = entry
      entry.result = (async () => {
        const response = await request('https://kittensgame.com/web/server.json', {
          method:'GET', redirect:'error', credentials:'omit', referrerPolicy:'no-referrer',
          cache:'no-store', signal
        })
        if (!response.ok || !response.body) { await response.body?.cancel(); return null }
        const chunks = []
        let size = 0
        for await (const chunk of response.body) {
          size += chunk.length
          if (size > 16*1024) return null
          chunks.push(chunk)
        }
        if (signal.aborted || !online) return null
        return parseBulletin(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      })().catch(() => null).finally(() => { if (pending === entry) pending = undefined })
      return entry.result
    }
  }
}

// The Web deployment uses its own build counter. Build r180 was checked
// against the pinned runtime files of 1.6.1.12; the repository's r3 is a
// different counter.
const webBuildRevision = 180
async function metadata(name, signal) {
  const response = await fetch('https://kittensgame.com/web/' + name, {
    signal, redirect:'error', credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store'
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Invalid upstream version response')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 4096) throw new Error('Invalid upstream version response')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function checkUpstreamVersion(currentVersion, shutdown) {
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(8000)])
  const [version, build] = await Promise.all([metadata('version.json', signal), metadata('build.version.json', signal)])
  const valid = value => typeof value === 'string' && /^1(?:\.\d{1,4}){3}$/.test(value)
  if (!valid(version.version) || !valid(currentVersion) || !Number.isSafeInteger(build.buildRevision) ||
      build.buildRevision < 0 || version.platform !== 'web') throw new Error('Invalid upstream version metadata')
  const current = currentVersion.split('.').map(Number)
  const remote = version.version.split('.').map(Number)
  const difference = remote.findIndex((number, index) => number !== current[index])
  if (difference >= 0 ? remote[difference] > current[difference] : build.buildRevision > webBuildRevision) {
    return { version:version.version, revision:build.buildRevision }
  }
  return null
}
