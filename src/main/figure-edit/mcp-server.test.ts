import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it, vi } from 'vitest'

import { createFigureMcpServer, type FigureMcpHandler } from './mcp-server'

const connect = async (handler: object): Promise<Client> => {
  const server = createFigureMcpServer(handler as FigureMcpHandler)
  const client = new Client({ name: 'figure-mcp-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return client
}

const handler = (): { [Name in keyof FigureMcpHandler]: ReturnType<typeof vi.fn> } => ({
  read: vi.fn(async () => ({ revision: 3 })),
  settings: vi.fn(async () => ({ type: 'xy' })),
  apply: vi.fn(async () => {
    throw new Error('FIGURE_STALE_REVISION: The figure changed since it was read.')
  }),
  snapshot: vi.fn(async () => 'iVBORw0KGgo=')
})

describe('figure MCP server', () => {
  it('lists the four figure tools with read-only hints on the readers', async () => {
    const client = await connect(handler())
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'apply_figure_operations',
      'read_figure',
      'read_figure_settings',
      'snapshot_figure'
    ])
    const readOnly = Object.fromEntries(
      tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])
    )
    expect(readOnly).toEqual({
      apply_figure_operations: false,
      read_figure: true,
      read_figure_settings: true,
      snapshot_figure: true
    })
  })

  it('returns JSON for reads, an image for snapshots and coded errors for refusals', async () => {
    const client = await connect(handler())
    const read = await client.callTool({
      name: 'read_figure',
      arguments: { path: 'artifact-version:p/s/f/v1' }
    })
    expect(read.content).toEqual([{ type: 'text', text: '{"revision":3}' }])

    const snapshot = await client.callTool({
      name: 'snapshot_figure',
      arguments: { path: 'artifact-version:p/s/f/v1' }
    })
    expect(snapshot.content).toEqual([
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }
    ])

    const refused = await client.callTool({
      name: 'apply_figure_operations',
      arguments: {
        path: 'artifact-version:p/s/f/v1',
        expectedRevision: 1,
        operations: [{ op: 'removeWidget', path: '/page1/graph1' }]
      }
    })
    expect(refused.isError).toBe(true)
    expect(JSON.parse((refused.content as { text: string }[])[0]!.text)).toEqual({
      error: { code: 'FIGURE_STALE_REVISION', message: 'The figure changed since it was read.' }
    })
  })

  it('hides unexpected failures behind a generic code', async () => {
    const failing = handler()
    failing.read.mockRejectedValueOnce(new Error('ENOENT /tmp/secret/path'))
    const client = await connect(failing)
    const result = await client.callTool({ name: 'read_figure', arguments: { path: 'x' } })
    expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toMatchObject({
      error: { code: 'FIGURE_FAILED' }
    })
  })
})
