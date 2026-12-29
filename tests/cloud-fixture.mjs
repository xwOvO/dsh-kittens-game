import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

export async function database() {
  const db = new PGlite()
  const sql = readFileSync(new URL('../supabase.sql', import.meta.url), 'utf8')
  const a = '00000000-0000-0000-0000-000000000001'
  const b = '00000000-0000-0000-0000-000000000002'
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    grant usage on schema auth to authenticated;
    insert into auth.users values ('${a}'), ('${b}');
  `)
  await db.exec(sql)
  return {db,a,b,sql}
}

// Substitute only the hosted Auth/PostgREST transport. Browser tests still
// exercise the worker's PKCE listener, real DB functions, RLS and game saves.
export const testConfig = {url:'https://test-saves.supabase.co', publishableKey:'sb_publishable_test_fixture'}
export async function fakeSupabase() {
  const {db,a} = await database()
  await db.exec(`set role authenticated; set request.jwt.claim.sub = '${a}'`)
  const calls = {
    saves:['p_slot'],
    push:['p_slot','p_revision','p_label','p_save','p_year','p_day'],
    edit:['p_slot','p_revision','p_label','p_archived'],
    load:['p_slot','p_revision','p_version']
  }
  return async (url,{headers,body,method,signal}) => {
    signal.throwIfAborted()
    const params = JSON.parse(body)
    const path = url.slice(testConfig.url.length)
    if (headers.apikey !== testConfig.publishableKey || method !== 'POST') return new Response(null,{status:403})
    if (path === '/auth/v1/token?grant_type=pkce' && params.auth_code === 'mock-code' && params.code_verifier) {
      return Response.json({user:{id:a,user_metadata:{user_name:'Player'}},
        access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600})
    }
    if (headers.Authorization !== 'Bearer ' + 'fixture-access') return new Response(null,{status:401})
    if (path === '/auth/v1/logout?scope=local') {
      await db.close()
      return new Response(null,{status:204})
    }
    const name = path.match(/^\/rest\/v1\/rpc\/kg_(saves|push|edit|load)$/)?.[1]
    if (!name) return new Response(null,{status:404})
    const fields = calls[name]
    const placeholders = fields.map((_,i) => '$' + (i+1)).join(',')
    try {
      const result = await db.query('select public.kg_'+name+'('+placeholders+') as value',fields.map(f => params[f] ?? null))
      return Response.json(result.rows[0].value)
    } catch (err) { return new Response(null,{status:err.code === 'PT409' ? 409 : 400}) }
  }
}
