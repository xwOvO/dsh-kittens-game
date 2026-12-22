import assert from 'node:assert/strict'
import test from 'node:test'
import { apca, contrast, createPalette, difference, fit, hex, luminance, oklab, over, rgb, semanticRoles } from '../client/palette.js'

test('WCAG, APCA polarity and OKLab agree with primary-source reference values',()=>{
  assert.equal(contrast(rgb('#000'),rgb('#fff')),21)
  assert.ok(Math.abs(apca(rgb('#000'),rgb('#fff'))-106.04)<.01)
  assert.ok(Math.abs(apca(rgb('#fff'),rgb('#000'))+107.88)<.01)
  assert.equal(apca(rgb('#777'),rgb('#777')),0)
  const red=oklab(rgb('#ff0000'))
  assert.ok(red.every((v,i)=>Math.abs(v-[.62795536,.22486306,.12584630][i])<1e-7))
  assert.equal(hex(over(rgb('#0008'),rgb('#fff'))),'#777777')
})

test('preserves valid foregrounds, reaches an available Lc target and retains hue',()=>{
  const white=rgb('#fff'),seed=rgb('#4a3c60')
  assert.equal(hex(fit(seed,white,{lc:75})),hex(seed))
  const dark=rgb('#182435'),red=rgb('#d8554c')
  const fixed=fit(red,dark,{lc:60})
  const hue=c=>Math.atan2(oklab(c)[2],oklab(c)[1])
  assert.ok(Math.abs(hue(red)-hue(fixed))<.04,'sRGB quantization should not shift a chromatic hue materially')
  assert.ok(contrast(fixed,dark)>=4.5)
  assert.ok(apca(fixed,dark)<=-60)
  const mid=rgb('#777')
  const best=fit(rgb('#748477'),mid,{lc:75})
  assert.ok(contrast(best,mid)>=4.5)
  assert.ok(Math.abs(apca(best,mid))<75,'an impossible supplementary target must not invalidate AA')
})

test('contrast floors cover every distinct surface across light, dark, pastel, saturated and near-gray palettes',()=>{
  const samples=['#fff','#151517','#182435','#fef5e6','#ffdd54','#484a73','#bba4b8','#00465b','#6c304e',
    '#87baa6','#777','#767676','#757575','#939393','#acc2cf','#f6c6a8','#123f20','#ff4000','#00f0dc','#130319']
  for (const [i,background] of samples.entries()) {
    const palette=createPalette({
      base:rgb(background), surface:rgb(samples[(i+5)%samples.length]), link:rgb(samples[(i+9)%samples.length]),
      hover:rgb(samples[(i+10)%samples.length]), ink:rgb('#8886'), faint:rgb('#ada7'), active:rgb('#f22b')
    })
    for (const [layer,values] of Object.entries(palette.layers)) {
      const bg=rgb(values.bg)
      for (const [role,color] of Object.entries(values)) {
        if (role==='bg') continue
        const target=/^(edge|focus)$/.test(role)?3:4.5
        assert.ok(contrast(rgb(color),bg)>=target,background+' '+layer+' '+role+': '+color+' on '+values.bg)
      }
    }
    for (const [strong,tail] of Object.values(palette.log)) {
      const y=luminance(rgb(background))
      assert.ok(contrast(rgb(strong),rgb(background))>=4.55)
      assert.ok(contrast(rgb(tail),rgb(background))>=4.55)
      // Linear sRGB mix stays on the same side of the background luminance.
      assert.equal(Math.sign(luminance(rgb(strong))-y),Math.sign(luminance(rgb(tail))-y))
    }
    for (const resource of ['#4ea24e','#fa0ede','gray','gold','darkViolet','black','red','olive']) {
      const styles=palette.accent('resource',resource)
      assert.equal(styles,palette.accent('resource',resource),'do not solve unchanged resource colors on polls')
      for (const [key,value] of Object.entries(styles)) {
        const surface=palette.layers[key.split('-').at(-1)]
        assert.ok(contrast(rgb(value),rgb(surface.bg))>=4.5)
      }
    }
    for (const coat of ['white','black','#433219','#dbb673','#cfa660']) {
      assert.ok(contrast(rgb(palette.accent('coat',coat)['--kg-ad-coat']),rgb(background))>=4.5)
    }
    for (const cycle of ['#A00000','#DBA901','#14CD61','#01A9DB','#9A2EFE']) {
      assert.ok(contrast(rgb(palette.accent('cycle',cycle).color),rgb(background))>=4.5)
    }
  }
})

test('semantic separation improves normal themes without claiming impossible distinctions on mid-gray',()=>{
  for (const base of ['#fff','#151517','#f3dec1','#172a42']) {
    const {layers:{base:p}}=createPalette({base:rgb(base)})
    let min=Infinity
    for (const [i,role] of semanticRoles.entries()) for (const other of semanticRoles.slice(0,i)) {
      min=Math.min(min,difference(rgb(p[role]),rgb(p[other])))
    }
    assert.ok(min>=.055,base+' smallest ΔEOK: '+min)
  }
})
