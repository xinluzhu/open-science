// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FigurePreviewRenderer } from './FigurePreview'

const surface = vi.fn()
vi.mock('../FigureEditSurface', () => ({
  FigureEditSurface: (props: Record<string, unknown>) => {
    surface(props)
    return <div data-testid="figure-surface" />
  }
}))
vi.mock('./CodePreview', () => ({
  CodePreviewRenderer: () => <div data-testid="code-preview" />
}))

const item = {
  projectId: 'p',
  managedFileId: 'f',
  source: 'upload',
  name: 'gfp.vsz',
  path: 'gfp.vsz',
  format: 'figure'
}

const inspectResult = (value: Record<string, unknown>): ReturnType<typeof vi.fn> =>
  vi.fn(async () => ({ ok: true, value: { headVersionId: 'v2', canEdit: false, ...value } }))

const renderPreview = (
  extra: Record<string, unknown> = {},
  readOnly = false
): ReturnType<typeof render> =>
  render(<FigurePreviewRenderer {...({ item: { ...item, ...extra }, readOnly } as never)} />)

beforeEach(() => surface.mockClear())
afterEach(cleanup)

describe('FigurePreviewRenderer', () => {
  it('edits a .vsz even though text editing is unavailable for it', async () => {
    Object.assign(window, {
      api: {
        figureEdit: {},
        managedFileVersions: {
          inspect: inspectResult({ unavailableReason: 'NOT_EDITABLE_EXTENSION' })
        }
      }
    })
    const view = renderPreview()
    await waitFor(() => expect(view.queryByTestId('figure-surface')).not.toBeNull())
    expect(surface).toHaveBeenLastCalledWith({
      identity: { source: 'upload', projectId: 'p', fileId: 'f' },
      versionId: 'v2',
      readOnly: false
    })
  })

  it('opens read-only when the project cannot be written', async () => {
    Object.assign(window, {
      api: {
        figureEdit: {},
        managedFileVersions: {
          inspect: inspectResult({ unavailableReason: 'PROJECT_NOT_WRITABLE' })
        }
      }
    })
    renderPreview()
    await waitFor(() => expect(surface).toHaveBeenCalled())
    expect(surface.mock.lastCall?.[0]).toMatchObject({ readOnly: true })
  })

  it('shows the text of an earlier version', async () => {
    Object.assign(window, {
      api: { figureEdit: {}, managedFileVersions: { inspect: inspectResult({}) } }
    })
    const view = renderPreview({ selectedVersionId: 'v1' })
    await waitFor(() => expect(view.queryByTestId('code-preview')).not.toBeNull())
    expect(surface).not.toHaveBeenCalled()
  })
})
