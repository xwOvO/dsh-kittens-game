import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readSource } from '../engine/source.js'

export const root = resolve(process.env.KITTENS_ROOT || '../kittens')
export const source = process.env.KITTENS_ROOT || existsSync(join(root, 'game.js')) ? readSource(root) : null
export const integration = { skip: !source && 'Supply a trusted local checkout via KITTENS_ROOT' }

export function advancedSave() {
  // Treat the upstream test fixture as data, without running it as a module.
  const data = readFileSync(join(root, 'test/res/save.js'), 'utf8')
  return JSON.parse(data.replace(/^\s*module\.exports\s*=\s*/, '').replace(/;\s*$/, ''))
}
