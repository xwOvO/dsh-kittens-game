import { build, transform } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const { name } = JSON.parse(await readFile('package.json', 'utf8'))

const result = await build({
  entryPoints: ['client/plugin.jsx'], bundle: true, write: false, platform: 'browser',
  format: 'cjs', target: 'es2022', external: ['react'], loader: { '.css': 'text' },
  minify: true, legalComments: 'none', metafile: true,
  plugins:[{name:'compact-game-css',setup(build) {
    // The stylesheet is injected by the DSH module, so esbuild otherwise
    // treats it as opaque text and skips CSS minification.
    build.onLoad({filter:/[\\/]client[\\/]style\.css$/},async ({path})=>({
      loader:'text', contents:(await transform(await readFile(path,'utf8'),{loader:'css',minify:true})).code
    }))
  }}]
})
for (const file of Object.keys(result.metafile.inputs)) {
  if (!/^client\/[\w.-]+$/.test(file.replaceAll('\\','/'))) throw new Error('Unexpected client input ' + file)
}
const code = result.outputFiles[0].text
await mkdir('dist', { recursive: true })
await writeFile('dist/client.js', `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory(require){const module={exports:{}};
${code}
return module.exports}});
`)
