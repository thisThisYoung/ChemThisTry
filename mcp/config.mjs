// Print a client configuration without changing any user's settings.
import { fileURLToPath } from 'node:url'
const mode = process.argv[2] ?? 'offline'
if (!['offline', 'live', 'both'].includes(mode)) throw new Error('Expected offline, live or both')
const mcpServers = {}
for (const [kind, file] of [['offline', 'chemthistry-mcp.mjs'], ['live', 'stdio.mjs']]) {
  if (mode !== 'both' && kind !== mode) continue
  mcpServers['chemthistry-' + kind] = {
    command: process.execPath,
    args: [fileURLToPath(new URL(file, import.meta.url))],
  }
}
console.log(JSON.stringify({ mcpServers }, null, 2))
