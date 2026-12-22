// Accessibility math for the DSH palette; no game/session state and no DOM.
// OKLab matrices: https://bottosson.github.io/posts/oklab/
// WCAG 2.2: https://www.w3.org/TR/WCAG22/#contrast-minimum
// Supplementary signed Lc (APCA 0.0.98G-4g equations):
// https://apcaw3.myndex.com/docs/APCA-W3-LaTeX.html
const BLACK = [0,0,0], WHITE = [1,1,1]
const clamp = x => Math.max(0,Math.min(1,x))
const round = rgb => rgb.slice(0,3).map(x=>Math.round(clamp(x)*255)/255)
const linear = x => x <= .04045 ? x/12.92 : ((x+.055)/1.055)**2.4
const gamma = x => x <= .0031308 ? 12.92*x : 1.055*x**(1/2.4)-.055
const weighted = ([r,g,b],a,c,d) => r*a+g*c+b*d

// The pinned engine uses hex and these CSS names for resources and fur.
const named = {black:'#000',white:'#fff',gray:'#808080',gold:'#ffd700',red:'#f00',
  darkviolet:'#9400d3',olive:'#808000'}
export function rgb(value) {
  let hex = String(value).toLowerCase()
  hex = named[hex] || hex
  if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(hex)) return
  hex = hex.slice(1)
  if (hex.length<5) hex = Array.from(hex,x=>x+x).join('')
  return hex.match(/../g).map(x=>parseInt(x,16)/255)
}
export const hex = color => '#'+round(color).map(x=>Math.round(x*255).toString(16).padStart(2,'0')).join('')
export function over(fore, back) {
  const alpha = fore[3] ?? 1
  return back.slice(0,3).map((value,i)=>value+(fore[i]-value)*alpha)
}
const mix = (base, tone, a) => round(over([...tone.slice(0,3),a],base))
export const luminance = rgb => weighted(rgb.slice(0,3).map(linear),.2126,.7152,.0722)
function ratio(a,b) {
  return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
}
export const contrast = (text,bg) => ratio(luminance(over(text,bg)),luminance(bg))
function screenY(color) {
  const y = weighted(color.slice(0,3).map(x=>x**2.4),.2126729,.7151522,.0721750)
  return y<.022 ? y+(.022-y)**1.414 : y
}
function signedContrast(text,bg) {
  const sapc = 1.14*(text<bg ? bg**.56-text**.57 : bg**.65-text**.62)
  return Math.abs(sapc)<.1 ? 0 : (sapc-Math.sign(sapc)*.027)*100
}
export const apca = (text,bg) => signedContrast(screenY(over(text,bg)),screenY(bg))

export function oklab(color) {
  const s = color.slice(0,3).map(linear)
  const l = Math.cbrt(weighted(s,.4122214708,.5363325363,.0514459929))
  const m = Math.cbrt(weighted(s,.2119034982,.6806995451,.1073969566))
  const t = Math.cbrt(weighted(s,.0883024619,.2817188376,.6299787005))
  return [weighted([l,m,t],.2104542553,.7936177850,-.0040720468),
    weighted([l,m,t],1.9779984951,-2.4285922050,.4505937099),
    weighted([l,m,t],.0259040371,.7827717662,-.8086757660)]
}
export const difference = (a,b) => dist(oklab(a),b)
function toLinear(L,a,b) {
  const l = (L+.3963377774*a+.2158037573*b)**3
  const m = (L-.1055613458*a-.0638541728*b)**3
  const s = (L-.0894841775*a-1.2914855480*b)**3
  return [4.0767416621*l-3.3077115913*m+.2309699292*s,
    -1.2684380046*l+2.6097574011*m-.3413193965*s,
    -.0041960863*l-.7034186147*m+1.7076147010*s]
}
const inside = channels => channels.every(x=>x>=-1e-7&&x<=1+1e-7)
function hue(a,b) {
  const c=Math.hypot(a,b)
  return c>1e-6 ? [c,a/c,b/c] : [0,1,0]
}
// Constant L + hue outside sRGB: reduce chroma, never clip each channel independently.
function gamut(L,C,u,v) {
  const initial = toLinear(L,C*u,C*v)
  if (inside(initial)) return round(initial.map(gamma))
  let lo=0,hi=C
  for (let n=0;n<14;n++) {
    const mid=(lo+hi)/2
    if (inside(toLinear(L,mid*u,mid*v))) lo=mid
    else hi=mid
  }
  return round(toLinear(L,lo*u,lo*v).map(gamma))
}
const dist = (Lab,q) => Math.hypot(...oklab(q).map((x,i)=>x-Lab[i]))

// Search both lightness directions at fixed hue, and several chroma slices.
// The search is bounded, not a claim of a closed-form global optimum. All
// decisions, including the saved original and the final candidate, use the
// actual eight-bit colors we paint. Never trade a required ratio for Lc or hue.
export function fit(seed,bg,{floor=4.5,lc=60,polarity=0}={}) {
  const orig = round(over(seed,bg))
  const y = luminance(bg), apcaY = screenY(bg)
  const ends = [{L:0,c:BLACK,polarity:1},{L:1,c:WHITE,polarity:-1}].filter(
    end=>(!polarity || end.polarity===polarity) && ratio(luminance(end.c),y)>=floor
  )
  if (!ends.length) return ratio(0,y)>ratio(1,y)?BLACK:WHITE
  const measure = color => signedContrast(screenY(color),apcaY)
  const goal = ends.some(end=>Math.abs(measure(end.c))>=lc) ? lc : 0
  const valid = (color,sign) => {
    const Y = luminance(color)
    return (sign>0 ? Y<y : Y>y) && ratio(Y,y)>=floor && (!goal || Math.abs(measure(color))>=goal)
  }
  if (ends.some(e=>valid(orig,e.polarity))) return orig
  const start = oklab(orig), [L,a,b] = start
  const [C,u,v] = hue(a,b)
  let best, cost=Infinity
  // Sample the chroma dimension too: adjusting only L may drive the
  // nearest boundary out of gamut even when a nearby, duller seed fits.
  for (const c of C<.0001 ? [0] : [1,.87,.72,.54,.32,0]) {
    for (const end of ends) {
      if (goal && Math.abs(measure(end.c))<goal) continue
      let lo=0,hi=1
      const make = t => gamut(L+(end.L-L)*t,C*c,u,v)
      if (valid(make(0),end.polarity)) hi=0
      else for (let n=0;n<13;n++) {
        const mid=(lo+hi)/2
        if (valid(make(mid),end.polarity)) hi=mid
        else lo=mid
      }
      // A little further in lightness can recover enough out-of-gamut
      // chroma to be perceptually closer than the first valid point.
      for (const t of [hi,hi+.13*(1-hi),1]) {
        const result=make(t)
        const score=dist(start,result)
        if (score<cost && valid(result,end.polarity)) {cost=score;best=result}
      }
    }
  }
  return best ?? ends.find(end=>!goal || Math.abs(measure(end.c))>=goal).c
}

const small = {floor:4.5,lc:60}
const support = {floor:4.5,lc:45}
const primary = {floor:4.5,lc:75}
const control = {floor:3,lc:0}
const roles = {danger:small,running:small,notice:small,urgent:small,signal:small,rare:small,
  ink:primary,muted:small,faint:support,active:small,edge:control,focus:control}
export const semanticRoles = ['danger','running','notice','urgent','signal','rare']
// Palette separation is a secondary heuristic, never an AA requirement.
// On mid-gray there may be too little gamut/contrast headroom: CSS retains
// sign, shape, underline/selection cues rather than faking color separation.
function separate(bg,first,neighbors,target) {
  const gap = q => Math.min(...neighbors.map(p=>difference(p,q)))
  if (!neighbors.length || gap(first)>=.06) return first
  const [L,a,b] = oklab(first)
  const [C,u,v]=hue(a,b)
  const minLC = Math.min(target.lc,Math.abs(apca(first,bg)))
  let best=first
  for (const d of [.025,-.025,.05,-.05,.07,-.07]) {
    const candidate = gamut(clamp(L+d),C,u,v)
    if (contrast(candidate,bg)>=target.floor && Math.abs(apca(candidate,bg))+1e-6>=minLC && gap(candidate)>gap(best)) {
      best=candidate
      if (gap(best)>=.06) break
    }
  }
  return best
}

export const paletteRoles = Object.keys(roles)
export function createPalette(input) {
  const {base, surface, link, hover} = Object.fromEntries(
    ['base','surface','link','hover'].map(k=>[k,round(input[k] || input.base)])
  )
  const defaults={ink:'#24262b',muted:'#545963',faint:'#727985',active:'#3271b5',danger:'#c53934',
    running:'#238153',signal:'#c4671d',rare:'#b48c13',notice:'#257ab3',urgent:'#8848ad',edge:'#858792'}
  const seeds=Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,(!input[k] || input[k][3]===0)?rgb(v):input[k]]))
  seeds.focus=seeds.active
  const colors = {base,surface,link,hover,required:mix(base,over(seeds.active,base),.10),
    craft:mix(base,over(seeds.running,base),.12)}
  const reuse = new Map()
  const layers = Object.fromEntries(Object.entries(colors).map(([key,bg])=>{
    const paint=hex(bg)
    if (reuse.has(paint)) return [key,reuse.get(paint)]
    const values={bg:paint}, neighbors=[]
    for (const name of paletteRoles) {
      const given = fit(seeds[name],bg,roles[name])
      const semantic=semanticRoles.includes(name)
      const adjusted=semantic ? separate(bg,given,neighbors,roles[name]) : given
      if (semantic) neighbors.push(adjusted)
      values[name]=hex(adjusted)
    }
    reuse.set(paint,values)
    return [key,values]
  }))
  const log={}
  for (const name of ['ink','notice','signal','danger','urgent']) {
    // Both endpoints are readable and have the same polarity; interpolation
    // in linear sRGB preserves WCAG luminance between the endpoints.
    const floor=4.55, strong=fit(rgb(layers.base[name]),base,{floor,lc:0})
    const [,a,b]=oklab(strong), [L]=oklab(base)
    const toward=gamut(L,...hue(a,b))
    const tail=fit(toward,base,{floor,lc:0,polarity:luminance(strong)<luminance(base)?1:-1})
    log[name]=[hex(strong),hex(tail)]
  }
  const cached=new Map()
  function accent(kind,raw) {
    if (!raw) return
    const id=kind+':'+raw
    if (cached.has(id)) return cached.get(id)
    const tone=rgb(raw)
    if (!tone) return
    // Use the true resource colors as seeds. For names keep the true coat
    // chip and use a restrained tint of the name color, then ensure AA.
    const style = kind==='coat' ? {'--kg-ad-coat':hex(fit(mix(rgb(layers.base.ink),tone,.22),base,small))} :
      kind==='cycle' ? {color:hex(fit(tone,base,small))} :
      Object.fromEntries(['base','required','craft'].map(k=>['--kg-ad-resource-'+k,hex(fit(tone,colors[k],small))]))
    cached.set(id,style)
    return style
  }
  return {layers,log,accent}
}
