// DSH owns occurrence calculation, time zones, missed deliveries and expiry.
// Preserve its rule verbatim, even when the editor can show a simple interval.
export const timingFields = ['at','everyMinutes','everySeconds','rrule','cron','time','timeZone','weekdays']

export function timingOf(value) {
  return Object.fromEntries(timingFields.filter(k => value[k] !== undefined).map(k => [k,value[k]]))
}

export function replaceTiming(goal,timing) {
  for (const key of timingFields) delete goal[key]
  Object.assign(goal,timing)
}

// Only project explicitly supported timing fields. Never copy an external
// title, instruction, target, or opaque scheduler metadata into the save.
export function readTiming(input) {
  const {at,everyMinutes,everySeconds,rrule,cron,timeZone,time,weekdays} = input
  if ([at,everyMinutes,everySeconds,rrule,cron,time].filter(x => x !== undefined).length !== 1) return
  if (cron !== undefined || time !== undefined) {
    if (typeof timeZone !== 'string' || !/^[\w+./-]{1,128}$/.test(timeZone)) return
    if (cron !== undefined) {
      if (typeof cron !== 'string' || cron.length > 4096 || !cron.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(cron) || weekdays !== undefined) return
      return {cron:cron.trim(),timeZone}
    }
    if (typeof time !== 'string' || !/^\d\d:\d\d(:\d\d(\.\d{1,3})?)?$/.test(time)) return
    if (weekdays === undefined) return {time,timeZone}
    if (Array.isArray(weekdays) && weekdays.length && weekdays.length <= 7 &&
        weekdays.every(d => Number.isInteger(d) && d >= 1 && d <= 7)) return {time,timeZone,weekdays}
    return
  }
  if (timeZone !== undefined || weekdays !== undefined) return
  if (at !== undefined) {
    if (typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(at) &&
        Date.parse(at) > 0) return {at:new Date(at).toISOString()}
    return
  }
  if (rrule !== undefined) {
    if (typeof rrule !== 'string' || rrule.length > 8192) return
    const rule = rrule.trim().replaceAll('\r\n','\n')
    if (!/^DTSTART(?::\d{8}T\d{6}Z|;TZID=[\w+./-]+:\d{8}T\d{6})\nRRULE:[A-Z]+=[A-Z0-9,+-]+(?:;[A-Z]+=[A-Z0-9,+-]+)*$/.test(rule)) return
    const entries = rule.split('\nRRULE:')[1].split(';').map(s => s.split('='))
    const fields = new Map(entries)
    if (entries.length !== fields.size || !['MINUTELY','HOURLY','DAILY','WEEKLY','MONTHLY','YEARLY'].includes(fields.get('FREQ'))) return
    if (fields.has('COUNT') && (fields.has('UNTIL') || !/^\d+$/.test(fields.get('COUNT')) ||
        Number(fields.get('COUNT')) < 1 || Number(fields.get('COUNT')) > 1000)) return
    if (fields.has('UNTIL') && !/^\d{8}T\d{6}Z$/.test(fields.get('UNTIL'))) return
    if (fields.has('INTERVAL') && !/^[1-9]\d*$/.test(fields.get('INTERVAL'))) return
    return {rrule:rule}
  }
  if (everyMinutes !== undefined && !Number.isSafeInteger(everyMinutes)) return
  const seconds = everySeconds ?? everyMinutes * 60
  if (!Number.isSafeInteger(seconds) || seconds < 60 || !Number.isSafeInteger(seconds*1000)) return
  return seconds % 60 ? {everySeconds:seconds} : {everyMinutes:seconds/60}
}

export function simpleMinutes({everyMinutes,rrule}) {
  if (everyMinutes !== undefined) return everyMinutes
  if (!rrule) return
  const fields = new Map(rrule.split('\nRRULE:')[1].split(';').map(s => s.split('=')))
  if ([...fields.keys()].some(k => k !== 'FREQ' && k !== 'INTERVAL')) return
  const unit = fields.get('FREQ')
  if (unit === 'MINUTELY' || unit === 'HOURLY') return Number(fields.get('INTERVAL') ?? 1) * (unit === 'HOURLY' ? 60 : 1)
}

export function timingLabel(rule,en) {
  if (rule.condition) return en ? 'Resource condition' : '资源条件'
  const minutes = simpleMinutes(rule)
  if (minutes) return en ? 'Every '+minutes+' min' : '每 '+minutes+' 分钟'
  if (rule.everySeconds) return en ? 'Every '+rule.everySeconds+' s' : '每 '+rule.everySeconds+' 秒'
  if (rule.rrule) return rule.rrule
  if (rule.cron) return rule.cron+' · '+rule.timeZone
  if (rule.time) return (rule.weekdays ? (en ? 'Weekdays ' : '星期 ')+rule.weekdays.join(', ') : (en ? 'Daily' : '每天'))+' · '+rule.time+' · '+rule.timeZone
}

export function watchLabel(rule,label,en) {
  const percent = rule.when === 'percent' || rule.when === 'full' ? '%' : ''
  const low = rule.when === 'at_most'
  const threshold = rule.when === 'full' ? (en ? 'full' : '满仓') : (low ? '≤ ' : '≥ ')+rule.amount+percent
  let text = label+' '+threshold
  if (rule.recover !== undefined) text += (en ? ' · rearm ' : ' · 恢复 ')+(low ? '≥ ' : '≤ ')+rule.recover+percent
  if (rule.cooldownMinutes) text += en ? ' · '+rule.cooldownMinutes+' min cooldown' : ' · 冷却 '+rule.cooldownMinutes+' 分钟'
  return text
}
