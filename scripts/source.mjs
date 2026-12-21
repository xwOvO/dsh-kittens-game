#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { Session } from '../engine/session.js'
import { fingerprintFormat, readSource } from '../engine/source.js'
import { dataDirectory, storeAt } from '../host/storage.js'
import { digest, linkSource, readSourcePin, sourceDirectory, unlinkSource } from '../host/upstream.js'

const [cmd = 'check', folder, extra] = process.argv.slice(2)
const dataDir = dataDirectory()

function verifySource(source) {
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
  const existing = storeAt(dataDir).read()
  if (existing) {
    const trial = new Session(source, existing)
    try {
      trial.tick()
      for (const { id: tab } of trial.state().tabs) trial.state({ tab })
    } finally { trial.runtime.dispose() }
  }
  console.log('引擎接口与存档检查通过')
}

try {
  if (!['check', 'status', 'link', 'unlink'].includes(cmd) || extra) {
    throw new Error('用法 · npm run source -- status [目录] | check [目录] | link <目录> | unlink')
  }
  if (cmd === 'link') {
    if (!folder) throw new Error('请指定可信的本地游戏根目录')
    const source = linkSource(folder, dataDir)
    console.log(`本地游戏源 ${source.version.version} · ${source.root}\nSHA-256 (${fingerprintFormat}) ${source.digest}`)
    verifySource(source)
    console.log('已连接本地游戏源。重启插件后生效；升级插件不会改变它，npm run source -- unlink 可取消。')
  } else if (cmd === 'unlink') {
    console.log(unlinkSource(dataDir)
      ? '已取消本地游戏源。之后从数据目录的校验缓存读取，缺文件时再下载固定版本。'
      : '当前没有配置本地游戏源。')
  } else {
    const pin = readSourcePin(dataDir)
    const root = folder ? resolve(folder) : pin?.root ?? sourceDirectory(dataDir)
    console.log('游戏源 · ' + root)
    console.log('版本目录 · ' + sourceDirectory(dataDir))
    if (cmd === 'status' && !existsSync(root)) {
      console.log('游戏源码尚未就绪。启动插件时会使用已配置的本地源，或下载到上面的版本目录。')
      console.log('已锁定 SHA-256 (' + fingerprintFormat + ') ' + digest)
    } else {
      const source = readSource(root, folder ? undefined : digest)
      console.log(`Kittens Game ${source.version.version} · ${source.root}\nSHA-256 (${fingerprintFormat}) ${source.digest}`)
      if (cmd === 'check') verifySource(source)
    }
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
