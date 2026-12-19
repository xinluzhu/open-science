import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import type { FigureEditChangedEvent } from '../../shared/figure-edit'
import { FigureDocuments, FigureEditError } from './documents'
import {
  createFakeFigureEngine,
  figureVersionService,
  type FakeFigureEngine
} from './fake-engine.test-support'

const identity = { source: 'artifact', projectId: 'p', fileId: 'f' } as const
const setWidth = [
  { op: 'setSetting' as const, path: '/page1/graph1/xy1/PlotLine/width', text: '2pt' }
]

const harness = (
  options: { maxOpen?: number; files?: Parameters<typeof figureVersionService>[0] } = {}
): {
  documents: FigureDocuments
  service: ReturnType<typeof figureVersionService>
  engines: FakeFigureEngine[]
  events: FigureEditChangedEvent[]
  clock: { now: number }
} => {
  const service = figureVersionService(options.files)
  const engines: FakeFigureEngine[] = []
  const events: FigureEditChangedEvent[] = []
  const clock = { now: 1_000 }
  const documents = new FigureDocuments({
    service: service as never,
    startEngine: () => {
      const engine = createFakeFigureEngine()
      engines.push(engine)
      return engine
    },
    onChanged: (event) => events.push(event),
    maxOpen: options.maxOpen,
    idleMs: 1_000,
    now: () => clock.now,
    makeTempDir: () => mkdtemp(join(tmpdir(), 'figure-documents-test-'))
  })
  return { documents, service, engines, events, clock }
}

describe('FigureDocuments', () => {
  it('opens a version in an engine and renders its first page', async () => {
    const { documents, engines } = harness()
    const owner = {}
    const view = await documents.attach(owner, identity, 'v1')
    expect(view).toMatchObject({
      name: 'gfp.vsz',
      basedOnVersionId: 'v1',
      dirty: false,
      page: 0,
      pageMm: [120, 70]
    })
    expect(view.boxes[0]).toMatchObject({ path: '/page1/graph1', boxMm: [16, 12, 116, 54] })
    expect(engines).toHaveLength(1)
    expect(engines[0]!.calls.map((call) => call.method)).toEqual(['open', 'render'])
  })

  it('refuses files that are not .vsz', async () => {
    const { documents } = harness({ files: { v1: { name: 'data.csv', text: 'a,b' } } })
    await expect(documents.attach({}, identity, 'v1')).rejects.toMatchObject({
      code: 'LOAD_FAILED'
    })
  })

  it('shares one engine between the editor and the agent for the same file', async () => {
    const { documents, engines } = harness()
    const view = await documents.attach({}, identity, 'v1')
    expect(await documents.forAgent(identity, 'v1')).toBe(view.figureId)
    expect(engines).toHaveLength(1)
  })

  it('applies a batch as one step, marks the figure dirty and tells listeners', async () => {
    const { documents, engines, events } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    const view = await documents.apply(
      opened.figureId,
      { kind: 'operations', operations: setWidth },
      { owner, actor: 'user' }
    )
    expect(view).toMatchObject({ dirty: true, canUndo: true, lastActor: 'user' })
    expect(view.revision).toBeGreaterThan(opened.revision)
    const apply = engines[0]!.calls.find((call) => call.method === 'apply')
    expect(apply?.params).toEqual({
      ops: [{ op: 'set', path: '/page1/graph1/xy1/PlotLine/width', text: '2pt' }],
      label: '1 setting changed'
    })
    expect(events).toEqual([
      {
        figureId: opened.figureId,
        identity,
        revision: view.revision,
        actor: 'user',
        savedVersionId: null
      }
    ])
  })

  it('refuses invalid operations before they reach the engine', async () => {
    const { documents, engines } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    await expect(
      documents.apply(
        opened.figureId,
        { kind: 'operations', operations: [{ op: 'exec' }] as never },
        { owner, actor: 'user' }
      )
    ).rejects.toMatchObject({ code: 'INVALID_OPERATIONS' })
    expect(engines[0]!.calls.some((call) => call.method === 'apply')).toBe(false)
  })

  it('refuses a stale revision', async () => {
    const { documents } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    await documents.apply(
      opened.figureId,
      { kind: 'operations', operations: setWidth },
      { owner, actor: 'user' }
    )
    await expect(
      documents.apply(
        opened.figureId,
        { kind: 'operations', operations: setWidth },
        { actor: 'agent', expectedRevision: opened.revision }
      )
    ).rejects.toMatchObject({ code: 'STALE_REVISION' })
  })

  it('undoes and redoes, and reports nothing to undo', async () => {
    const { documents } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    await expect(
      documents.apply(opened.figureId, { kind: 'undo' }, { owner, actor: 'user' })
    ).rejects.toMatchObject({ code: 'NOTHING_TO_UNDO' })
    await documents.apply(
      opened.figureId,
      { kind: 'operations', operations: setWidth },
      { owner, actor: 'user' }
    )
    const undone = await documents.apply(
      opened.figureId,
      { kind: 'undo' },
      { owner, actor: 'user' }
    )
    expect(undone).toMatchObject({ canUndo: false, canRedo: true })
    const redone = await documents.apply(
      opened.figureId,
      { kind: 'redo' },
      { owner, actor: 'user' }
    )
    expect(redone).toMatchObject({ canUndo: true, canRedo: false })
  })

  it('only lets the surface that opened a figure edit it', async () => {
    const { documents } = harness()
    const opened = await documents.attach({}, identity, 'v1')
    await expect(
      documents.apply(opened.figureId, { kind: 'undo' }, { owner: {}, actor: 'user' })
    ).rejects.toMatchObject({ code: 'FIGURE_NOT_OPEN' })
  })

  it('saves the engine document as a new version and clears dirty', async () => {
    const { documents, service, events } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    await documents.apply(
      opened.figureId,
      { kind: 'operations', operations: setWidth },
      { owner, actor: 'user' }
    )
    const result = await documents.save(opened.figureId, {
      owner,
      actor: 'user',
      expectedHeadVersionId: 'v1',
      operationId: 'op-1',
      summary: 'Edited in the figure editor'
    })
    expect(result).toMatchObject({ kind: 'created', headVersionId: 'v2' })
    const request = service.saveBinaryEdit.mock.calls[0]![0] as Record<string, unknown>
    expect(request).toMatchObject({
      ...identity,
      basedOnVersionId: 'v1',
      expectedHeadVersionId: 'v1',
      operationId: 'op-1',
      actor: 'user',
      opCount: 1
    })
    expect(new TextDecoder().decode(request.content as Uint8Array)).toMatch(/^saved revision/)
    expect(documents.isDirty(opened.figureId)).toBe(false)
    expect(documents.basedOnVersionOf(opened.figureId)).toBe('v2')
    expect(events.at(-1)).toMatchObject({ savedVersionId: 'v2', actor: 'user' })
  })

  it('keeps the figure dirty when the save conflicts', async () => {
    const { documents, service } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    await documents.apply(
      opened.figureId,
      { kind: 'operations', operations: setWidth },
      { owner, actor: 'user' }
    )
    service.head.current = 'v9'
    const result = await documents.save(opened.figureId, {
      owner,
      actor: 'user',
      expectedHeadVersionId: 'v1',
      operationId: 'op-1',
      summary: 'x'
    })
    expect(result.kind).toBe('conflict')
    expect(documents.isDirty(opened.figureId)).toBe(true)
    expect(documents.basedOnVersionOf(opened.figureId)).toBe('v1')
  })

  it('reloads a clean figure when another version is opened, and keeps unsaved edits', async () => {
    const { documents, engines } = harness({
      files: { v1: { name: 'gfp.vsz', text: 'one' }, v2: { name: 'gfp.vsz', text: 'two' } }
    })
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    const reloaded = await documents.attach(owner, identity, 'v2')
    expect(reloaded).toMatchObject({ figureId: opened.figureId, basedOnVersionId: 'v2' })
    await documents.apply(
      opened.figureId,
      { kind: 'operations', operations: setWidth },
      { owner, actor: 'user' }
    )
    const kept = await documents.attach(owner, identity, 'v1')
    expect(kept).toMatchObject({ basedOnVersionId: 'v2', dirty: true })
    expect(engines).toHaveLength(1)
  })

  it('closes idle clean figures that nobody shows', async () => {
    const { documents, engines, clock } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    documents.release(owner, opened.figureId)
    clock.now += 2_000
    await documents.sweep()
    expect(engines[0]!.alive).toBe(false)
    await expect(documents.renderView(opened.figureId, {})).rejects.toMatchObject({
      code: 'FIGURE_NOT_OPEN'
    })
  })

  it('keeps idle figures with unsaved edits', async () => {
    const { documents, engines, clock } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    await documents.apply(
      opened.figureId,
      { kind: 'operations', operations: setWidth },
      { owner, actor: 'user' }
    )
    documents.releaseOwner(owner)
    clock.now += 2_000
    await documents.sweep()
    expect(engines[0]!.alive).toBe(true)
  })

  it('refuses to open another file when every open figure is shown', async () => {
    const { documents, engines } = harness({ maxOpen: 1 })
    await documents.attach({}, identity, 'v1')
    await expect(documents.attach({}, { ...identity, fileId: 'g' }, 'v1')).rejects.toMatchObject({
      code: 'TOO_MANY_OPEN'
    })
    expect(engines).toHaveLength(1)
    expect(engines[0]!.alive).toBe(true)
  })

  it('evicts a released clean figure to open another file', async () => {
    const { documents, engines } = harness({ maxOpen: 1 })
    const owner = {}
    const first = await documents.attach(owner, identity, 'v1')
    documents.release(owner, first.figureId)
    await documents.attach({}, { ...identity, fileId: 'g' }, 'v1')
    expect(engines).toHaveLength(2)
    expect(engines[0]!.alive).toBe(false)
  })

  it('drops a figure whose engine stopped, so the next open starts a new one', async () => {
    const { documents, engines } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    engines[0]!.fail('render', 'engine_exited')
    await expect(documents.renderView(opened.figureId, { owner })).rejects.toBeInstanceOf(
      FigureEditError
    )
    const reopened = await documents.attach(owner, identity, 'v1')
    expect(reopened.figureId).not.toBe(opened.figureId)
    expect(engines).toHaveLength(2)
  })

  it('maps engine errors to figure editor codes', async () => {
    const { documents, engines } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    engines[0]!.fail('apply', 'not_found')
    await expect(
      documents.apply(
        opened.figureId,
        { kind: 'operations', operations: setWidth },
        { owner, actor: 'user' }
      )
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    engines[0]!.fail('apply', 'invalid_value')
    await expect(
      documents.apply(
        opened.figureId,
        { kind: 'operations', operations: setWidth },
        { owner, actor: 'user' }
      )
    ).rejects.toMatchObject({ code: 'OPERATION_REJECTED' })
  })

  it('refuses an unsafe document and closes its engine', async () => {
    const engine = createFakeFigureEngine()
    engine.fail('open', 'unsafe_document')
    const custom = new FigureDocuments({
      service: figureVersionService() as never,
      startEngine: () => engine,
      makeTempDir: () => mkdtemp(join(tmpdir(), 'figure-documents-test-'))
    })
    await expect(custom.attach({}, identity, 'v1')).rejects.toMatchObject({
      code: 'UNSAFE_DOCUMENT'
    })
    expect(engine.close).toHaveBeenCalled()
    expect(custom.liveFigureOf(identity)).toBeUndefined()
  })

  it('inspects hits, schemas and the outline', async () => {
    const { documents } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    await expect(
      documents.inspect({ figureId: opened.figureId, kind: 'hit', xMm: 100, yMm: 20 }, owner)
    ).resolves.toEqual({ kind: 'hit', hit: { path: '/page1/graph1/key1', type: 'key' } })
    const schema = await documents.inspect(
      { figureId: opened.figureId, kind: 'schema', path: '/page1/graph1/xy1' },
      owner
    )
    expect(schema).toMatchObject({
      kind: 'schema',
      schema: { type: 'xy', settings: [{ path: 'xData', text: 'x' }] }
    })
    const outline = await documents.inspect({ figureId: opened.figureId, kind: 'outline' }, owner)
    expect(outline).toMatchObject({
      kind: 'outline',
      outline: { datasets: [{ name: 'x', n: 81 }], pagesMm: [[120, 70]] }
    })
  })

  it('runs one engine call at a time per figure', async () => {
    const { documents, engines } = harness()
    const owner = {}
    const opened = await documents.attach(owner, identity, 'v1')
    const engine = engines[0]!
    let active = 0
    let peak = 0
    const original = engine.call.bind(engine)
    engine.call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      try {
        return await original(method, params)
      } finally {
        active -= 1
      }
    }) as never
    await Promise.all([
      documents.apply(
        opened.figureId,
        { kind: 'operations', operations: setWidth },
        { owner, actor: 'user' }
      ),
      documents.renderView(opened.figureId, { owner }),
      documents.apply(
        opened.figureId,
        { kind: 'operations', operations: setWidth },
        { actor: 'agent' }
      )
    ])
    expect(peak).toBe(1)
  })
})
