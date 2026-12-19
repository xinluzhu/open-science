import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { McpServer as ModelContextProtocolServer } from '@modelcontextprotocol/sdk/server/mcp.js'

import { installToolErrorRecovery } from '../../shared/tool-error-recovery'
import {
  applyFigureOperationsInput,
  readFigureInput,
  readFigureSettingsInput,
  snapshotFigureInput,
  type ApplyFigureOperationsInput,
  type ReadFigureInput,
  type ReadFigureSettingsInput,
  type SnapshotFigureInput
} from './agent-tools'

const FIGURE_MCP_SERVER_NAME = 'open-science-figure'

type FigureMcpHandler = Readonly<{
  read: (input: ReadFigureInput, signal: AbortSignal) => Promise<object>
  settings: (input: ReadFigureSettingsInput, signal: AbortSignal) => Promise<object>
  apply: (input: ApplyFigureOperationsInput, signal: AbortSignal) => Promise<object>
  snapshot: (input: SnapshotFigureInput, signal: AbortSignal) => Promise<string>
}>

const READ_FIGURE_DESCRIPTION =
  'Read the current state of a Veusz figure (.vsz) that is open in the figure editor or that the user referenced: its widget tree (pages, grids, graphs, axes, xy curves, keys, labels, lines, rectangles), its datasets and its revision. The user may have edited it since you last looked, so call this before every apply_figure_operations.'

const READ_FIGURE_SETTINGS_DESCRIPTION =
  'List the settings of one widget of a figure, with each setting path, type, current value as text and, for choice settings, the allowed values. Use the paths it returns in setSetting operations.'

const APPLY_FIGURE_OPERATIONS_DESCRIPTION = [
  'Edit a figure. The batch applies at once in the editor the user has open, as one undo step, and is saved as a new version. Pass expectedRevision from read_figure; a stale revision is refused.',
  'Operations:',
  '{"op":"setSetting","path":"/page1/graph1/xy1/PlotLine/width","text":"1.5pt"} (text is parsed as in the Veusz editor; or give "value" as JSON),',
  '{"op":"addWidget","parent":"/page1/graph1","type":"xy","name":"curve2","settings":{"xData":"x","yData":"y2"}} (types: page, grid, graph, axis, xy, key, label, line, rect; a new graph gets x and y axes unless "autoAdd":false),',
  '{"op":"removeWidget","path":"..."}, {"op":"renameWidget","path":"...","name":"..."}, {"op":"moveWidget","path":"...","parent":"...","index":0},',
  '{"op":"setData","name":"y2","values":[1,2,3]}.',
  'Step lines: setSetting PlotLine/steps to left, centre or right. Log axes: setSetting /page1/graph1/x/log to true.'
].join(' ')

const SNAPSHOT_FIGURE_DESCRIPTION =
  'Render one page of a figure as a PNG so you can check how it looks after an edit.'

const KNOWN_ERROR = /^(FIGURE_[A-Z_]+):\s*(.+)$/

const failure = (error: unknown): CallToolResult => {
  const known = KNOWN_ERROR.exec(error instanceof Error ? error.message : '')
  const detail = known
    ? { code: known[1], message: known[2] }
    : { code: 'FIGURE_FAILED', message: 'The figure could not be read or edited. Retry once.' }
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: detail }) }] }
}

const respond = async (run: () => Promise<object>): Promise<CallToolResult> => {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await run()) }] }
  } catch (error) {
    return failure(error)
  }
}

const respondImage = async (run: () => Promise<string>): Promise<CallToolResult> => {
  try {
    return { content: [{ type: 'image', data: await run(), mimeType: 'image/png' }] }
  } catch (error) {
    return failure(error)
  }
}

const createFigureMcpServer = (handler: FigureMcpHandler): ModelContextProtocolServer => {
  const server = installToolErrorRecovery(
    new ModelContextProtocolServer({ name: FIGURE_MCP_SERVER_NAME, version: '1.0.0' })
  )
  server.registerTool(
    'read_figure',
    {
      title: 'Read figure',
      description: READ_FIGURE_DESCRIPTION,
      inputSchema: readFigureInput,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    (input, extra) => respond(() => handler.read(input, extra.signal))
  )
  server.registerTool(
    'read_figure_settings',
    {
      title: 'Read figure widget settings',
      description: READ_FIGURE_SETTINGS_DESCRIPTION,
      inputSchema: readFigureSettingsInput,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    (input, extra) => respond(() => handler.settings(input, extra.signal))
  )
  server.registerTool(
    'apply_figure_operations',
    {
      title: 'Edit figure',
      description: APPLY_FIGURE_OPERATIONS_DESCRIPTION,
      inputSchema: applyFigureOperationsInput,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    (input, extra) => respond(() => handler.apply(input, extra.signal))
  )
  server.registerTool(
    'snapshot_figure',
    {
      title: 'Snapshot figure',
      description: SNAPSHOT_FIGURE_DESCRIPTION,
      inputSchema: snapshotFigureInput,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
    },
    (input, extra) => respondImage(() => handler.snapshot(input, extra.signal))
  )
  return server
}

export {
  APPLY_FIGURE_OPERATIONS_DESCRIPTION,
  createFigureMcpServer,
  FIGURE_MCP_SERVER_NAME,
  READ_FIGURE_DESCRIPTION,
  READ_FIGURE_SETTINGS_DESCRIPTION,
  SNAPSHOT_FIGURE_DESCRIPTION
}
export type { FigureMcpHandler }
