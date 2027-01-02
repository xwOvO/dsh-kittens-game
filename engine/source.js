import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, isAbsolute, sep } from 'node:path'
import { playerError } from './errors.js'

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

// Extra dictionaries are fetched on demand from the same pinned checkout.
// Verify them independently so the engine fingerprint is independent of
// downloaded languages and the base game can run offline.
const extraLocales = {
  ru: { legacy: true, digest: 'eacf69171383780b686c1af0b5736b4bbf9bbacec0b4510e90a1b5d0be24397b' },
  be: { digest: 'e06c2fdd06d775e8301fcffd4033cb682145e4825340b117001fa05e1d964d61' },
  br: { legacy: true, digest: '7456f62bc7126822a8a6d66190f1e9dd94668bd343b45aa8dda992c11a3eac34' },
  cz: { legacy: true, digest: '78f44af7b707a6f76facc66aff6e8436a473951b8a562c861d0977d7f2c13288' },
  de: { legacy: true, digest: '76af6444d98baf4743fce3973dae5446d50502db3a0c0c0f04a39ded47446dc7' },
  es: { legacy: true, digest: 'f1822be66704fbe4a2e82d07844ed437c6934085f496184ae197090cb4984009' },
  esl: { digest: 'fb15c77e669141e3d660f5423166119aa9b4c7bcf6408ef9f1dd0455dbebb750' },
  fr: { legacy: true, digest: 'd52a7651fb67f98b8e100007afc59d136e178457f3a983facf39580bb0ab43ad' },
  he: { digest: 'f43ac18152b1cb78ac0a99f74653888fc847b1e3c33d348fb20d13d7c496edc9' },
  it: { digest: '14cdb84310b97005ee23ba9b1e45d23358ef71f5a0cba2b499175ec4ee45f71f' },
  ja: { legacy: true, digest: '217b84c3f1f7be9ef5a8eb20c6211db187a21c8fd932af0aaaa06d4964ce602c' },
  ko: { digest: 'e7958a6d99c04236476faae9d5371e30c444cf1ffb448948c83533a2305722a8' },
  nl: { digest: '6189ede0817c209554d710e92858e1adbaeb5ee2da9ce4e863256b7dc1413d17' },
  no: { digest: '475e23c900f6ea3591f6b4f55276cd4a12e4b9ad12d63cdc467d3f25f7ed0f5d' },
  pl: { legacy: true, digest: '30c2f0230d3e2640c6be8e22ae1e05197a8903eac688eecbeefa90c4c32c4947' },
  uk: { digest: '30205f1f2e2a8f0019cb01cccb8ec8c43033768996d5c992473e116e11e6242a' },
  zht: { legacy: true, digest: 'fa421cd065b7f9a7b37b314ad3c972a224711da40e0c12391f90ae2ae3aca659' }
}

export function isLanguage(language) {
  return typeof language === 'string' && (language === 'en' || language === 'zh' || Object.hasOwn(extraLocales, language))
}

export const languages = ['en', 'zh', ...Object.keys(extraLocales)]

export function languageFiles(language) {
  if (!isLanguage(language)) throw playerError('language')
  if (language === 'en' || language === 'zh') return []
  const locale = extraLocales[language]
  return [
    ...(locale.legacy ? ['res/i18n/' + language + '.json'] : []),
    'res/i18n/crowdin/' + language + '.json'
  ]
}

export const fingerprintFormat = 'utf8-lf-v1'

function include(hash, name, bytes) {
  hash.update(name).update('\0').update(String(bytes.length)).update('\0').update(bytes)
}

export function sourcePath(root, name) {
  const actual = realpathSync(join(root, name))
  const rel = relative(root, actual)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw playerError('outsideSource', name)
  return actual
}

// Only plain data can cross the boundary; never interpret the announcement
// (or telemetry URLs or other fields) as markup, code or another request.
export function parseBulletin(data) {
  if (typeof data?.motdContent !== 'string') return null
  return { content:data.motdContent, title:typeof data.motdTitle === 'string' ? data.motdTitle : null,
    show:data.showMotd === true }
}

// Optional static bulletin in the user's installed Web checkout. Unlike the
// pinned executable sources this is ordinary mutable data. Never download it,
// execute fields from it, or turn a missing/invalid response into empty text.
export function readLocalBulletin(root) {
  try {
    const path = sourcePath(root, 'server.json')
    const info = statSync(path)
    if (!info.isFile() || info.size > 16 * 1024) return null
    return parseBulletin(JSON.parse(readFileSync(path, 'utf8')))
  } catch { return null }
}

export function readLanguage(directory, language) {
  const names = languageFiles(language)
  if (!names.length) return new Map()
  const root = realpathSync(directory)
  const hash = createHash('sha256')
  const contents = new Map()
  for (const name of names) {
    const text = new TextDecoder('utf-8', { fatal: true })
      .decode(readFileSync(sourcePath(root, name))).replace(/\r\n/g, '\n')
    include(hash, name, Buffer.from(text, 'utf8'))
    contents.set(name, text)
  }
  if (hash.digest('hex') !== extraLocales[language].digest) {
    throw playerError('languageChanged')
  }
  return contents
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
    throw playerError('sourceChanged')
  }
  const version = JSON.parse(contents.get('version.json'))
  if (!/^1\.\d+\.\d+/.test(version.version) || (version.platform && version.platform !== 'web')) {
    throw playerError('version', version.version + ' / ' + version.platform)
  }
  return { root, version, digest, contents }
}
