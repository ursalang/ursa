// Reading standard input.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {ArkNativeError} from './error.js'
import {decodeUtf8} from './util.js'

const newline = 10
const carriageReturn = 13

// What has been read, but not yet used. Interactive mode, and the programs that
// it runs, share this, so each carries on from where the other stopped.
let pending = new Uint8Array()

// Wait for more input, and add it to `pending'. Returns false at the end of the
// input. If `signal' is aborted, stop waiting. In a web browser, there is no
// input.
async function readMore(signal?: AbortSignal): Promise<boolean> {
  const stdin = globalThis.process?.stdin as typeof process.stdin | undefined
  for (;;) {
    if (stdin === undefined || stdin.readableEnded || stdin.destroyed || signal?.aborted) {
      return false
    }
    const chunk = stdin.read() as Uint8Array | null
    if (chunk !== null) {
      const joined = new Uint8Array(pending.length + chunk.length)
      joined.set(pending)
      joined.set(chunk, pending.length)
      pending = joined
      return true
    }
    const {promise, resolve, reject} = Promise.withResolvers<unknown>()
    const events = ['readable', 'end', 'close']
    events.forEach((event) => stdin.once(event, resolve))
    stdin.once('error', reject)
    signal?.addEventListener('abort', resolve)
    // Only stop the program from ending while it is waiting. (A file does not have
    // these methods.)
    stdin.ref?.()
    try {
      await promise
    } catch (error) {
      throw new ArkNativeError(`Standard input: ${(error as Error).message}`, {cause: error})
    } finally {
      stdin.unref?.()
      events.forEach((event) => stdin.off(event, resolve))
      stdin.off('error', reject)
      signal?.removeEventListener('abort', resolve)
    }
  }
}

function take(length: number): Uint8Array {
  const taken = pending.subarray(0, length)
  pending = pending.subarray(length)
  return taken
}

// The last use of the input that was asked for. Each waits for the one before it,
// as several tasks may read at once.
let last: Promise<unknown> = Promise.resolve()

async function inTurn<T>(read: () => Promise<T>): Promise<T> {
  const result = last.then(read)
  last = result.catch(() => {})
  return result
}

// Read a line, and return it without the characters that end it; or undefined, if
// there is no more input, or `signal' is aborted.
export async function readLine(signal?: AbortSignal): Promise<string | undefined> {
  return inTurn(async () => {
    // What is typed at a terminal while interactive mode is reading an entry has the
    // code of the Enter key at the end of each line.
    const isTyped = globalThis.process?.stdin?.isTTY
    const findEnd = () => pending.findIndex((byte) => byte === newline || (isTyped && byte === carriageReturn))
    let end = findEnd()
    while (end === -1 && await readMore(signal)) {
      end = findEnd()
    }
    if (signal?.aborted || pending.length === 0) {
      return undefined
    }
    const bytes = end === -1 ? take(pending.length) : take(end + 1).subarray(0, end)
    const line = decodeUtf8(bytes.at(-1) === carriageReturn ? bytes.subarray(0, -1) : bytes)
    if (line === undefined) {
      throw new ArkNativeError('readLine: the input is not valid UTF-8')
    }
    return line
  })
}

// Read the rest of the input.
export async function readAll(signal?: AbortSignal): Promise<Uint8Array> {
  return inTurn(async () => {
    const chunks = [take(pending.length)]
    while (await readMore(signal)) {
      chunks.push(take(pending.length))
    }
    const res = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0))
    let offset = 0
    for (const chunk of chunks) {
      res.set(chunk, offset)
      offset += chunk.length
    }
    if (signal?.aborted) {
      // Nothing will use the result, so keep it.
      pending = res
    }
    return res
  })
}

// Read what is typed at a terminal, as far as the end of a line at most.
export async function readTyped(): Promise<Uint8Array | undefined> {
  return inTurn(async () => {
    if (pending.length === 0 && !await readMore()) {
      return undefined
    }
    const end = pending.findIndex((byte, i) => (
      byte === newline || (byte === carriageReturn && pending[i + 1] !== newline)
    ))
    return take(end === -1 ? pending.length : end + 1)
  })
}
