import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join, relative, isAbsolute, sep } from 'node:path'

export const managers = [
  'resources', 'calendar', 'buildings', 'village', 'science', 'workshop', 'diplomacy',
  'religion', 'achievements', 'settings', 'space', 'prestige', 'time', 'stats',
  'challenges', 'void', 'math', 'preview'
].map(name => `js/${name}.js`)

const scripts = [
  'test/declare.js', 'lib/lz-string.js', 'config.js', 'i18n.js', 'core.js', ...managers, 'game.js'
]
export const sourceFiles = [
  'version.json', 'license.txt', ...scripts, 'res/i18n/en.json', 'res/i18n/zh.json', 'res/i18n/crowdin/zh.json'
]

export const fingerprintFormat = 'utf8-lf-v1'

function include(hash, name, bytes) {
  hash.update(name).update('\0').update(String(bytes.length)).update('\0').update(bytes)
}

export function sourcePath(root, name) {
  const actual = realpathSync(join(root, name))
  const rel = relative(root, actual)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error(`文件位于游戏目录之外 · ${name}`)
  return actual
}

// Git may check text out as LF or CRLF. Hash exactly the canonical UTF-8
// text that the engine will load. Never fold whitespace, case or Unicode.
export function readSource(directory, expected) {
  const root = realpathSync(directory)
  const hash = createHash('sha256')
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  const contents = new Map()
  for (const name of sourceFiles) {
    const bytes = readFileSync(sourcePath(root, name))
    const text = utf8.decode(bytes).replace(/\r\n/g, '\n')
    include(hash, name, Buffer.from(text, 'utf8'))
    contents.set(name, text)
  }
  const digest = hash.digest('hex')
  if (expected && digest !== expected) {
    throw new Error('游戏文件或许可发生变化，校验未通过。请恢复原文件后重试。')
  }
  const version = JSON.parse(contents.get('version.json'))
  if (!/^1\.\d+\.\d+/.test(version.version) || (version.platform && version.platform !== 'web')) {
    throw new Error(`不支持的游戏版本 · ${version.version} / ${version.platform}`)
  }
  return { root, version, digest, contents }
}
