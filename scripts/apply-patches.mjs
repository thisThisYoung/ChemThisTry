/**
 * Apply patches/ onto installed dependencies. Idempotent: a patch that is
 * already present is left alone. Missing packages are skipped so a partial
 * install can still finish; a package that exists but rejects the patch
 * fails the script.
 *
 * npm runs this from "postinstall". Re-run with: node scripts/apply-patches.mjs
 */
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** [patch file relative to repo root, package directory relative to repo root] */
const PATCHES = [
  ['patches/ketcher-core@3.15.0.patch', 'node_modules/ketcher-core'],
  ['patches/ketcher-react@3.15.0.patch', 'node_modules/ketcher-react'],
  ['patches/tiptap-markdown@0.8.10.patch', 'node_modules/tiptap-markdown'],
  ['patches/codemirror-live-markdown.patch', 'node_modules/codemirror-live-markdown'],
]

function gitApply(args, cwd) {
  return spawnSync('git', ['apply', '-p1', ...args], { cwd, encoding: 'utf8' })
}

let failed = 0
for (const [patchRel, pkgRel] of PATCHES) {
  const patch = join(root, patchRel)
  const pkg = join(root, pkgRel)
  if (!existsSync(pkg)) {
    console.log(`skip  ${patchRel} (${pkgRel} is not installed)`)
    continue
  }
  if (!existsSync(patch)) {
    console.error(`missing patch file: ${patchRel}`)
    failed++
    continue
  }
  const check = gitApply(['--check', patch], pkg)
  if (check.status === 0) {
    const applied = gitApply([patch], pkg)
    if (applied.status !== 0) {
      console.error(`FAIL  ${patchRel}\n${applied.stderr || applied.stdout}`)
      failed++
    } else {
      console.log(`apply ${patchRel}`)
    }
    continue
  }
  const reverse = gitApply(['--reverse', '--check', patch], pkg)
  if (reverse.status === 0) {
    console.log(`ok    ${patchRel} (already applied)`)
    continue
  }
  console.error(`FAIL  ${patchRel} does not apply cleanly\n${check.stderr || check.stdout}`)
  failed++
}

if (failed) {
  console.error(`\n${failed} patch(es) failed.`)
  process.exit(1)
}
