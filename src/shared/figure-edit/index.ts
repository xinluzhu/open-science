export {
  FIGURE_WIDGET_TYPES,
  MAX_FIGURE_DATA_VALUES,
  MAX_FIGURE_OPERATIONS,
  figureOperationSchema,
  figureOperationsSchema,
  summarizeFigureOperations,
  toEngineOperation
} from './operations'
export type { FigureEngineOp, FigureOperation, FigureWidgetType } from './operations'
export type {
  FigureBox,
  FigureEngineState,
  FigureHandle,
  FigureHit,
  FigureOutline,
  FigureOutlineNode,
  FigurePageRender,
  FigureSettingEntry,
  FigureSettingGroup,
  FigureWidgetSchema
} from './view'
export type {
  FigureEditAction,
  FigureEditActor,
  FigureEditApplyRequest,
  FigureEditChangedEvent,
  FigureEditErrorCode,
  FigureEditInspectRequest,
  FigureEditInspectResult,
  FigureEditOpenRequest,
  FigureEditRenderRequest,
  FigureEditResult,
  FigureEditSaveRequest,
  FigureEditSaveResult,
  FigureEditView
} from './session'

// A managed file is a figure when its name ends in .vsz.
export const isFigureFileName = (name: string): boolean => /\.vsz$/i.test(name)
