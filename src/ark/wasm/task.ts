// The tasks of programs compiled to WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {ArkOperation} from '../data.js'
import {ArkNativeError} from '../error.js'
import {type AnyValue} from './convert.js'

// The result of something done for a program, or the error that it raised.
export type Outcome = {value: AnyValue} | {error: unknown}

// One of a program's tasks: its top level, the body of a `launch', or a call from
// JavaScript to one of its functions. When a task ends, so do the tasks that it
// launched. If one of the latter fails, so does the task that launched it.
//
// To wait for something, the program returns a promise to WebAssembly, which
// suspends its stack. If the task ends meanwhile, the promise is never settled,
// so the stack is never resumed.
export class Task {
  private readonly children = new Set<Task>()

  private readonly controller = new AbortController()

  private readonly outcome = Promise.withResolvers<AnyValue>()

  private readonly started = Promise.withResolvers<void>()

  // Aborted when what the task has made for its own use should be deleted: see
  // `TaskSignals'.
  readonly lifetime: AbortSignal

  constructor(private readonly parent?: Task, lifetime?: AbortSignal) {
    this.lifetime = lifetime ?? this.signal
    parent?.children.add(this)
    // It is not an error if nothing awaits a task that fails.
    this.result.catch(() => {})
  }

  // The result of the task. It is an error if the task is stopped.
  get result(): Promise<AnyValue> {
    return this.outcome.promise
  }

  // A signal that is aborted when the task ends.
  get signal(): AbortSignal {
    return this.controller.signal
  }

  // Run the program's code, which `start' starts, until it ends or first waits.
  async run(start: () => Promise<AnyValue>): Promise<void> {
    const finish = async () => {
      this.end(await settle(start()))
    }
    void finish()
    return this.started.promise
  }

  // Launch a task for the program, which waits while it runs until it ends or
  // first waits.
  async launch(start: (task: Task) => Promise<AnyValue>): Promise<Outcome> {
    const task = new Task(this)
    await task.run(async () => start(task))
    return this.resume({value: new ArkOperation(task)})
  }

  // Wait for something for the program.
  async wait(promise: Promise<AnyValue>): Promise<Outcome> {
    this.started.resolve()
    return this.resume(await settle(promise))
  }

  private async resume(outcome: Outcome): Promise<Outcome> {
    return this.signal.aborted ? new Promise(() => {}) : outcome
  }

  // Stop the task, if it has not ended.
  stop() {
    this.end({error: new ArkNativeError('The operation was stopped before it finished')})
  }

  private end(outcome: Outcome) {
    if (this.signal.aborted) {
      return
    }
    this.controller.abort()
    this.parent?.children.delete(this)
    for (const child of this.children) {
      child.stop()
    }
    this.started.resolve()
    if ('error' in outcome) {
      this.outcome.reject(outcome.error)
      this.parent?.end(outcome)
    } else {
      this.outcome.resolve(outcome.value)
    }
  }
}

async function settle(promise: Promise<AnyValue>): Promise<Outcome> {
  try {
    return {value: await promise}
  } catch (error) {
    return {error}
  }
}

export function getValue(outcome: Outcome): AnyValue {
  if ('error' in outcome) {
    throw outcome.error
  }
  return outcome.value
}
