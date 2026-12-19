import { existsSync } from 'node:fs'
import { basename, join, win32 } from 'node:path'

import { condaActivatedPath, envPrefix, pythonBin } from '@aipoch/environment'

import { runtimeMetadata } from '../runtime-metadata'

// The figure engine runs in its own managed environment so that Veusz and its Qt build never
// change the notebook's default environment. The environment holds conda-forge's veusz package.
export const FIGURE_ENGINE_ENVIRONMENT = 'veusz-engine'

export type FigureEngineLaunch = Readonly<{
  command: string
  args: readonly string[]
  env: NodeJS.ProcessEnv
}>

export const figureEngineScriptPath = (
  applicationPath: string = runtimeMetadata().applicationPath
): string => {
  const root =
    basename(applicationPath) === 'app.asar' ? applicationPath + '.unpacked' : applicationPath
  return join(root, 'resources', 'veusz-engine', 'veusz_engine.py')
}

const windowsFontsFolder = (env: NodeJS.ProcessEnv): string => {
  const windows = env.SystemRoot ?? env.SYSTEMROOT ?? env.WINDIR ?? env.windir ?? 'C:\\Windows'
  return win32.join(windows, 'Fonts')
}

// Qt's offscreen platform finds no fonts on Windows unless QT_QPA_FONTDIR names the fonts folder;
// every glyph is then drawn as an empty box. Python starts isolated (-I) so that PYTHONPATH, the
// user site and the current folder cannot add modules, and writes no bytecode (-B).
export const figureEngineEnvironment = (
  prefix: string,
  inherited: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...inherited }
  let inheritedPath = inherited.PATH ?? ''
  if (platform === 'win32') {
    inheritedPath = Object.entries(inherited)
      .filter(([key, value]) => key.toUpperCase() === 'PATH' && Boolean(value))
      .map(([, value]) => value)
      .join(';')
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'PATH') delete env[key]
    }
  }
  env.PATH = condaActivatedPath(prefix, inheritedPath, platform)
  env.QT_QPA_PLATFORM = 'offscreen'
  if (platform === 'win32') env.QT_QPA_FONTDIR = windowsFontsFolder(inherited)
  env.PYTHONIOENCODING = 'utf-8'
  env.PYTHONDONTWRITEBYTECODE = '1'
  return env
}

export type FigureEngineLocation =
  | { available: true; launch: FigureEngineLaunch }
  | { available: false; reason: 'environment-missing' | 'script-missing'; python: string }

export const locateFigureEngine = (
  runtimeRoot: string,
  options: {
    scriptPath?: string
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    exists?: (path: string) => boolean
  } = {}
): FigureEngineLocation => {
  const platform = options.platform ?? process.platform
  const exists = options.exists ?? existsSync
  const prefix = envPrefix(runtimeRoot, FIGURE_ENGINE_ENVIRONMENT, platform)
  const python = pythonBin(prefix, platform)
  const script = options.scriptPath ?? figureEngineScriptPath()
  if (!exists(python)) return { available: false, reason: 'environment-missing', python }
  if (!exists(script)) return { available: false, reason: 'script-missing', python }
  return {
    available: true,
    launch: {
      command: python,
      args: ['-I', '-B', script],
      env: figureEngineEnvironment(prefix, options.env ?? process.env, platform)
    }
  }
}
