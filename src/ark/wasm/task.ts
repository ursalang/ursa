// Run the tasks of programs compiled to WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {
  call, type Operation, spawn, type Task,
} from 'effection'

import {ArkVal} from '../data.js'
import {type AnyValue} from './convert.js'

// The result of something done for a program, or the error that it raised.
export type Outcome = {value: AnyValue} | {error: unknown}

// What a program waits for.
type Request = {operation: Operation<AnyValue>, resume: (outcome: Outcome) => void}

// Runs one of a program's tasks as an Effection task. The program's code cannot
// itself run Effection operations. So when it needs one, its stack is
// suspended, by returning it a promise, while the Effection task runs the
// operation. Hence the operation can start other tasks, and be halted, just as
// in the interpreter.
export class WasmTask {
  private request = Promise.withResolvers<Request | Outcome>()

  // Run an operation for the program.
  async perform(operation: Operation<AnyValue>): Promise<Outcome> {
    const {promise, resolve} = Promise.withResolvers<Outcome>()
    this.request.resolve({operation, resume: resolve})
    return promise
  }

  // Run the program's code, which `start' starts.
  * run(start: () => Promise<AnyValue>): Operation<AnyValue> {
    const finish = async () => {
      let outcome: Outcome
      try {
        outcome = {value: await start()}
      } catch (error) {
        outcome = {error}
      }
      this.request.resolve(outcome)
    }
    void finish()
    for (;;) {
      const request = yield* call(() => this.request.promise)
      if (!('operation' in request)) {
        return getValue(request)
      }
      this.request = Promise.withResolvers()
      let outcome: Outcome
      try {
        outcome = {value: yield* request.operation}
      } catch (error) {
        outcome = {error}
      }
      request.resume(outcome)
    }
  }
}

export function getValue(outcome: Outcome): AnyValue {
  if ('error' in outcome) {
    throw outcome.error
  }
  return outcome.value
}

// The value of a `launch' expression.
export class WasmOperation extends ArkVal {
  constructor(readonly task: Task<AnyValue>) {
    super()
  }
}

export function* launch(operation: () => Operation<AnyValue>): Operation<WasmOperation> {
  return new WasmOperation(yield* spawn(operation))
}

// Run an operation until it finishes or has to wait. In the latter case, give an
// operation to do the rest.
export function runNow<T>(operation: Operation<T>): {result: T} | {rest: Operation<T>} {
  const iterator = operation[Symbol.iterator]()
  let first: ReturnType<typeof iterator.next> | undefined = iterator.next()
  if (first.done) {
    return {result: first.value}
  }
  return {
    rest: {
      [Symbol.iterator]: () => ({
        ...iterator,
        next(...args) {
          const res = first ?? iterator.next(...args)
          first = undefined
          return res
        },
        return: (val) => iterator.return!(val),
        throw: (error) => iterator.throw!(error),
      }),
    },
  }
}
