import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

const loopback = '127.0.0.1:47821'
const bundled = new URL('./supabase.json', import.meta.url)

export function readConfig(file = bundled) {
  let value
  try { value = JSON.parse(readFileSync(file, 'utf8')) } catch { throw new Error('invalid-config') }
  if (!value || typeof value !== 'object') throw new Error('invalid-config')
  const {url, publishableKey} = value
  if (Object.keys(value).sort().join() === 'publishableKey,url') {
    if (url === '' && publishableKey === '') return null
    if (typeof url === 'string' && /^https:\/\/[a-z0-9-]{1,63}\.supabase\.co$/.test(url) &&
        typeof publishableKey === 'string' && /^sb_publishable_[\w-]{10,200}$/.test(publishableKey)) {
      return {url,publishableKey}
    }
  }
  throw new Error('invalid-config')
}

// Auth credentials stay in this worker's memory. Only the public PKCE URL
// goes to the requesting panel, never a token or the code verifier.
export function createSupabase(dir, signal, onLogin) {
  const override = join(dir, 'supabase.json')
  let config, invalid = false
  try { config = readConfig(existsSync(override) ? override : bundled) }
  catch { invalid = true }
  let auth, pending

  async function post(path, body, token) {
    const headers = { apikey:config.publishableKey, 'Content-Type':'application/json' }
    if (token) headers.Authorization = 'Bearer ' + token
    let response
    try {
      response = await fetch(config.url + path, {
        method:'POST', redirect:'error', credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer',
        headers, body:JSON.stringify(body),
        signal:AbortSignal.any([signal, AbortSignal.timeout(12_000)])
      })
    } catch { throw new Error('network') }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 409) throw new Error('conflict')
      if (response.status === 401 || path.startsWith('/auth/')) throw new Error('auth')
      throw new Error(response.status === 404 || response.status === 403 ? 'setup' : 'network')
    }
    if (response.status === 204) return
    try { return await response.json() }
    catch { throw new Error('network') }
  }

  async function exchange(grant, body) {
    const data = await post('/auth/v1/token?grant_type=' + grant, body)
    if (!data?.access_token || !data.refresh_token || !data.user?.id ||
        !Number.isFinite(data.expires_in) || auth && data.user.id !== auth.id) throw new Error('auth')
    return {
      id:data.user.id, name:String(data.user.user_metadata?.user_name || 'GitHub').slice(0,60),
      token:data.access_token, refresh:data.refresh_token, expires:Date.now() + data.expires_in * 1000
    }
  }

  function cancel() {
    if (!pending) return
    clearTimeout(pending.timer)
    pending.server.close()
    pending = null
  }
  signal.addEventListener('abort', () => { cancel(); auth = null }, {once:true})

  async function login() {
    if (!config || auth || pending || signal.aborted) throw new Error('unavailable')
    const verifier = randomBytes(48).toString('base64url')
    const path = '/kittens/' + randomBytes(24).toString('hex')
    const callback = 'http://' + loopback + path
    let claimed = false
    const server = createServer({requestTimeout:10_000, headersTimeout:10_000}, async (req, res) => {
      res.setHeader('Cache-Control','no-store')
      res.setHeader('Content-Type','text/plain; charset=utf-8')
      res.setHeader('Connection','close')
      res.setHeader('Referrer-Policy','no-referrer')
      if (req.method !== 'GET' || req.headers.host !== loopback || req.url.split('?')[0] !== path ||
          pending?.server !== server || claimed) return res.writeHead(404).end()
      const params = new URL(req.url, callback).searchParams
      const code = params.get('code')
      if (!code && !params.has('error')) return res.writeHead(400).end()
      claimed = true
      let result
      try {
        if (/^[\w-]{1,256}$/.test(code || '')) {
          result = await exchange('pkce', {auth_code:code,code_verifier:verifier})
        }
      } catch { /* Never display a provider response, authorization code or token. */ }
      if (pending?.server !== server) return res.writeHead(410).end()
      cancel()
      auth = result
      res.writeHead(auth ? 200 : 400).end(auth
        ? '登录成功，可以关闭此页面并返回 Kittens Game。\nSigned in. Return to Kittens Game.'
        : '登录失败，请返回游戏重试。\nSign-in failed. Please retry in the game.')
      onLogin(auth ? null : 'auth')
    })
    pending = {server}
    try {
      await new Promise((resolve,reject) => {
        server.once('error',reject)
        server.listen(47821, '127.0.0.1', resolve)
      })
    } catch {
      cancel()
      throw new Error('port')
    }
    if (pending?.server !== server) {
      server.close()
      throw new Error('unavailable')
    }
    pending.timer = setTimeout(() => { cancel(); onLogin('expired') }, 300_000)
    const query = new URLSearchParams({
      provider:'github', redirect_to:callback, code_challenge_method:'s256',
      code_challenge:createHash('sha256').update(verifier).digest('base64url')
    })
    return config.url + '/auth/v1/authorize?' + query
  }

  return {
    login, cancel, configured:!!config, invalid,
    get name() { return auth?.name },
    get pending() { return !!pending },
    async logout() {
      cancel()
      const token = auth?.token
      auth = null
      if (token) await post('/auth/v1/logout?scope=local', {}, token).catch(() => {})
    },
    async rpc(name, params = {}) {
      if (!auth) throw new Error('auth')
      try {
        if (auth.expires - Date.now() < 60_000) {
          const renewed = await exchange('refresh_token', {refresh_token:auth.refresh})
          signal.throwIfAborted()
          auth = renewed
        }
        return await post('/rest/v1/rpc/kg_' + name, params, auth.token)
      } catch (error) {
        if (error.message === 'auth') auth = null
        throw error
      }
    }
  }
}
