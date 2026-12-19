import { describe, expect, it } from 'vitest'

import {
  figureOperationsSchema,
  isFigureFileName,
  MAX_FIGURE_OPERATIONS,
  summarizeFigureOperations,
  toEngineOperation,
  type FigureOperation
} from './index'

const parse = (operations: unknown): ReturnType<typeof figureOperationsSchema.safeParse> =>
  figureOperationsSchema.safeParse(operations)

describe('figure operation schema', () => {
  it('accepts each operation kind', () => {
    const result = parse([
      { op: 'setSetting', path: '/page1/graph1/xy1/PlotLine/width', text: '1.5pt' },
      { op: 'setSetting', path: '/page1/graph1/x/log', value: true },
      { op: 'setSetting', path: '/page1/graph1/xy1/xData', value: [1, 2, 3] },
      {
        op: 'addWidget',
        parent: '/page1/graph1',
        type: 'xy',
        name: 'curve2',
        settings: { xData: 'x' }
      },
      { op: 'removeWidget', path: '/page1/graph1/xy1' },
      { op: 'renameWidget', path: '/page1/graph1/xy1', name: 'floe1' },
      { op: 'moveWidget', path: '/page1/graph1/xy1', index: 0 },
      { op: 'setData', name: 'y', values: [0, 1.5, -2] }
    ])
    expect(result.success).toBe(true)
  })

  it('needs exactly one of value or text in setSetting', () => {
    expect(parse([{ op: 'setSetting', path: '/a' }]).success).toBe(false)
    expect(parse([{ op: 'setSetting', path: '/a', value: 1, text: '1' }]).success).toBe(false)
  })

  it('refuses unknown operations, widget types and extra fields', () => {
    expect(parse([{ op: 'exec', code: 'import os' }]).success).toBe(false)
    expect(parse([{ op: 'addWidget', parent: '/page1', type: 'function' }]).success).toBe(false)
    expect(parse([{ op: 'removeWidget', path: '/a', extra: 1 }]).success).toBe(false)
  })

  it('refuses relative paths, control characters and non-finite data', () => {
    expect(parse([{ op: 'removeWidget', path: 'page1/graph1' }]).success).toBe(false)
    expect(parse([{ op: 'removeWidget', path: '/page1\n/graph1' }]).success).toBe(false)
    expect(parse([{ op: 'setData', name: 'y', values: [1, Number.NaN] }]).success).toBe(false)
    expect(parse([{ op: 'renameWidget', path: '/a', name: '../x' }]).success).toBe(false)
  })

  it('needs one to the maximum number of operations', () => {
    expect(parse([]).success).toBe(false)
    const many = Array.from({ length: MAX_FIGURE_OPERATIONS + 1 }, () => ({
      op: 'removeWidget',
      path: '/a'
    }))
    expect(parse(many).success).toBe(false)
  })
})

describe('toEngineOperation', () => {
  it('maps each operation to the engine op names', () => {
    const ops: FigureOperation[] = [
      { op: 'setSetting', path: '/p/w', text: '2pt' },
      { op: 'setSetting', path: '/p/w', value: null },
      { op: 'addWidget', parent: '/page1', type: 'graph' },
      { op: 'addWidget', parent: '/page1', type: 'graph', name: 'g', autoAdd: false },
      { op: 'removeWidget', path: '/p' },
      { op: 'renameWidget', path: '/p', name: 'q' },
      { op: 'moveWidget', path: '/p', parent: '/r', index: 2 },
      { op: 'setData', name: 'y', values: [1] }
    ]
    expect(ops.map(toEngineOperation)).toEqual([
      { op: 'set', path: '/p/w', text: '2pt' },
      { op: 'set', path: '/p/w', value: null },
      { op: 'add', parent: '/page1', type: 'graph', autoadd: true },
      { op: 'add', parent: '/page1', type: 'graph', name: 'g', autoadd: false },
      { op: 'remove', path: '/p' },
      { op: 'rename', path: '/p', name: 'q' },
      { op: 'move', path: '/p', parent: '/r', index: 2 },
      { op: 'setData', name: 'y', values: [1] }
    ])
  })
})

describe('summarizeFigureOperations', () => {
  it('counts operations by kind', () => {
    expect(
      summarizeFigureOperations([
        { op: 'setSetting', path: '/a', text: '1' },
        { op: 'setSetting', path: '/b', text: '1' },
        { op: 'addWidget', parent: '/page1', type: 'label' }
      ])
    ).toBe('2 settings changed, 1 element added')
  })
})

describe('isFigureFileName', () => {
  it('matches .vsz names only', () => {
    expect(isFigureFileName('gfp.vsz')).toBe(true)
    expect(isFigureFileName('GFP.VSZ')).toBe(true)
    expect(isFigureFileName('gfp.vsz.txt')).toBe(false)
  })
})
