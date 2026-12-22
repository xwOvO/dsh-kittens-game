import React, { useContext } from 'react'
import { ThemePalette } from './theme.js'

function Name({ kitten, children }) {
  const palette = useContext(ThemePalette)
  return <b className="kg-kitten-name" data-pattern={kitten.pattern}
    style={kitten.color ? { '--coat':kitten.color,...palette?.accent('coat',kitten.color) } : undefined}>{children}</b>
}

function Government({ census, note, act }) {
  const { head, leader } = census
  const [info, xp, bonus] = note.split('\n')
  const start = head ? info.indexOf(head.name) : -1
  return <div className="kg-government" data-web-keys="link">
    <div>{start < 0 ? info : <>
      {info.slice(0,start)}<span aria-hidden="true">♔ </span>
      <Name kitten={head}>{head.name}</Name>{info.slice(start + head.name.length)}
    </>}</div>
    {xp && <div title={head?.experience}>{xp}</div>}
    {bonus && <div className="kg-bonus">{bonus}</div>}
    {leader.map(c => <button key={c.id} data-control={c.id} onClick={() => act(c.id)}>{c.label}</button>)}
  </div>
}

function Kitten({ row, act, labels }) {
  const control = kind => row.controls.find(c => c.id.endsWith('/' + kind))
  const unassign = control('unassign')
  const favorite = control('favorite')
  const icon = (c, glyph, label = c?.label) => c &&
    <button type="button" data-web-keys="native" data-control={c.id} title={label} aria-label={label} aria-pressed={c.checked}
      onClick={e => act(c.id,e,c.checked === undefined ? undefined : {checked:!c.checked})}>{glyph}</button>
  return <div className="kg-data kg-kitten" data-kitten={row.id}>
    <div className="kg-kitten-actions" data-web-keys="link">
      {icon(control('promote'), '^')}
      {icon(favorite, favorite?.label, labels['village.census.btn.favorite'])}
      {icon(control('leader'), row.leader ? '⚑' : '⚐')}
      {unassign && <button data-control={unassign.id} onClick={() => act(unassign.id)}>{unassign.label}</button>}
    </div>
    <div title={row.value}><Name kitten={row}>{row.label}</Name>, {row.info}</div>
    <div className="kg-skills">{row.skills.map((skill,i) =>
      <div key={i} title={skill.xp} data-active={skill.active}>{skill.label}</div>)}</div>
  </div>
}

export function Census({ section, act, labels, changeView }) {
  const { census, rows, note } = section
  const pages = Math.max(1, Math.ceil(census.total / 10))
  const navigate = (page, label) => <button disabled={page < 0 || page >= pages || page === census.page}
    onClick={() => changeView({ census:page })}>{label}</button>
  return <>
    {census.government && <Government census={census} note={note} act={act}/>}
    <div className="kg-census">
      {Object.entries(census.filters).map(([key,choices]) =>
        <select key={key} data-filter={key} disabled={census.empty} aria-label={choices[0].label} value={census.selected[key]}
          onChange={e => changeView({ [key]:e.target.value, census:0 })}>
          {choices.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
        </select>)}
    </div>
    {rows.map(row => <Kitten key={row.id} row={row} act={act} labels={labels}/>)}
    {census.emptyMessage || <div className="kg-pager" data-web-keys="link">
      <span>{navigate(0,'<<')}{navigate(census.page-1,labels['village.btn.previous'])}</span>
      {census.page+1} / {pages}
      <span>{navigate(census.page+1,labels['village.btn.next'])}{navigate(pages-1,'>>')}</span>
    </div>}
  </>
}

export function Awards({ rows }) {
  return <div className="kg-awards">{rows.map((row,i) =>
    <div key={i} className="kg-award" tabIndex={0} data-locked={row.dim}
      data-unethical={row.unethical} title={row.value || '???'}>
      {row.star && <span className="kg-stars" tabIndex={0} title={row.star.tip} aria-label={row.star.tip}
        data-earned={row.star.earned}>{row.star.earned ? '★' : '☆'}</span>}
      {row.color || row.pattern ? <Name kitten={row}>{row.label}</Name> : row.label} <span className="kg-description">{row.value}</span>
    </div>)}</div>
}

export function Statistics({ section }) {
  return <section className="kg-statistics" data-section={section.id}>
    <h2>{section.title}</h2>
    <table><tbody>{section.rows.map((row,i) => <tr key={i}>
      <td>{row.label}</td><td>{row.value}</td>
    </tr>)}</tbody></table>
  </section>
}
