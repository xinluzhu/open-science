/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const COMMITTED_HOST_SWITCH = 'OPEN_SCIENCE_USE_COMMITTED_NOTEBOOK_HOST'

// Cargo already tracks source freshness. Reuse its incremental build instead of trusting a
// checked-in helper that may predate the TypeScript/Rust launch protocol used by this checkout.
// A developer without Rust and MSVC can opt in to the committed helper with
// OPEN_SCIENCE_USE_COMMITTED_NOTEBOOK_HOST=1; only do that when this checkout has not changed
// packages/notebook-network-sandbox since the helper was committed.
export function buildNotebookHost({
  platform = process.platform,
  architecture = process.arch,
  run = execFileSync,
  env = process.env,
  exists = existsSync
} = {}) {
  if (platform !== 'win32') return false
  if (env[COMMITTED_HOST_SWITCH] === '1') {
    const helper = fileURLToPath(
      new URL(
        `../packages/notebook-network-sandbox/vendor/windows/${architecture}/notebook-appcontainer-host.exe`,
        import.meta.url
      )
    )
    if (!exists(helper)) {
      throw new Error(
        `${COMMITTED_HOST_SWITCH}=1 is set, but no committed Notebook AppContainer helper exists at ${helper}.`
      )
    }
    console.warn(
      `${COMMITTED_HOST_SWITCH}=1: using the committed Notebook AppContainer helper without rebuilding it.`
    )
    return false
  }
  try {
    run(
      process.execPath,
      [
        fileURLToPath(
          new URL('../packages/notebook-network-sandbox/vendor/windows/build.mjs', import.meta.url)
        ),
        architecture
      ],
      { stdio: 'inherit', windowsHide: true }
    )
  } catch (error) {
    const detail = error instanceof Error && error.message ? ` ${error.message}` : ''
    throw new Error(
      `Windows Notebook AppContainer helper build failed.${detail} Install Rust Cargo and the ` +
        'Microsoft C++ build tools (Desktop development with C++), verify cargo.exe is available, ' +
        'then retry the Windows desktop or backend build.',
      { cause: error }
    )
  }
  return true
}

export async function prepareBackendStage({
  platform = process.platform,
  stage,
  buildHost = buildNotebookHost,
  removeStage
}) {
  // Rebuild from this checkout before replacing the old stage. If Cargo or MSVC is unavailable,
  // the previous stage remains intact and cannot be mistaken for a successful build.
  if (platform === 'win32') buildHost()
  await removeStage(stage, { recursive: true, force: true })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  buildNotebookHost({ architecture: process.argv[2] || process.arch })
