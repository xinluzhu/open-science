import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { FigureEngineError, FigureEngineProcess, type FigureEngineChild } from './engine-process'

const launch = { command: 'python', args: ['-I', '-B', 'veusz_engine.py'], env: {} }

type FakeEngine = {
  child: FigureEngineChild
  requests: { id: number; method: string; params: Record<string, unknown> }[]
  send(message: object): void
  exit(): void
  killed: () => boolean
}

const fakeEngine = (): FakeEngine => {
  const emitter = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const requests: FakeEngine['requests'] = []
  let killed = false
  let buffer = ''
  stdin.setEncoding('utf8')
  stdin.on('data', (chunk: string) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      requests.push(JSON.parse(buffer.slice(0, newline)))
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
  })
  const child = {
    stdin,
    stdout,
    stderr,
    kill: () => {
      killed = true
      emitter.emit('exit', null, 'SIGTERM')
      return true
    },
    once: (event: string, listener: (...args: unknown[]) => void) => emitter.once(event, listener)
  } as unknown as FigureEngineChild
  return {
    child,
    requests,
    send: (message) => stdout.write(JSON.stringify(message) + '\n'),
    exit: () => emitter.emit('exit', 1, null),
    killed: () => killed
  }
}

const READY = {
  event: 'ready',
  protocol: 1,
  veusz: '4.2.1',
  qt: '6.8.1',
  qt_platform: 'offscreen',
  fonts: { families: 180, arial: 'Arial' },
  ops: []
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

afterEach(() => {
  vi.useRealTimers()
})

describe('FigureEngineProcess', () => {
  it('waits for the ready line and answers requests by id', async () => {
    const fake = fakeEngine()
    const engine = new FigureEngineProcess(launch, { spawn: () => fake.child })
    const started = engine.start()
    fake.send(READY)
    await expect(started).resolves.toMatchObject({ protocol: 1, veusz: '4.2.1' })

    const result = engine.call('outline', { page: 0 })
    await flush()
    expect(fake.requests).toEqual([{ id: 1, method: 'outline', params: { page: 0 } }])
    fake.send({ id: 1, ok: true, result: { revision: 3 } })
    await expect(result).resolves.toEqual({ revision: 3 })
  })

  it('turns an engine error into a FigureEngineError with its code', async () => {
    const fake = fakeEngine()
    const engine = new FigureEngineProcess(launch, { spawn: () => fake.child })
    const started = engine.start()
    fake.send(READY)
    await started
    const result = engine.call('undo')
    await flush()
    fake.send({ id: 1, ok: false, error: { code: 'nothing_to_undo', message: 'Nothing to undo' } })
    await expect(result).rejects.toMatchObject({ code: 'nothing_to_undo' })
  })

  it('treats an unknown engine error code as engine_error', async () => {
    const fake = fakeEngine()
    const engine = new FigureEngineProcess(launch, { spawn: () => fake.child })
    const started = engine.start()
    fake.send(READY)
    await started
    const result = engine.call('render')
    await flush()
    fake.send({ id: 1, ok: false, error: { code: 'weird', message: 'x' } })
    await expect(result).rejects.toMatchObject({ code: 'engine_error' })
  })

  it('reports a failed start as engine_unavailable', async () => {
    const fake = fakeEngine()
    const engine = new FigureEngineProcess(launch, { spawn: () => fake.child })
    const started = engine.start()
    fake.send({ event: 'failed', error: 'ImportError: No module named veusz' })
    await expect(started).rejects.toMatchObject({ code: 'engine_unavailable' })
  })

  it('reports a spawn failure as engine_unavailable', async () => {
    const engine = new FigureEngineProcess(launch, {
      spawn: () => {
        throw new Error('ENOENT')
      }
    })
    await expect(engine.start()).rejects.toBeInstanceOf(FigureEngineError)
    await expect(engine.call('outline')).rejects.toMatchObject({ code: 'engine_unavailable' })
  })

  it('rejects pending calls when the engine exits', async () => {
    const fake = fakeEngine()
    const engine = new FigureEngineProcess(launch, { spawn: () => fake.child })
    const started = engine.start()
    fake.send(READY)
    await started
    const result = engine.call('render')
    await flush()
    fake.exit()
    await expect(result).rejects.toMatchObject({ code: 'engine_exited' })
    expect(engine.alive).toBe(false)
    await expect(engine.call('render')).rejects.toMatchObject({ code: 'engine_exited' })
  })

  it('stops an engine that does not answer in time', async () => {
    const fake = fakeEngine()
    const engine = new FigureEngineProcess(launch, {
      spawn: () => fake.child,
      requestTimeoutMs: 20
    })
    const started = engine.start()
    fake.send(READY)
    await started
    await expect(engine.call('render')).rejects.toMatchObject({ code: 'engine_timeout' })
    expect(fake.killed()).toBe(true)
  })

  it('ignores lines that are not protocol messages and keeps stderr for diagnostics', async () => {
    const fake = fakeEngine()
    const engine = new FigureEngineProcess(launch, { spawn: () => fake.child })
    const started = engine.start()
    fake.child.stdout.push('Qt: warning\n')
    fake.child.stderr.push('Traceback (most recent call last)\n')
    fake.send(READY)
    await started
    await flush()
    expect(engine.diagnostics()).toContain('Traceback')
  })

  it('asks the engine to shut down on close', async () => {
    const fake = fakeEngine()
    const engine = new FigureEngineProcess(launch, { spawn: () => fake.child })
    const started = engine.start()
    fake.send(READY)
    await started
    const closed = engine.close()
    await flush()
    expect(fake.requests.at(-1)?.method).toBe('shutdown')
    fake.send({ id: fake.requests.at(-1)?.id, ok: true, result: {} })
    await closed
    expect(fake.killed()).toBe(true)
  })
})
