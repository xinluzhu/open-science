import { z } from 'zod'

// Edit operations for a Veusz figure (.vsz). The same list is sent by the editor surface and by
// the agent tools; the main process translates each operation into the engine's own op names.
// Only these operations exist: the engine runs no Python and loads documents in Veusz's safe mode.

export const FIGURE_WIDGET_TYPES = [
  'page',
  'grid',
  'graph',
  'axis',
  'xy',
  'key',
  'label',
  'line',
  'rect'
] as const

export const MAX_FIGURE_OPERATIONS = 200
export const MAX_FIGURE_DATA_VALUES = 200_000

// eslint-disable-next-line no-control-regex -- paths and names never hold control characters.
const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]+$/

// Widget paths are absolute Veusz paths such as /page1/graph1/xy1.
const widgetPath = z
  .string()
  .min(1)
  .max(512)
  .regex(NO_CONTROL_CHARACTERS)
  .refine((value) => value.startsWith('/'), 'Widget paths start with /.')

// Setting paths are a widget path plus the setting, such as /page1/graph1/xy1/PlotLine/width,
// or a document-level path such as /StyleSheet/Font/font.
const settingPath = widgetPath

const widgetName = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z_][A-Za-z0-9_ .-]*$/, 'Use letters, digits, spaces, _ . or -.')

const datasetName = z.string().min(1).max(128).regex(NO_CONTROL_CHARACTERS)

type SettingValue = string | number | boolean | null | SettingValue[]

const settingValue: z.ZodType<SettingValue> = z.lazy(() =>
  z.union([
    z.string().max(20_000),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(settingValue).max(10_000)
  ])
)

const setSetting = z
  .object({
    op: z.literal('setSetting'),
    path: settingPath,
    // value is passed to Veusz as is; text is parsed the way Veusz parses its own edit boxes.
    value: settingValue.optional(),
    text: z.string().max(20_000).optional()
  })
  .strict()
  .refine((op) => (op.value === undefined) !== (op.text === undefined), {
    message: 'setSetting needs exactly one of value or text.'
  })

const addWidget = z
  .object({
    op: z.literal('addWidget'),
    parent: widgetPath,
    type: z.enum(FIGURE_WIDGET_TYPES),
    name: widgetName.optional(),
    // Settings relative to the new widget, such as {"PlotLine/width": "1pt"}.
    settings: z
      .record(z.string().min(1).max(256).regex(NO_CONTROL_CHARACTERS), settingValue)
      .optional(),
    // A new graph gets its x and y axes unless this is false.
    autoAdd: z.boolean().optional()
  })
  .strict()

const removeWidget = z.object({ op: z.literal('removeWidget'), path: widgetPath }).strict()

const renameWidget = z
  .object({ op: z.literal('renameWidget'), path: widgetPath, name: widgetName })
  .strict()

const moveWidget = z
  .object({
    op: z.literal('moveWidget'),
    path: widgetPath,
    parent: widgetPath.optional(),
    index: z.number().int().min(0).max(10_000)
  })
  .strict()

const setData = z
  .object({
    op: z.literal('setData'),
    name: datasetName,
    values: z.array(z.number().finite()).max(MAX_FIGURE_DATA_VALUES)
  })
  .strict()

export const figureOperationSchema = z.union([
  setSetting,
  addWidget,
  removeWidget,
  renameWidget,
  moveWidget,
  setData
])

export const figureOperationsSchema = z
  .array(figureOperationSchema)
  .min(1)
  .max(MAX_FIGURE_OPERATIONS)

export type FigureOperation = z.infer<typeof figureOperationSchema>
export type FigureWidgetType = (typeof FIGURE_WIDGET_TYPES)[number]

// The engine's own op objects (resources/veusz-engine/veusz_engine.py, OPS).
export type FigureEngineOp = Record<string, unknown> & { op: string }

export const toEngineOperation = (operation: FigureOperation): FigureEngineOp => {
  switch (operation.op) {
    case 'setSetting':
      return operation.text !== undefined
        ? { op: 'set', path: operation.path, text: operation.text }
        : { op: 'set', path: operation.path, value: operation.value ?? null }
    case 'addWidget':
      return {
        op: 'add',
        parent: operation.parent,
        type: operation.type,
        ...(operation.name ? { name: operation.name } : {}),
        ...(operation.settings ? { settings: operation.settings } : {}),
        autoadd: operation.autoAdd ?? true
      }
    case 'removeWidget':
      return { op: 'remove', path: operation.path }
    case 'renameWidget':
      return { op: 'rename', path: operation.path, name: operation.name }
    case 'moveWidget':
      return {
        op: 'move',
        path: operation.path,
        ...(operation.parent ? { parent: operation.parent } : {}),
        index: operation.index
      }
    case 'setData':
      return { op: 'setData', name: operation.name, values: operation.values }
  }
}

const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`

// A short English summary for the version history, at most 500 characters.
export const summarizeFigureOperations = (operations: readonly FigureOperation[]): string => {
  const counts = new Map<FigureOperation['op'], number>()
  for (const operation of operations) counts.set(operation.op, (counts.get(operation.op) ?? 0) + 1)
  const parts: string[] = []
  const add = (op: FigureOperation['op'], one: string, many: string): void => {
    const count = counts.get(op)
    if (count) parts.push(plural(count, one, many))
  }
  add('setSetting', 'setting changed', 'settings changed')
  add('addWidget', 'element added', 'elements added')
  add('removeWidget', 'element removed', 'elements removed')
  add('renameWidget', 'element renamed', 'elements renamed')
  add('moveWidget', 'element moved', 'elements moved')
  add('setData', 'dataset set', 'datasets set')
  return parts.join(', ').slice(0, 500)
}
