import { crc32, inflateRawSync } from 'node:zlib'
import { playerError } from '../engine/errors.js'

export const maxZipBytes = 16 * 1024 * 1024
const maxFileBytes = 1024 * 1024
const invalid = () => playerError('zipUnreadable')
const check = condition => { if (!condition) throw invalid() }

// GitHub source archives use ordinary ZIP (stored or deflated entries).
// Never extract arbitrary paths. Read only named regular files through
// the central directory, with bounded input and decompressed sizes.
export function readZip(encoded, required, optional = []) {
  check(typeof encoded === 'string' && encoded.length > 0 && encoded.length <= Math.ceil(maxZipBytes / 3) * 4)
  const zip = Buffer.from(encoded, 'base64')
  check(zip.length <= maxZipBytes && zip.toString('base64') === encoded)
  const u16 = p => zip.readUInt16LE(p)
  const u32 = p => zip.readUInt32LE(p)
  let end = zip.length - 22
  for (; end >= Math.max(0, zip.length - 65557); end--) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === zip.length) break
  }
  check(end >= 0 && end >= zip.length - 65557 && u32(end) === 0x06054b50)
  const count = u16(end + 10), central = u32(end + 16)
  check(u16(end + 4) === 0 && u16(end + 6) === 0 && count === u16(end + 8) &&
    count > 0 && count <= 10000 && central + u32(end + 12) === end)

  const entries = new Map()
  let p = central
  for (let i = 0; i < count; i++) {
    check(p + 46 <= end && u32(p) === 0x02014b50)
    const length = u16(p + 28)
    const next = p + 46 + length + u16(p + 30) + u16(p + 32)
    check(length > 0 && next <= end && u16(p + 34) === 0)
    const name = zip.toString('utf8', p + 46, p + 46 + length)
    check(!entries.has(name) && !/[\\\\:\u0000]/.test(name) &&
      !name.startsWith('/') && !name.split('/').some(part => part === '..' || part === '.'))
    entries.set(name, p)
    p = next
  }
  check(p === end)
  const roots = [...entries.keys()].filter(name => /^(?:[^/]+\/)?game\.js$/.test(name))
  if (roots.length !== 1) throw playerError('zipFolder')
  const prefix = roots[0].slice(0, -'game.js'.length)
  if (required.some(name => !entries.has(prefix + name))) {
    throw playerError('zipMissing')
  }

  const files = new Map()
  let total = 0
  for (const name of [...required, ...optional]) {
    const path = prefix + name
    const entry = entries.get(path)
    if (entry === undefined) continue
    const flags = u16(entry + 8), method = u16(entry + 10)
    const compressed = u32(entry + 20), size = u32(entry + 24), local = u32(entry + 42)
    const mode = (u32(entry + 38) >>> 16) & 0xf000
    check((flags & ~0x080e) === 0 && (method === 0 || method === 8) &&
      (mode === 0 || mode === 0x8000) && !(u32(entry + 38) & 0x10) &&
      size <= maxFileBytes && (total += size) <= maxZipBytes &&
      local + 30 <= central && u32(local) === 0x04034b50 &&
      u16(local + 6) === flags && u16(local + 8) === method)
    const nameEnd = local + 30 + u16(local + 26)
    const data = nameEnd + u16(local + 28)
    check(data + compressed <= central && zip.toString('utf8',local + 30,nameEnd) === path)
    const bytes = zip.subarray(data, data + compressed)
    let plain
    try { plain = method === 0 ? bytes : inflateRawSync(bytes, {maxOutputLength:Math.max(1,size)}) }
    catch { throw invalid() }
    check(plain.length === size && crc32(plain) === u32(entry + 16))
    files.set(name, plain)
  }
  return files
}
