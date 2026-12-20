// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FigureWidgetSchema } from '../../../../../shared/figure-edit'
import { FigurePropertyPanel } from './FigurePropertyPanel'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const schema: FigureWidgetSchema = {
  path: '/page1/graph1/key1',
  type: 'key',
  settings: [
    {
      path: 'horzPosn',
      type: 'AlignHorzWManual',
      label: 'Horz posn',
      descr: '',
      text: 'right',
      value: 'right',
      reference: false,
      choices: ['left', 'centre', 'right', 'manual'],
      closedChoice: true
    },
    {
      path: 'columns',
      type: 'Int',
      label: 'Columns',
      descr: '',
      text: '1',
      value: 1,
      reference: true
    },
    {
      path: 'hide',
      type: 'Bool',
      label: 'Hide',
      descr: '',
      text: 'False',
      value: false,
      reference: true
    }
  ],
  groups: [
    {
      name: 'Text',
      label: 'Text',
      settings: [
        {
          path: 'Text/color',
          type: 'Color',
          label: 'Color',
          descr: '',
          text: 'foreground',
          value: 'foreground',
          reference: true,
          choices: ['foreground', 'black']
        }
      ],
      groups: []
    }
  ]
}

afterEach(cleanup)

describe('FigurePropertyPanel', () => {
  it('offers a drop-down for closed choices and a text field for open ones', () => {
    render(<FigurePropertyPanel schema={schema} disabled={false} onChange={vi.fn()} />)
    expect(screen.getByRole('combobox', { name: 'Horz posn' })).toBeTruthy()
    expect((screen.getByLabelText('Color') as HTMLInputElement).tagName).toBe('INPUT')
  })

  it('lets settings that still follow their defaults be edited', () => {
    const onChange = vi.fn()
    render(<FigurePropertyPanel schema={schema} disabled={false} onChange={onChange} />)
    const columns = screen.getByLabelText('Columns') as HTMLInputElement
    expect(columns.disabled).toBe(false)
    fireEvent.change(columns, { target: { value: '2' } })
    fireEvent.blur(columns)
    expect(onChange).toHaveBeenCalledWith({ path: 'columns', text: '2' })
    fireEvent.click(screen.getByRole('switch', { name: 'Hide' }))
    expect(onChange).toHaveBeenCalledWith({ path: 'hide', value: true })
  })
})
