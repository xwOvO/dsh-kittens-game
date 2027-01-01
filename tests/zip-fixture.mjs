import { crc32, deflateRawSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { languageFiles, languages, sourceFiles } from '../engine/source.js'
import { commit } from '../host/upstream.js'

// Generate fixtures in memory on every platform, with no system unzip or
// protected upstream files in the distributed plugin.
export function zipFixture(entries) {
  const local = [], central = []
  let offset = 0
  for (const [name, contents, options = {}] of entries) {
    const path = Buffer.from(name), bytes = Buffer.from(contents)
    const method = options.method ?? 8
    const compressed = method === 8 ? deflateRawSync(bytes) : bytes
    const flags = options.flags ?? 0
    const crc = crc32(bytes)
    const a = Buffer.alloc(30), b = Buffer.alloc(46)
    a.writeUInt32LE(0x04034b50,0); a.writeUInt16LE(20,4)
    a.writeUInt16LE(flags,6); a.writeUInt16LE(method,8)
    a.writeUInt32LE(crc,14); a.writeUInt32LE(compressed.length,18); a.writeUInt32LE(bytes.length,22)
    a.writeUInt16LE(path.length,26)
    b.writeUInt32LE(0x02014b50,0); b.writeUInt16LE(0x0314,4); b.writeUInt16LE(20,6)
    b.writeUInt16LE(flags,8); b.writeUInt16LE(method,10)
    b.writeUInt32LE(options.crc ?? crc,16); b.writeUInt32LE(compressed.length,20)
    b.writeUInt32LE(options.size ?? bytes.length,24); b.writeUInt16LE(path.length,28)
    b.writeUInt32LE(options.attributes ?? 0x81a40000,38)
    b.writeUInt32LE(offset,42)
    local.push(a,path,compressed); central.push(b,path)
    offset += a.length + path.length + compressed.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length,8); end.writeUInt16LE(entries.length,10)
  end.writeUInt32LE(directory.length,12); end.writeUInt32LE(offset,16)
  return Buffer.concat([...local,directory,end])
}

export function sourceZip(root, prefix = 'kittensgame-' + commit + '/') {
  const names = [...sourceFiles,...languages.flatMap(languageFiles)]
  return zipFixture(names.map(name => [prefix + name,readFileSync(join(root,name))]))
}
