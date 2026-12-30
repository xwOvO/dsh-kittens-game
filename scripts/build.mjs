import { build, transform } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const { name } = JSON.parse(await readFile('package.json', 'utf8'))

const result = await build({
  entryPoints: ['client/plugin.jsx'], bundle: true, write: false, platform: 'browser',
  format: 'cjs', target: 'es2022', external: ['react'],
  minify: true, legalComments: 'none', metafile: true
})
for (const file of Object.keys(result.metafile.inputs)) {
  // Pure timing helpers are shared by the form and the host. All other
  // engine modules and dependencies must stay out of the browser bundle.
  if (file.replaceAll('\\','/') === 'engine/timing.js') continue
  if (!/^client\/[\w.-]+$/.test(file.replaceAll('\\','/'))) throw new Error('Unexpected client input ' + file)
}
const code = result.outputFiles[0].text
await mkdir('dist', { recursive: true })
await writeFile('dist/client.js', `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory(require){const module={exports:{}};
${code}
return module.exports}});
`)

// DSH loads the tab registration in every conversation. Ship game styles
// separately so only a player opening the panel needs to fetch them.
const css = await transform(await readFile('client/style.css','utf8'),{loader:'css',minify:true})
await writeFile('dist/client.css',css.code)
