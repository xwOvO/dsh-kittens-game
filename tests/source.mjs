import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gameRoot } from '../host/upstream.js'
import { readSource } from '../engine/source.js'

export const root = gameRoot
export const source = existsSync(join(root, 'test/res/save.js')) ? readSource(root) : null
export const integration = { skip: !source && 'Place the full pinned Web checkout in kittens/' }

export function advancedSave() {
  // Treat the upstream test fixture as data, without running it as a module.
  const data = readFileSync(join(root, 'test/res/save.js'), 'utf8')
  return JSON.parse(data.replace(/^\s*module\.exports\s*=\s*/, '').replace(/;\s*$/, ''))
}
