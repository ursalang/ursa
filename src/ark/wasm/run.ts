// Run programs compiled to WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {type Interval} from 'ohm-js'

import {
  ArkAnyType, ArkBoolean, ArkNumber, type ArkVal, ArkVoid, globals, NativeFn,
} from '../data.js'
import {
  ArkError, ArkNativeError, formatTraceback, type TracedCall,
} from '../error.js'
import {boxedVoid, type Rep, type WasmProgram} from './compiler.js'

// The most stack frames to show in a traceback.
const maxStackFrames = 100

class WasmRuntimeError extends ArkError {
  constructor(message: string, sourceLoc: Interval | undefined, calls: TracedCall[], options: ErrorOptions) {
    super(message, sourceLoc, options)
    this.message += formatTraceback(calls)
  }
}

// Convert a value from WebAssembly.
function toArk(val: unknown, rep: Rep): ArkVal {
  switch (rep) {
    case 'Num':
      return ArkNumber(val as number)
    case 'Bool':
      return ArkBoolean(val === 1)
    case 'Fn':
      // FIXME: make functions callable from JavaScript.
      return new NativeFn([], ArkAnyType, () => {
        throw new ArkNativeError('Cannot call a function compiled to WebAssembly from JavaScript')
      })
    case 'Any':
    case 'Void':
    case 'Never':
      return ArkVoid()
  }
}

// Convert a value of type Any from WebAssembly. `unboxNum' raises an error if
// its argument is not a Num.
function anyToArk(val: unknown, unboxNum: (val: unknown) => number): ArkVal {
  if (typeof val === 'number') {
    return val === boxedVoid ? ArkVoid() : toArk(val, 'Bool')
  }
  try {
    return toArk(unboxNum(val), 'Num')
  } catch {
    return toArk(val, 'Fn')
  }
}

// Make a function to be imported. Its name says what it does: see the uses of
// `Generator.imported'.
function makeImport(module: string, name: string): (...args: number[]) => unknown {
  switch (module) {
    case 'num':
      return name === 'mod' ? (x, y) => x % y : (x, y) => x ** y
    case 'error':
      return () => {
        throw new ArkNativeError(name)
      }
    default: { // 'global'
      const [, globalName, repList] = /^([^(]*)\((.*)\)$/.exec(name)!
      const reps = repList.split(',').filter((rep) => rep !== '') as Rep[]
      return (...args) => {
        // A Void argument is not passed.
        const vals = reps.map((rep) => toArk(rep === 'Void' ? undefined : args.shift(), rep))
        const fn = globals.get(globalName) as NativeFn<ArkVal[]>
        fn.body(...vals)[Symbol.iterator]().next()
      }
    }
  }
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

// Add the location of an error in the program, and a traceback, to its
// message.
function locateError(program: WasmProgram, error: unknown): unknown {
  const message = errorMessage(error)
  if (message === undefined) {
    return error
  }
  const calls: TracedCall[] = []
  for (const [, index, offset] of (error as Error).stack!.matchAll(/wasm-function\[(\d+)\]:0x([\da-f]+)/g)) {
    const sourceLoc = program.positions.get(Number.parseInt(offset, 16))
    // Ignore functions that are not part of the program.
    if (sourceLoc !== undefined) {
      const fnName = program.functionNames[Number(index)]
      calls.push({sourceLoc, fnName: Number(index) === program.mainIndex ? undefined : fnName})
    }
  }
  return new WasmRuntimeError(message, calls[0]?.sourceLoc, calls.slice(1), {cause: error})
}

export function runWasm(program: WasmProgram): ArkVal {
  const module = new WebAssembly.Module(program.bytes)
  const imports: Record<string, Record<string, (...args: number[]) => unknown>> = {}
  for (const {module: moduleName, name} of WebAssembly.Module.imports(module)) {
    imports[moduleName] ??= {}
    imports[moduleName][name] = makeImport(moduleName, name)
  }
  const instance = new WebAssembly.Instance(module, imports)
  const {stackTraceLimit} = Error
  Error.stackTraceLimit = maxStackFrames
  try {
    const result = (instance.exports.main as () => unknown)()
    return program.resultRep === 'Any'
      ? anyToArk(result, instance.exports.unboxNum as (val: unknown) => number)
      : toArk(result, program.resultRep)
  } catch (error) {
    throw locateError(program, error)
  } finally {
    Error.stackTraceLimit = stackTraceLimit
  }
}
