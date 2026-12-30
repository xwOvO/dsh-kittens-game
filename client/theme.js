import { createContext, useLayoutEffect, useState } from 'react'
import { createPalette, over, paletteRoles } from './palette.js'

export const ThemePalette=createContext(null)
const gate='.kg-root[data-theme=host][data-adaptive-palette]'
// Local aliases follow the surface that actually paints under a control.
// In particular, there is no requirement that two host surfaces be similar.
const scopes={
  base:'',
  surface:' :where(.kg-tooltip,.kg-modal:not(.kg-goal),.kg-connect,.kg-proposal,.kg-error)',
  link:' :where(.kg-side-links button,.kg-enqueue button)',
  hover:' :where(.kg-action:not(.kg-disabled):hover,.kg-data:not(.kg-kitten):nth-of-type(even),.kg-more button:enabled:hover,.kg-more-toggle[aria-expanded=true])',
  required:' :where(.kg-required)',
  craft:' :where(.kg-stock tr:has(.kg-quick):hover)'
}
export const paletteCSS=Object.entries(scopes).map(([name,scope])=>
  gate+scope+'{'+paletteRoles.map(role=>'--kg-'+role+':var(--kg-ad-'+name+'-'+role+');').join('')+'}'
).join('\n')

const stored=new Map()
const hostColors={
  ink:'--dsw-alias-label-primary', muted:'--dsw-alias-label-secondary',
  faint:'--dsw-alias-label-tertiary', active:'--dsw-alias-brand-primary',
  danger:'--dsw-alias-label-error', running:'--dsw-alias-label-success',
  rare:'--term-yellow', notice:'--dsw-alias-state-business-primary', urgent:'--term-magenta',
  edge:'--dsw-alias-border-l4'
}
function readPalette(root,ancestors,probe,ctx) {
  const css=root.ownerDocument.defaultView
  function pixel(color) {
    ctx.clearRect(0,0,1,1)
    ctx.fillStyle='transparent'
    ctx.fillStyle=color
    ctx.fillRect(0,0,1,1)
    return Array.from(ctx.getImageData(0,0,1,1).data,c=>c/255)
  }
  function sample(token) {
    probe.style.color=token==='Canvas' ? token : 'var('+token+',transparent)'
    return pixel(css.getComputedStyle(probe).color)
  }
  // Opaque paint makes the checked contrast true also inside the floating
  // reader. Native window vibrancy/images aren't single-color surfaces, so
  // use the CSS backdrop (or the browser Canvas) rather than trying to
  // infer a wallpaper or screenshot its pixels.
  const canvas=sample('Canvas').slice(0,3)
  let behind=canvas
  for (const ancestor of ancestors.toReversed()) behind=over(pixel(css.getComputedStyle(ancestor).backgroundColor),behind)
  const base=over(sample('--dsw-alias-bg-base'),behind)
  const inks=Object.fromEntries(Object.entries(hostColors).map(([key,alias])=>[key,sample(alias)]))
  const ink=inks.ink[3]>0 ? inks.ink : pixel(css.getComputedStyle(root.parentElement || root).color)
  const surface=over(sample('--dsw-alias-bg-layer-1'),base)
  const tint=(alpha)=>[...over(ink,base),alpha]
  const fallback=(alias,alpha)=>{
    const color=sample(alias)
    return over(color[3]>0 ? color : tint(alpha),base)
  }
  return {
    ...inks,
    base, surface, ink, link:fallback('--dsw-alias-bg-layer-2',.07),
    hover:fallback('--dsw-alias-button-ghost-hover',.055)
  }
}

export function useHostPalette(host, enabled) {
  const [palette,setPalette]=useState(null)
  useLayoutEffect(()=>{
    const root=host.current
    if (!root || !enabled) return
    const doc=root.ownerDocument, win=doc.defaultView
    const canvas=doc.createElement('canvas')
    canvas.width=canvas.height=1
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    if (!ctx) return
    const probe=doc.createElement('span')
    probe.ariaHidden='true'
    probe.style.cssText='position:absolute;visibility:hidden;pointer-events:none;inline-size:0;block-size:0'
    root.append(probe)
    const ancestors=[]
    for (let el=root.parentElement;el;el=el.parentElement) ancestors.push(el)
    const media=['(prefers-color-scheme: dark)','(forced-colors: active)'].map(q=>win.matchMedia(q))
    let key, queued=false, stopped=false
    const clear=()=>{
      root.removeAttribute('data-adaptive-palette')
      for (const prop of Array.from(root.style)) if (prop.startsWith('--kg-ad-')) root.style.removeProperty(prop)
    }
    const write=root.style.setProperty.bind(root.style)
    function update() {
      queued=false
      if (stopped) return
      if (media[1].matches) {
        key=undefined
        clear()
        setPalette(null)
        return
      }
      const raw=readPalette(root,ancestors,probe,ctx)
      const signature=JSON.stringify(raw)
      if (signature===key) return
      key=signature
      let next=stored.get(key)
      if (!next) {
        next=createPalette(raw)
        if (stored.size>=12) stored.delete(stored.keys().next().value)
        stored.set(key,next)
      }
      for (const [name,values] of Object.entries(next.layers)) {
        for (const [role,paint] of Object.entries(values)) write('--kg-ad-'+name+'-'+role,paint)
      }
      for (const [role,[strong,tail]] of Object.entries(next.log)) {
        write('--kg-ad-log-'+role,strong)
        write('--kg-ad-log-tail-'+role,tail)
      }
      root.setAttribute('data-adaptive-palette','')
      setPalette(next)
    }
    const schedule=()=>{
      if (!queued&&!stopped) {
        queued=true
        // Changes to a whole host theme normally arrive in one DOM batch.
        // Commit in the same microtask checkpoint, before the next paint.
        queueMicrotask(update)
      }
    }
    // The host changes its HTML/body attributes and inline alias variables.
    // Do not observe the panel or its simulated game ticks.
    const observer=new win.MutationObserver(schedule)
    const attributes=['class','style','data-theme','data-color-scheme','data-ds-theme-source','data-ds-dark-theme']
    for (const el of ancestors) observer.observe(el,{attributes:true,attributeFilter:attributes})
    observer.observe(doc.head,{childList:true,subtree:true,characterData:true,attributes:true,
      attributeFilter:['href','media','disabled']})
    doc.head.addEventListener('load',schedule,true)
    win.addEventListener('resize',schedule)
    for (const query of media) query.addEventListener('change',schedule)
    update()
    return ()=>{
      stopped=true
      observer.disconnect()
      doc.head.removeEventListener('load',schedule,true)
      win.removeEventListener('resize',schedule)
      for (const query of media) query.removeEventListener('change',schedule)
      probe.remove()
      clear()
    }
  },[host,enabled])
  return enabled ? palette : null
}
