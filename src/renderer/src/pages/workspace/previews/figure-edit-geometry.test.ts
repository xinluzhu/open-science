import { describe, expect, it } from 'vitest'

import type { FigureBox } from '../../../../../shared/figure-edit'
import {
  dragKindsFor,
  draggedBox,
  keyPlacementOperations,
  labelMoveOperations,
  marginOperations,
  resizeBox
} from './figure-edit-geometry'

const box = (type: string, boxMm: FigureBox['boxMm'], handle = 'ControlMarginBox'): FigureBox => ({
  path: `/page1/${type}1`,
  type,
  layer: 0,
  areaMm: [0, 0, 100, 50],
  boxMm,
  handles: [{ kind: handle, mm: boxMm }]
})

describe('figure edit geometry', () => {
  it('moves a box or one of its edges', () => {
    expect(draggedBox([10, 10, 30, 20], 'move', 5, -2)).toEqual([15, 8, 35, 18])
    expect(draggedBox([10, 10, 30, 20], 'left', 4, 99)).toEqual([14, 10, 30, 20])
    expect(draggedBox([10, 10, 30, 20], 'bottom', 99, 3)).toEqual([10, 10, 30, 23])
  })

  it('keeps opposite edges apart', () => {
    expect(resizeBox([10, 10, 30, 20], 'left', 50)).toEqual([25, 10, 30, 20])
    expect(resizeBox([10, 10, 30, 20], 'top', -50, 5)).toEqual([10, -40, 30, 20])
  })

  it('offers move for keys and labels and edges for graphs', () => {
    expect(dragKindsFor(box('key', [60, 5, 90, 15], 'ControlKey'))).toEqual(['move'])
    expect(dragKindsFor(box('label', [10, 5, 20, 9], 'ControlMovableBox'))).toEqual(['move'])
    expect(dragKindsFor(box('graph', [12, 4, 96, 40]))).toEqual(['left', 'right', 'top', 'bottom'])
    expect(dragKindsFor(box('xy', null))).toEqual([])
  })

  it('places a key by its left and bottom edges as fractions of its area', () => {
    expect(
      keyPlacementOperations('/page1/graph1/key1', [10, 10, 110, 60], [60, 20, 90, 30])
    ).toEqual([
      { op: 'setSetting', path: '/page1/graph1/key1/horzPosn', value: 'manual' },
      { op: 'setSetting', path: '/page1/graph1/key1/vertPosn', value: 'manual' },
      { op: 'setSetting', path: '/page1/graph1/key1/horzManual', value: 0.5 },
      { op: 'setSetting', path: '/page1/graph1/key1/vertManual', value: 0.6 }
    ])
  })

  it('moves a relative label anchor by the drag distance, y counted from the bottom', () => {
    expect(labelMoveOperations('/page1/label1', [0, 0, 100, 50], 0, [0.2], [0.5], 10, 5)).toEqual([
      { op: 'setSetting', path: '/page1/label1/xPos', value: [0.3] },
      { op: 'setSetting', path: '/page1/label1/yPos', value: [0.4] }
    ])
    expect(
      labelMoveOperations('/page1/label1', [0, 0, 100, 50], 2, [0.2], [0.5], 1, 1)
    ).toBeUndefined()
  })

  it('turns a graph box into margins inside its area', () => {
    expect(marginOperations('/page1/graph1', [0, 0, 120, 70], [16, 12, 116.004, 54])).toEqual([
      { op: 'setSetting', path: '/page1/graph1/leftMargin', text: '16mm' },
      { op: 'setSetting', path: '/page1/graph1/rightMargin', text: '4mm' },
      { op: 'setSetting', path: '/page1/graph1/topMargin', text: '12mm' },
      { op: 'setSetting', path: '/page1/graph1/bottomMargin', text: '16mm' }
    ])
  })
})
