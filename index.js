import { createService, endpoint } from './host/service.js'

export const inject = ['connection']

export function apply(ctx) {
  const service = createService()
  ctx.effect(() => () => service.close(), 'kittens: save and stop')
  ctx.provide('kittens', service.agent)
  ctx.connection.fetch.register({
    path: '/api/' + endpoint,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: service.fetch
  })
}
