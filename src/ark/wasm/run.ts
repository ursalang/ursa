// Run programs compiled to WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {type Interval} from 'ohm-js'

import {
  ArkCallable, ArkDir, ArkOperation, ArkVal, type ArkBooleanVal, getMethod, getProperty, globals, type NativeFn, NativeOperation, ArkFloat32Val, ArkFloatVal, ArkIntVal, ArkNumberVal, notByteError, setProperty, toDisplay, toJs,
} from '../data.js'
import {
  ArkError, ArkNativeError, formatTraceback, type TracedCall,
} from '../error.js'
import {
  bitwiseNot, compareExact, type Exact, exactFromNumber, exactOps, exactToBase, exactToFixed, exactToFloat32, exactToNumber, Fraction, parseExact, roundingOps, stringToExact,
} from '../exact.js'
import {
  random, randomInt, randomOrder, randomSeed,
} from '../random.js'
import {checkInt, intNames, shortFloat32} from '../sized.js'
import * as strings from '../strings.js'
import {decodeUtf8} from '../util.js'
import {type JsRep, type WasmProgram} from './compiler.js'
import {
  boxedFalse, boxedTrue, boxedVoid, topLevelName,
} from './constants.js'
import {
  type AnyValue, Converter, float32ToKey, floatToKey, type Inspectors, intToKey, isFloatKey, isNumKey, type Key, keyToFloat, keyToFloat32, keyToInt,
  keyToNum, type Makers, numToKey, sizedKeyKind, smallToArk,
} from './convert.js'
import {getValue, type Outcome, Task} from './task.js'

// The most stack frames to show in a traceback.
const maxStackFrames = 100

class WasmRuntimeError extends ArkError {
  constructor(message: string, sourceLoc: Interval | undefined, calls: TracedCall[], options: ErrorOptions) {
    super(message, sourceLoc, options)
    this.message += formatTraceback(calls)
  }
}

type KeyMap = Map<Key, AnyValue>

// The longest string that `padStart' and `padEnd' will make. JavaScript
// implementations have different limits, all greater than this.
const maxWidth = 2 ** 28

// A Num as it is given to the host: see `Numbers'.
type NumArg = number | Exact

function toExact(n: NumArg): Exact {
  return typeof n === 'number' ? BigInt(n) : n
}

function checkWidth(method: string, width: NumArg): number {
  if (width instanceof Fraction || width > maxWidth) {
    throw new ArkNativeError(`${method}: ${width} is not a possible width`)
  }
  return Number(width)
}

function checkBase(method: string, base: NumArg): number {
  if (base instanceof Fraction || base < 2 || base > 36) {
    throw new ArkNativeError(`${method}: ${base} is not a whole number from 2 to 36`)
  }
  return Number(base)
}

function checkDigits(digits: NumArg): number {
  if (digits instanceof Fraction || digits < 0 || digits > 100) {
    throw new ArkNativeError(`toFixed: ${digits} is not a whole number from 0 to 100`)
  }
  return Number(digits)
}

// Conversions to each type of sized whole number.
const toInts = Object.fromEntries(intNames.map((name) => [`to${name}`, (x: NumArg) => checkInt(x, name)]))

// The functions that programs can import, other than those whose names depend
// on the program: see `makeImport'.
const hostFunctions: Record<string, Record<string, unknown>> = {
  num: {
    fromInt: (n: bigint) => n,
    isInt: (n: Exact) => (typeof n === 'bigint' && BigInt.asIntN(64, n) === n ? 1 : 0),
    toInt: (n: bigint) => n,
    fromUnsigned: (n: bigint) => BigInt.asUintN(64, n),
    toNumber: exactToNumber,
    toFloat32: exactToFloat32,
    ...toInts,
    fromNumber: exactFromNumber,
    compare: (x: NumArg, y: NumArg) => compareExact(toExact(x), toExact(y)),
    ...Object.fromEntries(Object.entries(exactOps).map(([name, op]) => (
      [name, (x: NumArg, y: NumArg) => op(toExact(x), toExact(y))]
    ))),
    ...roundingOps,
    isWhole: (x: Exact) => (typeof x === 'bigint' ? 1 : 0),
    bitwiseNot,
    toString: (x: NumArg, base: NumArg) => exactToBase(toExact(x), checkBase('toString', base)),
    toFixed: (x: NumArg, digits: NumArg) => exactToFixed(toExact(x), checkDigits(digits)),
  },
  float: {
    mod: (x: number, y: number) => x % y,
    exp: (x: number, y: number) => x ** y,
    toString: String,
    toFixed: (x: number, digits: NumArg) => x.toFixed(checkDigits(digits)),
    ...toInts,
  },
  float32: {
    toString: (x: number) => String(shortFloat32(x)),
  },
  math: Math as unknown as Record<string, unknown>,
  str: {
    ...strings,
    contains: (s: string, part: string) => strings.find(s, part) !== -1,
    lower: (s: string) => s.toLowerCase(),
    upper: (s: string) => s.toUpperCase(),
    padStart: (s: string, width: NumArg, pad: string) => strings.padding(s, checkWidth('padStart', width), pad) + s,
    padEnd: (s: string, width: NumArg, pad: string) => s + strings.padding(s, checkWidth('padEnd', width), pad),
    toNum: (s: string, base: NumArg) => stringToExact(s, checkBase('toNum', base)) ?? null,
    encode: (s: string) => new TextEncoder().encode(s),
    decode: (bytes: number[]) => decodeUtf8(Uint8Array.from(bytes)) ?? null,
  },
  random: {
    random, randomInt, randomSeed, order: randomOrder,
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
  continuation: {
    resumedTwice: (variable: string) => {
      throw new ArkNativeError(`A continuation cannot be resumed twice if a function has captured one of its variables: \`${variable}'`)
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
    fromNum: numToKey,
    fromFloat: floatToKey,
    fromSmall: (x: number) => toJs(smallToArk(x)),
    isNum: (key: Key) => (isNumKey(key) ? 1 : 0),
    isSmall: (key: Key) => (typeof key === 'boolean' || key === undefined ? 1 : 0),
    isFloat: (key: Key) => (isFloatKey(key) ? 1 : 0),
    toFloat: keyToFloat,
    fromFloat32: float32ToKey,
    fromInt: intToKey,
    sizedKind: sizedKeyKind,
    toFloat32: keyToFloat32,
    toInt: keyToInt,
    toNum: keyToNum,
    toSmall: (key: boolean | undefined) => (key === undefined ? boxedVoid : (key ? boxedTrue : boxedFalse)),
  },
}

// The functions that a program exports.
type Exports = Inspectors & Makers & {
  main: () => unknown
  // Call a closure with a list of arguments.
  run: (task: Task, closure: AnyValue, args: AnyValue) => AnyValue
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
  private mainTask!: Task

  // The programs that have been loaded, by their line numbers.
  private readonly programs = new Map<number | undefined, WasmProgram>()

  // The globals that the lines of a session share, by name: see
  // `Runtime.exportedGlobals'.
  private readonly globals = new Map<string, WebAssembly.Global>([
    ['task', new WebAssembly.Global({value: 'externref', mutable: true})],
  ])

  // The values of Ark's globals that have been used.
  private readonly globalValues = new Map<string, AnyValue>()

  // In an interactive session, `session' is aborted when the session ends.
  constructor(private readonly session?: AbortSignal) {}

  // Run a program or line. If `signal' is given, aborting it stops the program,
  // including any operation it is waiting for, and `run' throws an error.
  async run(program: WasmProgram, signal?: AbortSignal): Promise<ArkVal> {
    Error.stackTraceLimit = Math.max(Error.stackTraceLimit, maxStackFrames)
    this.load(program)
    const task = new Task(undefined, this.session)
    this.mainTask = task
    const stop = () => {
      task.stop()
    }
    signal?.addEventListener('abort', stop)
    try {
      void task.run(this.locatingErrors(promising(this.exports.main)))
      return this.converter.toArk(await task.result, program.resultRep)
    } finally {
      signal?.removeEventListener('abort', stop)
    }
  }

  private load(program: WasmProgram) {
    const options = {builtins: ['js-string']}
    const module = new WebAssembly.Module(program.bytes, options)
    // Make each import when it is asked for: Safari's `Module.imports' can't
    // describe those whose types are not JavaScript's.
    const imports = new Proxy<WebAssembly.Imports>({}, {
      get: (_, moduleName) => new Proxy<WebAssembly.ModuleImports>({}, {
        get: (_target, name) => this.makeImport(moduleName as string, name as string),
      }),
    })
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

  // Run a closure in a task.
  private async runClosure(task: Task, closure: AnyValue, args: ArkVal[]): Promise<AnyValue> {
    const start = promising(this.exports.run)
    return this.locatingErrors(async () => start(task, closure, this.converter.listFromArk(args)))()
  }

  // Call one of the program's closures from JavaScript.
  private async callClosure(closure: AnyValue, args: ArkVal[]): Promise<ArkVal> {
    const task = new Task()
    void task.run(async () => this.runClosure(task, closure, args))
    return this.converter.anyToArk(await task.result)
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
    const {converter} = this
    switch (module) {
      case 'string':
        return name
      case 'string (JSON)':
        return JSON.parse(name)
      case 'number':
        return () => parseExact(name)
      case 'error':
        return () => {
          throw new ArkNativeError(name)
        }
      case 'index':
        return (index: NumArg) => {
          throw new ArkNativeError(`${name}: no element at index ${index}`)
        }
      case 'byte':
        return (val: AnyValue) => {
          throw notByteError(toDisplay(converter.anyToArk(val)))
        }
      case 'list':
        return name === 'join'
          ? (list: AnyValue, sep: string) => converter.listToArk(list).map(toDisplay).join(sep)
          : (list: AnyValue) => sortedOrder(converter.listToArk(list))
      case 'global': {
        const [, globalName, repList] = /^([^(]*)\((.*)\)$/.exec(name)!
        const reps = repList.split(',').filter((rep) => rep !== '') as JsRep[]
        return (...args: unknown[]) => {
          // A Void argument is not passed.
          const vals = reps.map((rep) => converter.toArk(rep === 'Void' ? undefined : args.shift(), rep))
          const fn = globals.get(globalName) as NativeFn<ArkVal[]>
          void fn.body(...vals)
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
        return (obj: ArkVal) => converter.fromArk(getProperty(obj, name))
      case 'set':
        return (obj: ArkVal, val: AnyValue) => {
          setProperty(obj, name, converter.anyToArk(val))
        }
      case 'method':
        return (obj: ArkVal) => getMethod(obj, name)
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
      const method = getMethod(obj, 'equals') as NativeFn<ArkVal[]>
      return (method.body(obj, this.converter.anyToArk(other)) as ArkBooleanVal).val ? 1 : 0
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
    call: new Suspending((task: Task, fn: ArkCallable, args: AnyValue): Outcome | Promise<Outcome> => {
      const {converter} = this
      const vals = converter.items(args).map((arg) => converter.anyToArk(arg))
      try {
        const result = fn instanceof NativeOperation ? fn.body(task, ...vals) : (fn as NativeFn<ArkVal[]>).body(...vals)
        return result instanceof Promise
          ? task.wait(result.then((val) => converter.fromArk(val)))
          : {value: converter.fromArk(result)}
      } catch (error) {
        return {error}
      }
    }),
    pause: new Suspending(async (task: Task) => {
      // Let other tasks, and the signal that stops the program, run.
      const {promise, resolve} = Promise.withResolvers<void>()
      setTimeout(resolve, 0)
      return task.wait(promise)
    }),
    launch: new Suspending(async (task: Task, closure: AnyValue) => task.launch(async (child) => this.runClosure(child, closure, []))),
    await: new Suspending((task: Task, operation: AnyValue) => (operation instanceof ArkOperation
      ? task.wait((operation.operation as Task).result)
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
    // Safari does not give the offset of the instruction.
    for (const [frame, index_, offset] of (error as Error).stack!.matchAll(/^.*wasm-function\[(\d+)\](?::0x([\da-f]+))?/gm) as Iterable<(string | undefined)[]>) {
      // In a session, the number of the line is part of the function's name: see
      // `ModuleBuilder.build'.
      const line = /\b(\d+)#/.exec(frame!)?.[1]
      const program = this.programs.get(line === undefined ? undefined : Number(line))!
      const index = Number(index_)
      // Stop at the start of the task. If JavaScript called it, there may be earlier
      // calls, depending on when JavaScript did so.
      if (index === program.runIndex) {
        break
      }
      const sourceLoc = offset === undefined ? undefined : program.positions.get(Number.parseInt(offset, 16))
      const fnName = program.functionNames[index]
      // Ignore functions that are not part of the program.
      if (fnName !== null && (sourceLoc !== undefined || offset === undefined)) {
        const isTopLevel = index === program.mainIndex || fnName === topLevelName
        calls.push({sourceLoc, fnName: isTopLevel ? undefined : fnName})
      }
    }
    // The error's own location is shown before the message, not in the traceback.
    const sourceLoc = calls[0]?.sourceLoc
    return new WasmRuntimeError(message, sourceLoc, sourceLoc === undefined ? calls : calls.slice(1), {cause: error})
  }
}

// The indices of an array's items in sorted order. If they are all numbers, they
// are in numerical order, with NaNs last; otherwise, they are in the order in
// which JavaScript would sort them, that is, as strings.
function sortedOrder(items: ArkVal[]): number[] {
  const order = items.map((_, index) => index)
  if (items.every((item) => item instanceof ArkNumberVal)) {
    return order.toSorted((i, j) => compareExact(items[i].val, items[j].val))
  }
  const [first] = items
  if (first instanceof ArkIntVal && items.every((item) => item instanceof ArkIntVal && item.type === first.type)) {
    return order.toSorted((i, j) => compareExact((items[i] as ArkIntVal).val, (items[j] as ArkIntVal).val))
  }
  if (items.every((item) => item instanceof ArkFloatVal) || items.every((item) => item instanceof ArkFloat32Val)) {
    const vals = items.map((item) => item.val)
    return order.toSorted((i, j) => (
      Number(Number.isNaN(vals[i])) - Number(Number.isNaN(vals[j])) || vals[i] - vals[j]
    ))
  }
  const vals = items.map(toDisplay)
  const sorted = vals.map((val, index) => ({index, toString: () => String(val)})).toSorted()
  const isUndefined = ({index}: {index: number}) => vals[index] === undefined
  return [...sorted.filter((item) => !isUndefined(item)), ...sorted.filter(isUndefined)].map(({index}) => index)
}

// The message for an error that is reported to the user, or undefined for any
// other error.
function errorMessage(error: unknown): string | undefined {
  if (error instanceof ArkNativeError) {
    return error.message
  }
  // Firefox has its own kind of error for this.
  if (error instanceof RangeError || (error instanceof Error && error.name === 'InternalError')) {
    return 'Stack overflow'
  }
  // The only instructions that can fail are casts from Any.
  return error instanceof WebAssembly.RuntimeError ? 'Value has the wrong type' : undefined
}

export async function runWasm(program: WasmProgram): Promise<ArkVal> {
  return new WasmRunner().run(program)
}
