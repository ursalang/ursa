// Run programs compiled to WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {type Operation, run, sleep} from 'effection'
import {type Interval} from 'ohm-js'

import {
  ArkCallable, ArkDir, ArkOperation, ArkVal, type ArkBooleanVal, globals, type NativeFn, notByteError, ProgramImpls, toJs,
} from '../data.js'
import {
  ArkError, ArkNativeError, formatTraceback, type TracedCall,
} from '../error.js'
import {decodeUtf8} from '../util.js'
import {type JsRep, type WasmProgram} from './compiler.js'
import {boxedVoid, topLevelName} from './constants.js'
import {
  type AnyValue, Converter, type Inspectors, type Key, type Makers, smallToArk,
} from './convert.js'
import {
  getValue, launch, type Outcome, runNow, WasmTask,
} from './task.js'

// The most stack frames to show in a traceback.
const maxStackFrames = 100

class WasmRuntimeError extends ArkError {
  constructor(message: string, sourceLoc: Interval | undefined, calls: TracedCall[], options: ErrorOptions) {
    super(message, sourceLoc, options)
    this.message += formatTraceback(calls)
  }
}

type KeyMap = Map<Key, AnyValue>

// The functions that programs can import, other than those whose names depend
// on the program: see `makeImport'.
const hostFunctions: Record<string, Record<string, unknown>> = {
  num: {
    mod: (x: number, y: number) => x % y,
    exp: (x: number, y: number) => x ** y,
    toString: (x: number) => x.toString(),
  },
  math: Math as unknown as Record<string, unknown>,
  str: {
    split: (s: string, sep: string) => s.split(sep),
    iter: (s: string) => [...s],
    encode: (s: string) => new TextEncoder().encode(s),
    decode: (bytes: number[]) => decodeUtf8(Uint8Array.from(bytes)) ?? null,
  },
  array: {
    new: () => [],
    length: (array: unknown[]) => array.length,
    get: (array: unknown[], i: number) => array[i],
    getInt: (array: number[], i: number) => array[i],
    pushInt: (array: number[], n: number) => {
      array.push(n)
    },
  },
  map: {
    test: (val: unknown) => (val instanceof Map ? 1 : 0),
    same: (x: unknown, y: unknown) => (x === y ? 1 : 0),
    new: () => new Map(),
    get: (map: KeyMap, key: Key) => map.get(key) ?? null,
    set: (map: KeyMap, key: Key, val: AnyValue) => {
      map.set(key, val)
    },
    delete: (map: KeyMap, key: Key) => {
      map.delete(key)
    },
    has: (map: KeyMap, key: Key) => (map.has(key) ? 1 : 0),
    keys: (map: KeyMap) => [...map.keys()],
  },
  key: {
    fromNum: (x: number) => x,
    fromSmall: (x: number) => toJs(smallToArk(x)),
    isNum: (key: Key) => (typeof key === 'number' ? 1 : 0),
    isSmall: (key: Key) => (typeof key === 'boolean' || key === undefined ? 1 : 0),
    toNum: (key: number) => key,
    toSmall: (key: boolean | undefined) => (key === undefined ? boxedVoid : Number(key)),
  },
}

// The functions that a program exports.
type Exports = Inspectors & Makers & {
  main: () => unknown
  // Call a closure with a list of arguments.
  run: (task: WasmTask, closure: AnyValue, args: AnyValue) => AnyValue
}

// These are not in TypeScript's library.
const {promising, Suspending} = WebAssembly as unknown as {
  promising: <Args extends unknown[]>(fn: (...args: Args) => unknown) => (...args: Args) => Promise<unknown>
  Suspending: new (fn: (...args: never[]) => unknown) => WebAssembly.ImportValue
}

// Runs a program, or the lines of an interactive session, which share
// values.
export class WasmRunner {
  private readonly converter = new Converter((closure, args) => this.callClosure(closure, args))

  // The functions of the program, or of the last line.
  private exports!: Exports

  // The task that runs the top level of the program or line.
  private mainTask!: WasmTask

  // How to get at the members and methods of the host's objects.
  private readonly impls = new ProgramImpls()

  // The programs that have been loaded, by their line numbers.
  private readonly programs = new Map<number | undefined, WasmProgram>()

  // The globals that the lines of a session share, by name: see
  // `Runtime.exportedGlobals'.
  private readonly globals = new Map<string, WebAssembly.Global>([
    ['task', new WebAssembly.Global({value: 'externref', mutable: true})],
  ])

  // The values of Ark's globals that have been used.
  private readonly globalValues = new Map<string, AnyValue>()

  // Run a program or line. If `signal' is given, aborting it stops the program,
  // including any operation it is waiting for, and `run' throws an error.
  async run(program: WasmProgram, signal?: AbortSignal): Promise<ArkVal> {
    Error.stackTraceLimit = Math.max(Error.stackTraceLimit, maxStackFrames)
    this.load(program)
    const task = run(() => this.runMain(program))
    const halt = async () => {
      // Effection does not halt the task until the result is awaited.
      await task.halt()
    }
    signal?.addEventListener('abort', halt, {once: true})
    try {
      return await task
    } finally {
      signal?.removeEventListener('abort', halt)
    }
  }

  private load(program: WasmProgram) {
    const options = {builtins: ['js-string']}
    const module = new WebAssembly.Module(program.bytes, options)
    const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {}
    for (const {module: moduleName, name} of WebAssembly.Module.imports(module)) {
      imports[moduleName] ??= Object.create(null) as Record<string, WebAssembly.ImportValue>
      imports[moduleName][name] = this.makeImport(moduleName, name) as WebAssembly.ImportValue
    }
    const {exports} = new WebAssembly.Instance(module, imports)
    for (const [name, value] of Object.entries(exports)) {
      if (value instanceof WebAssembly.Global) {
        this.globals.set(name, value)
      }
    }
    this.exports = exports as unknown as Exports
    this.programs.set(program.line, program)
    this.converter.setProgram(program, this.exports)
  }

  private* runMain(program: WasmProgram): Operation<ArkVal> {
    const {converter, exports} = this
    const mainTask = new WasmTask()
    this.mainTask = mainTask
    return converter.toArk(yield* mainTask.run(this.locatingErrors(promising(exports.main))), program.resultRep)
  }

  // Run a closure in a new task.
  private runClosure(closure: AnyValue, args: AnyValue): Operation<AnyValue> {
    const task = new WasmTask()
    const start = promising(this.exports.run)
    return task.run(this.locatingErrors(async () => start(task, closure, args)))
  }

  // Call one of the program's closures from JavaScript.
  private* callClosure(closure: AnyValue, args: ArkVal[]): Operation<ArkVal> {
    return this.converter.anyToArk(yield* this.runClosure(closure, this.converter.listFromArk(args)))
  }

  private locatingErrors(start: () => Promise<AnyValue>): () => Promise<AnyValue> {
    return async () => {
      try {
        return await start()
      } catch (error) {
        throw this.locateError(error)
      }
    }
  }

  // Get what the program imports under the given names: see the uses of
  // `Runtime.imported'.
  private makeImport(module: string, name: string): unknown {
    const {converter, impls} = this
    switch (module) {
      case 'string':
        return name
      case 'string (JSON)':
        return JSON.parse(name)
      case 'error':
        return () => {
          throw new ArkNativeError(name)
        }
      case 'index':
        return (index: number) => {
          throw new ArkNativeError(`${name}: no element at index ${index}`)
        }
      case 'byte':
        return (val: AnyValue) => {
          throw notByteError(toJs(converter.anyToArk(val)))
        }
      case 'list':
        return name === 'join'
          ? (list: AnyValue, sep: string) => converter.listToJs(list).join(sep)
          : (list: AnyValue) => sortedOrder(converter.listToJs(list))
      case 'global': {
        const [, globalName, repList] = /^([^(]*)\((.*)\)$/.exec(name)!
        const reps = repList.split(',').filter((rep) => rep !== '') as JsRep[]
        return (...args: unknown[]) => {
          // A Void argument is not passed.
          const vals = reps.map((rep) => converter.toArk(rep === 'Void' ? undefined : args.shift(), rep))
          const fn = globals.get(globalName) as NativeFn<ArkVal[]>
          runNow(fn.body(...vals))
        }
      }
      case 'value':
        return () => {
          if (!this.globalValues.has(name)) {
            this.globalValues.set(name, converter.fromArk(globals.get(name)!))
          }
          return this.globalValues.get(name)
        }
      case 'session':
        return this.globals.get(name)
      case 'get later':
        return (obj: AnyValue) => {
          const index = converter.findMember(obj, name)
          return index === -1 ? null : converter.functions.item(obj, index)
        }
      case 'set later':
        return (obj: AnyValue, val: AnyValue) => {
          const index = converter.findMember(obj, name)
          if (index !== -1) {
            converter.functions.setItem(obj, index, val)
          }
          return index === -1 ? 0 : 1
        }
      case 'get':
        return (obj: ArkVal) => converter.fromArk(impls.getProperty(obj, name))
      case 'set':
        return (obj: ArkVal, val: AnyValue) => {
          impls.setProperty(obj, name, converter.anyToArk(val))
        }
      case 'method':
        return (obj: ArkVal) => impls.getMethod(obj, name)
      case 'host':
      case 'task':
        return this.taskFunctions[name]
      default:
        return hostFunctions[module][name]
    }
  }

  // The functions that work with the host's objects and with tasks.
  private readonly taskFunctions: Record<string, unknown> = {
    isObject: (val: AnyValue) => (val instanceof ArkVal ? 1 : 0),
    isFunction: (val: AnyValue) => (val instanceof ArkCallable ? 1 : 0),
    isDir: (val: AnyValue) => (val instanceof ArkDir ? 1 : 0),
    equals: (obj: ArkVal, other: AnyValue) => {
      const method = this.impls.getMethod(obj, 'equals') as NativeFn<ArkVal[]>
      const {result} = runNow(method.body(obj, this.converter.anyToArk(other))) as {result: ArkBooleanVal}
      return result.val ? 1 : 0
    },
    result: (outcome: Outcome) => {
      // The program is now on the stack again, so make a new error, whose stack
      // shows where in the program it was raised.
      if ('error' in outcome && outcome.error instanceof ArkNativeError) {
        throw new ArkNativeError(outcome.error.message, {cause: outcome.error})
      }
      return getValue(outcome)
    },
    current: () => this.mainTask,
    call: new Suspending((task: WasmTask, fn: NativeFn<ArkVal[]>, args: AnyValue): Outcome | Promise<Outcome> => {
      const {converter} = this
      try {
        const now = runNow(fn.body(...converter.items(args).map((arg) => converter.anyToArk(arg))))
        if ('result' in now) {
          return {value: converter.fromArk(now.result)}
        }
        return task.perform({
          * [Symbol.iterator]() {
            return converter.fromArk(yield* now.rest)
          },
        })
      } catch (error) {
        return {error}
      }
    }),
    pause: new Suspending(async (task: WasmTask) => task.perform({
      * [Symbol.iterator]() {
        yield* sleep(0)
        return null
      },
    })),
    launch: new Suspending(async (task: WasmTask, closure: AnyValue) => (
      task.perform(launch(() => this.runClosure(closure, this.converter.listFromArk([]))))
    )),
    await: new Suspending((task: WasmTask, operation: AnyValue) => (operation instanceof ArkOperation
      ? task.perform(operation.operation as Operation<AnyValue>)
      : {error: new ArkNativeError('Only an Operation can be awaited')})),
  }

  // Add the location of an error in the program, and a traceback, to its
  // message.
  private locateError(error: unknown): unknown {
    const message = errorMessage(error)
    if (message === undefined) {
      return error
    }
    const calls: TracedCall[] = []
    for (const [frame, index_, offset] of (error as Error).stack!.matchAll(/^.*wasm-function\[(\d+)\]:0x([\da-f]+)/gm)) {
      // In a session, the number of the line is part of the function's name: see
      // `ModuleBuilder.build'.
      const line = /\b(\d+)#/.exec(frame)?.[1]
      const program = this.programs.get(line === undefined ? undefined : Number(line))!
      const index = Number(index_)
      // Stop at the start of the task. If JavaScript called it, there may be earlier
      // calls, depending on when JavaScript did so.
      if (index === program.runIndex) {
        break
      }
      const sourceLoc = program.positions.get(Number.parseInt(offset, 16))
      // Ignore functions that are not part of the program.
      if (sourceLoc !== undefined) {
        const fnName = program.functionNames[index]
        const isTopLevel = index === program.mainIndex || fnName === topLevelName
        calls.push({sourceLoc, fnName: isTopLevel ? undefined : fnName})
      }
    }
    return new WasmRuntimeError(message, calls[0]?.sourceLoc, calls.slice(1), {cause: error})
  }
}

// The indices of an array's items in the order in which JavaScript would sort
// them.
function sortedOrder(items: unknown[]): number[] {
  const sorted = items.map((item, index) => ({index, toString: () => String(item)})).toSorted()
  const isUndefined = ({index}: {index: number}) => items[index] === undefined
  return [...sorted.filter((item) => !isUndefined(item)), ...sorted.filter(isUndefined)].map(({index}) => index)
}

// The message for an error that is reported to the user, or undefined for any
// other error.
function errorMessage(error: unknown): string | undefined {
  if (error instanceof ArkNativeError) {
    return error.message
  }
  if (error instanceof RangeError) {
    return 'Stack overflow'
  }
  // The only instructions that can fail are casts from Any.
  return error instanceof WebAssembly.RuntimeError ? 'Value has the wrong type' : undefined
}

export async function runWasm(program: WasmProgram): Promise<ArkVal> {
  return new WasmRunner().run(program)
}
