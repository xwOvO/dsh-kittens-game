import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { sourceDirectory } from '../host/upstream.js'
import { readSource } from '../engine/source.js'

const checkout = process.env.KITTENS_ROOT ? resolve(process.env.KITTENS_ROOT) : join(import.meta.dirname, '..', 'kittens')
export const root = existsSync(join(checkout, 'test/res/save.js')) ? checkout : sourceDirectory()
export const source = existsSync(join(root, 'test/res/save.js')) ? readSource(root) : null
export const integration = { skip: !source && 'Place the full pinned Web checkout in kittens/ or link a local source' }

export function advancedSave() {
  // Treat the upstream test fixture as data, without running it as a module.
  const data = readFileSync(join(root, 'test/res/save.js'), 'utf8')
  return JSON.parse(data.replace(/^\s*module\.exports\s*=\s*/, '').replace(/;\s*$/, ''))
}
