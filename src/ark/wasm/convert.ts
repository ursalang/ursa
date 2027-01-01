// Convert values between the forms they have in WebAssembly and in Ark.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {
  ArkAnonymousStruct, ArkBoolean, ArkBooleanVal, ArkBytes, ArkFloat, ArkFloat32Val, ArkFloatVal, ArkIntVal, ArkList, ArkMap, ArkNumber, ArkNumberVal, ArkPrompt, ArkString, ArkStringVal,
  ArkStruct, ArkStructDescriptor, ArkVal, ArkVoid, NativeFn, toJs,
} from '../data.js'
import {type Exact, Fraction, parseExact} from '../exact.js'
import {type IntName, intNames, intRanges} from '../sized.js'
import {ArkAnyType} from '../type.js'
import {type JsRep, type WasmProgram} from './compiler.js'
import {
  boxedFalse, boxedTrue, boxedVoid, firstIntKind, kinds, maxSmall, minSmall,
} from './constants.js'

// A value of type Any, whose representation is described under `Rep'.
export type AnyValue = unknown

// A key of a map: Bools and `void' are JavaScript values, so that they are
// compared by value. For numbers, see `floatToKey', `numToKey' and `intToKey'. Other keys are the same as for
// Any.
export type Key = unknown

// The functions with which to look inside values: see `Runtime.inspectors'.
export type Inspectors = {
  kind: (val: AnyValue) => number
  // For the result, see `Numbers'.
  toNum: (val: AnyValue) => number | Exact
  toFloat: (val: AnyValue) => number
  toFloat32: (val: AnyValue) => number
  // As a signed number, even for a UInt64.
  toInt: (val: AnyValue) => bigint
  structId: (val: AnyValue) => number
  length: (val: AnyValue) => number
  item: (val: AnyValue, index: number) => AnyValue
  // Only for the lines of a session.
  setItem: (val: AnyValue, index: number, item: AnyValue) => void
}

type StructConverter = {descriptor: ArkStructDescriptor, members: string[]}

// The functions with which to make values: see `Runtime.makers'.
export type Makers = {
  newNum: (val: Exact) => AnyValue
  newFloat: (val: number) => AnyValue
  newFloat32: (val: number) => AnyValue
  newInt: (kind: number, val: bigint) => AnyValue
  newList: () => AnyValue
  push: (list: AnyValue, item: AnyValue) => void
  newBytes: (list: AnyValue) => AnyValue
  newObject: (id: number, members: AnyValue) => AnyValue
  // Missing if the program does not use functions of the host.
  hostFunction?: (closure: AnyValue) => ArkVal | null
}

// Convert the integer that represents a Bool, `void', or a small Num.
export function smallToArk(val: number): ArkVal {
  if (val >= minSmall) {
    return ArkNumber(val)
  }
  return val === boxedVoid ? ArkVoid() : ArkBoolean(val === boxedTrue)
}

function isSmall(n: Exact): boolean {
  return typeof n === 'bigint' && n >= minSmall && n <= maxSmall
}

// The key for a Float is a symbol that is the same whenever the value is, but is
// not the same as the key for a Num.
export function floatToKey(n: number): symbol {
  return Symbol.for(n.toString())
}

export function keyToFloat(key: symbol): number {
  return Number(key.description)
}

// The name of a type of sized whole numbers, given its kind.
function intName(kind: number): IntName | undefined {
  return intNames[kind - firstIntKind]
}

// The key for a sized number is a symbol whose name is the kind of the number and its
// value, separated by a colon.
export function intToKey(kind: number, n: bigint): symbol {
  return Symbol.for(`${kind}:${n}`)
}

export function float32ToKey(n: number): symbol {
  return Symbol.for(`${kinds.Float32}:${n}`)
}

// The kind of a sized number, or 0 if the key is not that of one.
export function sizedKeyKind(key: Key): number {
  return typeof key === 'symbol' && key.description!.includes(':') ? Number.parseInt(key.description!, 10) : 0
}

function sizedKeyValue(key: symbol): string {
  return key.description!.split(':', 2)[1]
}

export function keyToFloat32(key: symbol): number {
  return Number(sizedKeyValue(key))
}

export function keyToInt(key: symbol): bigint {
  return BigInt(sizedKeyValue(key))
}

// The key for a Num is a JavaScript number if it is small, and a BigInt if it is
// another whole number. The key for a Fraction is a symbol whose name, unlike those of
// other numbers' keys, has a slash.
export function numToKey(n: number | Exact): Key {
  return n instanceof Fraction ? Symbol.for(`${n.num}/${n.den}`) : n
}

export function isFloatKey(key: Key): boolean {
  return typeof key === 'symbol' && !/[/:]/.test(key.description!)
}

export function isNumKey(key: Key): boolean {
  return typeof key === 'number' || typeof key === 'bigint' || (typeof key === 'symbol' && key.description!.includes('/'))
}

export function keyToNum(key: Key): Exact {
  return typeof key === 'symbol' ? parseExact(key.description!) : BigInt(key as number | bigint)
}

// The kind and value of a sized whole number, as a program holds them.
function intArgs({typeName, val}: ArkIntVal): [number, bigint] {
  return [firstIntKind + intNames.indexOf(typeName), BigInt.asIntN(64, val)]
}

// Convert a sized whole number, given as for `Inspectors.toInt'.
function intToArk(kind: number, n: bigint): ArkIntVal {
  const name = intName(kind)!
  return new ArkIntVal(name, intRanges[name].isSigned ? n : BigInt.asUintN(64, n))
}

export class Converter {
  // The program's functions. For a session, they are those of the last line, as
  // that knows about all the structs.
  functions!: Inspectors & Makers

  private memberNames: string[] = []

  private structs = new Map<number, StructConverter>()

  // The ids of the variants of built-in enums, by name.
  private builtinIds = new Map<string, number>()

  // The values from which others were converted. Converting one of the latter
  // back gives the original, not a copy.
  private readonly originals = new WeakMap<ArkVal, AnyValue>()

  constructor(
    private readonly callClosure: (closure: AnyValue, args: ArkVal[]) => Promise<ArkVal>,
  ) {}

  // Use a program, or a line of a session, that has been loaded.
  setProgram({structs, memberNames}: WasmProgram, functions: Inspectors & Makers) {
    this.functions = functions
    this.memberNames = memberNames
    this.structs = new Map(structs.map(({id, name, members}) => (
      [id, {descriptor: new ArkStructDescriptor(name, members), members}]
    )))
    this.builtinIds = new Map(structs.filter((s) => s.isBuiltin).map(({id, name}) => [name, id]))
  }

  // The index of a member of an object, or -1 if it does not have it.
  findMember(obj: AnyValue, member: string): number {
    return this.structOf(obj).members.indexOf(member)
  }

  private structOf(obj: AnyValue): StructConverter {
    return this.structs.get(this.functions.structId(obj))!
  }

  toArk(val: unknown, rep: JsRep): ArkVal {
    switch (rep) {
      case 'Num':
        return ArkNumber(val as number | Exact)
      case 'Float':
        return ArkFloat(val as number)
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
    // An object of the host.
    if (val instanceof ArkVal) {
      return val
    }
    const kind = val instanceof Map ? undefined : this.functions.kind(val)
    if (kind === kinds.Num) {
      return ArkNumber(this.functions.toNum(val))
    }
    if (kind === kinds.Float) {
      return ArkFloat(this.functions.toFloat(val))
    }
    if (kind === kinds.Float32) {
      return new ArkFloat32Val(this.functions.toFloat32(val))
    }
    if (kind !== undefined && intName(kind) !== undefined) {
      return intToArk(kind, this.functions.toInt(val))
    }
    const res = this.objectToArk(val)
    this.originals.set(res, val)
    return res
  }

  private objectToArk(val: AnyValue): ArkVal {
    if (val instanceof Map) {
      return new ArkMap(new Map([...val as Map<Key, AnyValue>].map(([k, v]) => [this.keyToArk(k), this.anyToArk(v)])))
    }
    const {kind, hostFunction} = this.functions
    switch (kind(val)) {
      case kinds.Bytes:
        return new ArkBytes(Uint8Array.from(this.items(val), (item) => item as number))
      case kinds.List:
        return new ArkList(this.items(val).map((item) => this.anyToArk(item)))
      case kinds.object: {
        const {descriptor, members} = this.structOf(val)
        const items = this.items(val, members.length)
        return new ArkStruct(descriptor, new Map(members.map((name, i) => [name, this.anyToArk(items[i])])))
      }
      case kinds.closure: {
        const {callClosure} = this
        return hostFunction?.(val) ?? new NativeFn(undefined, ArkAnyType, async (...args: ArkVal[]) => callClosure(val, args))
      }
      case kinds.prompt:
        return new ArkPrompt()
      default: {
        const {memberNames} = this
        const items = this.items(val, memberNames.length)
        return new ArkStruct(ArkAnonymousStruct, new Map(memberNames.flatMap((name, i) => (
          items[i] === null ? [] : [[name, this.anyToArk(items[i])]]
        ))))
      }
    }
  }

  private keyToArk(key: Key): ArkVal {
    if (isNumKey(key)) {
      return ArkNumber(keyToNum(key))
    }
    if (typeof key === 'boolean') {
      return ArkBoolean(key)
    }
    if (typeof key === 'symbol') {
      const kind = sizedKeyKind(key)
      if (kind !== 0) {
        return kind === kinds.Float32 ? new ArkFloat32Val(keyToFloat32(key)) : intToArk(kind, keyToInt(key))
      }
      return ArkFloat(keyToFloat(key))
    }
    return key === undefined ? ArkVoid() : this.anyToArk(key)
  }

  // The items of a list or byte string, or the members of a struct.
  items(val: AnyValue, length = this.functions.length(val)): AnyValue[] {
    return Array.from({length}, (_, i) => this.functions.item(val, i))
  }

  // The items of a list.
  listToArk(val: AnyValue): ArkVal[] {
    return this.items(val).map((item) => this.anyToArk(item))
  }

  // Convert a value to one of type Any.
  fromArk(val: ArkVal): AnyValue {
    if (val instanceof ArkNumberVal) {
      return isSmall(val.val) ? Number(val.val) : this.functions.newNum(val.val)
    }
    if (val instanceof ArkFloatVal) {
      return this.functions.newFloat(val.val)
    }
    if (val instanceof ArkFloat32Val) {
      return this.functions.newFloat32(val.val)
    }
    if (val instanceof ArkIntVal) {
      return this.functions.newInt(...intArgs(val))
    }
    if (val instanceof ArkBooleanVal) {
      return val.val ? boxedTrue : boxedFalse
    }
    if (val instanceof ArkStringVal) {
      return val.val
    }
    if (val === ArkVoid()) {
      return boxedVoid
    }
    return this.originals.get(val) ?? this.objectFromArk(val)
  }

  private objectFromArk(val: ArkVal): AnyValue {
    if (val instanceof ArkList) {
      return this.listFromArk(val.list)
    }
    if (val instanceof ArkBytes) {
      return this.functions.newBytes(this.listFromArk(Array.from(val.val, (byte) => ArkNumber(byte))))
    }
    if (val instanceof ArkMap) {
      return new Map([...val.map].map(([k, v]) => [this.keyFromArk(k), this.fromArk(v)]))
    }
    const id = val instanceof ArkStruct ? this.builtinIds.get(val.descriptor.name) : undefined
    return id === undefined
      ? val
      : this.functions.newObject(id, this.listFromArk([...(val as ArkStruct).members.values()]))
  }

  listFromArk(vals: ArkVal[]): AnyValue {
    const {newList, push} = this.functions
    const list = newList()
    for (const val of vals) {
      push(list, this.fromArk(val))
    }
    return list
  }

  private keyFromArk(key: ArkVal): Key {
    if (key instanceof ArkNumberVal) {
      return isSmall(key.val) ? Number(key.val) : numToKey(key.val)
    }
    if (key instanceof ArkFloatVal) {
      return floatToKey(key.val)
    }
    if (key instanceof ArkFloat32Val) {
      return float32ToKey(key.val)
    }
    if (key instanceof ArkIntVal) {
      return intToKey(...intArgs(key))
    }
    return key instanceof ArkBooleanVal || key === ArkVoid() ? toJs(key) : this.fromArk(key)
  }
}
