import { dshLauncher, startWeb, stopWeb, installBundle, npmPack } from './platform.mjs'
import { dataDirectory } from '../host/storage.js'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const testing = process.argv[2] === '--smoke'
const home = testing ? mkdtempSync(join(tmpdir(),'dsh-kittens-game-host-')) : resolve('.local/harness')
const env = { ...process.env, DSH_HOME: home }
const dsh = dshLauncher(env)
const opts = {env,stdio:'inherit'}
// Only an explicit path can replace the trusted source of an existing profile.
const root = testing ? process.env.KITTENS_ROOT || '../kittens' : process.argv[2]
const source = (...args) => execFileSync(process.execPath,['scripts/source.mjs',...args],opts)

function install() {
  const packages = join(home,'packages')
  mkdirSync(packages,{recursive:true})
  if (root) source('link',resolve(root))
  else if (existsSync(join(dataDirectory(home),'source.json'))) source('check')
  else if (process.env.KITTENS_ROOT) source('link',resolve(process.env.KITTENS_ROOT))
  else throw new Error('初次启动请指定可信的游戏目录，例如 npm run dsh -- ../kittens')

  // A distinct file name prevents pnpm from reusing an older build with the same semver.
  const info = npmPack(['--pack-destination',packages])
  const path = join(packages,info.filename)
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex').slice(0,12)
  const archive = info.name + '-' + hash + '.tgz'
  renameSync(path,join(packages,archive))
  installBundle(dsh,archive)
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
