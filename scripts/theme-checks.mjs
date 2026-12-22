import assert from 'node:assert/strict'

// Measure CSS that actually reaches a rendered control, independently of
// the palette solver. Contrast includes background/foreground alpha and
// opacity of parent groups (e.g. the old log fade).
export async function assertPaint(locator, floor=4.5, property='color') {
  await locator.waitFor()
  const result=await locator.evaluate((el,key)=>{
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=1
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    function sample(css) {
      ctx.clearRect(0,0,1,1)
      ctx.fillStyle='transparent'
      ctx.fillStyle=css
      ctx.fillRect(0,0,1,1)
      return Array.from(ctx.getImageData(0,0,1,1).data,n=>n/255)
    }
    function over(fg,bg) {
      const a=fg[3]+bg[3]*(1-fg[3])
      return [...[0,1,2].map(i=>a?(fg[i]*fg[3]+bg[i]*bg[3]*(1-fg[3]))/a:0),a]
    }
    const style=getComputedStyle(el)
    const specified=style[key]
    let fore=sample(specified), back=[0,0,0,0]
    for (let node=el;node;node=node.parentElement) {
      const css=getComputedStyle(node)
      const paint=sample(css.backgroundColor)
      fore=over(fore,paint)
      back=over(back,paint)
      fore[3]*=Number(css.opacity)
      back[3]*=Number(css.opacity)
    }
    function light(color) {
      const [r,g,b]=over(color,[1,1,1,1]).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
      return .2126*r+.7152*g+.0722*b
    }
    const a=light(fore),b=light(back)
    return {ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),specified,back}
  },property)
  assert.ok(result.ratio>=floor,String(locator)+' '+property+' '+JSON.stringify(result)+' < '+floor)
  return result.ratio
}

export const mixedAliases={
  '--dsw-alias-bg-base':'#25344a',
  '--dsw-alias-bg-layer-1':'rgba(250,242,216,.90)',
  '--dsw-alias-bg-layer-2':'#ffe680',
  '--dsw-alias-button-ghost-hover':'rgba(221,175,254,.78)',
  '--dsw-alias-label-primary':'#eee4d1',
  '--dsw-alias-label-secondary':'#e6d5b6',
  '--dsw-alias-label-tertiary':'#dacfb3',
  '--dsw-alias-label-success':'#c7d15b',
  '--dsw-alias-label-error':'#f55771',
  '--dsw-alias-brand-primary':'oklch(71% 0.16 350)',
  '--dsw-alias-state-business-primary':'color(display-p3 .4 .58 .9)',
  '--dsw-alias-border-l4':'#7c847d'
}

// Mirrors the host theme presenter: body aliases can change without a
// light/dark switch. No settings files or real user profiles are touched.
export async function setAliases(page,values) {
  return page.evaluate(values=>{
    const style=document.body.style
    const previous={}
    for (const [name,value] of Object.entries(values)) {
      previous[name]=style.getPropertyValue(name)
      if (value) style.setProperty(name,value)
      else style.removeProperty(name)
    }
    return previous
  },values)
}

export function expectBodyColor(page,css) {
  return page.waitForFunction(css=>{
    const root=document.querySelector('.kg-root[data-theme=host][data-adaptive-palette]')
    return root && getComputedStyle(root).backgroundColor===css
  },css)
}
