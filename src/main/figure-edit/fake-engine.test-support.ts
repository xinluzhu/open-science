import { writeFile } from 'node:fs/promises'

import { vi } from 'vitest'

import { FigureEngineError } from './engine-process'
import type { FigureEngine } from './documents'

// A stand-in for veusz-engine: it keeps a revision counter and an undo depth, records the calls,
// and answers the methods the figure store uses.
export type FakeFigureEngine = FigureEngine & {
  calls: { method: string; params: Record<string, unknown> }[]
  fail(method: string, code: ConstructorParameters<typeof FigureEngineError>[0]): void
  die(): void
}

export const createFakeFigureEngine = (): FakeFigureEngine => {
  let revision = 1
  let undo = 0
  let redo = 0
  let alive = true
  const failures = new Map<string, ConstructorParameters<typeof FigureEngineError>[0]>()
  const calls: FakeFigureEngine['calls'] = []
  const state = (): object => ({ revision, can_undo: undo > 0, can_redo: redo > 0, pages: 1 })
  const engine: FakeFigureEngine = {
    calls,
    get alive() {
      return alive
    },
    fail: (method, code) => {
      failures.set(method, code)
    },
    die: () => {
      alive = false
    },
    close: vi.fn(async () => {
      alive = false
    }),
    call: (async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params })
      if (!alive) throw new FigureEngineError('engine_exited', 'stopped')
      const failure = failures.get(method)
      if (failure) {
        failures.delete(method)
        if (failure === 'engine_exited') alive = false
        throw new FigureEngineError(failure, `${method} failed`)
      }
      switch (method) {
        case 'open':
          revision += 1
          undo = 0
          redo = 0
          return state()
        case 'apply':
          revision += 1
          undo += 1
          redo = 0
          return { results: [], ...state() }
        case 'undo':
          if (!undo) throw new FigureEngineError('nothing_to_undo', 'Nothing to undo')
          revision += 1
          undo -= 1
          redo += 1
          return state()
        case 'redo':
          revision += 1
          undo += 1
          redo -= 1
          return state()
        case 'render':
          return {
            page: params.page ?? 0,
            page_mm: [120, 70],
            svg: `<svg data-revision="${revision}"/>`,
            boxes: [
              {
                path: '/page1/graph1',
                type: 'graph',
                layer: 0,
                area_mm: [0, 0, 120, 70],
                box_mm: [16, 12, 116, 54],
                handles: [{ kind: 'ControlMarginBox', mm: [16, 12, 116, 54] }]
              }
            ],
            ...state()
          }
        case 'outline':
          return {
            tree: {
              path: '/',
              type: 'document',
              name: '',
              children: [{ path: '/page1', type: 'page', name: 'page1', children: [] }]
            },
            datasets: [{ name: 'x', kind: 'Dataset1D', n: 81 }],
            pages_mm: [[120, 70]],
            ...state()
          }
        case 'schema':
          return {
            path: params.path,
            type: 'xy',
            settings: [
              {
                path: 'xData',
                type: 'DatasetExtended',
                label: 'X data',
                descr: '',
                text: 'x',
                value: 'x',
                reference: false
              }
            ],
            groups: []
          }
        case 'hit':
          return { path: '/page1/graph1/key1', type: 'key' }
        case 'save':
          await writeFile(String(params.path), `saved revision ${revision}\n`)
          return { path: params.path, bytes: 10, ...state() }
        case 'snapshot':
          return { png_base64: 'iVBORw0KGgo=', ...state() }
        default:
          throw new FigureEngineError('bad_request', `Unknown method ${method}`)
      }
    }) as FigureEngine['call']
  }
  return engine
}

export const figureVersionService = (
  files: Record<string, { name: string; text: string }> = {
    v1: { name: 'gfp.vsz', text: 'vsz v1' }
  }
): {
  openVersion: ReturnType<typeof vi.fn>
  saveBinaryEdit: ReturnType<typeof vi.fn>
  inspect: ReturnType<typeof vi.fn>
  head: { current: string }
} => {
  const head = { current: 'v1' }
  let saved = 0
  return {
    head,
    openVersion: vi.fn(async (_identity: unknown, versionId: string) => {
      const file = files[versionId]
      if (!file) throw new Error(`no version ${versionId}`)
      const bytes = new TextEncoder().encode(file.text)
      return {
        size: bytes.byteLength,
        logicalFile: { displayName: file.name },
        readRange: async (begin: number, end: number) => bytes.slice(begin, end),
        verifyUnchanged: async () => undefined,
        close: async () => undefined
      }
    }),
    saveBinaryEdit: vi.fn(async (request: { expectedHeadVersionId: string }) => {
      if (request.expectedHeadVersionId !== head.current) {
        return {
          kind: 'conflict',
          expectedHeadVersionId: request.expectedHeadVersionId,
          actualHead: { id: head.current }
        }
      }
      saved += 1
      head.current = `v${1 + saved}`
      return {
        kind: 'created',
        version: { id: head.current },
        headVersionId: head.current,
        replayed: false
      }
    }),
    inspect: vi.fn(async () => ({ headVersionId: head.current }))
  }
}
