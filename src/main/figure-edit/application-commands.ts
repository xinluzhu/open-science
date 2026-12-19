import { z, ZodError } from 'zod'

import type {
  FigureEditApplyRequest,
  FigureEditInspectRequest,
  FigureEditInspectResult,
  FigureEditOpenRequest,
  FigureEditRenderRequest,
  FigureEditResult,
  FigureEditSaveRequest,
  FigureEditView
} from '../../shared/figure-edit'
import type { SaveTextEditResult } from '../../shared/managed-file-versions'
import type { ApplicationCallerLease, ApplicationInvocation } from '../application-command-router'
import { requireDesktopCaller } from '../caller-context'
import { FigureEditError, type FigureDocuments } from './documents'

type Documents = Pick<
  FigureDocuments,
  'attach' | 'apply' | 'renderView' | 'inspect' | 'save' | 'release' | 'releaseOwner'
>

type FigureEditCommandDependencies = {
  documents: Documents
  withDataRootWrite<Result>(write: () => Promise<Result>): Promise<Result>
  onSaved?(figureId: string, result: SaveTextEditResult): void
}

export type FigureEditCommands = {
  open(
    invocation: ApplicationInvocation<readonly [FigureEditOpenRequest]>
  ): Promise<FigureEditResult<FigureEditView>>
  apply(
    invocation: ApplicationInvocation<readonly [FigureEditApplyRequest]>
  ): Promise<FigureEditResult<FigureEditView>>
  render(
    invocation: ApplicationInvocation<readonly [FigureEditRenderRequest]>
  ): Promise<FigureEditResult<FigureEditView>>
  inspect(
    invocation: ApplicationInvocation<readonly [FigureEditInspectRequest]>
  ): Promise<FigureEditResult<FigureEditInspectResult>>
  save(
    invocation: ApplicationInvocation<readonly [FigureEditSaveRequest]>
  ): Promise<FigureEditResult<SaveTextEditResult>>
  close(invocation: ApplicationInvocation<readonly [string]>): Promise<void>
}

const id = z.string().min(1).max(200)
const page = z.number().int().min(0).max(999).optional()

const openRequest = z
  .object({
    source: z.enum(['artifact', 'upload']),
    projectId: id,
    fileId: id,
    versionId: id,
    page
  })
  .strict()

// Operations are checked by the figure store itself, so the message names the bad operation.
const applyRequest = z
  .object({
    figureId: id,
    action: z.discriminatedUnion('kind', [
      z
        .object({
          kind: z.literal('operations'),
          operations: z.array(z.unknown()),
          label: z.string().max(200).optional()
        })
        .strict(),
      z.object({ kind: z.literal('undo') }).strict(),
      z.object({ kind: z.literal('redo') }).strict()
    ]),
    expectedRevision: z.number().int().min(0).optional(),
    page
  })
  .strict()

const renderRequest = z.object({ figureId: id, page }).strict()

const inspectRequest = z.discriminatedUnion('kind', [
  z
    .object({
      figureId: id,
      kind: z.literal('hit'),
      page,
      xMm: z.number().finite(),
      yMm: z.number().finite()
    })
    .strict(),
  z.object({ figureId: id, kind: z.literal('schema'), path: z.string().min(1).max(512) }).strict(),
  z.object({ figureId: id, kind: z.literal('outline') }).strict()
])

const saveRequest = z.object({ figureId: id, expectedHeadVersionId: id, operationId: id }).strict()

const toFailure = (error: unknown): FigureEditResult<never> => {
  if (error instanceof FigureEditError) {
    return { ok: false, error: { code: error.code, message: error.message } }
  }
  if (error instanceof ZodError) {
    return {
      ok: false,
      error: { code: 'INVALID_OPERATIONS', message: 'The figure editor request is invalid.' }
    }
  }
  throw error
}

const attempt = async <Value>(
  run: () => Promise<Value> | Value
): Promise<FigureEditResult<Value>> => {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    return toFailure(error)
  }
}

export const createFigureEditCommands = (
  dependencies: FigureEditCommandDependencies
): FigureEditCommands => {
  const { documents } = dependencies
  const watched = new WeakSet<ApplicationCallerLease>()
  const caller = (
    invocation: ApplicationInvocation<readonly unknown[]>
  ): ApplicationCallerLease => {
    requireDesktopCaller(invocation.callerContext)
    const lease = invocation.callerLease
    if (lease.signal.aborted || !lease.isCurrent())
      throw new Error('Edit caller is no longer valid.')
    if (!watched.has(lease)) {
      watched.add(lease)
      lease.signal.addEventListener('abort', () => documents.releaseOwner(lease), { once: true })
    }
    return lease
  }
  return {
    open: (invocation) =>
      attempt(() => {
        const owner = caller(invocation)
        const {
          page: requestedPage,
          versionId,
          ...identity
        } = openRequest.parse(invocation.args[0])
        return documents.attach(owner, identity, versionId, requestedPage)
      }),
    apply: (invocation) =>
      attempt(() => {
        const owner = caller(invocation)
        const request = applyRequest.parse(invocation.args[0])
        return documents.apply(
          request.figureId,
          request.action as FigureEditApplyRequest['action'],
          {
            owner,
            actor: 'user',
            ...(request.expectedRevision !== undefined
              ? { expectedRevision: request.expectedRevision }
              : {}),
            ...(request.page !== undefined ? { page: request.page } : {})
          }
        )
      }),
    render: (invocation) =>
      attempt(() => {
        const owner = caller(invocation)
        const request = renderRequest.parse(invocation.args[0])
        return documents.renderView(request.figureId, {
          owner,
          ...(request.page !== undefined ? { page: request.page } : {})
        })
      }),
    inspect: (invocation) =>
      attempt(() => {
        const owner = caller(invocation)
        return documents.inspect(inspectRequest.parse(invocation.args[0]), owner)
      }),
    save: (invocation) =>
      attempt(async () => {
        const owner = caller(invocation)
        const request = saveRequest.parse(invocation.args[0])
        const result = await dependencies.withDataRootWrite(() =>
          documents.save(request.figureId, {
            owner,
            actor: 'user',
            expectedHeadVersionId: request.expectedHeadVersionId,
            operationId: request.operationId,
            summary: 'Edited in the figure editor'
          })
        )
        dependencies.onSaved?.(request.figureId, result)
        return result
      }),
    close: async (invocation) => {
      const [figureId] = invocation.args
      if (typeof figureId === 'string') documents.release(caller(invocation), figureId)
    }
  }
}
