import { describe, expect, it } from 'vitest'

import {
  figureEngineEnvironment,
  figureEngineScriptPath,
  locateFigureEngine
} from './engine-runtime'

describe('figure engine runtime', () => {
  it('finds the engine script beside an unpacked asar', () => {
    expect(figureEngineScriptPath('/opt/app/resources/app.asar').replaceAll('\\', '/')).toBe(
      '/opt/app/resources/app.asar.unpacked/resources/veusz-engine/veusz_engine.py'
    )
    expect(figureEngineScriptPath('/src/open-science').replaceAll('\\', '/')).toBe(
      '/src/open-science/resources/veusz-engine/veusz_engine.py'
    )
  })

  it('starts Qt offscreen and, on Windows, points it at the fonts folder', () => {
    const env = figureEngineEnvironment(
      'C:\\os\\runtime\\envs\\veusz-engine',
      { Path: 'C:\\Windows\\system32', SystemRoot: 'C:\\Windows' },
      'win32'
    )
    expect(env.QT_QPA_PLATFORM).toBe('offscreen')
    expect(env.QT_QPA_FONTDIR).toBe('C:\\Windows\\Fonts')
    expect(Object.keys(env).filter((key) => key.toUpperCase() === 'PATH')).toEqual(['PATH'])
    expect(env.PATH?.startsWith('C:\\os\\runtime\\envs\\veusz-engine;')).toBe(true)
    expect(env.PATH).toContain('C:\\os\\runtime\\envs\\veusz-engine\\Library\\bin')
    expect(env.PATH?.endsWith('C:\\Windows\\system32')).toBe(true)
  })

  it('sets no font folder outside Windows', () => {
    const env = figureEngineEnvironment('/rt/envs/veusz-engine', { PATH: '/usr/bin' }, 'linux')
    expect(env.QT_QPA_FONTDIR).toBeUndefined()
    expect(env.PATH).toBe('/rt/envs/veusz-engine/bin:/usr/bin')
    expect(env.PYTHONDONTWRITEBYTECODE).toBe('1')
  })

  it('runs Python isolated from the user site and the current folder', () => {
    const location = locateFigureEngine('/rt', {
      platform: 'linux',
      scriptPath: '/app/resources/veusz-engine/veusz_engine.py',
      env: { PATH: '/usr/bin' },
      exists: () => true
    })
    expect(location).toMatchObject({
      available: true,
      launch: {
        command: '/rt/envs/veusz-engine/bin/python',
        args: ['-I', '-B', '/app/resources/veusz-engine/veusz_engine.py']
      }
    })
  })

  it('reports a missing environment', () => {
    const location = locateFigureEngine('/rt', {
      platform: 'linux',
      scriptPath: '/app/veusz_engine.py',
      exists: (path) => path.endsWith('.py')
    })
    expect(location).toMatchObject({ available: false, reason: 'environment-missing' })
  })
})
