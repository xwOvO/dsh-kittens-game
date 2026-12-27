import { createHash, randomUUID } from 'node:crypto'
import { createSupabase } from './supabase.js'

const interval = 15 * 60_000
const maxSize = 2 * 1024 * 1024
const positive = n => Number.isSafeInteger(n) && n > 0
function check(ok, reason = 'changed') {
  if (!ok) throw new Error(reason)
}
function labelOf(value) {
  check(typeof value === 'string' && value.trim() && value.length <= 40, 'label')
  return value.trim()
}

// Allow only bounded metadata into the shared update cache. Upload and
// download the save exclusively between the worker and Supabase.
function metadata(rows, historySlot) {
  check(Array.isArray(rows) && rows.length <= (historySlot ? 10 : 3), 'setup')
  const seen = new Set()
  return rows.map(({slot,label,revision,version,year,day,archived,saved_at,bytes}) => {
    const key = historySlot ? version : slot
    check(!seen.has(key) && positive(slot) && slot <= 3 && (!historySlot || historySlot === slot) &&
      positive(revision) && positive(version) && positive(bytes) && bytes <= maxSize &&
      Number.isSafeInteger(year) && Number.isSafeInteger(day) && typeof archived === 'boolean' &&
      typeof saved_at === 'string' && Number.isFinite(Date.parse(saved_at)), 'setup')
    seen.add(key)
    return {slot,label:labelOf(label),revision,version,year,day,archived,bytes,time:Date.parse(saved_at)}
  })
}

export function createCloud({session,dir,signal,changed,connect = createSupabase}) {
  let actor = null, busy = false, issue, slots = [], bound, due = 0
  const api = connect(dir, signal, error => {
    if (error) {
      issue = error
      changed()
    } else {
      actor = randomUUID()
      void run({action:'refresh',actor,generation:session.generation})
    }
  })

  function unbind() {
    bound = null
    due = 0
  }

  function current() {
    if (bound && bound.generation !== session.generation) unbind()
    return bound?.slot
  }

  function update(rows, edited) {
    slots = metadata(rows)
    if (!current()) return
    const match = slots.find(s => s.slot === bound.slot)
    if (match && !match.archived && edited === bound.slot) bound.revision = match.revision
    if (!match || match.archived || match.revision !== bound.revision) {
      unbind()
      issue = 'conflict'
    }
  }

  function bind(row) {
    const keep = due && current() === row.slot
    bound = {generation:session.generation, slot:row.slot, revision:row.revision}
    due = keep ? Date.now() + interval : 0
  }

  async function execute(cmd) {
    const {generation,action,slot,revision} = cmd
    if (action === 'login') return {authorizationUrl:await api.login()}
    if (action === 'cancel') return api.cancel()
    check(actor && api.name, 'auth')
    if (action === 'logout') {
      actor = null
      slots = []
      unbind()
      return api.logout()
    }
    if (action === 'refresh') {
      update(await api.rpc('saves'))
      return
    }
    check(positive(slot) && slot <= 3)
    const row = slots.find(s => s.slot === slot)
    check(revision === (row?.revision ?? 0), 'conflict')
    check(row || action === 'push')
    const params = {p_slot:slot, p_revision:revision}
    switch (action) {
      case 'auto':
        check(slot === current() && typeof cmd.enabled === 'boolean')
        due = cmd.enabled ? Date.now() + interval : 0
        break
      case 'history': {
        const list = metadata(await api.rpc('saves',{p_slot:slot}), slot)
        check(list.length && list.every(s => s.revision === revision), 'conflict')
        return {history:list}
      }
      case 'edit':
        check(typeof cmd.archived === 'boolean')
        if (cmd.archived && slot === current()) unbind()
        update(await api.rpc('edit',{...params,p_label:labelOf(cmd.label),p_archived:cmd.archived}), slot)
        break
      case 'push': {
        check(!row?.archived && (!row || cmd.confirmed === true))
        const rt = session.runtime
        check(!rt.signals.prompt)
        const label = row?.label ?? labelOf(cmd.label)
        const save = rt.g.compressLZData(JSON.stringify(rt.g._parseLSSaveData(rt.checkpoint())))
        check(save && save.length <= maxSize, 'size')
        const {year,day} = rt.g.calendar
        const rows = await api.rpc('push',{...params,p_label:label,p_save:save,p_year:year,p_day:Math.floor(day)})
        slots = metadata(rows)
        const saved = slots.find(s => s.slot === slot)
        check(saved?.revision === revision + 1, 'conflict')
        if (generation === session.generation) bind(saved)
        break
      }
      case 'load': {
        check(cmd.confirmed === true && positive(cmd.version) && cmd.version <= row.version &&
          !session.runtime.signals.prompt && session.revision === cmd.localRevision)
        const result = await api.rpc('load',{...params,p_version:cmd.version})
        check(result,'conflict')
        const save = result.save
        check(typeof save === 'string' && save.length <= maxSize && /^[A-Za-z0-9+/]+=*$/.test(save) &&
          createHash('sha256').update(save).digest('hex') === result.checksum,'invalid')
        // A second panel can act while the download is in flight. Never
        // replace a new local save, a pending prompt, or those later actions.
        check(!signal.aborted && generation === session.generation &&
          session.revision === cmd.localRevision && !session.runtime.signals.prompt)
        try { session.execute({op:'import',generation,save,confirmed:true}) }
        catch { throw new Error('invalid') }
        unbind()
        if (!row.archived && cmd.version === row.version) bind(row)
        break
      }
      default: throw new Error('changed')
    }
  }

  async function run(cmd) {
    if (busy || signal.aborted || cmd.actor !== actor || cmd.generation !== session.generation) {
      return {problem:'changed'}
    }
    busy = true
    issue = null
    changed()
    try {
      return await execute(cmd)
    } catch (error) {
      issue = ['conflict','changed','label','auth','port','invalid','setup','size','network'].includes(error.message)
        ? error.message : 'unavailable'
      if (!api.name) {
        unbind()
        slots = []
        actor = null
      }
      if (issue === 'conflict') unbind()
      if (cmd.action === 'push') due = 0
      return {problem:issue}
    } finally {
      busy = false
      changed()
    }
  }

  return {
    run,
    state() {
      return {configured:api.configured,invalid:api.invalid,pending:api.pending,name:api.name,actor,busy,
        issue,slots,current:current(),auto:!!due}
    },
    tick() {
      if (!due || busy || Date.now() < due || session.runtime.signals.prompt || !current()) return
      due = Date.now() + interval
      void run({actor,generation:session.generation,action:'push',slot:bound.slot,revision:bound.revision,confirmed:true})
    }
  }
}
