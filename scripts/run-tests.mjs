/**
 * Run every scripts/test_*.mjs and scripts/verify_*.mjs in the repo root.
 * A script fails the run when it exits non-zero or exceeds the per-script timeout.
 */
import { readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const scriptsDir = join(root, 'scripts')
const timeoutMs = Number(process.env.CTT_TEST_TIMEOUT_MS || 180000)

const names = readdirSync(scriptsDir)
  .filter((name) => /^(test_|verify_).+\.mjs$/.test(name) && name !== 'run-tests.mjs')
  .sort()

if (names.length === 0) {
  console.error('No test_*.mjs or verify_*.mjs scripts found.')
  process.exit(1)
}

function runOne(name) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join('scripts', name)], {
      cwd: root,
      stdio: 'inherit',
    })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve({ name, code: 124, timedOut: true })
    }, timeoutMs)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ name, code: code ?? 1, timedOut: false })
    })
  })
}

const failed = []
for (const name of names) {
  console.log(`\n=== ${name} ===`)
  const result = await runOne(name)
  if (result.timedOut) {
    console.error(`TIMEOUT ${name} (>${timeoutMs}ms)`)
    failed.push(name)
  } else if (result.code !== 0) {
    console.error(`FAIL ${name} (exit ${result.code})`)
    failed.push(name)
  } else {
    console.log(`ok   ${name}`)
  }
}

console.log(`\n${names.length - failed.length}/${names.length} passed`)
if (failed.length) {
  console.error('Failed: ' + failed.join(', '))
  process.exit(1)
}
