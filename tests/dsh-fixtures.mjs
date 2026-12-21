// Test-only Cordis entry for two synthetic, local histories. No prompts are
// submitted. This file is excluded from the distributed plugin.
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { offlineWorkerArgs } from './offline-worker.mjs'

export const inject = ['agents','workspaceRegistry','sessionTitle','agentDefaultModel']

function isolateGameWorker(home) {
  // Scope the wrapper to the installed test plugin. The DSH web client runs
  // the original bundle and RPC/Worker code, with no outbound fetches.
  const threads = createRequire(import.meta.url)('node:worker_threads')
  const NativeWorker = threads.Worker
  const dir = resolve(home,'dsh-kittens-game')
  threads.Worker = class extends NativeWorker {
    constructor(entry, options) {
      if (entry instanceof URL && entry.pathname.endsWith('/dsh-kittens-game/host/worker.js') &&
          resolve(options?.workerData?.dir || '.') === dir) {
        super(...offlineWorkerArgs(entry, options, join(home,'test-bulletin-reads')))
      } else super(entry,options)
    }
  }
  syncBuiltinESMExports()
  return () => { threads.Worker = NativeWorker; syncBuiltinESMExports() }
}

export function apply(ctx) {
  const home = process.env.DSH_HOME
  if (!home || !basename(home).startsWith('dsh-kittens-game-host-') ||
      resolve(process.env.KITTENS_TEST_HOME || '.') !== resolve(home)) throw new Error('Requires an isolated test profile')
  const stop = join(home,'test-stop')
  const ready = join(home,'test-ready')
  ctx.effect(() => {
    const restoreGameWorker = isolateGameWorker(home)
    const timer = setInterval(() => {
      if (existsSync(stop)) {
        unlinkSync(stop)
        process.emit('SIGINT')
      }
    },100)
    return () => { clearInterval(timer); restoreGameWorker() }
  })
  if (existsSync(ready)) return
  async function seed() {
    for (const letter of ['A','B']) {
      const cwd = join(home,'kg-project-'+letter)
      mkdirSync(cwd,{recursive:true})
      const workspace = await ctx.workspaceRegistry.create(cwd)
      const {agent} = await ctx.agents.create({
        sessionId:'session-'+randomUUID(), agentOptions:ctx.agentDefaultModel.currentSelection(), meta:{cwd}
      })
      const s = agent.session
      await workspace.attachSession(agent.id)
      s.append('turn/start',{turn:1})
      s.append('step/start',{turn:1,step:1})
      s.append('user/message',{id:randomUUID(),role:'user',source:{kind:'user'},
        content:[{type:'text',text:'Local test '+letter}]},{surfaceOp:'append'})
      s.append('step/end',{turn:1,step:1})
      s.append('turn/end',{turn:1,reason:{kind:'completed'}})
      ctx.sessionTitle.rename(s,'KG Test '+letter)
    }
    writeFileSync(ready,'ok')
  }
  ctx.effect(() => {
    const timer = setTimeout(() => seed().catch(error => writeFileSync(ready,error.message)),700)
    return () => clearTimeout(timer)
  })
}
