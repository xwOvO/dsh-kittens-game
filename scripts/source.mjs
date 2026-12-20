#!/usr/bin/env node
import { gameRoot } from '../host/upstream.js'
import { fingerprintFormat, readSource } from '../engine/source.js'
import { Session } from '../engine/session.js'
import { dataDirectory, storeAt } from '../host/storage.js'

const cmd = process.argv[2] || 'check'
try {
  if (!['check', 'status'].includes(cmd) || process.argv.length > 3) throw new Error('用法 · npm run source -- check | status')
  const source = readSource(gameRoot)
  console.log(`Kittens Game ${source.version.version} · ${source.root}\nSHA-256 (${fingerprintFormat}) ${source.digest}`)
  if (cmd !== 'status') {
    const probe = new Session(source)
    try {
      // A fresh save only exposes Bonfire. Exercise the late tab factories
      // without unlocking anything or depending on a bundled test save.
      const { adapter } = probe.runtime
      for (const name of ['village', 'trade', 'religion', 'time']) {
        try { adapter[name]() }
        catch (error) { throw new Error('上游页面接口检查失败 · ' + name + ' · ' + error.message) }
      }
      const before = probe.runtime.g.resPool.get('catnip').value
      probe.act({ id: 'gather' }, {})
      probe.tick()
      if (probe.runtime.g.resPool.get('catnip').value <= before) throw new Error('采集接口检查失败')
      const clone = new Session(source, { save: probe.runtime.exportSave() })
      try {
        clone.tick()
        clone.state({ queue: true, options: true })
      } finally { clone.runtime.dispose() }
    } finally { probe.runtime.dispose() }
    const existing = storeAt(dataDirectory()).read()
    if (existing) {
      const trial = new Session(source, existing)
      try {
        trial.tick()
        for (const { id: tab } of trial.state().tabs) trial.state({ tab })
      } finally { trial.runtime.dispose() }
    }
    console.log('引擎接口与存档检查通过')
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
