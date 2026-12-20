import { spawn as spawnChild } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { createInterface } from 'node:readline'

import type { FigureEngineLaunch } from './engine-runtime'

// Codes from the engine itself (veusz_engine.py) plus the ones this client adds for the process.
export type FigureEngineErrorCode =
  | 'bad_request'
  | 'not_found'
  | 'invalid_value'
  | 'unsafe_document'
  | 'load_failed'
  | 'nothing_to_undo'
  | 'nothing_to_redo'
  | 'engine_error'
  | 'engine_unavailable'
  | 'engine_exited'
  | 'engine_timeout'

class FigureEngineError extends Error {
  constructor(
    readonly code: FigureEngineErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'FigureEngineError'
  }
}

export type FigureEngineHello = Readonly<{
  protocol: number
  veusz: string
  qt: string
  qt_platform: string
  fonts: { families: number; arial: string }
  ops: string[]
}>

// The part of a child process this client uses, so tests can supply a fake one.
export type FigureEngineChild = {
  stdin: Writable
  stdout: Readable
  stderr: Readable
  kill(signal?: NodeJS.Signals): boolean
  once(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
}

export type FigureEngineSpawn = (launch: FigureEngineLaunch) => FigureEngineChild

const defaultSpawn: FigureEngineSpawn = (launch) =>
  spawnChild(launch.command, [...launch.args], {
    env: launch.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: FigureEngineError) => void
  timer: ReturnType<typeof setTimeout>
}

const ENGINE_CODES = new Set<FigureEngineErrorCode>([
  'bad_request',
  'not_found',
  'invalid_value',
  'unsafe_document',
  'load_failed',
  'nothing_to_undo',
  'nothing_to_redo',
  'engine_error'
])

const STDERR_TAIL = 4000

// One veusz-engine process: JSON lines over stdin and stdout, one request at a time per id.
// The engine answers in order; ids only guard against a reply reaching the wrong caller.
class FigureEngineProcess {
  private child: FigureEngineChild | undefined
  private started: Promise<FigureEngineHello> | undefined
  private readonly pending = new Map<number, Pending>()
  private nextId = 1
  private exited = false
  private stderrTail = ''

  constructor(
    private readonly launch: FigureEngineLaunch,
    private readonly options: {
      spawn?: FigureEngineSpawn
      startTimeoutMs?: number
      requestTimeoutMs?: number
    } = {}
  ) {}

  get alive(): boolean {
    return this.child !== undefined && !this.exited
  }

  // The last part of what the engine wrote to stderr, for logs; never shown to the user as is.
  diagnostics(): string {
    return this.stderrTail
  }

  start(): Promise<FigureEngineHello> {
    this.started ??= this.spawn()
    return this.started
  }

  async call<Result>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs?: number
  ): Promise<Result> {
    await this.start()
    const child = this.child
    if (!child || this.exited) {
      throw new FigureEngineError('engine_exited', 'The figure engine has stopped.')
    }
    const id = this.nextId++
    const limit = timeoutMs ?? this.options.requestTimeoutMs ?? 60_000
    return new Promise<Result>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        reject(
          new FigureEngineError('engine_timeout', `The figure engine did not answer ${method}.`)
        )
        // A request that never returns leaves the engine in an unknown state: stop it.
        this.kill()
      }, limit)
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  async close(): Promise<void> {
    if (!this.child || this.exited) return
    try {
      await this.call('shutdown', {}, 2_000)
    } catch {
      // fall through to kill
    }
    this.kill()
  }

  kill(): void {
    if (this.child && !this.exited) this.child.kill()
  }

  private spawn(): Promise<FigureEngineHello> {
    return new Promise<FigureEngineHello>((resolve, reject) => {
      let settled = false
      const settle = (run: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        run()
      }
      const fail = (message: string): void =>
        settle(() => {
          // The engine's own error output says why it could not start; keep it in the main log.
          console.warn(`[figure-edit] ${message}`, this.stderrTail.slice(-1500))
          reject(new FigureEngineError('engine_unavailable', message))
        })
      const timer = setTimeout(() => {
        fail('The figure engine did not start in time.')
        this.kill()
      }, this.options.startTimeoutMs ?? 60_000)

      let child: FigureEngineChild
      try {
        child = (this.options.spawn ?? defaultSpawn)(this.launch)
      } catch (error) {
        fail(error instanceof Error ? error.message : 'The figure engine could not be started.')
        return
      }
      this.child = child
      child.once('error', (error) => {
        this.exited = true
        fail(error.message)
        this.rejectAll('The figure engine has stopped.')
      })
      child.once('exit', () => {
        this.exited = true
        fail('The figure engine stopped while starting.')
        this.rejectAll('The figure engine has stopped.')
      })
      child.stdin.on('error', () => undefined)
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL)
      })
      child.stdout.setEncoding('utf8')
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      lines.on('line', (line) => {
        let message: Record<string, unknown>
        try {
          message = JSON.parse(line) as Record<string, unknown>
        } catch {
          return
        }
        if (message.event === 'ready') {
          settle(() => resolve(message as unknown as FigureEngineHello))
          return
        }
        if (message.event === 'failed') {
          fail('The figure engine could not load Veusz.')
          return
        }
        this.answer(message)
      })
    })
  }

  private answer(message: Record<string, unknown>): void {
    const id = typeof message.id === 'number' ? message.id : undefined
    const pending = id === undefined ? undefined : this.pending.get(id)
    if (id === undefined || !pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (message.ok === true) {
      pending.resolve(message.result ?? {})
      return
    }
    const error = (message.error ?? {}) as { code?: unknown; message?: unknown }
    const code =
      typeof error.code === 'string' && ENGINE_CODES.has(error.code as FigureEngineErrorCode)
        ? (error.code as FigureEngineErrorCode)
        : 'engine_error'
    pending.reject(
      new FigureEngineError(
        code,
        typeof error.message === 'string' ? error.message : 'The figure engine reported an error.'
      )
    )
  }

  private rejectAll(message: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(new FigureEngineError('engine_exited', message))
      this.pending.delete(id)
    }
  }
}

export { FigureEngineError, FigureEngineProcess }
