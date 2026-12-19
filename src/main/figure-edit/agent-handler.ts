import { randomUUID } from 'node:crypto'

import type { FigureOutlineNode, FigureSettingGroup } from '../../shared/figure-edit'
import { summarizeFigureOperations, type FigureOperation } from '../../shared/figure-edit'
import type { ManagedFileVersionService } from '../managed-file-versions/service'
import {
  resolveFigureTarget,
  type ApplyFigureOperationsInput,
  type FigureTarget,
  type ReadFigureInput,
  type ReadFigureSettingsInput,
  type SnapshotFigureInput
} from './agent-tools'
import { FigureEditError, type FigureDocuments } from './documents'

type AgentService = Pick<ManagedFileVersionService, 'inspect'>

type FigureAgentDocuments = Pick<
  FigureDocuments,
  'forAgent' | 'outline' | 'schema' | 'apply' | 'save' | 'snapshot' | 'basedOnVersionOf'
>

export type FigureAgentContext = Readonly<{
  projectId: string
  sessionId: string
  signal: AbortSignal
}>

class FigureAgentError extends Error {
  constructor(code: string, message: string) {
    super(`${code}: ${message}`)
    this.name = 'FigureAgentError'
  }
}

const agentError = (error: unknown): unknown =>
  error instanceof FigureEditError
    ? new FigureAgentError(`FIGURE_${error.code}`, error.message)
    : error

const compactTree = (node: FigureOutlineNode): object => ({
  path: node.path,
  type: node.type,
  ...(node.children.length ? { children: node.children.map(compactTree) } : {})
})

const compactGroup = (group: FigureSettingGroup): object => ({
  group: group.name,
  settings: group.settings.map((setting) => ({
    name: setting.path,
    type: setting.type,
    text: setting.text,
    ...(setting.choices ? { choices: setting.choices } : {})
  })),
  ...(group.groups.length ? { groups: group.groups.map(compactGroup) } : {})
})

// The agent's side of the figure editor. It edits the same open document as the editor surface,
// and each accepted batch is saved at once as a new version (one undo step in the editor).
class FigureAgentHandler {
  constructor(
    private readonly service: AgentService,
    private readonly documents: FigureAgentDocuments,
    private readonly newOperationId: () => string = randomUUID
  ) {}

  async read(context: FigureAgentContext, input: ReadFigureInput): Promise<object> {
    return this.guard(async () => {
      const figureId = await this.open(context, input.path)
      const outline = await this.documents.outline(figureId)
      return {
        revision: outline.revision,
        basedOnVersionId: outline.basedOnVersionId,
        unsavedUserEdits: outline.dirty,
        pagesMm: outline.pagesMm,
        widgets: compactTree(outline.tree),
        datasets: outline.datasets,
        canUndo: outline.canUndo,
        note: 'Pass revision as expectedRevision to apply_figure_operations. Call read_figure_settings for a widget to see its setting names and current values.'
      }
    })
  }

  async settings(context: FigureAgentContext, input: ReadFigureSettingsInput): Promise<object> {
    return this.guard(async () => {
      const figureId = await this.open(context, input.path)
      const schema = await this.documents.schema(figureId, input.widgetPath)
      return {
        path: schema.path,
        type: schema.type,
        settings: schema.settings.map((setting) => ({
          name: setting.path,
          type: setting.type,
          text: setting.text,
          ...(setting.choices ? { choices: setting.choices } : {})
        })),
        groups: schema.groups.map(compactGroup)
      }
    })
  }

  async apply(context: FigureAgentContext, input: ApplyFigureOperationsInput): Promise<object> {
    return this.guard(async () => {
      const figureId = await this.open(context, input.path)
      context.signal.throwIfAborted()
      const view = await this.documents.apply(
        figureId,
        {
          kind: 'operations',
          operations: input.operations as FigureOperation[],
          ...(input.label ? { label: input.label } : {})
        },
        { actor: 'agent', expectedRevision: input.expectedRevision }
      )
      const summary =
        input.label ?? summarizeFigureOperations(input.operations as FigureOperation[])
      const saved = await this.documents.save(figureId, {
        actor: 'agent',
        expectedHeadVersionId: this.documents.basedOnVersionOf(figureId),
        operationId: this.newOperationId(),
        summary
      })
      return {
        revision: view.revision,
        saved:
          saved.kind === 'conflict'
            ? {
                status: 'not-saved',
                reason:
                  'The file has a newer version from elsewhere. The edit is in the open figure; the user can save it.'
              }
            : {
                status: saved.kind === 'created' ? 'saved' : 'unchanged',
                versionId: saved.headVersionId
              },
        canUndo: view.canUndo,
        note: 'The user sees this edit at once and can undo it in one step. Call snapshot_figure to look at the result.'
      }
    })
  }

  async snapshot(context: FigureAgentContext, input: SnapshotFigureInput): Promise<string> {
    return this.guard(async () => {
      const figureId = await this.open(context, input.path)
      return this.documents.snapshot(figureId, input.page ?? 0, input.dpi ?? 110)
    })
  }

  private async guard<Result>(run: () => Promise<Result>): Promise<Result> {
    try {
      return await run()
    } catch (error) {
      throw agentError(error)
    }
  }

  private async open(context: FigureAgentContext, path: string): Promise<string> {
    const target = this.target(context, path)
    const headVersionId = (
      await this.service.inspect({ ...target.identity, versionId: target.versionId })
    ).headVersionId
    return this.documents.forAgent(target.identity, headVersionId)
  }

  private target(context: FigureAgentContext, path: string): FigureTarget {
    const target = resolveFigureTarget(context.projectId, context.sessionId, path)
    if (!target) {
      throw new FigureAgentError(
        'FIGURE_TARGET_INVALID',
        'Path is not a figure version in this session.'
      )
    }
    return target
  }
}

export { FigureAgentError, FigureAgentHandler }
