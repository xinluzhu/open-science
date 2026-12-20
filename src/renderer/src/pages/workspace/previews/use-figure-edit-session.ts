import { useCallback, useEffect, useRef, useState } from 'react'

import type {
  FigureEditAction,
  FigureEditErrorCode,
  FigureEditInspectRequest,
  FigureEditInspectResult,
  FigureEditView
} from '../../../../../shared/figure-edit'
import type { ManagedFileIdentity } from '../../../../../shared/managed-file-versions'

export type FigureEditFailure = { code: FigureEditErrorCode | 'SAVE_CONFLICT'; message: string }

export type FigureSaveOutcome = 'saved' | 'unchanged' | 'conflict' | 'failed'

export type FigureEditSession = {
  view: FigureEditView | undefined
  failure: FigureEditFailure | undefined
  busy: boolean
  apply(action: FigureEditAction): Promise<boolean>
  inspect<Kind extends FigureEditInspectRequest['kind']>(
    request: Omit<Extract<FigureEditInspectRequest, { kind: Kind }>, 'figureId'>
  ): Promise<Extract<FigureEditInspectResult, { kind: Kind }> | undefined>
  setPage(page: number): Promise<void>
  save(): Promise<FigureSaveOutcome>
  clearFailure(): void
}

const newOperationId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `figure-${Date.now()}-${Math.random().toString(36).slice(2)}`

// Opens one figure in the main process and keeps its rendered view current. Edits from the agent
// arrive as change events and are rendered again here, so both sides see the same figure.
export const useFigureEditSession = ({
  identity,
  versionId
}: {
  identity: ManagedFileIdentity | undefined
  versionId: string | undefined
}): FigureEditSession => {
  const api = window.api.figureEdit
  const [view, setView] = useState<FigureEditView>()
  const [failure, setFailure] = useState<FigureEditFailure>()
  const [busy, setBusy] = useState(false)
  const viewRef = useRef<FigureEditView | undefined>(undefined)
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  const show = useCallback((next: FigureEditView | undefined) => {
    viewRef.current = next
    setView(next)
  }, [])

  // One request at a time, so a render never overtakes the edit it should show.
  const serial = useCallback(<Result>(task: () => Promise<Result>): Promise<Result> => {
    const result = queue.current.then(task, task)
    queue.current = result.catch(() => undefined)
    return result
  }, [])

  const identityKey = identity ? `${identity.source}:${identity.projectId}:${identity.fileId}` : ''

  useEffect(() => {
    if (!api || !identity || !versionId) return
    let disposed = false
    let openedId: string | undefined
    void serial(async () => {
      if (!disposed) setFailure(undefined)
      const result = await api.open({ ...identity, versionId })
      if (!result.ok) {
        if (!disposed) setFailure(result.error)
        return
      }
      openedId = result.value.figureId
      if (disposed) {
        void api.close(openedId).catch(() => undefined)
        return
      }
      show(result.value)
    })
    return () => {
      disposed = true
      show(undefined)
      if (openedId) void api.close(openedId).catch(() => undefined)
    }
    // identityKey stands for the identity object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, identityKey, versionId, serial, show])

  useEffect(() => {
    if (!api) return
    return api.onChanged((event) => {
      const current = viewRef.current
      if (!current || event.figureId !== current.figureId) return
      if (event.revision === current.revision && event.savedVersionId === null) return
      void serial(async () => {
        const latest = viewRef.current
        if (!latest || latest.figureId !== event.figureId) return
        const result = await api.render({ figureId: latest.figureId, page: latest.page })
        if (result.ok) show(result.value)
      })
    })
  }, [api, serial, show])

  const apply = useCallback(
    (action: FigureEditAction): Promise<boolean> =>
      serial(async () => {
        const current = viewRef.current
        if (!api || !current) return false
        setBusy(true)
        try {
          const result = await api.apply({ figureId: current.figureId, action, page: current.page })
          if (!result.ok) {
            setFailure(result.error)
            return false
          }
          setFailure(undefined)
          show(result.value)
          return true
        } finally {
          setBusy(false)
        }
      }),
    [api, serial, show]
  )

  const inspect = useCallback(
    async <Kind extends FigureEditInspectRequest['kind']>(
      request: Omit<Extract<FigureEditInspectRequest, { kind: Kind }>, 'figureId'>
    ): Promise<Extract<FigureEditInspectResult, { kind: Kind }> | undefined> =>
      serial(async () => {
        const current = viewRef.current
        if (!api || !current) return undefined
        const result = await api.inspect({
          ...request,
          figureId: current.figureId
        } as FigureEditInspectRequest)
        if (!result.ok) {
          setFailure(result.error)
          return undefined
        }
        return result.value as Extract<FigureEditInspectResult, { kind: Kind }>
      }),
    [api, serial]
  )

  const setPage = useCallback(
    (page: number): Promise<void> =>
      serial(async () => {
        const current = viewRef.current
        if (!api || !current) return
        const result = await api.render({ figureId: current.figureId, page })
        if (result.ok) show(result.value)
        else setFailure(result.error)
      }),
    [api, serial, show]
  )

  const save = useCallback(
    (): Promise<FigureSaveOutcome> =>
      serial(async () => {
        const current = viewRef.current
        if (!api || !current) return 'failed'
        setBusy(true)
        try {
          const result = await api.save({
            figureId: current.figureId,
            expectedHeadVersionId: current.basedOnVersionId,
            operationId: newOperationId()
          })
          if (!result.ok) {
            setFailure(result.error)
            return 'failed'
          }
          if (result.value.kind === 'conflict') {
            setFailure({
              code: 'SAVE_CONFLICT',
              message: 'The file has a newer version. Your changes are still open here.'
            })
            return 'conflict'
          }
          const rendered = await api.render({ figureId: current.figureId, page: current.page })
          if (rendered.ok) show(rendered.value)
          setFailure(undefined)
          return result.value.kind === 'created' ? 'saved' : 'unchanged'
        } finally {
          setBusy(false)
        }
      }),
    [api, serial, show]
  )

  const clearFailure = useCallback(() => setFailure(undefined), [])

  return { view, failure, busy, apply, inspect, setPage, save, clearFailure }
}
