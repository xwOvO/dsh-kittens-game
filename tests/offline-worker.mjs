// Run the actual plugin Worker, but substitute its fetch boundary before it
// loads. Browser routing alone cannot intercept these host-side requests.
import { Worker, workerData } from 'node:worker_threads'
import { appendFileSync } from 'node:fs'

export function offlineWorkerArgs(entry, options, bulletinLog) {
  return [new URL(import.meta.url), {...options,
    workerData:{...options.workerData, offlineFixture:{entry:entry.href, bulletinLog}}}]
}

export function offlineWorker(options) {
  return new Worker(...offlineWorkerArgs(new URL('../host/worker.js',import.meta.url),options))
}

if (workerData?.offlineFixture) {
  if (process.env.KITTENS_TEST_HOME) throw new Error('Game Worker inherited DSH test environment')
  const {entry,bulletinLog} = workerData.offlineFixture
  let cloud
  globalThis.fetch = async (url, options) => {
    if (typeof url === 'string' && url.startsWith('https://test-saves.supabase.co/')) {
      cloud ??= import('./cloud-fixture.mjs').then(m => m.fakeSupabase())
      return (await cloud)(url,options)
    }
    if (url === 'https://api.gold-api.com/price/XAU' && options?.method === 'GET') {
      options.signal.throwIfAborted()
      return Response.json({symbol:'XAU',currency:'USD',price:3210.12345})
    }
    if (url !== 'https://kittensgame.com/web/server.json' || options?.method !== 'GET') {
      throw new Error('No network access in this fixture')
    }
    options.signal?.throwIfAborted()
    if (bulletinLog) appendFileSync(bulletinLog,'GET\n')
    return Response.json({motdContent:'Offline bulletin fixture'})
  }
  // Simulate the elapsed wall ticks of a long-lived confirmation without
  // sleeping in CI. Only test Workers can opt in, never a panel message.
  if (workerData.promptTicks) {
    const {Session} = await import('../engine/session.js')
    const execute = Session.prototype.execute
    Session.prototype.execute = function(cmd,...args) {
      if (cmd.op === 'answer' && this.runtime.signals.prompt) {
        while (this.backlog < workerData.promptTicks) this.tick()
      }
      return execute.call(this,cmd,...args)
    }
  }
  await import(entry)
}
