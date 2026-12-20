import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  FigureSettingEntry,
  FigureSettingGroup,
  FigureWidgetSchema
} from '../../../../../shared/figure-edit'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

export type FigurePropertyChange = { path: string; text: string } | { path: string; value: boolean }

type FigurePropertyPanelProps = {
  schema: FigureWidgetSchema | undefined
  disabled: boolean
  onChange: (change: FigurePropertyChange) => void
}

const matches = (setting: FigureSettingEntry, filter: string): boolean =>
  !filter ||
  setting.label.toLowerCase().includes(filter) ||
  setting.path.toLowerCase().includes(filter)

const filterGroup = (group: FigureSettingGroup, filter: string): FigureSettingGroup | undefined => {
  const settings = group.settings.filter((setting) => matches(setting, filter))
  const groups = group.groups
    .map((child) => filterGroup(child, filter))
    .filter((child): child is FigureSettingGroup => child !== undefined)
  if (!settings.length && !groups.length && !(filter && group.label.toLowerCase().includes(filter)))
    return undefined
  return {
    ...group,
    settings: filter && group.label.toLowerCase().includes(filter) ? group.settings : settings,
    groups
  }
}

// One setting. Veusz parses the text the same way as in its own editor, so plain text fields
// accept units and keywords such as "1.5pt", "Auto" or "#1f4e9c".
const SettingField = ({
  setting,
  disabled,
  onChange
}: {
  setting: FigureSettingEntry
  disabled: boolean
  onChange: (change: FigurePropertyChange) => void
}): React.JSX.Element => {
  const id = `figure-setting-${setting.path.replace(/[^A-Za-z0-9_-]/g, '-')}`
  const label = (
    <label
      htmlFor={id}
      className="min-w-0 truncate text-xs text-muted-foreground"
      title={setting.descr || undefined}
    >
      {setting.label}
    </label>
  )
  if (setting.type === 'Bool') {
    return (
      <div className="flex min-h-8 items-center justify-between gap-2">
        {label}
        <Switch
          id={id}
          size="sm"
          checked={setting.value === true}
          disabled={disabled}
          onCheckedChange={(checked) => onChange({ path: setting.path, value: checked })}
        />
      </div>
    )
  }
  const listed = setting.closedChoice && setting.choices ? setting.choices.map(String) : undefined
  // A drop-down needs the current value among non-empty choices; otherwise keep the text field.
  const choices =
    listed && !listed.includes('') && listed.includes(setting.text) ? listed : undefined
  if (choices) {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-center gap-2">
        {label}
        <Select
          value={setting.text}
          disabled={disabled}
          onValueChange={(text) => onChange({ path: setting.path, text })}
        >
          <SelectTrigger id={id} className="h-7 w-full min-w-0 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {choice}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    )
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-center gap-2">
      {label}
      <Input
        // Remount when the engine reports a new value, so the field shows what was applied.
        key={setting.text}
        id={id}
        defaultValue={setting.text}
        disabled={disabled}
        className="h-7 text-xs"
        spellCheck={false}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            event.currentTarget.value = setting.text
            event.currentTarget.blur()
          }
        }}
        onBlur={(event) => {
          const text = event.currentTarget.value
          if (text !== setting.text) onChange({ path: setting.path, text })
        }}
      />
    </div>
  )
}

const SettingGroup = ({
  group,
  prefix,
  disabled,
  open,
  onChange
}: {
  group: FigureSettingGroup
  prefix: string
  disabled: boolean
  open: boolean
  onChange: (change: FigurePropertyChange) => void
}): React.JSX.Element => (
  <details className="group border-t border-border/40 py-1" open={open}>
    <summary className="flex h-8 cursor-pointer select-none items-center rounded-md px-1 text-xs font-medium hover:bg-muted focus-visible:keyboard-focus">
      {group.label}
    </summary>
    <div className="flex flex-col gap-1.5 px-1 pb-2 pt-1">
      {group.settings.map((setting) => (
        <SettingField
          key={setting.path}
          setting={setting}
          disabled={disabled}
          onChange={onChange}
        />
      ))}
      {group.groups.map((child) => (
        <SettingGroup
          key={`${prefix}${child.name}`}
          group={child}
          prefix={`${prefix}${child.name}/`}
          disabled={disabled}
          open={open}
          onChange={onChange}
        />
      ))}
    </div>
  </details>
)

// Settings of the selected element, generated from the types Veusz reports for it.
const FigurePropertyPanel = ({
  schema,
  disabled,
  onChange
}: FigurePropertyPanelProps): React.JSX.Element => {
  const { t } = useTranslation()
  const [filter, setFilter] = useState('')
  const needle = filter.trim().toLowerCase()
  const visible = useMemo(() => {
    if (!schema) return undefined
    return {
      settings: schema.settings.filter((setting) => matches(setting, needle)),
      groups: schema.groups
        .map((group) => filterGroup(group, needle))
        .filter((group): group is FigureSettingGroup => group !== undefined)
    }
  }, [needle, schema])

  if (!schema || !visible) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        {t('Select an element in the figure to edit it.')}
      </p>
    )
  }
  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex flex-col gap-2 border-b border-border/20 p-3">
        <p className="truncate text-sm font-medium" title={schema.path}>
          {schema.path.split('/').filter(Boolean).at(-1) ?? schema.path}
          <span className="ml-1.5 text-xs font-normal text-muted-foreground">{schema.type}</span>
        </p>
        <Input
          type="search"
          value={filter}
          aria-label={t('Filter settings')}
          placeholder={t('Filter settings')}
          className="h-7 text-xs"
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {visible.settings.length > 0 && (
          <div className="flex flex-col gap-1.5 px-1 pb-2">
            {visible.settings.map((setting) => (
              <SettingField
                key={setting.path}
                setting={setting}
                disabled={disabled}
                onChange={onChange}
              />
            ))}
          </div>
        )}
        {visible.groups.map((group) => (
          <SettingGroup
            key={group.name}
            group={group}
            prefix={`${group.name}/`}
            disabled={disabled}
            open={needle.length > 0}
            onChange={onChange}
          />
        ))}
        {!visible.settings.length && !visible.groups.length && (
          <p className="p-2 text-xs text-muted-foreground">{t('No settings match.')}</p>
        )}
      </div>
    </div>
  )
}

export { FigurePropertyPanel }
