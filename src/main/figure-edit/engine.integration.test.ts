import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { FigureDocuments } from './documents'
import { FigureEngineProcess } from './engine-process'
import { figureEngineEnvironment, type FigureEngineLaunch } from './engine-runtime'
import { figureVersionService } from './fake-engine.test-support'

// Runs the real veusz-engine. Set OPEN_SCIENCE_VEUSZ_PYTHON to a Python that can import veusz,
// such as <data root>/runtime/envs/veusz-engine/python.exe on Windows.
const python = process.env.OPEN_SCIENCE_VEUSZ_PYTHON

const launch = (): FigureEngineLaunch => {
  const prefix = process.platform === 'win32' ? dirname(python!) : dirname(dirname(python!))
  return {
    command: python!,
    args: ['-I', '-B', resolve('resources/veusz-engine/veusz_engine.py')],
    env: figureEngineEnvironment(prefix)
  }
}

const dirs: string[] = []
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'figure-engine-it-'))
  dirs.push(dir)
  return dir
}

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

// One graph with one step curve, written by the engine itself.
const buildFigure = async (): Promise<string> => {
  const engine = new FigureEngineProcess(launch())
  try {
    await engine.call('new', { page_mm: [120, 70] })
    await engine.call('apply', {
      ops: [
        { op: 'setData', name: 'x', values: [1, 10, 100, 1000] },
        { op: 'setData', name: 'y', values: [0, 5, 3, 1] },
        { op: 'add', parent: '/page1', type: 'graph', name: 'graph1', autoadd: true },
        {
          op: 'add',
          parent: '/page1/graph1',
          type: 'xy',
          name: 'xy1',
          settings: { xData: 'x', yData: 'y' }
        },
        { op: 'set', path: '/page1/graph1/x/log', value: true },
        { op: 'set', path: '/page1/graph1/xy1/PlotLine/steps', value: 'left' },
        { op: 'add', parent: '/page1/graph1', type: 'key', name: 'key1' }
      ]
    })
    const path = join(await tempDir(), 'built.vsz')
    await engine.call('save', { path })
    return await readFile(path, 'utf8')
  } finally {
    await engine.close()
  }
}

describe.skipIf(!python)('veusz-engine through FigureDocuments', () => {
  it('opens, edits, undoes and saves a real figure', { timeout: 120_000 }, async () => {
    const text = await buildFigure()
    const service = figureVersionService({ v1: { name: 'gfp.vsz', text } })
    const documents = new FigureDocuments({
      service: service as never,
      startEngine: () => new FigureEngineProcess(launch()),
      makeTempDir: tempDir
    })
    try {
      const owner = {}
      const identity = { source: 'artifact', projectId: 'p', fileId: 'f' } as const
      const opened = await documents.attach(owner, identity, 'v1')
      expect(opened.svg).toContain('<svg')
      expect(opened.pageMm[0]).toBeCloseTo(120, 0)
      expect(opened.boxes.some((box) => box.path === '/page1/graph1/key1')).toBe(true)

      const edited = await documents.apply(
        opened.figureId,
        {
          kind: 'operations',
          operations: [{ op: 'setSetting', path: '/page1/graph1/xy1/PlotLine/width', text: '2pt' }]
        },
        { owner, actor: 'user' }
      )
      expect(edited).toMatchObject({ dirty: true, canUndo: true })

      const undone = await documents.apply(
        opened.figureId,
        { kind: 'undo' },
        { owner, actor: 'user' }
      )
      expect(undone.canRedo).toBe(true)
      await documents.apply(opened.figureId, { kind: 'redo' }, { owner, actor: 'user' })

      const key = opened.boxes.find((box) => box.path === '/page1/graph1/key1')!
      const box = key.boxMm ?? key.areaMm
      const hit = await documents.inspect(
        {
          figureId: opened.figureId,
          kind: 'hit',
          xMm: box[0] + (box[2] - box[0]) * 0.75,
          yMm: (box[1] + box[3]) / 2
        },
        owner
      )
      expect(hit).toEqual({ kind: 'hit', hit: { path: '/page1/graph1/key1', type: 'key' } })

      const saved = await documents.save(opened.figureId, {
        owner,
        actor: 'user',
        expectedHeadVersionId: 'v1',
        operationId: 'op-1',
        summary: 'Edited in the figure editor'
      })
      expect(saved.kind).toBe('created')
      const request = service.saveBinaryEdit.mock.calls[0]![0] as { content: Uint8Array }
      expect(new TextDecoder().decode(request.content)).toContain("Set('PlotLine/width', '2pt')")
    } finally {
      await documents.shutdown()
    }
  })
})
