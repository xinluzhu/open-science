// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  FigureEditChangedEvent,
  FigureEditView,
  FigureWidgetSchema
} from '../../../../../shared/figure-edit'
import { FigureEditSurface } from './FigureEditSurface'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values?.[name] ?? ''))
  })
}))

const PX_PER_MM = 96 / 25.4
const identity = { source: 'artifact', projectId: 'p', fileId: 'f' } as const

const view = (overrides: Partial<FigureEditView> = {}): FigureEditView => ({
  figureId: 'fig-1',
  name: 'gfp.vsz',
  basedOnVersionId: 'v1',
  dirty: false,
  lastActor: null,
  revision: 2,
  canUndo: false,
  canRedo: false,
  pages: 1,
  page: 0,
  pageMm: [120, 70],
  svg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
  boxes: [
    {
      path: '/page1/graph1',
      type: 'graph',
      layer: 0,
      areaMm: [0, 0, 120, 70],
      boxMm: [16, 12, 116, 54],
      handles: [{ kind: 'ControlMarginBox', mm: [16, 12, 116, 54] }]
    },
    {
      path: '/page1/graph1/key1',
      type: 'key',
      layer: 0,
      areaMm: [16, 12, 116, 54],
      boxMm: [76, 16, 106, 26],
      handles: [{ kind: 'ControlKey', mm: [76, 16, 106, 26] }]
    }
  ],
  ...overrides
})

const keySchema: FigureWidgetSchema = {
  path: '/page1/graph1/key1',
  type: 'key',
  settings: [
    {
      path: 'title',
      type: 'Str',
      label: 'Title',
      descr: '',
      text: '',
      value: '',
      reference: false
    },
    {
      path: 'hide',
      type: 'Bool',
      label: 'Hide',
      descr: '',
      text: 'False',
      value: false,
      reference: false
    }
  ],
  groups: [
    {
      name: 'Border',
      label: 'Border',
      settings: [
        {
          path: 'Border/width',
          type: 'Distance',
          label: 'Width',
          descr: '',
          text: '0.5pt',
          value: '0.5pt',
          reference: false
        }
      ],
      groups: []
    }
  ]
}

type Api = {
  open: ReturnType<typeof vi.fn>
  apply: ReturnType<typeof vi.fn>
  render: ReturnType<typeof vi.fn>
  inspect: ReturnType<typeof vi.fn>
  save: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
  onChanged: ReturnType<typeof vi.fn>
  emit: (event: FigureEditChangedEvent) => void
}

let api: Api

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn()
})

beforeEach(() => {
  const listeners = new Set<(event: FigureEditChangedEvent) => void>()
  api = {
    open: vi.fn(async () => ({ ok: true, value: view() })),
    apply: vi.fn(async () => ({
      ok: true,
      value: view({ revision: 3, dirty: true, canUndo: true })
    })),
    render: vi.fn(async () => ({ ok: true, value: view() })),
    inspect: vi.fn(async (request: { kind: string }) =>
      request.kind === 'hit'
        ? { ok: true, value: { kind: 'hit', hit: { path: '/page1/graph1/key1', type: 'key' } } }
        : { ok: true, value: { kind: 'schema', schema: keySchema } }
    ),
    save: vi.fn(async () => ({ ok: true, value: { kind: 'created', headVersionId: 'v2' } })),
    close: vi.fn(async () => undefined),
    onChanged: vi.fn((listener: (event: FigureEditChangedEvent) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }),
    emit: (event) => listeners.forEach((listener) => listener(event))
  }
  Object.assign(window, { api: { figureEdit: api } })
})

afterEach(cleanup)

const renderSurface = async (readOnly = false): Promise<void> => {
  render(<FigureEditSurface identity={identity} versionId="v1" readOnly={readOnly} />)
  await screen.findByRole('img', { name: 'Figure preview' })
}

const selectKey = async (): Promise<void> => {
  fireEvent.click(screen.getByTestId('figure-page'), {
    clientX: 90 * PX_PER_MM,
    clientY: 20 * PX_PER_MM
  })
  await screen.findByText('Border')
}

describe('FigureEditSurface', () => {
  it('opens the figure and shows the rendered page', async () => {
    await renderSurface()
    expect(api.open).toHaveBeenCalledWith({ ...identity, versionId: 'v1' })
    expect(screen.getByRole('img', { name: 'Figure preview' }).getAttribute('src')).toBe(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"/>')}`
    )
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Select an element in the figure to edit it.')).toBeTruthy()
    expect(screen.getByRole('separator', { name: 'Resize right panel' })).toBeTruthy()
  })

  it('selects the element under the pointer and lists its settings', async () => {
    await renderSurface()
    await selectKey()
    const hit = api.inspect.mock.calls.find(([request]) => request.kind === 'hit')![0]
    expect(hit).toMatchObject({ figureId: 'fig-1', kind: 'hit', page: 0 })
    expect(hit.xMm).toBeCloseTo(90, 5)
    expect(hit.yMm).toBeCloseTo(20, 5)
    expect(screen.getByTestId('figure-selection')).toBeTruthy()
    expect(screen.getByLabelText('Title')).toBeTruthy()
  })

  it('applies a setting typed in the panel to the selected element', async () => {
    await renderSurface()
    await selectKey()
    const field = screen.getByLabelText('Title')
    fireEvent.change(field, { target: { value: 'Condition' } })
    fireEvent.blur(field)
    await waitFor(() => expect(api.apply).toHaveBeenCalled())
    expect(api.apply.mock.calls[0]![0]).toEqual({
      figureId: 'fig-1',
      page: 0,
      action: {
        kind: 'operations',
        operations: [{ op: 'setSetting', path: '/page1/graph1/key1/title', text: 'Condition' }]
      }
    })
    expect(await screen.findByText('Unsaved changes')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('moves the legend by dragging it', async () => {
    await renderSurface()
    await selectKey()
    const selection = screen.getByTestId('figure-selection')
    fireEvent.pointerDown(selection, { button: 0, pointerId: 1, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(selection, {
      pointerId: 1,
      clientX: -10 * PX_PER_MM,
      clientY: 20 * PX_PER_MM
    })
    fireEvent.pointerUp(selection, {
      pointerId: 1,
      clientX: -10 * PX_PER_MM,
      clientY: 20 * PX_PER_MM
    })
    await waitFor(() => expect(api.apply).toHaveBeenCalled())
    const action = api.apply.mock.calls[0]![0].action
    expect(action.label).toBe('Move legend')
    expect(action.operations).toEqual([
      { op: 'setSetting', path: '/page1/graph1/key1/horzPosn', value: 'manual' },
      { op: 'setSetting', path: '/page1/graph1/key1/vertPosn', value: 'manual' },
      { op: 'setSetting', path: '/page1/graph1/key1/horzManual', value: 0.5 },
      { op: 'setSetting', path: '/page1/graph1/key1/vertManual', value: 0.1905 }
    ])
  })

  it('undoes and saves', async () => {
    api.open.mockResolvedValueOnce({ ok: true, value: view({ dirty: true, canUndo: true }) })
    await renderSurface()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() =>
      expect(api.apply).toHaveBeenCalledWith({
        figureId: 'fig-1',
        page: 0,
        action: { kind: 'undo' }
      })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(api.save).toHaveBeenCalledWith(
        expect.objectContaining({ figureId: 'fig-1', expectedHeadVersionId: 'v1' })
      )
    )
  })

  it('shows an edit from the agent as soon as it lands', async () => {
    await renderSurface()
    api.render.mockResolvedValueOnce({
      ok: true,
      value: view({ revision: 5, lastActor: 'agent', basedOnVersionId: 'v3' })
    })
    act(() =>
      api.emit({ figureId: 'fig-1', identity, revision: 5, actor: 'agent', savedVersionId: 'v3' })
    )
    expect(await screen.findByText('Saved by the agent')).toBeTruthy()
    expect(api.render).toHaveBeenCalledWith({ figureId: 'fig-1', page: 0 })
  })

  it('explains a missing figure engine', async () => {
    api.open.mockResolvedValueOnce({
      ok: false,
      error: { code: 'ENGINE_UNAVAILABLE', message: 'raw main-process text' }
    })
    render(<FigureEditSurface identity={identity} versionId="v1" readOnly={false} />)
    expect(
      await screen.findByText(
        'The figure engine could not start. Check that the veusz-engine environment is installed.'
      )
    ).toBeTruthy()
    expect(screen.queryByText('raw main-process text')).toBeNull()
  })

  it('offers no editing when read-only', async () => {
    await renderSurface(true)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByText('Select an element in the figure to edit it.')).toBeNull()
  })

  it('closes the figure when the surface goes away', async () => {
    await renderSurface()
    cleanup()
    expect(api.close).toHaveBeenCalledWith('fig-1')
  })
})
