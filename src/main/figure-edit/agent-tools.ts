import { z } from 'zod'

import { parseArtifactVersionLocator } from '../../shared/artifact-version-locator'
import { MAX_FIGURE_OPERATIONS } from '../../shared/figure-edit'
import type { ManagedFileIdentity } from '../../shared/managed-file-versions'
import { parseUploadVersionReference } from '../../shared/uploads'

const pathField = z
  .string()
  .min(1)
  .describe(
    'The figure (.vsz) the user referenced: an artifact version locator or upload reference from this session.'
  )

export const readFigureInput = z.object({ path: pathField }).strict()

export const readFigureSettingsInput = z
  .object({
    path: pathField,
    widgetPath: z
      .string()
      .min(1)
      .max(512)
      .describe('Widget path from read_figure, such as /page1/graph1/xy1.')
  })
  .strict()

export const applyFigureOperationsInput = z
  .object({
    path: pathField,
    expectedRevision: z
      .number()
      .int()
      .min(0)
      .describe('The revision returned by read_figure. A stale revision is refused.'),
    operations: z
      .array(z.record(z.string(), z.unknown()))
      .min(1)
      .max(MAX_FIGURE_OPERATIONS)
      .describe('Edit operations; all of them apply as one undo step, or none do.'),
    label: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('A short description of the change, shown in undo and version history.')
  })
  .strict()

export const snapshotFigureInput = z
  .object({
    path: pathField,
    page: z.number().int().min(0).max(999).optional(),
    dpi: z.number().int().min(40).max(200).optional()
  })
  .strict()

export type ReadFigureInput = z.infer<typeof readFigureInput>
export type ReadFigureSettingsInput = z.infer<typeof readFigureSettingsInput>
export type ApplyFigureOperationsInput = z.infer<typeof applyFigureOperationsInput>
export type SnapshotFigureInput = z.infer<typeof snapshotFigureInput>

export type FigureTarget = Readonly<{ identity: ManagedFileIdentity; versionId: string }>

// Only figures of this agent session's project and session are reachable.
export const resolveFigureTarget = (
  projectId: string,
  sessionId: string,
  path: string
): FigureTarget | undefined => {
  const artifact = parseArtifactVersionLocator(path)
  if (artifact) {
    if (artifact.projectId !== projectId || artifact.appSessionId !== sessionId) return undefined
    return {
      identity: { source: 'artifact', projectId, fileId: artifact.artifactId },
      versionId: artifact.versionId
    }
  }
  const upload = parseUploadVersionReference(path)
  if (!upload?.fileId || upload.projectId !== projectId || upload.sessionId !== sessionId) {
    return undefined
  }
  return {
    identity: { source: 'upload', projectId, fileId: upload.fileId },
    versionId: upload.versionId
  }
}
