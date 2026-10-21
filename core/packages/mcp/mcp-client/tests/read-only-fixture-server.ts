/** Ticket fixture: reads only the supplied temporary file; no external network. */
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

const file = process.argv[2]
const gate = process.argv[3]
if (!file) throw new Error('FIXTURE_FILE_REQUIRED')
if (gate) {
  while (await readFile(gate, 'utf8') !== 'ready') await delay(20)
}
serveStdio(() => {
  const server = new McpServer({ name: 'local-readonly', version: '1' })
  let reads = 0
  let waits = 0
  const content = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] })
  server.registerTool('read.exact', { inputSchema: z.object({}) }, async () => {
    reads++
    return content(await readFile(file, 'utf8'))
  })
  server.registerTool('counts', { inputSchema: z.object({}) }, async () => content({ reads, waits }))
  server.registerTool('fail', { inputSchema: z.object({}) }, async () => ({
    ...content('controlled failure'), isError: true,
  }))
  server.registerTool('wait', { inputSchema: z.object({ ms: z.number().min(1).max(1000) }) }, async (args, context) => {
    waits++
    await delay(args.ms, undefined, { signal: context.mcpReq.signal })
    return content('waited')
  })
  server.registerTool('drop', { inputSchema: z.object({}) }, async () => {
    setTimeout(() => process.exit(7), 25)
    return content('fixture connection will close')
  })
  return server
})
