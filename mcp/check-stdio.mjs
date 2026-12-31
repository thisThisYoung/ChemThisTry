// Run against a trusted local ChemThisTry installation. Requires npm ci --prefix mcp.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const [command, ...args] = process.argv.slice(2)
if (!command || !args.length) throw new Error('Usage: node mcp/check-stdio.mjs NODE SERVER_PATH')
const dir = await mkdtemp(join(tmpdir(), 'chemthistry-check-'))
const file = join(dir, 'verify.ctt')
const client = new Client({ name: 'chemthistry-check', version: '1.0.0' })
async function call(name, params = {}) {
  const result = await client.callTool({ name, arguments: { file, ...params } })
  assert.ok(!result.isError, result.content[0]?.text)
  return JSON.parse(result.content[0].text)
}
try {
  await client.connect(new StdioClientTransport({ command, args, cwd: dir }))
  const { tools } = await client.listTools()
  assert.ok(tools.some(t => t.name === 'read_project'))
  await call('create_project', { projectName: 'CTT-check' })
  const { sheetId } = await call('add_sheet', {
    name: '测试', columns: [{ name: 'time', unit: 's', values: [0, 1, 2] }],
  })
  assert.equal((await call('read_project')).projectName, 'CTT-check')
  const { columns } = await call('read_sheet', { sheet: sheetId })
  assert.deepEqual(columns[0].values, [0, 1, 2])
  assert.equal(columns[0].unit, 's')
  console.log('OK', tools.length, 'tools, project and sheet round-trip')
} finally {
  await client.close()
  await rm(dir, { recursive: true, force: true })
}
