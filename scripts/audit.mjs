import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { npmPack } from './platform.mjs'
import { containsCredential } from './credentials.mjs'
import { readConfig } from '../host/supabase.js'

// Keep an independent list so a broad glob in package.json or .gitignore
// cannot quietly add a checkout, test save, host credential or screenshot.
const bundle = 'dist/client.js'
const styles = 'dist/client.css'
const release = [
  'LICENSE', 'README.md', 'README.zh.md', 'package.json', bundle, styles, 'index.js', 'icon.svg', 'cordis.patch.yml',
  'supabase.sql', 'locale/en.json', 'locale/zh.json', 'docs/dsh-automation.md', 'docs/dsh-automation.en.md',
  'skills/kittens-game/SKILL.md',
  'engine/gameplay.js',
  'skills/kittens-game/references/buildings.md',
  'skills/kittens-game/references/economy.md',
  'skills/kittens-game/references/prestige.md',
  'skills/kittens-game/references/religion.md',
  'skills/kittens-game/references/science.md',
  'skills/kittens-game/references/space.md',
  'skills/kittens-game/references/time.md',
  'skills/kittens-game/references/trade.md',
  'skills/kittens-game/references/village.md',
  'skills/kittens-game/references/workshop.md',
  'host/cloud.js', 'host/market.js', 'host/service.js', 'host/storage.js', 'host/supabase.js', 'host/supabase.json',
  'host/panel.js', 'host/schedule.js', 'host/intent.js', 'host/tools.js', 'engine/agent.js', 'engine/automation.js', 'engine/watches.js', 'engine/timing.js',
  'host/upstream.js', 'host/worker.js', 'host/updates.js', 'host/zip.js',
  'engine/source.js', 'engine/runtime.js', 'engine/definitions.js', 'engine/errors.js', 'engine/adapter.js', 'engine/catalog.js',
  'engine/census.js', 'engine/details.js', 'engine/snapshot.js', 'engine/session.js'
]
const project = [
  ...release.filter(file => file !== bundle && file !== styles), '.github/workflows/ci.yml', '.github/workflows/publish.yml',
  '.gitattributes', '.gitignore',
  'package-lock.json', 'CONTRIBUTING.md',
  'client/Automation.jsx', 'client/Cloud.jsx', 'client/Controls.jsx', 'client/GamePanel.jsx', 'client/Records.jsx', 'client/navigation.js',
  'client/palette.js', 'client/patch.js', 'client/plugin.jsx', 'client/style.css', 'client/theme.js', 'client/useSession.js',
  'scripts/actions.mjs', 'scripts/audit.mjs', 'scripts/browser.mjs', 'scripts/build.mjs', 'scripts/cloud.mjs', 'scripts/dev.mjs',
  'scripts/credentials.mjs', 'scripts/dsh-smoke.mjs', 'scripts/harness.mjs', 'scripts/parity.mjs', 'scripts/interaction-parity.mjs', 'scripts/platform.mjs',
  'scripts/profile.mjs', 'scripts/source.mjs', 'scripts/theme-checks.mjs', 'scripts/updates.mjs', 'scripts/visual.mjs',
  'tests/automation.test.mjs', 'tests/tools.test.mjs',
  'tests/cloud.test.mjs', 'tests/cloud-db.test.mjs', 'tests/cloud-fixture.mjs', 'tests/compat.test.mjs',
  'tests/dsh-fixtures.mjs', 'tests/engine.test.mjs', 'tests/host.test.mjs', 'tests/market.test.mjs', 'tests/offline-worker.mjs',
  'tests/parity.test.mjs', 'tests/performance.test.mjs', 'tests/platform.test.mjs', 'tests/protocol.test.mjs',
  'tests/reference.mjs', 'tests/rpc.test.mjs', 'tests/simulated-session.mjs', 'tests/source.mjs',
  'tests/storage.test.mjs', 'tests/theme.test.mjs', 'tests/updates.test.mjs', 'tests/zip-fixture.mjs'
]
const read = file => readFileSync(file, 'utf8')
assert.ok(readConfig(), 'The package must include a Supabase URL and publishable key')
function inspect(name, contents) {
  const paths = [process.cwd(), homedir()].filter(path => path.length > 3)
  const local = paths.some(path => contents.includes(path) || contents.includes(path.replaceAll('\\', '/')))
  const personal = /\/(?:Users|home|var\/folders)\/[^/\s]+\/|[a-z]:[\\/]+Users[\\/]+[^\\/\s]+[\\/]/i
  assert.ok(!local && !personal.test(contents), 'Local path in ' + name)
  assert.ok(!/\0|[A-Za-z0-9+/]{1000,}/.test(contents), 'Possible binary or embedded save in ' + name)
  assert.ok(!containsCredential(contents), 'Possible private key or access token in ' + name)
}
for (const name of [...project, bundle, styles]) {
  assert.ok(lstatSync(name).isFile(), 'Must be a regular file ' + name)
  inspect(name, read(name))
}
const pkg = JSON.parse(read('package.json'))
const lock = JSON.parse(read('package-lock.json'))
assert.equal(pkg.name, 'dsh-kittens-game')
assert.equal(pkg.license, 'MIT')
assert.equal(pkg.private, false, 'Allow npm publishing')
for (const key of ['name', 'version', 'license']) assert.equal(lock.packages[''][key], pkg[key])
assert.equal(pkg.exports['./client'], './' + bundle)
assert.ok(read('cordis.patch.yml').includes("name: '" + pkg.name + "'"))
assert.ok(read(bundle).includes('load({id:' + JSON.stringify(pkg.name) + ','))
for (const name of ['dependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies']) {
  assert.ok(!pkg[name] || (typeof pkg[name] === 'object' && !Object.keys(pkg[name]).length),
    name + ' may pull external code into the plugin')
}
const info = npmPack(['--dry-run'])
assert.deepEqual(info.files.map(f => f.path).sort(), release.sort(), 'Unexpected or missing file in plugin package')
assert.equal(info.bundled?.length ?? 0, 0)

if (existsSync('.git')) {
  const git = (args, input) => execFileSync('git', args, {encoding:'utf8', input}).split('\0').filter(Boolean).sort()
  const files = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
  assert.deepEqual(files, project.sort(), 'Unexpected or missing Git path')
  // A partially staged file can still contain a secret removed from disk.
  for (const name of git(['diff', '--name-only', '--no-renames', '-z'])) {
    inspect('Git index ' + name, execFileSync('git', ['show', ':' + name], {encoding:'utf8'}))
  }
  const local = [bundle, styles, 'node_modules/.package-lock.json', '.local/harness/profiles/web/package.json',
    'game.js', 'kittens', 'engine/game.js', 'client/.env', 'scripts/.npmrc', 'host/current.json', 'supabase.json',
    'tests/current.json', 'locale/screenshots/game.png', info.filename]
  const ignored = git(['check-ignore', '-z', '--no-index', '--stdin'], local.join('\0') + '\0')
  assert.deepEqual(ignored, local.sort(), 'Check .gitignore')
  console.log('Verified Git paths · ' + files.length + ' files')
}
console.log('Verified plugin package · ' + release.length + ' files · ' + info.unpackedSize + ' bytes unpacked · no bundled dependencies')
