// Run programs compiled to WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {type Interval} from 'ohm-js'

import {
  ArkAnyType, ArkBoolean, ArkBytes, ArkList, ArkMap, ArkNumber, ArkString, ArkStruct, ArkStructDescriptor,
  type ArkVal, ArkVoid, globals, NativeFn, notByteError, toJs,
} from '../data.js'
import {
  ArkError, ArkNativeError, formatTraceback, type TracedCall,
} from '../error.js'
import {decodeUtf8} from '../util.js'
import {type JsRep, type WasmProgram} from './compiler.js'
import {boxedVoid, kinds} from './runtime.js'

// The most stack frames to show in a traceback.
const maxStackFrames = 100

class WasmRuntimeError extends ArkError {
  constructor(message: string, sourceLoc: Interval | undefined, calls: TracedCall[], options: ErrorOptions) {
    super(message, sourceLoc, options)
    this.message += formatTraceback(calls)
  }
}

// A value of type Any, whose representation is described under `Rep'.
type AnyValue = unknown

// The functions with which to look inside values: see `Runtime.inspectors'.
type Inspectors = {
  kind: (val: AnyValue) => number
  toNum: (val: AnyValue) => number
  structId: (val: AnyValue) => number
  length: (val: AnyValue) => number
  item: (val: AnyValue, index: number) => AnyValue
}

// Convert the integer that represents a Bool or `void'.
function smallToArk(val: number): ArkVal {
  return val === boxedVoid ? ArkVoid() : ArkBoolean(val === 1)
}

// Converts values from WebAssembly.
class Converter {
  // This is set when the program has been loaded.
  inspectors: Inspectors | undefined

  private readonly structs: Map<number, {descriptor: ArkStructDescriptor, members: string[]}>

  constructor(program: WasmProgram) {
    this.structs = new Map(program.structs.map(({id, name, members}) => (
      [id, {descriptor: new ArkStructDescriptor(name, members), members}]
    )))
  }

  toArk(val: unknown, rep: JsRep): ArkVal {
    switch (rep) {
      case 'Num':
        return ArkNumber(val as number)
      case 'Bool':
        return ArkBoolean(val === 1)
      case 'Str':
        return ArkString(val as string)
      case 'Void':
      case 'Never':
        return ArkVoid()
      case 'Any':
        return this.anyToArk(val)
    }
  }

  anyToArk(val: AnyValue): ArkVal {
    if (typeof val === 'number') {
      return smallToArk(val)
    }
    if (typeof val === 'string') {
      return ArkString(val)
    }
    if (val instanceof Map) {
      return new ArkMap(new Map([...val as Map<Key, AnyValue>].map(([k, v]) => [this.keyToArk(k), this.anyToArk(v)])))
    }
    const {kind, toNum, structId} = this.inspectors!
    switch (kind(val)) {
      case kinds.Num:
        return ArkNumber(toNum(val))
      case kinds.Bytes:
        return new ArkBytes(Uint8Array.from(this.items(val), (item) => toNum(item)))
      case kinds.List:
        return new ArkList(this.items(val).map((item) => this.anyToArk(item)))
      case kinds.object: {
        const {descriptor, members} = this.structs.get(structId(val))!
        const items = this.items(val, members.length)
        return new ArkStruct(descriptor, new Map(members.map((name, i) => [name, this.anyToArk(items[i])])))
      }
      default:
        // FIXME: make functions callable from JavaScript.
        return new NativeFn([], ArkAnyType, () => {
          throw new ArkNativeError('Cannot call a function compiled to WebAssembly from JavaScript')
        })
    }
  }

  private keyToArk(key: Key): ArkVal {
    if (typeof key === 'number') {
      return ArkNumber(key)
    }
    if (typeof key === 'boolean') {
      return ArkBoolean(key)
    }
    return key === undefined ? ArkVoid() : this.anyToArk(key)
  }

  // The items of a list or byte string, or the members of a struct.
  private items(val: AnyValue, length = this.inspectors!.length(val)): AnyValue[] {
    return Array.from({length}, (_, i) => this.inspectors!.item(val, i))
  }

  // The items of a list, as JavaScript values.
  listToJs(val: AnyValue): unknown[] {
    return toJs(this.anyToArk(val)) as unknown[]
  }
}

// A key of a map: Nums, Bools and `void' are JavaScript values, so that they are
// compared by value. Other keys are the same as for Any.
type Key = unknown

type KeyMap = Map<Key, AnyValue>

// The functions that programs can import, other than those whose names depend
// on the program: see `makeImport'.
const hostFunctions: Record<string, Record<string, unknown>> = {
  num: {
    mod: (x: number, y: number) => x % y,
    exp: (x: number, y: number) => x ** y,
    toString: (x: number) => x.toString(),
  },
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

// Get what a program imports under the given names: see the uses of
// `Runtime.imported'.
function makeImport(converter: Converter, module: string, name: string): unknown {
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
        fn.body(...vals)[Symbol.iterator]().next()
      }
    }
    default:
      return hostFunctions[module][name]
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
  const options = {builtins: ['js-string']}
  const module = new WebAssembly.Module(program.bytes, options)
  const converter = new Converter(program)
  const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {}
  for (const {module: moduleName, name} of WebAssembly.Module.imports(module)) {
    imports[moduleName] ??= Object.create(null) as Record<string, WebAssembly.ImportValue>
    imports[moduleName][name] = makeImport(converter, moduleName, name) as WebAssembly.ImportValue
  }
  const instance = new WebAssembly.Instance(module, imports)
  const {main, ...inspectors} = instance.exports as unknown as Inspectors & {main: () => unknown}
  converter.inspectors = inspectors
  const {stackTraceLimit} = Error
  Error.stackTraceLimit = maxStackFrames
  try {
    return converter.toArk(main(), program.resultRep)
  } catch (error) {
    throw locateError(program, error)
  } finally {
    Error.stackTraceLimit = stackTraceLimit
  }
}
