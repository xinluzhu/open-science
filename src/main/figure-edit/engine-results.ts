import type {
  FigureBox,
  FigureEngineState,
  FigureHit,
  FigureOutline,
  FigureOutlineNode,
  FigurePageRender,
  FigureSettingEntry,
  FigureSettingGroup,
  FigureWidgetSchema
} from '../../shared/figure-edit'

// The engine answers in snake_case JSON; these turn its answers into the shared camelCase types
// and drop anything unexpected rather than pass it to the renderer.

type Raw = Record<string, unknown>

const asRecord = (value: unknown): Raw =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {}

const asNumber = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const asString = (value: unknown): string => (typeof value === 'string' ? value : '')

const asBox = (value: unknown): [number, number, number, number] | null =>
  Array.isArray(value) && value.length === 4 && value.every((v) => typeof v === 'number')
    ? [value[0], value[1], value[2], value[3]]
    : null

const asPair = (value: unknown): [number, number] =>
  Array.isArray(value) && value.length === 2 ? [asNumber(value[0]), asNumber(value[1])] : [0, 0]

export const toEngineState = (raw: unknown): FigureEngineState => {
  const value = asRecord(raw)
  return {
    revision: asNumber(value.revision),
    canUndo: value.can_undo === true,
    canRedo: value.can_redo === true,
    pages: asNumber(value.pages)
  }
}

const toBox = (raw: unknown): FigureBox => {
  const value = asRecord(raw)
  return {
    path: asString(value.path),
    type: asString(value.type),
    layer: asNumber(value.layer),
    areaMm: asBox(value.area_mm) ?? [0, 0, 0, 0],
    boxMm: asBox(value.box_mm),
    handles: (Array.isArray(value.handles) ? value.handles : []).map((handle) => {
      const entry = asRecord(handle)
      return { kind: asString(entry.kind), mm: asBox(entry.mm) }
    })
  }
}

export const toPageRender = (raw: unknown): FigurePageRender => {
  const value = asRecord(raw)
  return {
    ...toEngineState(value),
    page: asNumber(value.page),
    pageMm: asPair(value.page_mm),
    svg: asString(value.svg),
    boxes: (Array.isArray(value.boxes) ? value.boxes : []).map(toBox)
  }
}

const toOutlineNode = (raw: unknown, depth = 0): FigureOutlineNode => {
  const value = asRecord(raw)
  return {
    path: asString(value.path),
    type: asString(value.type),
    name: asString(value.name),
    children:
      depth < 32 && Array.isArray(value.children)
        ? value.children.map((child) => toOutlineNode(child, depth + 1))
        : []
  }
}

export const toOutline = (raw: unknown): FigureOutline => {
  const value = asRecord(raw)
  return {
    ...toEngineState(value),
    tree: toOutlineNode(value.tree),
    datasets: (Array.isArray(value.datasets) ? value.datasets : []).map((entry) => {
      const dataset = asRecord(entry)
      return {
        name: asString(dataset.name),
        kind: asString(dataset.kind),
        n: typeof dataset.n === 'number' ? dataset.n : null
      }
    }),
    pagesMm: (Array.isArray(value.pages_mm) ? value.pages_mm : []).map(asPair)
  }
}

const toSettingEntry = (raw: unknown): FigureSettingEntry => {
  const value = asRecord(raw)
  return {
    path: asString(value.path),
    type: asString(value.type),
    label: asString(value.label),
    descr: asString(value.descr),
    text: asString(value.text),
    value: value.value ?? null,
    reference: value.reference === true,
    ...(Array.isArray(value.choices) ? { choices: value.choices } : {}),
    ...(value.closed_choice === true ? { closedChoice: true } : {})
  }
}

const toSettingGroup = (raw: unknown, depth = 0): FigureSettingGroup => {
  const value = asRecord(raw)
  return {
    name: asString(value.name),
    label: asString(value.label),
    settings: (Array.isArray(value.settings) ? value.settings : []).map(toSettingEntry),
    groups:
      depth < 8 && Array.isArray(value.groups)
        ? value.groups.map((group) => toSettingGroup(group, depth + 1))
        : []
  }
}

export const toWidgetSchema = (raw: unknown): FigureWidgetSchema => {
  const value = asRecord(raw)
  return {
    path: asString(value.path),
    type: asString(value.type),
    settings: (Array.isArray(value.settings) ? value.settings : []).map(toSettingEntry),
    groups: (Array.isArray(value.groups) ? value.groups : []).map((group) => toSettingGroup(group))
  }
}

export const toHit = (raw: unknown): FigureHit => {
  const value = asRecord(raw)
  return {
    path: typeof value.path === 'string' ? value.path : null,
    type: typeof value.type === 'string' ? value.type : null
  }
}
