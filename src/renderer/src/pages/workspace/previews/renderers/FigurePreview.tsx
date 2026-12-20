import { useEffect, useMemo, useState } from 'react'

import type { ManagedFileIdentity } from '../../../../../../shared/managed-file-versions'
import { FigureEditSurface } from '../FigureEditSurface'
import type { PreviewFileRendererProps } from '../preview-types'
import { CodePreviewRenderer } from './CodePreview'

type HeadLookup = { key: string; head: { headVersionId: string; canEdit: boolean } | null }

// A Veusz figure (.vsz) opens in the figure editor at its latest version. An earlier version, a
// file outside managed storage, or an app without the figure editor shows the file's text instead.
const FigurePreviewRenderer = (props: PreviewFileRendererProps): React.JSX.Element => {
  const { item, readOnly } = props
  const identity = useMemo<ManagedFileIdentity | undefined>(
    () =>
      item.projectId &&
      item.managedFileId &&
      (!item.source || item.source === 'upload' || item.source === 'artifact')
        ? {
            source: item.source === 'upload' ? 'upload' : 'artifact',
            projectId: item.projectId,
            fileId: item.managedFileId
          }
        : undefined,
    [item.managedFileId, item.projectId, item.source]
  )
  const key = identity ? `${identity.source}:${identity.projectId}:${identity.fileId}` : ''
  const editorAvailable = Boolean(identity && window.api.figureEdit)
  const [lookup, setLookup] = useState<HeadLookup>()

  useEffect(() => {
    if (!identity || !editorAvailable) return
    let current = true
    const settle = (head: HeadLookup['head']): void => {
      if (current) setLookup({ key, head })
    }
    void window.api.managedFileVersions
      .inspect(identity)
      .then((result) =>
        settle(
          result.ok
            ? {
                headVersionId: result.value.headVersionId,
                // canEdit covers plain-text editing only, so a .vsz always reports false; like the
                // PPTX editor, only a read-only project or a deleted file stops figure editing.
                canEdit:
                  result.value.unavailableReason !== 'PROJECT_NOT_WRITABLE' &&
                  result.value.unavailableReason !== 'FILE_DELETED'
              }
            : null
        )
      )
      .catch(() => settle(null))
    return () => {
      current = false
    }
  }, [editorAvailable, identity, key])

  if (!identity || !editorAvailable) return <CodePreviewRenderer {...props} />
  if (lookup?.key !== key) return <div className="h-full bg-card" aria-busy="true" />
  const head = lookup.head
  const historical =
    head !== null &&
    item.selectedVersionId !== undefined &&
    item.selectedVersionId !== head.headVersionId
  if (head === null || historical) return <CodePreviewRenderer {...props} />
  return (
    <FigureEditSurface
      identity={identity}
      versionId={head.headVersionId}
      readOnly={!!readOnly || !head.canEdit}
    />
  )
}

export { FigurePreviewRenderer }
