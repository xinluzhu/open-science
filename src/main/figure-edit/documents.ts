import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  figureOperationsSchema,
  isFigureFileName,
  summarizeFigureOperations,
  toEngineOperation,
  type FigureEditAction,
  type FigureEditActor,
  type FigureEditChangedEvent,
  type FigureEditErrorCode,
  type FigureEditInspectRequest,
  type FigureEditInspectResult,
  type FigureEditView,
  type FigureEngineState,
  type FigureOutline,
  type FigurePageRender,
  type FigureWidgetSchema
} from '../../shared/figure-edit'
import type { ManagedFileIdentity, SaveTextEditResult } from '../../shared/managed-file-versions'
import { ManagedFileVersionError } from '../managed-file-versions/error'
import type { ManagedFileVersionService } from '../managed-file-versions/service'
import { FigureEngineError, type FigureEngineProcess } from './engine-process'
import { toEngineState, toHit, toOutline, toPageRender, toWidgetSchema } from './engine-results'

export type FigureEngine = Pick<FigureEngineProcess, 'call' | 'close' | 'alive'>

type VersionService = Pick<ManagedFileVersionService, 'openVersion' | 'saveBinaryEdit'>

class FigureEditError extends Error {
  constructor(
    readonly code: FigureEditErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'FigureEditError'
  }
}

const MAX_FIGURE_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_OPEN = 4
const DEFAULT_IDLE_MS = 5 * 60_000

type LiveFigure = {
  id: string
  key: string
  identity: ManagedFileIdentity
  name: string
  engine: FigureEngine
  dir: string
  basedOnVersionId: string
  savedRevision: number
  state: FigureEngineState
  page: number
  owners: Set<object>
  lastUsed: number
  lastActor: FigureEditActor | null
  // Edit actions (operation batches, undo, redo) since the document was opened or saved.
  editsSinceSave: number
  queue: Promise<unknown>
}

export type FigureDocumentsOptions = {
  service: VersionService
  // Starts a figure engine. Throws FigureEditError('ENGINE_UNAVAILABLE') when it cannot.
  startEngine: () => FigureEngine
  onChanged?: (event: FigureEditChangedEvent) => void
  maxOpen?: number
  idleMs?: number
  now?: () => number
  makeTempDir?: () => Promise<string>
}

const keyOf = (identity: ManagedFileIdentity): string =>
  [identity.source, identity.projectId, identity.fileId].join('\u0000')

const fromEngineError = (error: unknown): unknown => {
  if (!(error instanceof FigureEngineError)) return error
  switch (error.code) {
    case 'not_found':
      return new FigureEditError('NOT_FOUND', error.message)
    case 'bad_request':
    case 'invalid_value':
      return new FigureEditError('OPERATION_REJECTED', error.message)
    case 'unsafe_document':
      return new FigureEditError(
        'UNSAFE_DOCUMENT',
        'The figure file contains commands that are not allowed, so it was not opened.'
      )
    case 'load_failed':
      return new FigureEditError('LOAD_FAILED', 'The figure file could not be read.')
    case 'nothing_to_undo':
      return new FigureEditError('NOTHING_TO_UNDO', 'There is nothing to undo.')
    case 'nothing_to_redo':
      return new FigureEditError('NOTHING_TO_REDO', 'There is nothing to redo.')
    case 'engine_unavailable':
      return new FigureEditError('ENGINE_UNAVAILABLE', 'The figure engine could not be started.')
    default:
      return new FigureEditError('ENGINE_FAILED', 'The figure engine stopped working.')
  }
}

// Open figures, one Veusz engine each. The editor surface and the agent tools edit the same
// document: an agent edit shows up in the open editor, and a user edit is what the agent reads.
class FigureDocuments {
  private readonly figures = new Map<string, LiveFigure>()
  private readonly byId = new Map<string, LiveFigure>()
  private readonly opening = new Map<string, Promise<LiveFigure>>()
  private sweepTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly options: FigureDocumentsOptions) {}

  // ---------------------------------------------------------------- opening and closing

  async attach(
    owner: object,
    identity: ManagedFileIdentity,
    versionId: string,
    page = 0
  ): Promise<FigureEditView> {
    const figure = await this.ensure(identity, versionId)
    figure.owners.add(owner)
    return this.exclusive(figure, async () => this.view(figure, await this.render(figure, page)))
  }

  // For the agent: the open document of this file, or the given version opened now.
  async forAgent(identity: ManagedFileIdentity, headVersionId: string): Promise<string> {
    return (await this.ensure(identity, headVersionId)).id
  }

  liveFigureOf(identity: ManagedFileIdentity): string | undefined {
    return this.figures.get(keyOf(identity))?.id
  }

  release(owner: object, figureId: string): void {
    const figure = this.byId.get(figureId)
    if (!figure?.owners.delete(owner)) return
    figure.lastUsed = this.now()
    this.scheduleSweep()
  }

  releaseOwner(owner: object): void {
    for (const figure of this.byId.values()) {
      if (figure.owners.delete(owner)) figure.lastUsed = this.now()
    }
    this.scheduleSweep()
  }

  // Closes figures that nobody shows and that have no unsaved changes.
  async sweep(): Promise<void> {
    const cutoff = this.now() - (this.options.idleMs ?? DEFAULT_IDLE_MS)
    const idle = [...this.byId.values()].filter(
      (figure) => figure.owners.size === 0 && !this.dirty(figure) && figure.lastUsed <= cutoff
    )
    await Promise.all(idle.map((figure) => this.discard(figure)))
  }

  async shutdown(): Promise<void> {
    if (this.sweepTimer) clearTimeout(this.sweepTimer)
    await Promise.all([...this.byId.values()].map((figure) => this.discard(figure)))
  }

  identityOf(figureId: string): ManagedFileIdentity | undefined {
    return this.byId.get(figureId)?.identity
  }

  // ---------------------------------------------------------------- editing

  async apply(
    figureId: string,
    action: FigureEditAction,
    options: { owner?: object; actor: FigureEditActor; expectedRevision?: number; page?: number }
  ): Promise<FigureEditView> {
    const figure = this.figure(figureId, options.owner)
    const operations =
      action.kind === 'operations' ? this.parseOperations(action.operations) : undefined
    return this.exclusive(figure, async () => {
      if (
        options.expectedRevision !== undefined &&
        options.expectedRevision !== figure.state.revision
      ) {
        throw new FigureEditError(
          'STALE_REVISION',
          'The figure changed since it was read. Read it again before editing.'
        )
      }
      if (operations) {
        const label =
          action.kind === 'operations' && action.label
            ? action.label.slice(0, 200)
            : summarizeFigureOperations(operations)
        await this.call(figure, 'apply', { ops: operations.map(toEngineOperation), label })
      } else {
        await this.call(figure, action.kind === 'undo' ? 'undo' : 'redo')
      }
      figure.lastActor = options.actor
      figure.editsSinceSave += 1
      const render = await this.render(figure, options.page ?? figure.page)
      this.emit(figure, options.actor, null)
      return this.view(figure, render)
    })
  }

  async renderView(
    figureId: string,
    options: { owner?: object; page?: number }
  ): Promise<FigureEditView> {
    const figure = this.figure(figureId, options.owner)
    return this.exclusive(figure, async () =>
      this.view(figure, await this.render(figure, options.page ?? figure.page))
    )
  }

  async inspect(
    request: FigureEditInspectRequest,
    owner?: object
  ): Promise<FigureEditInspectResult> {
    const figure = this.figure(request.figureId, owner)
    return this.exclusive(figure, async () => {
      switch (request.kind) {
        case 'hit':
          return {
            kind: 'hit',
            hit: toHit(
              await this.call(figure, 'hit', {
                page: request.page ?? figure.page,
                x_mm: request.xMm,
                y_mm: request.yMm
              })
            )
          }
        case 'schema':
          return { kind: 'schema', schema: await this.schemaOf(figure, request.path) }
        case 'outline':
          return { kind: 'outline', outline: await this.outlineOf(figure) }
      }
    })
  }

  async outline(
    figureId: string
  ): Promise<FigureOutline & { dirty: boolean; basedOnVersionId: string }> {
    const figure = this.figure(figureId)
    return this.exclusive(figure, async () => ({
      ...(await this.outlineOf(figure)),
      dirty: this.dirty(figure),
      basedOnVersionId: figure.basedOnVersionId
    }))
  }

  async schema(figureId: string, path: string): Promise<FigureWidgetSchema> {
    const figure = this.figure(figureId)
    return this.exclusive(figure, () => this.schemaOf(figure, path))
  }

  async snapshot(figureId: string, page: number, dpi: number): Promise<string> {
    const figure = this.figure(figureId)
    return this.exclusive(figure, async () => {
      const result = (await this.call(figure, 'snapshot', { page, dpi })) as {
        png_base64?: unknown
      }
      if (typeof result.png_base64 !== 'string') {
        throw new FigureEditError('ENGINE_FAILED', 'The figure engine returned no picture.')
      }
      return result.png_base64
    })
  }

  // Writes the document as a new version of the managed file.
  async save(
    figureId: string,
    request: {
      owner?: object
      actor: FigureEditActor
      expectedHeadVersionId: string
      operationId: string
      summary: string
      opCount?: number
    }
  ): Promise<SaveTextEditResult> {
    const figure = this.figure(figureId, request.owner)
    return this.exclusive(figure, async () => {
      const path = join(figure.dir, 'save.vsz')
      await this.call(figure, 'save', { path })
      const revision = figure.state.revision
      const content = new Uint8Array(await readFile(path))
      let result: SaveTextEditResult
      try {
        result = await this.options.service.saveBinaryEdit({
          ...figure.identity,
          basedOnVersionId: figure.basedOnVersionId,
          expectedHeadVersionId: request.expectedHeadVersionId,
          operationId: request.operationId,
          content,
          actor: request.actor,
          summary: (request.summary || 'Figure edit').slice(0, 500),
          opCount: Math.min(request.opCount ?? figure.editsSinceSave, 10_000)
        })
      } catch (error) {
        if (error instanceof ManagedFileVersionError) {
          throw new FigureEditError('VERSION_UNAVAILABLE', 'The figure could not be saved.')
        }
        throw error
      }
      if (result.kind !== 'conflict') {
        figure.basedOnVersionId = result.headVersionId
        figure.savedRevision = revision
        figure.editsSinceSave = 0
        this.emit(figure, request.actor, result.headVersionId)
      }
      return result
    })
  }

  basedOnVersionOf(figureId: string): string {
    return this.figure(figureId).basedOnVersionId
  }

  isDirty(figureId: string): boolean {
    return this.dirty(this.figure(figureId))
  }

  // ---------------------------------------------------------------- internals

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private dirty(figure: LiveFigure): boolean {
    return figure.state.revision !== figure.savedRevision
  }

  private figure(figureId: string, owner?: object): LiveFigure {
    const figure = this.byId.get(figureId)
    if (!figure || (owner !== undefined && !figure.owners.has(owner))) {
      throw new FigureEditError('FIGURE_NOT_OPEN', 'The figure is not open.')
    }
    figure.lastUsed = this.now()
    return figure
  }

  private parseOperations(raw: unknown): ReturnType<typeof figureOperationsSchema.parse> {
    const parsed = figureOperationsSchema.safeParse(raw)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const where = issue?.path.length ? ` (at ${issue.path.join('.')})` : ''
      throw new FigureEditError(
        'INVALID_OPERATIONS',
        `${issue?.message ?? 'Edit operations are invalid.'}${where}`
      )
    }
    return parsed.data
  }

  private exclusive<Result>(figure: LiveFigure, task: () => Promise<Result>): Promise<Result> {
    const result = figure.queue.then(task)
    figure.queue = result.catch(() => undefined)
    return result
  }

  private async call(
    figure: LiveFigure,
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    let result: unknown
    try {
      result = await figure.engine.call(method, params)
    } catch (error) {
      if (!figure.engine.alive) await this.discard(figure)
      throw fromEngineError(error)
    }
    if (result && typeof result === 'object' && 'revision' in result) {
      figure.state = toEngineState(result)
    }
    return result
  }

  private async render(figure: LiveFigure, page: number): Promise<FigurePageRender> {
    const target = Math.max(0, Math.min(page, Math.max(0, figure.state.pages - 1)))
    const render = toPageRender(await this.call(figure, 'render', { page: target }))
    figure.page = render.page
    return render
  }

  private async schemaOf(figure: LiveFigure, path: string): Promise<FigureWidgetSchema> {
    return toWidgetSchema(await this.call(figure, 'schema', { path }))
  }

  private async outlineOf(figure: LiveFigure): Promise<FigureOutline> {
    return toOutline(await this.call(figure, 'outline'))
  }

  private view(figure: LiveFigure, render: FigurePageRender): FigureEditView {
    return {
      ...render,
      figureId: figure.id,
      name: figure.name,
      basedOnVersionId: figure.basedOnVersionId,
      dirty: this.dirty(figure),
      lastActor: figure.lastActor
    }
  }

  private emit(figure: LiveFigure, actor: FigureEditActor, savedVersionId: string | null): void {
    this.options.onChanged?.({
      figureId: figure.id,
      identity: figure.identity,
      revision: figure.state.revision,
      actor,
      savedVersionId
    })
  }

  private async ensure(identity: ManagedFileIdentity, versionId: string): Promise<LiveFigure> {
    const key = keyOf(identity)
    const pending = this.opening.get(key)
    if (pending) await pending.catch(() => undefined)
    const existing = this.figures.get(key)
    if (existing && existing.engine.alive) {
      // Unsaved edits win over a request for another version; the view says what it is based on.
      if (existing.basedOnVersionId !== versionId && !this.dirty(existing)) {
        await this.exclusive(existing, () => this.load(existing, versionId))
      }
      existing.lastUsed = this.now()
      return existing
    }
    if (existing) await this.discard(existing)
    const opening = this.create(identity, versionId)
    this.opening.set(key, opening)
    try {
      return await opening
    } finally {
      this.opening.delete(key)
    }
  }

  private async create(identity: ManagedFileIdentity, versionId: string): Promise<LiveFigure> {
    await this.makeRoom()
    const engine = this.options.startEngine()
    const dir = await (
      this.options.makeTempDir ?? (() => mkdtemp(join(tmpdir(), 'open-science-figure-')))
    )()
    const figure: LiveFigure = {
      id: randomUUID(),
      key: keyOf(identity),
      identity,
      name: '',
      engine,
      dir,
      basedOnVersionId: versionId,
      savedRevision: 0,
      state: { revision: 0, canUndo: false, canRedo: false, pages: 0 },
      page: 0,
      owners: new Set(),
      lastUsed: this.now(),
      lastActor: null,
      editsSinceSave: 0,
      queue: Promise.resolve()
    }
    try {
      await this.load(figure, versionId)
    } catch (error) {
      await engine.close().catch(() => undefined)
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    this.figures.set(figure.key, figure)
    this.byId.set(figure.id, figure)
    return figure
  }

  private async load(figure: LiveFigure, versionId: string): Promise<void> {
    const { name, bytes } = await this.read(figure.identity, versionId)
    const path = join(figure.dir, 'open.vsz')
    await writeFile(path, bytes)
    await this.call(figure, 'open', { path })
    figure.name = name
    figure.basedOnVersionId = versionId
    figure.savedRevision = figure.state.revision
    figure.lastActor = null
    figure.editsSinceSave = 0
  }

  private async read(
    identity: ManagedFileIdentity,
    versionId: string
  ): Promise<{ name: string; bytes: Uint8Array }> {
    let lease: Awaited<ReturnType<VersionService['openVersion']>>
    try {
      lease = await this.options.service.openVersion(identity, versionId)
    } catch (error) {
      if (error instanceof ManagedFileVersionError) {
        throw new FigureEditError('VERSION_UNAVAILABLE', 'The figure version is not available.')
      }
      throw error
    }
    try {
      const name = lease.logicalFile.displayName
      if (!isFigureFileName(name)) {
        throw new FigureEditError('LOAD_FAILED', 'Only .vsz files open in the figure editor.')
      }
      if (lease.size > MAX_FIGURE_BYTES) {
        throw new FigureEditError('LOAD_FAILED', 'The figure file is too large to open.')
      }
      const bytes = await lease.readRange(0, lease.size)
      await lease.verifyUnchanged()
      return { name, bytes }
    } finally {
      await lease.close()
    }
  }

  private async makeRoom(): Promise<void> {
    const limit = this.options.maxOpen ?? DEFAULT_MAX_OPEN
    if (this.byId.size < limit) return
    const closable = [...this.byId.values()]
      .filter((figure) => figure.owners.size === 0 && !this.dirty(figure))
      .sort((a, b) => a.lastUsed - b.lastUsed)
    for (const figure of closable) {
      if (this.byId.size < limit) return
      await this.discard(figure)
    }
    if (this.byId.size >= limit) {
      throw new FigureEditError(
        'TOO_MANY_OPEN',
        'Too many figures are open. Save or close one and try again.'
      )
    }
  }

  private async discard(figure: LiveFigure): Promise<void> {
    if (this.byId.get(figure.id) === figure) this.byId.delete(figure.id)
    if (this.figures.get(figure.key) === figure) this.figures.delete(figure.key)
    await figure.engine.close().catch(() => undefined)
    await rm(figure.dir, { recursive: true, force: true }).catch(() => undefined)
  }

  private scheduleSweep(): void {
    if (this.sweepTimer) return
    const idleMs = this.options.idleMs ?? DEFAULT_IDLE_MS
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = undefined
      void this.sweep()
    }, idleMs + 1_000)
    this.sweepTimer.unref?.()
  }
}

export { FigureDocuments, FigureEditError }
