import { dshLauncher, startWeb, stopWeb, installBundle, npmPack } from './platform.mjs'
import { sourceDirectory } from '../host/upstream.js'
import { sourceFiles } from '../engine/source.js'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const testing = process.argv[2] === '--smoke'
const home = testing ? mkdtempSync(join(tmpdir(),'dsh-kittens-game-host-')) : resolve('.local/harness')
const env = { ...process.env, DSH_HOME: home }
const dsh = dshLauncher(env)

function install() {
  const packages = join(home,'packages')
  mkdirSync(packages,{recursive:true})

  // A distinct file name prevents pnpm from reusing an older build with the same semver.
  const info = npmPack(['--pack-destination',packages])
  const path = join(packages,info.filename)
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex').slice(0,12)
  const archive = info.name + '-' + hash + '.tgz'
  renameSync(path,join(packages,archive))
  installBundle(dsh,archive)
  // CI is offline. Exercise the same folder layout as a manual ZIP install.
  if (testing) {
    const data = join(home,'dsh-kittens-game')
    for (const file of sourceFiles) {
      const target = join(sourceDirectory(data),file)
      mkdirSync(dirname(target), {recursive:true})
      copyFileSync(join(import.meta.dirname,'..','kittens',file), target)
    }
  }
}

if (testing) {
  try {
    mkdirSync('.local',{recursive:true})
    install()
    const {smoke} = await import('./dsh-smoke.mjs')
    await smoke(dsh,env)
  } finally { rmSync(home,{recursive:true,force:true,maxRetries:5}) }
} else {
  install()
  console.log('DSH Web · ' + home)
  const flags = process.env.DSH_NO_OPEN === '1' ? ['--no-open'] : []
  const server = startWeb(dsh, flags)
  // Windows propagates Ctrl+C to the entire console. Let the host save
  // before exiting rather than sending TerminateProcess to the child.
  process.once('SIGINT', () => { if (process.platform !== 'win32') stopWeb(server,'SIGINT') })
  process.once('SIGTERM', () => stopWeb(server))
  server.once('exit', code => { process.exitCode = code || 0 })
}
