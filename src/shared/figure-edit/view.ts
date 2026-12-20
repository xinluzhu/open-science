// What the figure engine reports about a document and one rendered page. Field names follow the
// engine's JSON (resources/veusz-engine/veusz_engine.py) after conversion to camelCase.

export type FigureEngineState = {
  revision: number
  canUndo: boolean
  canRedo: boolean
  pages: number
}

export type FigureHandle = {
  // Veusz control class, such as ControlKey, ControlMovableBox, ControlMarginBox, ControlAxisLine.
  kind: string
  // [x0, y0, x1, y1] in millimetres from the page's top-left corner, when the handle has a box.
  mm: [number, number, number, number] | null
}

export type FigureBox = {
  path: string
  type: string
  layer: number
  // The area the widget was given by its parent, in millimetres.
  areaMm: [number, number, number, number]
  // The widget's own box, from its first handle with a box, in millimetres.
  boxMm: [number, number, number, number] | null
  handles: FigureHandle[]
}

export type FigurePageRender = FigureEngineState & {
  page: number
  pageMm: [number, number]
  // Text is drawn as curves so the picture is the same on every machine.
  svg: string
  boxes: FigureBox[]
}

export type FigureOutlineNode = {
  path: string
  type: string
  name: string
  children: FigureOutlineNode[]
}

export type FigureOutline = FigureEngineState & {
  tree: FigureOutlineNode
  datasets: { name: string; kind: string; n: number | null }[]
  pagesMm: [number, number][]
}

export type FigureSettingEntry = {
  path: string
  type: string
  label: string
  descr: string
  text: string
  value: unknown
  // True while the setting still follows its default (Veusz calls this a reference); it can still
  // be edited, which replaces the default with a value.
  reference: boolean
  choices?: unknown[]
  // True when only the listed choices are allowed.
  closedChoice?: boolean
}

export type FigureSettingGroup = {
  name: string
  label: string
  settings: FigureSettingEntry[]
  groups: FigureSettingGroup[]
}

export type FigureWidgetSchema = {
  path: string
  type: string
  settings: FigureSettingEntry[]
  groups: FigureSettingGroup[]
}

export type FigureHit = { path: string | null; type: string | null }
