import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { database } from './cloud-fixture.mjs'

test('Supabase SQL isolates players, rejects stale writes and retains ten versions per slot', async t => {
  const {db,a,b,sql} = await database()
  t.after(() => db.close())
  const get = async (expr, params = []) => (await db.query('select ' + expr + ' as result',params)).rows[0].result
  const player = id => db.exec(`set role authenticated; set request.jwt.claim.sub = '${id}'`)
  const push = (id,rev,save='YWJj') => get("kg_push($1,$2,'Slot',$3,100,68)", [id,rev,save])
  const stale = {code:'PT409'}
  await db.exec('set role anon')
  for (const rpc of ['kg_saves()', 'kg_load(1,1,1)', "kg_edit(1,1,'Guest',true)", "kg_push(1,0,'Guest','YWJj',1,1)"]) {
    await assert.rejects(get(rpc), {code:'42501'})
  }
  await player(a)
  assert.deepEqual(await get('kg_saves()'), [])
  assert.equal((await push(1,0))[0].version, 1)
  await assert.rejects(push(1,0),stale)
  await assert.rejects(push(4,0),{code:'23514'})
  await assert.rejects(push(1,1,'bad save!'),{code:'23514'})
  await assert.rejects(push(1,1,'a'.repeat(2097153)),{code:'23514'})
  for (let rev = 1; rev <= 11; rev++) await push(1,rev)
  await push(2,0)
  await db.exec('reset role')
  await db.exec(sql)
  await player(a)
  assert.deepEqual((await get('kg_saves()')).map(s => s.version),[12,1])
  const history = await get('kg_saves(1)')
  assert.deepEqual(history.map(s => s.version),[12,11,10,9,8,7,6,5,4,3])
  assert.equal(history[0].bytes,4)
  assert.equal(history[0].payload,undefined)
  assert.equal(await get('kg_load(1,12,2)'),null)
  assert.equal(await get('kg_load(1,11,12)'),null)
  assert.deepEqual(await get('kg_load(1,12,3)'), {
    save:'YWJj',checksum:createHash('sha256').update('YWJj').digest('hex')
  })
  const edit = (rev,archived) => get("kg_edit(1,$1,'Edited',$2)",[rev,archived])
  const [updated] = await edit(12,true)
  assert.equal(updated.archived,true)
  assert.equal(updated.label,'Edited')
  await assert.rejects(push(1,13), stale)
  await assert.rejects(edit(12,false), stale)
  await edit(13,false)
  assert.equal((await push(1,14))[0].version,13)
  const original = await get('kg_saves()')

  // Even with the exact slot, revision and version, B cannot access A's saves.
  await player(b)
  assert.deepEqual(await get('kg_saves()'),[])
  assert.deepEqual(await get('kg_saves(1)'),[])
  assert.equal(await get('kg_load(1,15,13)'),null)
  await assert.rejects(push(1,15,'YWJk'),stale)
  await assert.rejects(edit(15,true),stale)
  assert.equal(await get('(select count(*)::int from kittens_private.slots)'),0)
  assert.equal(await get('(select count(*)::int from kittens_private.versions)'),0)
  await assert.rejects(db.exec(`insert into kittens_private.slots (owner_id,slot,label) values ('${a}',3,'test')`), {code:'42501'})

  // Both players now have slot 2, revision 1, version 1 with different contents.
  assert.equal((await push(2,0,'YWJk')).length,1)
  assert.equal((await get('kg_load(2,1,1)')).save,'YWJk')
  assert.equal((await get('kg_saves(2)')).length,1)
  await get("kg_edit(2,1,'B',true)")
  await player(a)
  assert.deepEqual(await get('kg_saves()'),original)
  assert.equal((await get('kg_load(2,1,1)')).save,'YWJj')
  assert.equal(await get('kg_load(2,2,1)'),null)
  await db.exec(`reset role; delete from auth.users where id = '${a}'`)
  assert.equal((await db.query('select * from kittens_private.versions')).rows.length, 1)
})
