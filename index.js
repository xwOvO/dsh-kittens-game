import { createService, endpoint } from './host/service.js'
import { gameNotification } from './host/tools.js'
import { enableGameTurns } from './host/intent.js'

export const inject = ['connection']

export function apply(ctx) {
  let scheduler
  const service = createService({
    getSchedule:() => scheduler,
    onAutomation:event => gameNotification(ctx,event)
  })
  ctx.effect(() => () => service.close(), 'kittens: save and stop')
  ctx.provide('kittens', service.agent)
  ctx.inject?.(['agents','agentPresets','tools','skills','schedule'], scope => {
    if (!enableGameTurns(scope,service.automation,service.bindings)) return
    scope.effect(() => {
      scheduler = scope.schedule
      return () => { scheduler = undefined }
    })
  })
  ctx.connection.fetch.register({
    path: '/api/' + endpoint,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: service.fetch
  })
}
