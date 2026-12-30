import { createService, endpoint } from './host/service.js'
import { gameNotification } from './host/tools.js'
import { enableGameTurns } from './host/intent.js'

export const inject = ['connection']

export function apply(ctx) {
  let scheduler, restrictTurns
  const shutdown = new AbortController()
  const service = createService({
    getSchedule:() => scheduler,
    onBindings:routes => restrictTurns?.(routes),
    onAutomation:event => gameNotification(ctx,event,shutdown.signal)
  })
  ctx.effect(() => () => {
    shutdown.abort()
    return service.close()
  }, 'kittens: save and stop')
  ctx.provide('kittens', service.agent)
  ctx.inject?.(['agents','agentPresets','tools','skills','schedule'], scope => {
    const restrict = enableGameTurns(scope,service.automation,service.bindings)
    if (!restrict) return
    const warn = () => ctx.logger.warn('Kittens · 委托状态同步失败，请核对游戏面板。')
    const sync = () => { void service.syncSchedules().catch(warn) }
    scope.on('schedule/changed',() => { void service.schedulesChanged().catch(warn) })
    scope.effect(() => {
      restrictTurns = restrict
      scheduler = scope.schedule
      void service.restoreSchedules().catch(warn)
      return () => {
        restrictTurns = undefined
        scheduler = undefined
        sync()
      }
    })
  })
  ctx.connection.fetch.register({
    path: '/api/' + endpoint,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: service.fetch
  })
}
