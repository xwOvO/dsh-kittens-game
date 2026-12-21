import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync,
  renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { languageFiles, readLanguage, readSource, sourceFiles, sourcePath } from '../engine/source.js'
import { retryFileAccess } from './storage.js'

// Neither the installed folder nor the revision can be set through RPC.
export const gameRoot = join(dirname(import.meta.dirname), 'kittens')
export const commit = 'd67497d5bf9306720825f9f255a687abbbdee59b'
const digest = 'dd621cd3697001f402c0cfb0fd44a7e659d8d5d9002bd8fa86c9208e14b9d4bc'
const base = `https://raw.githubusercontent.com/nuclear-unicorn/kittensgame/${commit}/`

async function downloadFile(name, signal, retry = true) {
  try {
    const response = await fetch(base + name, { signal, redirect: 'error' })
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
    throw new Error(`从 GitHub 下载原版游戏失败（${name} · ${error.cause?.code || error.message}）。请检查网络后重试。`)
  }
}

// Never replace a user's complete Web checkout or follow directory links
// when filling gaps in a partial download.
function installMissing(stage, root, missing) {
  if (!lstatSync(root).isDirectory()) throw new Error('请检查 kittens 文件夹。')
  for (const name of missing) {
    let dir = root
    for (const part of name.split('/').slice(0, -1)) {
      dir = join(dir, part)
      if (!existsSync(dir)) mkdirSync(dir)
      if (!lstatSync(dir).isDirectory()) throw new Error('无法写入游戏目录，请检查 kittens 文件夹。')
    }
    const target = join(root, name)
    if (!existsSync(target)) copyFileSync(join(stage, name), target, constants.COPYFILE_EXCL)
  }
}

async function download(root, shutdown, names, verify) {
  const cancel = new AbortController()
  const signal = AbortSignal.any([shutdown, cancel.signal, AbortSignal.timeout(90_000)])
  const existing = existsSync(root) && realpathSync(root)
  const stage = mkdtempSync(join(dirname(root), '.kittens-'))
  try {
    const missing = []
    for (const name of names) {
      const path = join(stage, name)
      mkdirSync(dirname(path), { recursive: true })
      if (existing && existsSync(join(existing, name))) copyFileSync(sourcePath(existing, name), path)
      else missing.push(name)
    }
    for (let i = 0; i < missing.length; i += 5) {
      const batch = missing.slice(i, i + 5)
      const files = await Promise.all(batch.map(name => downloadFile(name, signal)))
      signal.throwIfAborted()
      for (const [index, name] of batch.entries()) {
        writeFileSync(join(stage, name), files[index], { flag: 'wx' })
      }
    }
    verify(stage)
    if (existsSync(root)) installMissing(stage, root, missing)
    else retryFileAccess(() => renameSync(stage, root))
    return verify(root)
  } finally {
    cancel.abort()
    rmSync(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function prepareSource(signal, root = gameRoot) {
  try {
    return readSource(root, digest)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return download(root, signal, sourceFiles, path => readSource(path, digest))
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

// The Web deployment uses its own build counter. Build r180 was checked
// against the pinned runtime files of 1.6.1.12; the repository's r3 is a
// different counter.
const webBuildRevision = 180
async function metadata(name, signal) {
  const response = await fetch('https://kittensgame.com/web/' + name, {
    signal, redirect: 'error', cache: 'no-store'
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
