import { Maximize2, Redo2, Undo2, ZoomIn, ZoomOut } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  FigureBox,
  FigureOperation,
  FigureWidgetSchema
} from '../../../../../shared/figure-edit'
import type { ManagedFileIdentity } from '../../../../../shared/managed-file-versions'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  boxOf,
  draggedBox,
  dragKindsFor,
  keyPlacementOperations,
  labelMoveOperations,
  marginOperations,
  type Box,
  type DragKind
} from './figure-edit-geometry'
import { FigurePropertyPanel, type FigurePropertyChange } from './FigurePropertyPanel'
import { useFigureEditSession, type FigureEditFailure } from './use-figure-edit-session'

const PX_PER_MM_AT_100 = 96 / 25.4
const ZOOM_STEPS = [25, 50, 75, 100, 125, 150, 200, 300, 400]
const CANVAS_PADDING_PX = 32
const MIN_DRAG_MM = 0.3

type Drag = {
  kind: DragKind
  box: FigureBox
  startX: number
  startY: number
  dxMm: number
  dyMm: number
}

const IconAction = ({
  label,
  onClick,
  disabled,
  children
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}): React.JSX.Element => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button
        variant="ghost"
        size="icon"
        className="size-7 rounded-md"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </Button>
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
)

const isTextField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

const numberList = (value: unknown): number[] | undefined =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'number')
    ? (value as number[])
    : typeof value === 'number'
      ? [value]
      : undefined

const settingValue = (schema: FigureWidgetSchema | undefined, path: string): unknown =>
  schema?.settings.find((setting) => setting.path === path)?.value

// The editor for one Veusz figure (.vsz). The page is drawn by the engine; this surface shows it,
// lets the user pick elements, drag keys, labels and graph edges, and edit any setting. The agent
// edits the same open figure, and its changes appear here as they are made.
const FigureEditSurface = ({
  identity,
  versionId,
  readOnly
}: {
  identity: ManagedFileIdentity
  versionId: string
  readOnly: boolean
}): React.JSX.Element => {
  const { t } = useTranslation()
  const session = useFigureEditSession({ identity, versionId })
  const { view, failure, busy } = session
  const [selected, setSelected] = useState<string>()
  const [schema, setSchema] = useState<FigureWidgetSchema>()
  const [zoom, setZoom] = useState<number>()
  const [canvasWidth, setCanvasWidth] = useState(0)
  const [drag, setDrag] = useState<Drag>()
  const canvasRef = useRef<HTMLDivElement>(null)

  const failureText = (problem: FigureEditFailure): string => {
    switch (problem.code) {
      case 'ENGINE_UNAVAILABLE':
        return t(
          'The figure engine could not start. Check that the veusz-engine environment is installed.'
        )
      case 'ENGINE_FAILED':
        return t('The figure engine stopped. Reopen the figure to continue.')
      case 'SAVE_CONFLICT':
        return t('This file has a newer version. Your changes are still open here.')
      case 'UNSAFE_DOCUMENT':
        return t('This figure file contains commands that are not allowed, so it was not opened.')
      case 'LOAD_FAILED':
      case 'VERSION_UNAVAILABLE':
        return t('The figure file could not be read.')
      case 'TOO_MANY_OPEN':
        return t('Too many figures are open. Close one and try again.')
      case 'NOTHING_TO_UNDO':
      case 'NOTHING_TO_REDO':
      case 'STALE_REVISION':
        return t('The figure changed. Try again.')
      default:
        return t('The change could not be applied.')
    }
  }

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const measure = (): void => setCanvasWidth(canvas.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  const pageMm = view?.pageMm
  const fitPxPerMm =
    pageMm && pageMm[0] > 0 && canvasWidth > CANVAS_PADDING_PX
      ? (canvasWidth - CANVAS_PADDING_PX) / pageMm[0]
      : PX_PER_MM_AT_100
  const pxPerMm = zoom === undefined ? fitPxPerMm : (zoom / 100) * PX_PER_MM_AT_100
  const zoomPercent = Math.round((pxPerMm / PX_PER_MM_AT_100) * 100)

  // The page is shown as an image, so nothing inside the engine's SVG can run or load anything.
  const svgUrl = view?.svg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(view.svg)}`
    : undefined

  // A selection that no longer exists, e.g. after undo, no longer counts.
  const active =
    selected &&
    view?.boxes.some((box) => box.path === selected || box.path.startsWith(`${selected}/`))
      ? selected
      : undefined
  const selectedBox = active ? view?.boxes.find((box) => box.path === active) : undefined

  // Reload the selected element's settings whenever the figure changes.
  const revision = view?.revision
  const { inspect } = session
  useEffect(() => {
    if (!active || revision === undefined) return
    let current = true
    void inspect<'schema'>({ kind: 'schema', path: active }).then((result) => {
      if (current && result) setSchema(result.schema)
    })
    return () => {
      current = false
    }
  }, [active, inspect, revision])
  const activeSchema = active && schema?.path === active ? schema : undefined

  // Undo labels stay inside the engine's history and are never shown.
  const applyOperations = useCallback(
    (operations: FigureOperation[], label?: string): void => {
      if (readOnly || !operations.length) return
      void session.apply({ kind: 'operations', operations, ...(label ? { label } : {}) })
    },
    [readOnly, session]
  )

  const onPropertyChange = (change: FigurePropertyChange): void => {
    if (!active) return
    const path = `${active}/${change.path}`
    applyOperations([
      'value' in change
        ? { op: 'setSetting', path, value: change.value }
        : { op: 'setSetting', path, text: change.text }
    ])
  }

  const pointToMm = (clientX: number, clientY: number, page: HTMLElement): [number, number] => {
    const rect = page.getBoundingClientRect()
    return [(clientX - rect.left) / pxPerMm, (clientY - rect.top) / pxPerMm]
  }

  const onPageClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (drag) return
    const [xMm, yMm] = pointToMm(event.clientX, event.clientY, event.currentTarget)
    void session
      .inspect<'hit'>({ kind: 'hit', page: view?.page ?? 0, xMm, yMm })
      .then((result) => setSelected(result?.hit.path ?? undefined))
  }

  const startDrag = (
    event: React.PointerEvent<HTMLElement>,
    kind: DragKind,
    box: FigureBox
  ): void => {
    if (readOnly || event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ kind, box, startX: event.clientX, startY: event.clientY, dxMm: 0, dyMm: 0 })
  }

  const moveDrag = (event: React.PointerEvent<HTMLElement>): void => {
    if (!drag) return
    setDrag({
      ...drag,
      dxMm: (event.clientX - drag.startX) / pxPerMm,
      dyMm: (event.clientY - drag.startY) / pxPerMm
    })
  }

  const endDrag = (event: React.PointerEvent<HTMLElement>): void => {
    if (!drag) return
    event.stopPropagation()
    const { kind, box, dxMm, dyMm } = drag
    setDrag(undefined)
    if (Math.abs(dxMm) < MIN_DRAG_MM && Math.abs(dyMm) < MIN_DRAG_MM) return
    const next = draggedBox(boxOf(box), kind, dxMm, dyMm)
    if (box.type === 'key') {
      applyOperations(keyPlacementOperations(box.path, box.areaMm, next), 'Move legend')
    } else if (box.type === 'label') {
      const operations = labelMoveOperations(
        box.path,
        box.areaMm,
        0,
        numberList(settingValue(activeSchema, 'xPos')) ?? [],
        numberList(settingValue(activeSchema, 'yPos')) ?? [],
        dxMm,
        dyMm
      )
      if (operations) applyOperations(operations, 'Move label')
    } else {
      applyOperations(marginOperations(box.path, box.areaMm, next), 'Resize graph')
    }
  }

  // Labels placed by axis values are moved through their settings instead.
  const dragKinds: readonly DragKind[] =
    !selectedBox ||
    readOnly ||
    (selectedBox.type === 'label' && settingValue(activeSchema, 'positioning') !== 'relative')
      ? []
      : dragKindsFor(selectedBox)

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (isTextField(event.target)) return
    const modifier = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (modifier && key === 'z' && !readOnly) {
      event.preventDefault()
      void session.apply({ kind: event.shiftKey ? 'redo' : 'undo' })
    } else if (modifier && key === 'y' && !readOnly) {
      event.preventDefault()
      void session.apply({ kind: 'redo' })
    } else if (modifier && key === 's' && !readOnly) {
      event.preventDefault()
      if (view?.dirty) void session.save()
    } else if (event.key === 'Escape' && active) {
      setSelected(undefined)
    }
  }

  const zoomTo = (direction: 1 | -1): void => {
    const steps = direction > 0 ? ZOOM_STEPS : [...ZOOM_STEPS].reverse()
    const next = steps.find((step) => (direction > 0 ? step > zoomPercent : step < zoomPercent))
    if (next !== undefined) setZoom(next)
  }

  const toPx = (box: Box): React.CSSProperties => ({
    left: box[0] * pxPerMm,
    top: box[1] * pxPerMm,
    width: Math.max(1, (box[2] - box[0]) * pxPerMm),
    height: Math.max(1, (box[3] - box[1]) * pxPerMm)
  })

  const shownBox = selectedBox
    ? drag && drag.box.path === selectedBox.path
      ? draggedBox(boxOf(selectedBox), drag.kind, drag.dxMm, drag.dyMm)
      : boxOf(selectedBox)
    : undefined

  const status = !view
    ? undefined
    : view.dirty
      ? t('Unsaved changes')
      : view.lastActor === 'agent'
        ? t('Saved by the agent')
        : t('Saved')

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-card outline-none"
      onKeyDown={onKeyDown}
      tabIndex={-1}
    >
      <TooltipProvider>
        <div
          role="toolbar"
          aria-label={t('Figure editor')}
          className="flex h-9 shrink-0 items-center gap-1 border-b border-border/20 px-2"
        >
          {!readOnly && (
            <>
              <IconAction
                label={t('Undo')}
                disabled={!view?.canUndo || busy}
                onClick={() => void session.apply({ kind: 'undo' })}
              >
                <Undo2 className="size-4" aria-hidden="true" />
              </IconAction>
              <IconAction
                label={t('Redo')}
                disabled={!view?.canRedo || busy}
                onClick={() => void session.apply({ kind: 'redo' })}
              >
                <Redo2 className="size-4" aria-hidden="true" />
              </IconAction>
              <div className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
            </>
          )}
          <IconAction label={t('Zoom out')} disabled={!view} onClick={() => zoomTo(-1)}>
            <ZoomOut className="size-4" aria-hidden="true" />
          </IconAction>
          <span className="w-11 text-center text-xs tabular-nums text-muted-foreground">
            {view ? `${zoomPercent}%` : ''}
          </span>
          <IconAction label={t('Zoom in')} disabled={!view} onClick={() => zoomTo(1)}>
            <ZoomIn className="size-4" aria-hidden="true" />
          </IconAction>
          <IconAction label={t('Fit to width')} disabled={!view} onClick={() => setZoom(undefined)}>
            <Maximize2 className="size-4" aria-hidden="true" />
          </IconAction>
          {view && view.pages > 1 && (
            <div className="ml-1 flex items-center gap-1 text-xs text-muted-foreground">
              <Button
                variant="ghost"
                size="sm"
                disabled={view.page === 0}
                onClick={() => void session.setPage(view.page - 1)}
              >
                {t('Previous page')}
              </Button>
              <span className="tabular-nums">
                {t('Page {{page}} of {{total}}', { page: view.page + 1, total: view.pages })}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={view.page >= view.pages - 1}
                onClick={() => void session.setPage(view.page + 1)}
              >
                {t('Next page')}
              </Button>
            </div>
          )}
          <div className="flex-1" />
          {status && (
            <span role="status" className="truncate text-xs text-muted-foreground">
              {status}
            </span>
          )}
          {!readOnly && (
            <Button
              size="sm"
              className="ml-2"
              disabled={!view?.dirty || busy}
              aria-busy={busy || undefined}
              onClick={() => void session.save()}
            >
              {t('Save')}
            </Button>
          )}
        </div>
      </TooltipProvider>
      {failure && (
        <Alert
          variant="inline"
          level={failure.code === 'SAVE_CONFLICT' ? 'warning' : 'error'}
          role="alert"
          className="mx-2 mt-2"
          description={failureText(failure)}
          onDismiss={session.clearFailure}
        />
      )}
      <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
        <ResizablePanel id="figure-canvas" minSize="200px" className="min-h-0">
          <div ref={canvasRef} className="h-full min-w-0 overflow-auto bg-muted/50 p-4">
            {view && pageMm && svgUrl ? (
              <div
                data-testid="figure-page"
                className={cn('relative mx-auto bg-white shadow-sm', !readOnly && 'cursor-default')}
                style={{ width: pageMm[0] * pxPerMm, height: pageMm[1] * pxPerMm }}
                onClick={onPageClick}
              >
                <img
                  src={svgUrl}
                  alt={t('Figure preview')}
                  draggable={false}
                  className="pointer-events-none block size-full select-none"
                />
                {shownBox && (
                  <div
                    aria-hidden="true"
                    data-testid="figure-selection"
                    className={cn(
                      'absolute border-2 border-dashed border-primary',
                      dragKinds.includes('move') ? 'cursor-move' : 'pointer-events-none'
                    )}
                    style={toPx(shownBox)}
                    onPointerDown={
                      selectedBox && dragKinds.includes('move')
                        ? (event) => startDrag(event, 'move', selectedBox)
                        : undefined
                    }
                    onPointerMove={moveDrag}
                    onPointerUp={endDrag}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {selectedBox &&
                      (['left', 'right', 'top', 'bottom'] as const)
                        .filter((edge) => dragKinds.includes(edge))
                        .map((edge) => (
                          <span
                            key={edge}
                            data-testid={`figure-edge-${edge}`}
                            className={cn(
                              'pointer-events-auto absolute rounded-full bg-primary',
                              edge === 'left' &&
                                '-left-1 top-1/2 h-6 w-1.5 -translate-y-1/2 cursor-ew-resize',
                              edge === 'right' &&
                                '-right-1 top-1/2 h-6 w-1.5 -translate-y-1/2 cursor-ew-resize',
                              edge === 'top' &&
                                '-top-1 left-1/2 h-1.5 w-6 -translate-x-1/2 cursor-ns-resize',
                              edge === 'bottom' &&
                                '-bottom-1 left-1/2 h-1.5 w-6 -translate-x-1/2 cursor-ns-resize'
                            )}
                            onPointerDown={(event) => startDrag(event, edge, selectedBox)}
                            onPointerMove={moveDrag}
                            onPointerUp={endDrag}
                          />
                        ))}
                  </div>
                )}
              </div>
            ) : (
              !failure && (
                <p role="status" className="p-4 text-sm text-muted-foreground">
                  {t('Loading…')}
                </p>
              )
            )}
          </div>
        </ResizablePanel>
        {!readOnly && view && (
          <>
            <ResizableHandle
              aria-label={t('Resize right panel')}
              className="border-l border-border/20"
            />
            <ResizablePanel
              id="figure-settings"
              defaultSize="288px"
              minSize="200px"
              maxSize="70%"
              className="min-h-0"
            >
              <aside aria-label={t('Element settings')} className="flex h-full min-w-0 flex-col">
                <FigurePropertyPanel
                  schema={activeSchema}
                  disabled={busy}
                  onChange={onPropertyChange}
                />
              </aside>
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
    </div>
  )
}

export { FigureEditSurface }
