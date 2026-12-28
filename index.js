import { createService, endpoint } from './host/service.js'
import { gameNotification, registerGameTools } from './host/tools.js'
import { enableGameTurns } from './host/intent.js'

export const inject = ['connection']

export function apply(ctx) {
  const service = createService({onAutomation:event => gameNotification(ctx,event)})
  ctx.effect(() => () => service.close(), 'kittens: save and stop')
  ctx.provide('kittens', service.agent)
  // The dedicated preset always has game tools. Ordinary Agents receive
  // them only during a narrowly matched game turn on supported hosts.
  ctx.provide('kittensToolset', { mount:scope => registerGameTools(scope,service.automation) })
  ctx.inject?.(['agents','agentPresets','tools','skills'], scope => enableGameTurns(scope,service.automation))
  ctx.connection.fetch.register({
    path: '/api/' + endpoint,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: service.fetch
  })
}
