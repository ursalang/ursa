// Convert values between the forms they have in WebAssembly and in Ark.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {
  ArkAnonymousStruct, ArkBoolean, ArkBooleanVal, ArkBytes, ArkFloat, ArkFloatVal, ArkList, ArkMap, ArkNumber, ArkNumberVal, ArkString, ArkStringVal,
  ArkStruct, ArkStructDescriptor, ArkVal, ArkVoid, NativeFn, toJs,
} from '../data.js'
import {ArkAnyType} from '../type.js'
import {type JsRep, type WasmProgram} from './compiler.js'
import {boxedVoid, kinds} from './constants.js'

// A value of type Any, whose representation is described under `Rep'.
export type AnyValue = unknown

// A key of a map: Nums, Bools and `void' are JavaScript values, so that they are
// compared by value. For Floats, see `floatToKey'. Other keys are the same as for
// Any.
export type Key = unknown

// The functions with which to look inside values: see `Runtime.inspectors'.
export type Inspectors = {
  kind: (val: AnyValue) => number
  toNum: (val: AnyValue) => number
  toFloat: (val: AnyValue) => number
  structId: (val: AnyValue) => number
  length: (val: AnyValue) => number
  item: (val: AnyValue, index: number) => AnyValue
  // Only for the lines of a session.
  setItem: (val: AnyValue, index: number, item: AnyValue) => void
}

type StructConverter = {descriptor: ArkStructDescriptor, members: string[]}

// The functions with which to make values: see `Runtime.makers'.
export type Makers = {
  newNum: (val: number) => AnyValue
  newFloat: (val: number) => AnyValue
  newList: () => AnyValue
  push: (list: AnyValue, item: AnyValue) => void
  newBytes: (list: AnyValue) => AnyValue
  newObject: (id: number, members: AnyValue) => AnyValue
  // Missing if the program does not use functions of the host.
  hostFunction?: (closure: AnyValue) => ArkVal | null
}

// Convert the integer that represents a Bool or `void'.
export function smallToArk(val: number): ArkVal {
  return val === boxedVoid ? ArkVoid() : ArkBoolean(val === 1)
}

// The key for a Float is a symbol that is the same whenever the value is, but is
// not the same as the key for a Num.
export function floatToKey(n: number): symbol {
  return Symbol.for(n.toString())
}

export function keyToFloat(key: symbol): number {
  return Number(key.description)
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
        return ArkNumber(val as number)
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
    const res = this.objectToArk(val)
    this.originals.set(res, val)
    return res
  }

  private objectToArk(val: AnyValue): ArkVal {
    if (val instanceof Map) {
      return new ArkMap(new Map([...val as Map<Key, AnyValue>].map(([k, v]) => [this.keyToArk(k), this.anyToArk(v)])))
    }
    const {kind, toNum, hostFunction} = this.functions
    switch (kind(val)) {
      case kinds.Bytes:
        return new ArkBytes(Uint8Array.from(this.items(val), (item) => toNum(item)))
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
    if (typeof key === 'number') {
      return ArkNumber(key)
    }
    if (typeof key === 'boolean') {
      return ArkBoolean(key)
    }
    if (typeof key === 'symbol') {
      return ArkFloat(keyToFloat(key))
    }
    return key === undefined ? ArkVoid() : this.anyToArk(key)
  }

  // The items of a list or byte string, or the members of a struct.
  items(val: AnyValue, length = this.functions.length(val)): AnyValue[] {
    return Array.from({length}, (_, i) => this.functions.item(val, i))
  }

  // The items of a list, as JavaScript values.
  listToJs(val: AnyValue): unknown[] {
    return toJs(this.anyToArk(val)) as unknown[]
  }

  // Convert a value to one of type Any.
  fromArk(val: ArkVal): AnyValue {
    if (val instanceof ArkNumberVal) {
      return this.functions.newNum(val.val)
    }
    if (val instanceof ArkFloatVal) {
      return this.functions.newFloat(val.val)
    }
    if (val instanceof ArkBooleanVal) {
      return Number(val.val)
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
    return key instanceof ArkNumberVal || key instanceof ArkBooleanVal || key === ArkVoid()
      ? toJs(key)
      : this.fromArk(key)
  }
}
