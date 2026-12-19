import type { ManagedFileIdentity, SaveTextEditResult } from '../managed-file-versions'
import type { FigureOperation } from './operations'
import type { FigureHit, FigureOutline, FigurePageRender, FigureWidgetSchema } from './view'

export type FigureEditErrorCode =
  | 'ENGINE_UNAVAILABLE'
  | 'ENGINE_FAILED'
  | 'FIGURE_NOT_OPEN'
  | 'TOO_MANY_OPEN'
  | 'VERSION_UNAVAILABLE'
  | 'LOAD_FAILED'
  | 'UNSAFE_DOCUMENT'
  | 'INVALID_OPERATIONS'
  | 'OPERATION_REJECTED'
  | 'NOT_FOUND'
  | 'STALE_REVISION'
  | 'NOTHING_TO_UNDO'
  | 'NOTHING_TO_REDO'

export type FigureEditActor = 'user' | 'agent'

// One open figure, shared by the editor surface and the agent tools.
export type FigureEditView = FigurePageRender & {
  figureId: string
  name: string
  // The managed file version the document was opened from or last saved as.
  basedOnVersionId: string
  // True when the document has changes since it was opened or saved.
  dirty: boolean
  lastActor: FigureEditActor | null
}

export type FigureEditOpenRequest = ManagedFileIdentity & { versionId: string; page?: number }

export type FigureEditAction =
  | { kind: 'operations'; operations: FigureOperation[]; label?: string }
  | { kind: 'undo' }
  | { kind: 'redo' }

export type FigureEditApplyRequest = {
  figureId: string
  action: FigureEditAction
  // Refuse the action if another edit landed after this revision.
  expectedRevision?: number
  page?: number
}

export type FigureEditRenderRequest = { figureId: string; page?: number }

export type FigureEditInspectRequest =
  | { figureId: string; kind: 'hit'; page?: number; xMm: number; yMm: number }
  | { figureId: string; kind: 'schema'; path: string }
  | { figureId: string; kind: 'outline' }

export type FigureEditInspectResult =
  | { kind: 'hit'; hit: FigureHit }
  | { kind: 'schema'; schema: FigureWidgetSchema }
  | { kind: 'outline'; outline: FigureOutline }

export type FigureEditSaveRequest = {
  figureId: string
  expectedHeadVersionId: string
  operationId: string
}

// Broadcast when an open figure changes, so every surface showing it can render again.
export type FigureEditChangedEvent = {
  figureId: string
  identity: ManagedFileIdentity
  revision: number
  actor: FigureEditActor
  savedVersionId: string | null
}

export type FigureEditResult<Value> =
  { ok: true; value: Value } | { ok: false; error: { code: FigureEditErrorCode; message: string } }

export type FigureEditSaveResult = SaveTextEditResult
