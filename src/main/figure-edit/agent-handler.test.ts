import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { createArtifactVersionLocator } from '../../shared/artifact-version-locator'
import { FigureAgentHandler } from './agent-handler'
import { FigureDocuments } from './documents'
import {
  createFakeFigureEngine,
  figureVersionService,
  type FakeFigureEngine
} from './fake-engine.test-support'

const context = { projectId: 'p', sessionId: 's', signal: new AbortController().signal }
const locator = (versionId = 'v1', sessionId = 's'): string =>
  createArtifactVersionLocator({
    projectId: 'p',
    appSessionId: sessionId,
    artifactId: 'f',
    versionId
  })
const setWidth = [{ op: 'setSetting', path: '/page1/graph1/xy1/PlotLine/width', text: '2pt' }]

const harness = (): {
  handler: FigureAgentHandler
  documents: FigureDocuments
  service: ReturnType<typeof figureVersionService>
  engines: FakeFigureEngine[]
} => {
  const service = figureVersionService()
  const engines: FakeFigureEngine[] = []
  const documents = new FigureDocuments({
    service: service as never,
    startEngine: () => {
      const engine = createFakeFigureEngine()
      engines.push(engine)
      return engine
    },
    makeTempDir: () => mkdtemp(join(tmpdir(), 'figure-agent-test-'))
  })
  let operation = 0
  const handler = new FigureAgentHandler(
    service as never,
    documents,
    () => `agent-op-${++operation}`
  )
  return { handler, documents, service, engines }
}

describe('FigureAgentHandler', () => {
  it('reads the figure structure with its revision', async () => {
    const { handler } = harness()
    const result = (await handler.read(context, { path: locator() })) as Record<string, unknown>
    expect(result).toMatchObject({
      basedOnVersionId: 'v1',
      unsavedUserEdits: false,
      datasets: [{ name: 'x', kind: 'Dataset1D', n: 81 }],
      widgets: { path: '/', children: [{ path: '/page1', type: 'page' }] }
    })
    expect(typeof result.revision).toBe('number')
  })

  it('refuses a figure from another session', async () => {
    const { handler } = harness()
    await expect(handler.read(context, { path: locator('v1', 'other') })).rejects.toThrow(
      /^FIGURE_TARGET_INVALID:/
    )
  })

  it('applies a batch and saves it as an agent version', async () => {
    const { handler, service } = harness()
    const read = (await handler.read(context, { path: locator() })) as { revision: number }
    const result = await handler.apply(context, {
      path: locator(),
      expectedRevision: read.revision,
      operations: setWidth,
      label: 'Thicker lines'
    })
    expect(result).toMatchObject({ saved: { status: 'saved', versionId: 'v2' }, canUndo: true })
    expect(service.saveBinaryEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: 'agent',
        summary: 'Thicker lines',
        expectedHeadVersionId: 'v1',
        operationId: 'agent-op-1',
        opCount: 1
      })
    )
  })

  it('edits the document the user has open, unsaved edits included', async () => {
    const { handler, documents, engines } = harness()
    const owner = {}
    const opened = await documents.attach(
      owner,
      { source: 'artifact', projectId: 'p', fileId: 'f' },
      'v1'
    )
    const userEdit = await documents.apply(
      opened.figureId,
      { kind: 'operations', operations: setWidth as never },
      { owner, actor: 'user' }
    )
    const read = (await handler.read(context, { path: locator() })) as {
      revision: number
      unsavedUserEdits: boolean
    }
    expect(read).toMatchObject({ revision: userEdit.revision, unsavedUserEdits: true })
    await handler.apply(context, {
      path: locator(),
      expectedRevision: read.revision,
      operations: setWidth
    })
    expect(engines).toHaveLength(1)
    expect(documents.isDirty(opened.figureId)).toBe(false)
  })

  it('refuses a stale revision so the agent reads again first', async () => {
    const { handler } = harness()
    const read = (await handler.read(context, { path: locator() })) as { revision: number }
    await handler.apply(context, {
      path: locator(),
      expectedRevision: read.revision,
      operations: setWidth
    })
    await expect(
      handler.apply(context, {
        path: locator(),
        expectedRevision: read.revision,
        operations: setWidth
      })
    ).rejects.toThrow(/^FIGURE_STALE_REVISION:/)
  })

  it('reports invalid operations by code', async () => {
    const { handler } = harness()
    const read = (await handler.read(context, { path: locator() })) as { revision: number }
    await expect(
      handler.apply(context, {
        path: locator(),
        expectedRevision: read.revision,
        operations: [{ op: 'exec', code: 'import os' }]
      })
    ).rejects.toThrow(/^FIGURE_INVALID_OPERATIONS:/)
  })

  it('leaves the edit unsaved when the file has a newer version from elsewhere', async () => {
    const { handler, service } = harness()
    const read = (await handler.read(context, { path: locator() })) as { revision: number }
    service.saveBinaryEdit.mockResolvedValueOnce({
      kind: 'conflict',
      expectedHeadVersionId: 'v1',
      actualHead: { id: 'v7' }
    })
    const result = await handler.apply(context, {
      path: locator(),
      expectedRevision: read.revision,
      operations: setWidth
    })
    expect(result).toMatchObject({ saved: { status: 'not-saved' } })
  })

  it('lists widget settings and takes a snapshot', async () => {
    const { handler } = harness()
    await expect(
      handler.settings(context, { path: locator(), widgetPath: '/page1/graph1/xy1' })
    ).resolves.toMatchObject({ type: 'xy', settings: [{ name: 'xData', text: 'x' }] })
    await expect(handler.snapshot(context, { path: locator() })).resolves.toBe('iVBORw0KGgo=')
  })
})
