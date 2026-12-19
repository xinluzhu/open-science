import { describe, expect, it, vi } from 'vitest'

import type { ApplicationCallerLease } from '../application-command-router'
import { createFigureEditCommands } from './application-commands'
import { FigureEditError } from './documents'

const createLease = (): ApplicationCallerLease & { abort: () => void } => {
  const controller = new AbortController()
  return {
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
    abort: () => controller.abort()
  } as unknown as ApplicationCallerLease & { abort: () => void }
}

const invocation = <Args extends readonly unknown[]>(
  args: Args,
  lease = createLease(),
  surface = 'electron'
): never => ({ callerContext: { surface }, callerLease: lease, args }) as never

const setup = (): {
  documents: Record<string, ReturnType<typeof vi.fn>>
  commands: ReturnType<typeof createFigureEditCommands>
  onSaved: ReturnType<typeof vi.fn>
} => {
  const documents = {
    attach: vi.fn(async () => ({ figureId: 'fig' })),
    apply: vi.fn(async () => ({ figureId: 'fig' })),
    renderView: vi.fn(async () => ({ figureId: 'fig' })),
    inspect: vi.fn(async () => ({ kind: 'outline' })),
    save: vi.fn(async () => ({ kind: 'created', headVersionId: 'v2' })),
    release: vi.fn(),
    releaseOwner: vi.fn()
  }
  const onSaved = vi.fn()
  const commands = createFigureEditCommands({
    documents: documents as never,
    withDataRootWrite: (write) => write(),
    onSaved
  })
  return { documents, commands, onSaved }
}

const open = { source: 'artifact', projectId: 'p', fileId: 'f', versionId: 'v1' } as const

describe('figure edit commands', () => {
  it('opens a figure for the calling surface', async () => {
    const { documents, commands } = setup()
    const lease = createLease()
    await expect(commands.open(invocation([open], lease))).resolves.toEqual({
      ok: true,
      value: { figureId: 'fig' }
    })
    expect(documents.attach).toHaveBeenCalledWith(
      lease,
      { source: 'artifact', projectId: 'p', fileId: 'f' },
      'v1',
      undefined
    )
  })

  it('refuses malformed requests without calling the store', async () => {
    const { documents, commands } = setup()
    await expect(commands.open(invocation([{ ...open, source: 'disk' }]))).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_OPERATIONS' }
    })
    await expect(
      commands.apply(invocation([{ figureId: 'fig', action: { kind: 'exec' } }]))
    ).resolves.toMatchObject({ ok: false })
    expect(documents.attach).not.toHaveBeenCalled()
    expect(documents.apply).not.toHaveBeenCalled()
  })

  it('applies user actions as the user', async () => {
    const { documents, commands } = setup()
    const lease = createLease()
    await commands.apply(
      invocation([{ figureId: 'fig', action: { kind: 'undo' }, expectedRevision: 4 }], lease)
    )
    expect(documents.apply).toHaveBeenCalledWith(
      'fig',
      { kind: 'undo' },
      { owner: lease, actor: 'user', expectedRevision: 4 }
    )
  })

  it('returns figure editor errors as failures', async () => {
    const { documents, commands } = setup()
    documents.renderView!.mockRejectedValueOnce(new FigureEditError('FIGURE_NOT_OPEN', 'gone'))
    await expect(commands.render(invocation([{ figureId: 'fig' }]))).resolves.toEqual({
      ok: false,
      error: { code: 'FIGURE_NOT_OPEN', message: 'gone' }
    })
  })

  it('saves through the data-root write lock and reports the save', async () => {
    const { documents, commands, onSaved } = setup()
    const request = { figureId: 'fig', expectedHeadVersionId: 'v1', operationId: 'op' }
    await expect(commands.save(invocation([request]))).resolves.toMatchObject({ ok: true })
    expect(documents.save).toHaveBeenCalledWith(
      'fig',
      expect.objectContaining({ actor: 'user', expectedHeadVersionId: 'v1', operationId: 'op' })
    )
    expect(onSaved).toHaveBeenCalledWith('fig', { kind: 'created', headVersionId: 'v2' })
  })

  it('releases the figures of a surface that goes away', async () => {
    const { documents, commands } = setup()
    const lease = createLease()
    await commands.open(invocation([open], lease))
    lease.abort()
    expect(documents.releaseOwner).toHaveBeenCalledWith(lease)
  })

  it('refuses callers other than the desktop app', async () => {
    const { commands } = setup()
    await expect(commands.open(invocation([open], createLease(), 'cli'))).rejects.toThrow()
  })
})
