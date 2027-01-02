import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { apply, inject } from '../index.js'
import { endpoint } from '../host/service.js'

const require = createRequire(import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const validEnvelope = {
  type:'client-request', rpcId:'1', method:endpoint,
  payload:{ op:'state', after:'' }
}

// Compatibility checks for the DSH surface this plugin uses. They do not need
// a DSH installation: the host context and client slot API are represented by
// the same fields DSH passes into apply(ctx). CI additionally installs the
// declared DSH version and runs scripts/dsh-smoke.mjs for the real thing.

test('the manifest declares a loadable DSH bundle and client entry', () => {
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.match(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'),
    new RegExp("name: '" + pkg.name + "'"))
  assert.doesNotMatch(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'), /preset|\/agent/)
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-connection'))
  assert.deepEqual(pkg.exports, {
    '.': './index.js', './client': './dist/client.js', './icon': './icon.svg',
    './locale/*.json': './locale/*.json'
  })
  assert.equal(existsSync(new URL('../dist/client.js', import.meta.url)), true, 'run npm run build first')
  assert.equal(existsSync(new URL('../icon.svg', import.meta.url)), true)
  // The floor is the lowest 0.3.x DSH version that passed test:dsh; newer
  // DSH versions are allowed to try the plugin without an upper-bound gate.
  assert.equal(pkg.engines.dsh, '>=0.3.0-alpha.1', 'declare the lowest verified DSH version')
  assert.equal(pkg.engines.node, '^24.22.3 || >=26.13.1', 'match the Node range required by DSH 0.3.0-rc.4')
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  assert.equal(workflow.match(/node-version: '24\.22\.3'/g)?.length, 4)
  assert.equal(workflow.includes('node-version: 22'), false)
})

test('README language variants link to each other and keep the same sections', () => {
  const en = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const zh = readFileSync(new URL('../README.zh.md', import.meta.url), 'utf8')
  assert.match(en, /^English \| \[中文\]\(README\.zh\.md\)$/m)
  assert.match(zh, /^\[English\]\(README\.md\) \| 中文$/m)
  for (const readme of [en, zh]) {
    assert.equal(readme.match(/^## .+$/gm).length, 7)
    assert.match(readme, /^## Agent\b/m, 'Agent should have its own section')
  }
  assert.equal(pkg.files.includes('README.zh.md'), true, 'ship the Chinese README in the package')
  const guides = ['docs/dsh-automation.en.md','docs/dsh-automation.md']
  for (const [i,readme] of [en,zh].entries()) {
    const guide = readFileSync(new URL('../' + guides[i],import.meta.url),'utf8')
    assert.ok(readme.includes('](./' + guides[i] + ')'))
    assert.ok(guide.includes('](./' + guides[1-i].split('/').at(-1) + ')'))
    assert.ok(pkg.files.includes(guides[i]))
  }
})

test('DSH host entry registers a restricted service and its disposer unloads it', async () => {
  let agent, route, cleanup
  assert.deepEqual(inject, ['connection'])
  apply({
    effect: (fn, label) => { assert.match(label, /kittens/); cleanup = fn() },
    provide(name, api) {
      assert.equal(name, 'kittens')
      agent = api
    },
    connection: { fetch: { register: config => { route = config } } }
  })
  assert.deepEqual(Object.keys(agent).sort(), ['inspect','propose'])
  assert.equal(route.path, '/api/' + endpoint)
  assert.deepEqual(route.methods, ['POST'])
  assert.equal(route.requestBody, 'buffered')
  assert.equal(typeof route.fetch, 'function')
  assert.equal((await route.fetch(new Request('http://localhost'))).status, 400)
  const invalid = new Request('http://localhost/api/' + endpoint, {
    method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({ ...validEnvelope, payload:{ op:'act', id:'gather' } })
  })
  assert.equal((await route.fetch(invalid)).status, 400)
  assert.equal(typeof cleanup, 'function')
  await cleanup()
  const response = await route.fetch(new Request('http://localhost/api/' + endpoint, {
    method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(validEnvelope)
  }))
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.result.ok, false)
  assert.match(body.result.error.message, /已关闭/)
  await cleanup()
})

test('the built client bundle registers the conversation view and hero frame', () => {
  const code = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8')
  let loaded
  new Function('window', code)({ __ModuleLoader__: { load(plugin) { loaded = plugin } } })
  assert.equal(loaded.id, pkg.name)
  assert.equal(typeof loaded.factory, 'function')
  const plugin = loaded.factory(id => {
    if (id === 'react') return require('react')
    throw new Error('Unexpected client dependency: ' + id)
  })
  assert.deepEqual(plugin.inject, ['slots','connection','uiConversation'])
  const store = { active: 'chat' }
  const injected = [], registered = []
  const ctx = {
    slots: {
      inject(name, fn) { injected.push(name); return fn() },
      entries(name) { assert.equal(name, 'conversation.session'); return [{ store }] },
      register(options, Component) { registered.push({ options, Component }); return () => {} }
    },
    connection: { rpc: { call() { throw new Error('RPC must not run during registration') } } },
    uiConversation: { binding() { return { activate() {} } } }
  }
  plugin.apply(ctx)
  assert.deepEqual(injected.sort(), ['conversation.hero.frame', 'conversation.view'])
  const view = registered.find(item => item.options.name === 'conversation.view')
  assert.deepEqual({ ...view.options, label: view.options.label() },
    { name:'conversation.view', id:'kittens', order:11, label:'kittens', store })
  assert.equal(typeof view.Component, 'function')
  const hero = registered.find(item => item.options.name === 'conversation.hero.frame')
  assert.equal(hero.options.order, 10)
  assert.equal(hero.options.id, 'kittens')
  assert.equal(typeof hero.Component, 'function')
  assert.throws(() => plugin.apply({
    ...ctx, slots: { ...ctx.slots, entries: () => [] }
  }), /DSH conversation view store unavailable/)
})
