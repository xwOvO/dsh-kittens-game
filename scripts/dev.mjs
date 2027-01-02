import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { createService, endpoint } from '../host/service.js'
import { offlineWorker } from '../tests/offline-worker.mjs'

// Only the test shell supplies React. Installed clients use the DSH module loader.
const shell = `
import React from 'react'
import { createRoot } from 'react-dom/client'
const root = createRoot(document.getElementById('app'))
window.__ModuleLoader__ = {
  load(plugin) {
    const api = plugin.factory(id => {
      if (id === 'react') return React
      throw new Error('Unexpected dependency: ' + id)
    })
    api.apply({
      slots: {
        inject(key, fn) { fn() },
        entries() { return [{store:{}}] },
        register(slot, Component) {
          if (slot.name === 'conversation.view') {
            function open() {
              root.render(React.createElement(Component, {sessionId:'preview', actions:{setView:() =>
                root.render(React.createElement('button',{onClick:open},'kittens'))}}))
            }
            open()
          }
        }
      },
      uiConversation: { binding() { return {activate() {}} } },
      connection: { rpc: {
        async call(channel, method, payload, signal) {
          const rpcId = crypto.randomUUID()
          const response = await fetch(channel+'/'+method, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ type:'client-request', rpcId, method, payload }), signal
          })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          return (await response.json()).result
        }
      } }
    })
  }
}`
const html = lang => `<!doctype html><html lang="${lang}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kittens Game · dsh-kittens-game</title><style>html,body,#app{height:100%;margin:0}#app{display:flex}</style>
<div id="app"></div><script src="/shell.js"></script><script src="/client.js"></script></html>`

async function serve({dir,source,port=0,workerFactory,lang=''}) {
  const service = createService({ dir, source, workerFactory })
  const output = await build({ stdin: { contents: shell, resolveDir: process.cwd() }, write: false, bundle: true })
  const bundle = await readFile('dist/client.js')
  let origin
  const server = createServer(async (req, res) => {
    const reply = (status, type, body) => res.writeHead(status, { 'content-type': type, 'cache-control':'no-store' }).end(body)
    try {
      if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
        return reply(403,'text/plain','Forbidden')
      }
      if (req.url === '/') return reply(200, 'text/html;charset=utf-8', html(lang))
      if (req.url === '/shell.js') return reply(200,'application/javascript',output.outputFiles[0].contents)
      if (req.url === '/client.js') return reply(200,'application/javascript',bundle)
      if (req.method === 'POST' && req.url === '/api/' + endpoint) {
        if (req.headers.origin !== origin) return reply(403,'text/plain','Forbidden')
        const buffers = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 24_000_000) return reply(413,'text/plain','Too large')
          buffers.push(chunk)
        }
        const response = await service.fetch(new Request(origin + req.url, {
          body: Buffer.concat(buffers), method: 'POST', headers: req.headers
        }))
        return reply(response.status, 'application/json', await response.text())
      }
      reply(404,'text/plain','Not found')
    } catch (error) { reply(500,'text/plain',error.message) }
  })
  await new Promise((ok,fail) => server.once('error',fail).listen(port, '127.0.0.1', ok))
  origin = 'http://127.0.0.1:' + server.address().port
  return { origin, agent: service.agent, async close() {
    server.close()
    server.closeAllConnections()
    await service.close()
  } }
}

export function preview(config) {
  return serve({...config,workerFactory:offlineWorker})
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = resolve('.local/preview')
  const source = process.argv[2] ? resolve(process.argv[2]) : undefined
  const host = await serve({dir, source, port: Number(process.env.PORT || 4321)})
  console.log(`本地预览 · ${host.origin} · 游戏源 ${source || '用户数据缓存'} · 独立存档 ${dir}`)
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => host.close())
}
