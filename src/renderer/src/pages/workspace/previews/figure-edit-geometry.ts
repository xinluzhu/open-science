import type { FigureBox, FigureOperation } from '../../../../../shared/figure-edit'

// Page geometry for the figure editor. The engine reports boxes in millimetres from the page's
// top-left corner; the surface draws the page at a chosen width in CSS pixels.

export type Box = [number, number, number, number]

export type DragKind = 'move' | 'left' | 'right' | 'top' | 'bottom'

export const boxOf = (box: FigureBox): Box => box.boxMm ?? box.areaMm

export const boxWidth = (box: Box): number => box[2] - box[0]
export const boxHeight = (box: Box): number => box[3] - box[1]

export const translateBox = (box: Box, dx: number, dy: number): Box => [
  box[0] + dx,
  box[1] + dy,
  box[2] + dx,
  box[3] + dy
]

// Moves one edge, keeping at least `minimum` millimetres between opposite edges.
export const resizeBox = (
  box: Box,
  edge: Exclude<DragKind, 'move'>,
  delta: number,
  minimum = 5
): Box => {
  const [x0, y0, x1, y1] = box
  switch (edge) {
    case 'left':
      return [Math.min(x0 + delta, x1 - minimum), y0, x1, y1]
    case 'right':
      return [x0, y0, Math.max(x1 + delta, x0 + minimum), y1]
    case 'top':
      return [x0, Math.min(y0 + delta, y1 - minimum), x1, y1]
    case 'bottom':
      return [x0, y0, x1, Math.max(y1 + delta, y0 + minimum)]
  }
}

export const draggedBox = (box: Box, kind: DragKind, dx: number, dy: number): Box =>
  kind === 'move'
    ? translateBox(box, dx, dy)
    : resizeBox(box, kind, kind === 'left' || kind === 'right' ? dx : dy)

// Which element types the surface can drag, and how.
export const dragKindsFor = (box: FigureBox): readonly DragKind[] => {
  if (!box.boxMm) return []
  if (box.type === 'key' || box.type === 'label') return ['move']
  if (
    (box.type === 'graph' || box.type === 'grid') &&
    box.handles.some((handle) => handle.kind === 'ControlMarginBox')
  )
    return ['left', 'right', 'top', 'bottom']
  return []
}

const round = (value: number, digits: number): number => {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

const fraction = (value: number): number => round(value, 4)

// A key placed by hand: Veusz keeps the left edge and the bottom edge as fractions of the area the
// key is drawn in (veusz/widgets/key.py, _GraphControlKey.updateWidget).
export const keyPlacementOperations = (path: string, area: Box, box: Box): FigureOperation[] => [
  { op: 'setSetting', path: `${path}/horzPosn`, value: 'manual' },
  { op: 'setSetting', path: `${path}/vertPosn`, value: 'manual' },
  {
    op: 'setSetting',
    path: `${path}/horzManual`,
    value: fraction((box[0] - area[0]) / boxWidth(area))
  },
  {
    op: 'setSetting',
    path: `${path}/vertManual`,
    value: fraction((area[3] - box[3]) / boxHeight(area))
  }
]

// A label with relative positioning keeps its anchor as fractions of its area, y counted from the
// bottom (veusz/widgets/textlabel.py, _getPlotterCoords). Moving the text box by (dx, dy) moves the
// anchor by the same amount.
export const labelMoveOperations = (
  path: string,
  area: Box,
  index: number,
  xPos: readonly number[],
  yPos: readonly number[],
  dx: number,
  dy: number
): FigureOperation[] | undefined => {
  if (index >= xPos.length || index >= yPos.length) return undefined
  const nextX = [...xPos]
  const nextY = [...yPos]
  nextX[index] = fraction(xPos[index]! + dx / boxWidth(area))
  nextY[index] = fraction(yPos[index]! - dy / boxHeight(area))
  return [
    { op: 'setSetting', path: `${path}/xPos`, value: nextX },
    { op: 'setSetting', path: `${path}/yPos`, value: nextY }
  ]
}

// A graph or grid sits inside its area at four margins measured from the area's edges.
export const marginOperations = (path: string, area: Box, box: Box): FigureOperation[] => {
  const margin = (value: number): string => `${round(Math.max(0, value), 2)}mm`
  return [
    { op: 'setSetting', path: `${path}/leftMargin`, text: margin(box[0] - area[0]) },
    { op: 'setSetting', path: `${path}/rightMargin`, text: margin(area[2] - box[2]) },
    { op: 'setSetting', path: `${path}/topMargin`, text: margin(box[1] - area[1]) },
    { op: 'setSetting', path: `${path}/bottomMargin`, text: margin(area[3] - box[3]) }
  ]
}

// The boxes of one widget, in the order the engine reported them (a label has one per position).
export const boxesOf = (boxes: readonly FigureBox[], path: string): FigureBox[] =>
  boxes.filter((box) => box.path === path)
