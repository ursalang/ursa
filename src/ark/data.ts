// Compiled Ark values.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import os from 'os'
import {
  ArkFnType, type ArkType, ArkTraitType,
  ArkMethodType, ArkAnyType, ArkSelfType, ArkUnknownType,
  ArkTypeVar, ArkInstantiatedType, ArkEnumType, ArkMemberType, ArkTypeAlias,
  ArkNonterminatingType,
} from './type.js'
import {ArkError, ArkNativeError} from './error.js'
import {type Exact, exactToNumber, Fraction} from './exact.js'
import * as maths from './maths.js'
import {random, randomInt, randomSeed} from './random.js'
import {type IntName, intNames, shortFloat32} from './sized.js'
import {readAll, readLine} from './stdin.js'
import {char} from './strings.js'
import {
  FsMap, FsMapError, type LineReader, type ValueTree,
} from './fsmap.js'
import {
  env, exit, isTerminal, terminalSize,
} from './system.js'
import {makeTempDir} from './tempdir.js'
import programVersion from '../version.js'
import {debug, decodeUtf8} from './util.js'

export class ArkTypedId {
  constructor(public name: string, public type: ArkType) {}
}

export class ArkVal {
  type: ArkType = ArkAnyType
}

abstract class ArkAbstractStructBase extends ArkVal {
  abstract getMethod(prop: string): ArkCallable | undefined

  abstract get(prop: string): ArkVal
}

export abstract class ArkCallable extends ArkVal {
  constructor(
    public params: ArkTypedId[] | undefined,
    public returnType: ArkType,
  ) {
    super()
    this.type = new ArkFnType(this.params, this.returnType)
  }
}

// A function implemented in JavaScript.
export class NativeFn<T extends ArkVal[]> extends ArkCallable {
  constructor(
    params: ArkTypedId[] | undefined,
    returnType: ArkType,
    // If the result is a promise, the task that calls the function waits for it.
    public body: (...args: [...T]) => ArkVal | Promise<ArkVal>,
  ) {
    super(params, returnType)
  }
}

// A function implemented by the compiler, which programs can only use as a global.
class CompiledFn extends ArkVal {
  constructor(public type: ArkFnType) {
    super()
  }
}

export const ArkStructTraitType = new ArkTraitType('Struct')
// Need to define ArkBooleanTraitType before setting methods

class ArkStructBase extends ArkAbstractStructBase {
  type: ArkType = ArkStructTraitType

  public members: Map<string, ArkVal> = new Map()

  public static methods = new Map<string, ArkCallable>()

  getMethod(prop: string): ArkCallable | undefined {
    return (this.constructor as typeof ArkStructBase).methods.get(prop)
  }

  get(prop: string) {
    return this.members.get(prop) ?? ArkUndefined()
  }
}

export abstract class ArkConcreteVal<T> extends ArkStructBase {
  constructor(public val: T) {
    super()
  }
}

export const ArkVoidTraitType = new ArkTraitType('Void', new Map(), new Set([ArkStructTraitType]))

// The value `void', which expressions with no useful value have.
class ArkVoidVal extends ArkConcreteVal<undefined> {
  type = ArkVoidTraitType

  constructor() {
    super(undefined)
  }
}

// JavaScript's `null', which a program can only get from JavaScript.
class ArkJsNullVal extends ArkConcreteVal<null> {
  type = ArkAnyType

  constructor() {
    super(null)
  }
}

export const ArkBooleanTraitType = new ArkTraitType('Bool', new Map(), new Set([ArkStructTraitType]))
ArkBooleanTraitType.methods = new Map([
  ['not', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType))],
])

export class ArkBooleanVal extends ArkConcreteVal<boolean> {
  type = ArkBooleanTraitType
}

ArkStructTraitType.methods = new Map([
  ['equals', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['notEquals', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
])

// The trait of types that define `==`. Every type has `equals`, which by
// default compares values of built-in types by value, and others by
// identity; a struct or enum may implement Eq to replace it.
export const ArkEqTraitType = new ArkTraitType('Eq', new Map([
  ['equals', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('other', ArkSelfType)], ArkBooleanTraitType))],
]))
for (const ty of [ArkVoidTraitType, ArkBooleanTraitType]) {
  ty.superTraits.add(ArkEqTraitType)
}

// Avoid forward reference to ArkBooleanTrait
ArkStructBase.methods = new Map(
  [
    // FIXME: ArkAnyType below should be some ur-trait ArkStructTrait
    ['equals', new NativeFn([new ArkTypedId('right', ArkSelfType), new ArkTypedId('right', ArkAnyType)], ArkBooleanTraitType, (thisVal, right) => ArkBoolean(thisVal === right))],
    ['notEquals', new NativeFn([new ArkTypedId('right', ArkAnyType)], ArkBooleanTraitType, (thisVal, right) => ArkBoolean(thisVal !== right))],
  ],
)
ArkConcreteVal.methods = new Map(
  [
    ['equals', new NativeFn([new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType, (thisVal: ArkConcreteVal<unknown>, right: ArkVal) => ArkBoolean(thisVal.val === toJs(right)))],
    ['notEquals', new NativeFn([new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType, (thisVal: ArkConcreteVal<unknown>, right: ArkVal) => ArkBoolean(thisVal.val !== toJs(right)))],
  ],
)

// ts-unused-exports:disable-next-line
export class ArkUndefinedVal extends ArkConcreteVal<undefined> {
  type = ArkUnknownType

  constructor() {
    super(undefined)
  }
}

export const ArkStringTraitType = new ArkTraitType('Str', new Map(), new Set([ArkStructTraitType, ArkEqTraitType]))

export const ArkNumberTraitType = new ArkTraitType('Num')

ArkStringTraitType.methods = new Map([
  ['add', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkStringTraitType))],
  ['len', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['get', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', ArkNumberTraitType)], ArkStringTraitType))],
  ['lt', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['leq', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['gt', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['geq', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['padStart', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('width', ArkNumberTraitType), new ArkTypedId('pad', ArkStringTraitType)], ArkStringTraitType), false, 1)],
  ['padEnd', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('width', ArkNumberTraitType), new ArkTypedId('pad', ArkStringTraitType)], ArkStringTraitType), false, 1)],
])

// Floating-point numbers, in the 64-bit format of IEEE 754.
export const ArkFloatTraitType = new ArkTraitType('Float')

// The same, in the 32-bit format.
export const ArkFloat32TraitType = new ArkTraitType('Float32')

// Whole numbers with a fixed number of bits.
export const intTypes = Object.fromEntries(intNames.map((name) => [name, new ArkTraitType(name)])) as Record<IntName, ArkTraitType>

// The types of numbers that have a fixed size, other than Float.
export const sizedTypes: ReadonlySet<ArkType> = new Set([ArkFloat32TraitType, ...Object.values(intTypes)])

// `optionalParams' is how many of the last parameters may be left out.
function method(
  params: [name: string, type: ArkType][],
  returnType: ArkType,
  optionalParams = 0,
  typeParameters: ArkTypeVar[] = [],
): ArkMethodType {
  return new ArkMethodType(new ArkFnType(
    [new ArkTypedId('self', ArkSelfType), ...params.map(([name, type]) => new ArkTypedId(name, type))],
    returnType,
    typeParameters,
  ), false, optionalParams)
}

ArkBooleanTraitType.methods.set('toString', method([], ArkStringTraitType))

for (const [name, type] of [
  ['slice', method([['from', ArkNumberTraitType], ['to', ArkNumberTraitType]], ArkStringTraitType, 2)],
  ...['contains', 'startsWith', 'endsWith'].map((name): [string, ArkMethodType] => (
    [name, method([['part', ArkStringTraitType]], ArkBooleanTraitType)]
  )),
  ...['lower', 'upper', 'reverse'].map((name): [string, ArkMethodType] => [name, method([], ArkStringTraitType)]),
  ['code', method([], ArkNumberTraitType)],
] as [string, ArkMethodType][]) {
  ArkStringTraitType.methods.set(name, type)
}

// The methods that every type of number has, given which of them it is.
function numberMethods(type: ArkTraitType): [string, ArkMethodType][] {
  return [
    ...['pos', 'neg', 'abs'].map((name): [string, ArkMethodType] => [name, method([], type)]),
    // Conversions to the other types.
    ...[ArkNumberTraitType, ArkFloatTraitType, ArkFloat32TraitType, ...Object.values(intTypes)]
      .filter((ty) => ty !== type)
      .map((ty): [string, ArkMethodType] => [`to${ty.name}`, method([], ty)]),
    ...['lt', 'leq', 'gt', 'geq'].map((name): [string, ArkMethodType] => (
      [name, method([['right', ArkSelfType]], ArkBooleanTraitType)]
    )),
    ...['add', 'sub', 'mul', 'div', 'mod', 'exp', 'min', 'max'].map((name): [string, ArkMethodType] => (
      [name, method([['right', ArkSelfType]], type)]
    )),
  ]
}

// The methods of types whose values may not be whole numbers.
function fractionMethods(type: ArkTraitType): [string, ArkMethodType][] {
  return [
    ['toFixed', method([['digits', ArkNumberTraitType]], ArkStringTraitType)],
    ...['floor', 'ceil', 'round', 'trunc'].map((name): [string, ArkMethodType] => [name, method([], type)]),
  ]
}

// The methods of types that can treat a number as a series of bits.
function bitwiseMethods(type: ArkTraitType): [string, ArkMethodType][] {
  return [
    ['toString', method([['base', ArkNumberTraitType]], ArkStringTraitType, 1)],
    ['bitwiseNot', method([], type)],
    ...['bitwiseAnd', 'bitwiseOr', 'bitwiseXor', 'shiftLeft', 'shiftRight', 'gcd'].map(
      (name): [string, ArkMethodType] => [name, method([['right', ArkSelfType]], type)],
    ),
  ]
}

ArkNumberTraitType.methods = new Map([
  ...numberMethods(ArkNumberTraitType),
  ...fractionMethods(ArkNumberTraitType),
  ...bitwiseMethods(ArkNumberTraitType),
  ['isWhole', method([], ArkBooleanTraitType)],
])
for (const ty of [ArkFloatTraitType, ArkFloat32TraitType]) {
  ty.methods = new Map([
    ...numberMethods(ty),
    ...fractionMethods(ty),
    ['toString', method([], ArkStringTraitType)],
    ['isNan', method([], ArkBooleanTraitType)],
    ['isFinite', method([], ArkBooleanTraitType)],
  ])
}
for (const ty of Object.values(intTypes)) {
  ty.methods = new Map([
    ...numberMethods(ty),
    ...bitwiseMethods(ty),
    ['wrappingNeg', method([], ty)],
    ...['shiftRightLogical', 'wrappingAdd', 'wrappingSub', 'wrappingMul', 'wrappingShiftLeft'].map(
      (name): [string, ArkMethodType] => [name, method([['right', ArkSelfType]], ty)],
    ),
  ])
}

// The trait of types that have arithmetic. Not all of them have an order, or a
// remainder: complex numbers do not.
export const ArkArithTraitType = new ArkTraitType('Arith', new Map([
  ['neg', method([], ArkSelfType)],
  ...['add', 'sub', 'mul', 'div'].map((name): [string, ArkMethodType] => (
    [name, method([['right', ArkSelfType]], ArkSelfType)]
  )),
]), new Set([ArkEqTraitType]))
for (const ty of [ArkNumberTraitType, ArkFloatTraitType, ArkFloat32TraitType, ...Object.values(intTypes)]) {
  ty.superTraits = new Set([ArkStructTraitType, ArkEqTraitType, ArkArithTraitType])
}

// The built-in traits that user-defined types can implement. They are not the
// types of values.
export const implementableTraits = new Set<ArkType>([ArkEqTraitType, ArkArithTraitType])

export class ArkNumberVal extends ArkConcreteVal<Exact> {
  type = ArkNumberTraitType
}

export class ArkFloatVal extends ArkConcreteVal<number> {
  type = ArkFloatTraitType
}

// Its value is one that the 32-bit format can represent.
export class ArkFloat32Val extends ArkConcreteVal<number> {
  type = ArkFloat32TraitType
}

// A value of one of `intTypes'.
export class ArkIntVal extends ArkConcreteVal<bigint> {
  type: ArkTraitType

  constructor(public typeName: IntName, val: bigint) {
    super(val)
    this.type = intTypes[typeName]
  }
}

export class ArkStringVal extends ArkConcreteVal<string> {
  type = ArkStringTraitType
}

// Concrete values are interned.
const internedVals = new Map<unknown, WeakRef<ArkConcreteVal<unknown>>>()
const internedRegistry = new FinalizationRegistry(
  (key) => internedVals.delete(key),
)

function intern<T extends ArkConcreteVal<U>, U>(TConstructor: new (val: U) => T, rawVal: U): T {
  let ref = internedVals.get(rawVal)
  let val: T
  if (ref === undefined || ref.deref() === undefined) {
    val = new TConstructor(rawVal)
    ref = new WeakRef(val)
    internedVals.set(rawVal, ref)
    internedRegistry.register(val, rawVal, val)
  } else {
    val = ref.deref()! as T
  }
  return val
}

export function ArkUndefined() {
  return intern<ArkUndefinedVal, undefined>(ArkUndefinedVal, undefined)
}
// `void' has the same JavaScript value as ArkUndefined, so is not interned.
const voidVal = new ArkVoidVal()
export function ArkVoid(): ArkVal {
  return voidVal
}
function ArkJsNull() {
  return intern<ArkJsNullVal, null>(ArkJsNullVal, null)
}
export function ArkBoolean(b: boolean) {
  return intern<ArkBooleanVal, boolean>(ArkBooleanVal, b)
}
// A JavaScript number must be whole. Fractions are not interned.
export function ArkNumber(n: number | Exact) {
  return n instanceof Fraction ? new ArkNumberVal(n) : intern<ArkNumberVal, Exact>(ArkNumberVal, BigInt(n))
}
// Floats are not interned, as Num has the same JavaScript values.
export function ArkFloat(n: number) {
  return new ArkFloatVal(n)
}
export function ArkString(s: string) {
  return intern<ArkStringVal, string>(ArkStringVal, s)
}

// Operation<T>: a task started by `launch', whose result is of type T.
const OperationResultType = new ArkTypeVar(undefined, 'T')
export const ArkOperationTraitType = new ArkTraitType('Operation', new Map(), new Set([ArkStructTraitType]), [OperationResultType])

export class ArkOperation extends ArkVal {
  constructor(public operation: unknown) {
    super()
  }
}

// Prompt<T>: what `reset' gives to its body, whose result is of type T, so that
// `shift' can find that `reset'.
const PromptResultType = new ArkTypeVar(undefined, 'T')
const ShiftValueType = new ArkTypeVar(undefined, 'A')
const ContinuationType = new ArkFnType([new ArkTypedId('x', ShiftValueType)], PromptResultType)
export const ArkPromptTraitType = new ArkTraitType('Prompt', new Map([
  ['shift', method(
    [['f', new ArkFnType([new ArkTypedId('k', ContinuationType)], PromptResultType)]],
    ShiftValueType,
    0,
    [ShiftValueType],
  )],
]), new Set([ArkStructTraitType]), [PromptResultType])

export class ArkPrompt extends ArkVal {}

const ResetResultType = new ArkTypeVar(undefined, 'T')
const resetType = new ArkFnType(
  [new ArkTypedId('body', new ArkFnType(
    [new ArkTypedId('p', new ArkInstantiatedType(ArkPromptTraitType, [ResetResultType]))],
    ResetResultType,
  ))],
  ResetResultType,
  [ResetResultType],
)

// What a NativeOperation needs to know about the task that calls it.
type TaskSignals = {
  // Aborted when the task ends. What the function is doing should then stop.
  signal: AbortSignal
  // Aborted when anything that the task has made for its own use should be
  // deleted. This is also when the task ends, except that what is made at the
  // top level of an interactive session lasts until the session ends.
  lifetime: AbortSignal
}

// A function whose body takes a task's signals, before its arguments.
export class NativeOperation extends ArkCallable {
  constructor(
    params: ArkTypedId[],
    returnType: ArkType,
    public body: (task: TaskSignals, ...args: ArkVal[]) => ArkVal | Promise<ArkVal>,
  ) {
    super(params, returnType)
  }
}

// A JavaScript function that is not part of Ursa. Its errors are reported to the
// user of the program.
class JsFn<T extends ArkVal[]> extends NativeFn<T> {
  constructor(
    params: ArkTypedId[] | undefined,
    returnType: ArkType,
    body: (...args: [...T]) => ArkVal | Promise<ArkVal>,
  ) {
    super(params, returnType, (...args) => {
      try {
        const result = body(...args)
        return result instanceof Promise ? result.catch(throwJsError) : result
      } catch (error) {
        return throwJsError(error)
      }
    })
  }
}

function throwJsError(error: unknown): never {
  // An error from a function of the program that JavaScript called already has a
  // location.
  if (error instanceof ArkError || error instanceof ArkNativeError) {
    throw error
  }
  throw new ArkNativeError(
    error instanceof ArkFromJsError ? error.message : String(error),
    {cause: error},
  )
}

// The name of an associated function among the methods of an impl, which cannot
// be that of a method.
export function associatedFnName(name: string): string {
  return `Self.${name}`
}

// What the host needs to know about a struct: its name, and the names of its
// members.
export class ArkStructDescriptor extends ArkStructBase {
  constructor(public name: string, public memberNames: string[]) {
    super()
  }
}

// The descriptor of an enum. Each variant has a struct descriptor. The enum's
// members are, for each variant with members, its descriptor, used to make its
// values; and for each unit variant, its one value.
class ArkEnumDescriptor extends ArkStructDescriptor {
  public variantDescriptors = new Map<string, ArkStructDescriptor>()

  constructor(
    name: string,
    // For each variant, the names of its members; or, for a unit variant,
    // undefined.
    variants: [string, string[] | undefined][],
  ) {
    super(name, [])
    for (const [variantName, memberNames] of variants) {
      const descriptor = new ArkStructDescriptor(`${name}.${variantName}`, memberNames ?? [])
      this.variantDescriptors.set(variantName, descriptor)
      this.members.set(
        variantName,
        memberNames === undefined ? new ArkStruct(descriptor, new Map()) : descriptor,
      )
    }
  }

  // Whether a value is of the variant with the given qualified name.
  static isVariant(val: ArkVal, variant: string): boolean {
    return val instanceof ArkStruct && val.descriptor.name === variant
  }
}

// The descriptor shared by struct values that have no declared struct.
export const ArkAnonymousStruct = new ArkStructDescriptor('Struct', [])

export class ArkStruct extends ArkStructBase {
  constructor(
    public descriptor: ArkStructDescriptor,
    members: Map<string, ArkVal>,
    type: ArkType = ArkStructTraitType,
  ) {
    super()
    this.members = members
    this.type = type
  }
}

// Run-time checks, needed in relaxed mode, where the type checker cannot
// tell that a value of type Any is misused.
function checkIsObject(val: ArkVal): asserts val is ArkAbstractStructBase {
  if (!(val instanceof ArkAbstractStructBase)) {
    throw new ArkNativeError('Invalid object')
  }
}

export function getMethod(obj: ArkVal, prop: string): ArkCallable {
  checkIsObject(obj)
  const method = obj.getMethod(prop)
  if (method === undefined) {
    throw new ArkNativeError('Invalid method')
  }
  return method
}

export function getProperty(obj: ArkVal, prop: string): ArkVal {
  checkIsObject(obj)
  const val = obj.get(prop)
  if (val === ArkUndefined()) {
    throw new ArkNativeError('Invalid property')
  }
  return val
}

// Set a member of a value, which must already have it. Of the host's values, only
// JavaScript objects have members that a program can name.
export function setProperty(obj: ArkVal, prop: string, val: ArkVal) {
  getProperty(obj, prop);
  (obj as NativeStruct).set(prop, val)
}

export class NativeStruct extends ArkAbstractStructBase {
  constructor(public obj: object) {
    super()
  }

  getMethod(prop: string): ArkCallable | undefined {
    const method = fromJs((this.obj as {[key: string]: unknown})[prop], this.obj, true)
    return method instanceof ArkCallable ? method : undefined
  }

  get(prop: string): ArkVal {
    return fromJs((this.obj as {[key: string]: unknown})[prop], this.obj)
  }

  set(prop: string, val: ArkVal) {
    (this.obj as {[key: string]: unknown})[prop] = toJs(val)
  }
}

// The type parameter of List: the type of its elements.
const ListElemType = new ArkTypeVar(undefined, 'T')
export const ArkListTraitType = new ArkTraitType('List', new Map(), new Set(), [ListElemType])
ArkListTraitType.methods = new Map([
  // `pop' is added below, as it needs Option.
  ['len', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['get', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', ArkNumberTraitType)], ListElemType))],
  ['set', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', ArkNumberTraitType), new ArkTypedId('val', ListElemType)], ArkVoidTraitType))],
  ['push', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('item', ListElemType)], ArkVoidTraitType))],
  ['slice', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('from', ArkNumberTraitType), new ArkTypedId('to', ArkNumberTraitType)], ArkSelfType), false, 2)],
  ['sorted', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkSelfType))],
  // FIXME: This should only work for List<Str>
  ['join', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('sep', ArkStringTraitType)], ArkStringTraitType))],
])
ArkListTraitType.superTraits = new Set([ArkStructTraitType])
// The type of the elements of the result of `map'.
const MappedType = new ArkTypeVar(undefined, 'U')
function fnType(params: [name: string, type: ArkType][], returnType: ArkType): ArkFnType {
  return new ArkFnType(params.map(([name, type]) => new ArkTypedId(name, type)), returnType)
}
for (const [name, type] of [
  ...['add', 'concat'].map((name) => [name, method([['right', ArkSelfType]], ArkSelfType)]),
  ...['reverse', 'shuffle'].map((name) => [name, method([], ArkSelfType)]),
  ['map', method(
    [['f', fnType([['x', ListElemType]], MappedType)]],
    new ArkInstantiatedType(ArkListTraitType, [MappedType]),
    0,
    [MappedType],
  )],
  ['filter', method([['f', fnType([['x', ListElemType]], ArkBooleanTraitType)]], ArkSelfType)],
  ['sortedBy', method(
    [['isLess', fnType([['x', ListElemType], ['y', ListElemType]], ArkBooleanTraitType)]],
    ArkSelfType,
  )],
] as [string, ArkMethodType][]) {
  ArkListTraitType.methods.set(name, type)
}

export class ArkList extends ArkStructBase {
  constructor(public list: ArkVal[]) {
    super()
    this.type = ArkListTraitType
  }
}

ArkStringTraitType.methods.set('split', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('sep', ArkStringTraitType)], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType]))))

// The type parameters of Map: the types of its keys and values.
const MapKeyType = new ArkTypeVar(undefined, 'K')
const MapValueType = new ArkTypeVar(undefined, 'V')
export const ArkMapTraitType = new ArkTraitType('Map', new Map(), new Set(), [MapKeyType, MapValueType])
ArkMapTraitType.methods = new Map([
  // `get' is added below, as it needs Option.
  ['set', new ArkMethodType(new ArkFnType(
    [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType), new ArkTypedId('val', MapValueType)],
    ArkVoidTraitType,
  ))],
  ['delete', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType)], ArkVoidTraitType))],
  ['has', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType)], ArkBooleanTraitType))],
])
ArkMapTraitType.superTraits = new Set([ArkStructTraitType])

export class ArkMap extends ArkStructBase {
  constructor(public map: Map<ArkVal, ArkVal>) {
    super()
    this.type = ArkMapTraitType
  }
}

// Make a built-in enum: its type and its run-time descriptor. `variants`
// gives each variant's members and their types, or, for a unit variant,
// undefined.
function makeEnum(
  name: string,
  typeParameters: ArkTypeVar[],
  variants: [string, [string, ArkType][] | undefined][],
): [ArkEnumType, ArkEnumDescriptor] {
  const enumType = new ArkEnumType(name)
  enumType.typeParameters = typeParameters
  for (const [variantName, members] of variants) {
    const variant = enumType.addVariant(variantName, members === undefined)
    for (const [member, ty] of members ?? []) {
      variant.members.set(member, new ArkMemberType(ty))
    }
  }
  const descriptor = new ArkEnumDescriptor(name, variants.map(
    ([variantName, members]) => [variantName, members?.map(([m]) => m)],
  ))
  return [enumType, descriptor]
}

// Option<T>: a value that may be missing.
const OptionValueType = new ArkTypeVar(undefined, 'T')
const [ArkOptionType, ArkOptionDescriptor] = makeEnum('Option', [OptionValueType], [
  ['Some', [['value', OptionValueType]]],
  ['None', undefined],
])
ArkOptionType.methods = new Map([
  ['isSome', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType))],
  ['isNone', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType))],
  ['unwrapOr', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('default', OptionValueType)], OptionValueType))],
])

// The type Option<T>.
function optionType(valueType: ArkType): ArkInstantiatedType {
  return new ArkInstantiatedType(ArkOptionType, [valueType])
}

// Make an Option from a value that may be missing.
function toOption(val: ArkVal | undefined): ArkVal {
  return val === undefined
    ? ArkOptionDescriptor.members.get('None')!
    : new ArkStruct(ArkOptionDescriptor.variantDescriptors.get('Some')!, new Map([['value', val]]))
}

ArkStringTraitType.methods.set('find', method([['part', ArkStringTraitType]], optionType(ArkNumberTraitType)))
ArkStringTraitType.methods.set('toNum', method([['base', ArkNumberTraitType]], optionType(ArkNumberTraitType), 1))
ArkListTraitType.methods.set('pop', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], optionType(ListElemType))))
ArkMapTraitType.methods.set('get', new ArkMethodType(new ArkFnType(
  [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType)],
  optionType(MapValueType),
)))

// Result<T, E>: the result of an operation that may fail.
const ResultValueType = new ArkTypeVar(undefined, 'T')
const ResultErrorType = new ArkTypeVar(undefined, 'E')
const [ArkResultType, ArkResultDescriptor] = makeEnum('Result', [ResultValueType, ResultErrorType], [
  ['Ok', [['value', ResultValueType]]],
  ['Err', [['error', ResultErrorType]]],
])
ArkResultType.methods = new Map([
  ['isOk', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType))],
  ['isErr', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType))],
  ['unwrapOr', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('default', ResultValueType)], ResultValueType))],
])

// Step<T, R>: the result of running a generator until it yields or ends.
// `Yielded` gives the value yielded, and `next`, which resumes the generator
// with the value of the `yield` expression, of type T.
const StepSendType = new ArkTypeVar(undefined, 'T')
const StepYieldType = new ArkTypeVar(undefined, 'R')
const [ArkStepType, ArkStepDescriptor] = makeEnum('Step', [StepSendType, StepYieldType], [
  ['Done', undefined],
  ['Yielded', [['value', StepYieldType], ['next', ArkUnknownType]]],
])
export {ArkStepType}

// The type Step<T, R>.
export function stepType(sendType: ArkType, yieldType: ArkType): ArkInstantiatedType {
  return new ArkInstantiatedType(ArkStepType, [sendType, yieldType])
}

// The type Gen<T, R>, that is, fn(T): Step<T, R>.
function genType(sendType: ArkType, yieldType: ArkType): ArkFnType {
  return new ArkFnType([new ArkTypedId('x', sendType)], stepType(sendType, yieldType))
}

ArkStepType.variants.get('Yielded')!.members.get('next')!.type = genType(StepSendType, StepYieldType)

// The steps of an iterator over a list of values, from index `i`. The
// iterator is immutable, so any step can be resumed again.
function stepsOf(items: ArkVal[], i = 0): ArkVal {
  if (i >= items.length) {
    return ArkStepDescriptor.members.get('Done')!
  }
  const next = new NativeFn([new ArkTypedId('x', ArkVoidTraitType)], ArkAnyType, () => stepsOf(items, i + 1))
  return new ArkStruct(ArkStepDescriptor.variantDescriptors.get('Yielded')!, new Map([['value', items[i]], ['next', next]]))
}

// The type of an `iter`-like method, returning Step<Void, R>.
function iterMethodType(yieldType: ArkType): ArkMethodType {
  return new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], stepType(ArkVoidTraitType, yieldType)))
}

ArkStringTraitType.methods.set('iter', iterMethodType(ArkStringTraitType))
ArkListTraitType.methods.set('iter', iterMethodType(ListElemType))
// FIXME: the entries are [key, value] pairs, which need tuple types.
ArkMapTraitType.methods.set('iter', iterMethodType(new ArkInstantiatedType(ArkListTraitType, [ArkAnyType])))
ArkMapTraitType.methods.set('keys', iterMethodType(MapKeyType))
ArkMapTraitType.methods.set('values', iterMethodType(MapValueType))

// A byte string. Like a Str, it is never changed.
export const ArkBytesTraitType = new ArkTraitType('Bytes', new Map(), new Set([ArkStructTraitType, ArkEqTraitType]))
ArkBytesTraitType.methods = new Map([
  ['add', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkSelfType))],
  ['len', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['get', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', ArkNumberTraitType)], ArkNumberTraitType))],
  ['slice', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('from', ArkNumberTraitType), new ArkTypedId('to', ArkNumberTraitType)], ArkSelfType), false, 2)],
  ['toStr', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], optionType(ArkStringTraitType)))],
  ['iter', iterMethodType(ArkNumberTraitType)],
])

export class ArkBytes extends ArkConcreteVal<Uint8Array> {
  type = ArkBytesTraitType
}

ArkStringTraitType.methods.set('toBytes', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBytesTraitType)))

export function isByte(val: unknown): val is number {
  return Number.isSafeInteger(val) && (val as number) >= 0 && (val as number) <= 255
}

export function notByteError(val: unknown): ArkNativeError {
  return new ArkNativeError(`bytes: ${String(val)} is not a whole number from 0 to 255`)
}

// Make Bytes from a list of numbers.
function listToBytes(list: ArkList): ArkBytes {
  return new ArkBytes(Uint8Array.from(list.list, (elem) => {
    const byte = elem instanceof ArkNumberVal ? Number(elem.val) : undefined
    if (!isByte(byte)) {
      throw notByteError(toDisplay(elem))
    }
    return byte
  }))
}

// DirValue<T>: the values that a directory holds: a file, with its contents,
// of type T, or a subdirectory, with its entries.
const DirContentsType = new ArkTypeVar(undefined, 'T')
const [ArkDirValueType, ArkDirValueDescriptor] = makeEnum('DirValue', [DirContentsType], [
  ['File', [['contents', DirContentsType]]],
  ['Subdir', [['entries', ArkUnknownType]]],
])
const DirValueType = new ArkInstantiatedType(ArkDirValueType, [DirContentsType])
const DirMapType = new ArkInstantiatedType(ArkMapTraitType, [ArkStringTraitType, DirValueType])
ArkDirValueType.variants.get('Subdir')!.members.get('entries')!.type = DirMapType
export {ArkDirValueDescriptor}

// Dir<T>: a directory on disk, as a map from names to file contents, of type
// T (Str or Bytes), and subdirectories. See FsMap.
export const ArkDirTraitType = new ArkTraitType('Dir', new Map(), new Set([ArkStructTraitType]), [DirContentsType])
ArkDirTraitType.methods = new Map([
  ['get', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], optionType(DirContentsType)))],
  ['dir', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkSelfType))],
  ['set', new ArkMethodType(new ArkFnType(
    [new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType), new ArkTypedId('val', DirValueType)],
    ArkVoidTraitType,
  ))],
  ['mkdir', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkSelfType))],
  ['delete', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType))],
  ['has', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType))],
  ['isDir', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType))],
  ['bytes', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], new ArkInstantiatedType(ArkDirTraitType, [ArkBytesTraitType])))],
  ['path', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkStringTraitType))],
  ['toMap', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], DirMapType))],
  ['keys', iterMethodType(ArkStringTraitType)],
  ['iter', iterMethodType(ArkStringTraitType)],
  ['lines', new ArkMethodType(new ArkFnType(
    [new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)],
    stepType(ArkVoidTraitType, DirContentsType),
  ))],
  ['modified', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], optionType(ArkNumberTraitType)))],
  ['rename', new ArkMethodType(new ArkFnType(
    [new ArkTypedId('self', ArkSelfType), new ArkTypedId('from', ArkStringTraitType), new ArkTypedId('to', ArkStringTraitType)],
    ArkVoidTraitType,
  ))],
])

// Convert a DirValue to a ValueTree that can be stored in the file system.
// FsMap checks the names.
function valueTreeFromArk(val: ArkVal): ValueTree {
  if (ArkEnumDescriptor.isVariant(val, 'DirValue.File')) {
    return ((val as ArkStruct).get('contents') as ArkStringVal | ArkBytes).val
  }
  if (ArkEnumDescriptor.isVariant(val, 'DirValue.Subdir')) {
    const res = new Map<string, ValueTree>()
    for (const [key, subval] of ((val as ArkStruct).get('entries') as ArkMap).map) {
      if (!(key instanceof ArkStringVal)) {
        throw new FsMapError(`file name ${String(toJs(key))} is not a string`)
      }
      res.set(key.val, valueTreeFromArk(subval))
    }
    return res
  }
  throw new FsMapError('only DirValues can be stored in the file system')
}

// Convert the contents of a file to a value.
function contentsToArk(contents: string | Uint8Array): ArkVal {
  return typeof contents === 'string' ? ArkString(contents) : new ArkBytes(contents)
}

// The steps of an iterator over the lines of a file, from the line that starts at
// `position'.
function lineSteps(nextLine: LineReader, position = 0): ArkVal {
  const line = nextLine(position)
  if (line === undefined) {
    return ArkStepDescriptor.members.get('Done')!
  }
  const next = new NativeFn([new ArkTypedId('x', ArkVoidTraitType)], ArkAnyType, () => lineSteps(nextLine, line.end))
  return new ArkStruct(
    ArkStepDescriptor.variantDescriptors.get('Yielded')!,
    new Map([['value', contentsToArk(line.contents)], ['next', next]]),
  )
}

// Convert a ValueTree read from the file system to a DirValue.
function valueTreeToArk(value: ValueTree): ArkVal {
  if (!(value instanceof Map)) {
    return new ArkStruct(
      ArkDirValueDescriptor.variantDescriptors.get('File')!,
      new Map([['contents', contentsToArk(value)]]),
      ArkDirValueType,
    )
  }
  return new ArkStruct(
    ArkDirValueDescriptor.variantDescriptors.get('Subdir')!,
    new Map([['entries', dirMapToArk(value)]]),
    ArkDirValueType,
  )
}

function dirMapToArk(value: Map<string, ValueTree>): ArkMap {
  const map = new ArkMap(new Map([...value].map(([key, subval]) => [ArkString(key), valueTreeToArk(subval)])))
  map.type = DirMapType
  return map
}

export class ArkDir extends ArkStructBase {
  static {
    const keys = new NativeFn([], ArkAnyType, (thisVal: ArkDir) => stepsOf([...thisVal.dir.keys()].map((k) => ArkString(k))))
    ArkDir.methods = new Map<string, ArkCallable>([
      ...ArkStructBase.methods,
      ['get', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], optionType(ArkAnyType), (thisVal: ArkDir, name: ArkStringVal) => {
        const contents = thisVal.dir.getFile(name.val)
        return toOption(contents === undefined ? undefined : contentsToArk(contents))
      })],
      ['dir', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], ArkDirTraitType, (thisVal: ArkDir, name: ArkStringVal) => new ArkDir(thisVal.dir.getDir(name.val)))],
      ['set', new NativeFn(
        [new ArkTypedId('name', ArkStringTraitType), new ArkTypedId('val', ArkDirValueType)],
        ArkVoidTraitType,
        (thisVal: ArkDir, name: ArkStringVal, val: ArkVal) => {
          thisVal.dir.set(name.val, valueTreeFromArk(val))
          return ArkVoid()
        },
      )],
      ['mkdir', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], ArkDirTraitType, (thisVal: ArkDir, name: ArkStringVal) => {
        thisVal.dir.set(name.val, new Map())
        return new ArkDir(thisVal.dir.getDir(name.val))
      })],
      ['delete', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType, (thisVal: ArkDir, name: ArkStringVal) => ArkBoolean(thisVal.dir.delete(name.val)))],
      ['has', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType, (thisVal: ArkDir, name: ArkStringVal) => ArkBoolean(thisVal.dir.has(name.val)))],
      ['isDir', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType, (thisVal: ArkDir, name: ArkStringVal) => ArkBoolean(thisVal.dir.isDir(name.val)))],
      ['keys', keys],
      ['iter', keys],
      ['lines', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], ArkAnyType, (thisVal: ArkDir, name: ArkStringVal) => lineSteps(thisVal.dir.lineReader(name.val)))],
      ['modified', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], optionType(ArkNumberTraitType), (thisVal: ArkDir, name: ArkStringVal) => {
        const time = thisVal.dir.modified(name.val)
        return toOption(time === undefined ? undefined : ArkNumber(time))
      })],
      ['rename', new NativeFn(
        [new ArkTypedId('from', ArkStringTraitType), new ArkTypedId('to', ArkStringTraitType)],
        ArkVoidTraitType,
        (thisVal: ArkDir, from: ArkStringVal, to: ArkStringVal) => {
          thisVal.dir.rename(from.val, to.val)
          return ArkVoid()
        },
      )],
      ['bytes', new NativeFn([], ArkDirTraitType, (thisVal: ArkDir) => new ArkDir(new FsMap(thisVal.dir.directory, true)))],
      ['path', new NativeFn([], ArkStringTraitType, (thisVal: ArkDir) => ArkString(thisVal.dir.directory))],
      ['toMap', new NativeFn([], DirMapType, (thisVal: ArkDir) => dirMapToArk(thisVal.dir.toStruct()))],
    ])
  }

  constructor(public dir: FsMap) {
    super()
    this.type = ArkDirTraitType
  }
}

// Write a string to standard output or standard error without a trailing
// newline. Where there is no such stream (e.g. in a web browser), buffer output
// and send complete lines to the console.
const pendingOutput = {stdout: '', stderr: ''}
function writeString(str: string, name: 'stdout' | 'stderr' = 'stdout') {
  const stream = globalThis.process?.[name]
  if (stream !== undefined) {
    stream.write(str)
    return
  }
  const output = pendingOutput[name] + str
  const lastNewline = output.lastIndexOf('\n')
  if (lastNewline !== -1) {
    console[name === 'stdout' ? 'log' : 'error'](output.slice(0, lastNewline))
  }
  pendingOutput[name] = output.slice(lastNewline + 1)
}

function numberList(numbers: number[]): ArkList {
  const list = new ArkList(numbers.map((n) => ArkNumber(BigInt(n))))
  list.type = new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])
  return list
}

// Make the list of command-line arguments.
export function argvList(args: string[]): ArkList {
  const list = new ArkList(args.map((s) => ArkString(s)))
  list.type = new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])
  return list
}

// The descriptors of the built-in types that may have impls.
export const builtinDescriptors = new Map<ArkType, ArkStructDescriptor>([
  [ArkVoidTraitType, new ArkStructDescriptor('Void', [])],
  [ArkBooleanTraitType, new ArkStructDescriptor('Bool', [])],
  [ArkNumberTraitType, new ArkStructDescriptor('Num', [])],
  [ArkFloatTraitType, new ArkStructDescriptor('Float', [])],
  ...[...sizedTypes].map((ty): [ArkType, ArkStructDescriptor] => [ty, new ArkStructDescriptor((ty as ArkTraitType).name, [])]),
  [ArkStringTraitType, new ArkStructDescriptor('Str', [])],
  [ArkBytesTraitType, new ArkStructDescriptor('Bytes', [])],
  [ArkListTraitType, new ArkStructDescriptor('List', [])],
  [ArkMapTraitType, new ArkStructDescriptor('Map', [])],
  [ArkDirTraitType, new ArkStructDescriptor('Dir', [])],
  [ArkPromptTraitType, new ArkStructDescriptor('Prompt', [])],
  [ArkDirValueType, ArkDirValueDescriptor],
  [ArkOptionType, ArkOptionDescriptor],
  [ArkResultType, ArkResultDescriptor],
  [ArkStepType, ArkStepDescriptor],
])

// The value of a JavaScript global variable.
function jsGlobal(name: string): ArkVal {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
  return fromJs((globalThis as any)[name])
}

function mathFn(name: string, fn: (x: number) => number): [string, ArkVal] {
  return [name, new NativeFn(
    [new ArkTypedId('x', ArkFloatTraitType)], ArkFloatTraitType, (x: ArkFloatVal) => ArkFloat(fn(x.val)),
  )]
}

export const globals = new Map<string, ArkVal>([
  // Placeholder (will be set at start-up).
  ['argv', argvList([])],

  // The descriptors of the built-in types.
  ...[...builtinDescriptors.values()].map((d): [string, ArkVal] => [`$${d.name}`, d]),

  // Ursa's prelude (see also prelude.ursa).
  ['version', ArkString(programVersion)],
  ['debug', new NativeFn([new ArkTypedId('obj', ArkAnyType)], ArkVoidTraitType, (obj) => {
    debug(obj)
    return ArkVoid()
  })],
  ['print', new NativeFn(undefined, ArkVoidTraitType, (...args: ArkVal[]) => {
    console.log(...args.map((arg) => (arg === ArkVoid() ? 'void' : toDisplay(arg))))
    return ArkVoid()
  })],
  ['write', new NativeFn([new ArkTypedId('str', ArkStringTraitType)], ArkVoidTraitType, (str: ArkStringVal) => {
    writeString(str.val)
    return ArkVoid()
  })],
  ['writeError', new NativeFn([new ArkTypedId('str', ArkStringTraitType)], ArkVoidTraitType, (str: ArkStringVal) => {
    writeString(str.val, 'stderr')
    return ArkVoid()
  })],
  ['bytes', new NativeFn([new ArkTypedId('list', new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType]))], ArkBytesTraitType, listToBytes)],
  ['fs', new NativeFn(
    [new ArkTypedId('path', ArkStringTraitType)],
    new ArkInstantiatedType(ArkDirTraitType, [ArkStringTraitType]),
    (path: ArkStringVal) => new ArkDir(new FsMap(path.val)),
  )],
  ['tempDir', new NativeOperation(
    [],
    new ArkInstantiatedType(ArkDirTraitType, [ArkStringTraitType]),
    ({lifetime}) => new ArkDir(new FsMap(makeTempDir(lifetime))),
  )],
  // Input.
  ['readLine', new NativeOperation([], optionType(ArkStringTraitType), async ({signal}) => {
    const line = await readLine(signal)
    return toOption(line === undefined ? undefined : ArkString(line))
  })],
  ['readAll', new NativeOperation([], ArkBytesTraitType, async ({signal}) => new ArkBytes(await readAll(signal)))],

  // The system.
  ['exit', new NativeFn([new ArkTypedId('status', ArkNumberTraitType)], ArkNonterminatingType, (status: ArkNumberVal) => exit(status.val))],
  ['env', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], optionType(ArkStringTraitType), (name: ArkStringVal) => {
    const value = env(name.val)
    return toOption(value === undefined ? undefined : ArkString(value))
  })],
  ['hostname', new NativeFn([], ArkStringTraitType, () => ArkString(os.hostname()))],
  ['isTerminal', new NativeFn([new ArkTypedId('descriptor', ArkNumberTraitType)], ArkBooleanTraitType, (descriptor: ArkNumberVal) => ArkBoolean(isTerminal(descriptor.val)))],
  ['terminalSize', new NativeFn([], optionType(new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])), () => {
    const size = terminalSize()
    return toOption(size === undefined ? undefined : numberList(size))
  })],

  // Delimited continuations.
  ['reset', new CompiledFn(resetType)],

  // The clock.
  ['now', new NativeFn([], ArkNumberTraitType, () => ArkNumber(BigInt(Date.now())))],
  ['clock', new NativeFn([], ArkFloatTraitType, () => ArkFloat(performance.now()))],

  // Random numbers.
  ['random', new NativeFn([], ArkFloatTraitType, () => ArkFloat(random()))],
  ['randomInt', new NativeFn([new ArkTypedId('n', ArkNumberTraitType)], ArkNumberTraitType, (n: ArkNumberVal) => ArkNumber(randomInt(n.val)))],
  ['randomSeed', new NativeFn([new ArkTypedId('seed', ArkNumberTraitType)], ArkVoidTraitType, (seed: ArkNumberVal) => {
    randomSeed(seed.val)
    return ArkVoid()
  })],

  // Associated functions of the built-in types.
  ['Str.char', new NativeFn([new ArkTypedId('code', ArkNumberTraitType)], ArkStringTraitType, (code: ArkNumberVal) => ArkString(char(code.val)))],

  // Used by the source of Complex: see complex.ts.
  ['complexToString', new NativeFn(
    [new ArkTypedId('re', ArkAnyType), new ArkTypedId('im', ArkAnyType)],
    ArkStringTraitType,
    (re: ArkVal, im: ArkVal) => ArkString(complexToString(re, im)),
  )],

  // FIXME: type
  ['sleep', new NativeOperation([new ArkTypedId('ms', ArkNumberTraitType)], ArkVoidTraitType, async ({signal}, ms) => {
    const {promise, resolve} = Promise.withResolvers<ArkVal>()
    const stop = () => {
      clearTimeout(timer)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve(ArkVoid())
    }, exactToNumber((ms as ArkNumberVal).val))
    signal.addEventListener('abort', stop)
    return promise
  })],

  // Convert a JavaScript value that may be null or undefined to an Option,
  // and back.
  ['fromNullable', new NativeFn([new ArkTypedId('val', ArkAnyType)], optionType(ArkAnyType), (val) => (
    toOption(val === ArkVoid() || val instanceof ArkJsNullVal ? undefined : val)
  ))],
  ['toNullable', new NativeFn([new ArkTypedId('option', optionType(ArkAnyType))], ArkAnyType, (option) => (
    ArkEnumDescriptor.isVariant(option, 'Option.Some') ? (option as ArkStruct).get('value') : ArkJsNull()
  ))],

  // Maths.
  ['pi', ArkFloat(Math.PI)],
  ['infinity', ArkFloat(Infinity)],
  mathFn('sqrt', Math.sqrt),
  mathFn('exp', maths.exp),
  mathFn('log', maths.log),
  mathFn('sin', maths.sin),
  mathFn('cos', maths.cos),
  mathFn('tan', maths.tan),
  mathFn('asin', maths.asin),
  mathFn('acos', maths.acos),
  mathFn('atan', maths.atan),
  ['atan2', new NativeFn(
    [new ArkTypedId('y', ArkFloatTraitType), new ArkTypedId('x', ArkFloatTraitType)],
    ArkFloatTraitType,
    (y: ArkFloatVal, x: ArkFloatVal) => ArkFloat(maths.atan2(y.val, x.val)),
  )],
  mathFn('sinh', maths.sinh),
  mathFn('cosh', maths.cosh),
  mathFn('tanh', maths.tanh),

  // Various JavaScript facilities.
  ...['JSON', 'RegExp', 'process', 'document', 'setTimeout'].map((name): [string, ArkVal] => [name, jsGlobal(name)]),

  // JavaScript bindings—globals (with "use").
  ['js', new ArkStruct(ArkAnonymousStruct, new Map([[
    'use', new NativeFn([new ArkTypedId('id', ArkStringTraitType)], ArkAnyType, (arg: ArkStringVal) => jsGlobal(arg.val)),
  ]]), ArkAnyType)],

  // JavaScript bindings—imported libraries (with "use").
  ['jslib', new ArkStruct(ArkAnonymousStruct, new Map([[
    'use', new JsFn([new ArkTypedId('id', ArkStringTraitType)], ArkAnyType, async (arg: ArkStringVal) => {
      const importPath = arg.val
      const module: unknown = await import(importPath)
      return fromJs(module)
    }),
  ]]), ArkAnyType)],
])

// FFI
class ArkFromJsError extends Error {}

function isThenable(val: unknown): val is PromiseLike<unknown> {
  return (typeof val === 'object' || typeof val === 'function') && val !== null
    && 'then' in val && typeof val.then === 'function'
}

function fromJs(x: unknown, thisObj?: object, asMethod: boolean = false): ArkVal {
  if (x === undefined) {
    return ArkVoid()
  }
  if (x === null) {
    return ArkJsNull()
  }
  if (typeof x === 'boolean') {
    return ArkBoolean(x)
  }
  if (typeof x === 'number') {
    return ArkFloat(x)
  }
  if (typeof x === 'bigint') {
    return ArkNumber(x)
  }
  if (typeof x === 'string') {
    return ArkString(x)
  }
  if (typeof x === 'function') {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const fn: Function = thisObj ? x.bind(thisObj) : x
    const callFn = (...args: ArkVal[]) => {
      const result: unknown = fn(...args.map(toJs))
      return isThenable(result) ? Promise.resolve(result).then((val) => fromJs(val)) : fromJs(result)
    }
    return new JsFn(undefined, ArkAnyType, asMethod ? (_this, ...args) => callFn(...args) : callFn)
  }
  if (x instanceof Uint8Array) {
    return new ArkBytes(Uint8Array.from(x))
  }
  if (x instanceof Array) {
    return new ArkList(x.map((e) => fromJs(e)))
  }
  if (x instanceof Map) {
    const map = new Map<ArkVal, ArkVal>()
    for (const [k, v] of x) {
      map.set(fromJs(k), fromJs(v))
    }
    return new ArkMap(map)
  }
  if (typeof x === 'object') {
    return new NativeStruct(x)
  }
  throw new ArkFromJsError(`Cannot convert JavaScript value ${String(x)}`)
}

// Convert a Num to a JavaScript number, if there is one with its value.
function numToJs(n: Exact): unknown {
  const res = Number(n)
  if (n instanceof Fraction || !Number.isFinite(res) || BigInt(res) !== n) {
    throw new ArkNativeError(`JavaScript cannot represent ${n} exactly: use \`toFloat' or \`toString'`)
  }
  return res
}

// A Num that can't be a JavaScript number, as shown to the user.
class DisplayedNum {
  constructor(private readonly text: string) {}

  toString(): string {
    return this.text
  }

  // Used by Node to show the value inside another.
  [Symbol.for('nodejs.util.inspect.custom')](_depth: number, {stylize}: {stylize: (text: string, style: string) => string}): string {
    return stylize(this.text, 'number')
  }
}

type InspectOptions = {
  breakLength: number
  stylize: (text: string, style: string) => string
}

// A struct or a value of an enum, as shown to the user: as an expression that has its
// value, with its members in the order in which they are declared.
class DisplayedStruct {
  constructor(private readonly struct: ArkStruct) {}

  // Used by Node to show the value. It gives us its `inspect', so that this also works
  // with versions of that function for the web.
  [Symbol.for('nodejs.util.inspect.custom')](
    depth: number | null, // null means no limit.
    options: InspectOptions,
    inspect: (val: unknown, options: InspectOptions & {depth: number | null}) => string,
  ): string {
    const {descriptor, members} = this.struct
    const name = descriptor === ArkAnonymousStruct ? '' : descriptor.name
    if (members.size === 0) {
      // Of the values without members, only an enum's are written without braces.
      return name.includes('.') ? name : `${name} {}`.trimStart()
    }
    if (depth !== null && depth < 0) {
      return options.stylize(`[${name || 'Object'}]`, 'special')
    }
    const innerOptions = {...options, depth: depth === null ? null : depth - 1}
    const shown = [...members].map(([member, val]) => (
      `${member} = ${val === ArkVoid() ? 'void' : inspect(toDisplay(val), innerOptions)}`
    ))
    const start = name && `${name} `
    const line = `${start}{${shown.join('; ')}}`
    return line.includes('\n') || line.replaceAll(colorCodes, '').length > options.breakLength
      ? `${start}{\n${shown.map((text) => `  ${text.replaceAll('\n', '\n  ')}`).join('\n')}\n}`
      : line
  }
}

// The codes with which Node colors its output.
// eslint-disable-next-line no-control-regex, regexp/no-control-character
const colorCodes = /\u{1B}\[\d+m/gu

// Convert a value to a JavaScript value that shows it to the user.
export function toDisplay(val: ArkVal): unknown {
  return convertToJs(
    val,
    (n) => (
      typeof n === 'bigint' && Number.isSafeInteger(Number(n)) ? Number(n) : new DisplayedNum(n.toString())
    ),
    shortFloat32,
    (struct) => {
      const {descriptor, members} = struct
      const [re, im] = [members.get('re'), members.get('im')]
      return descriptor.name === 'Complex' && members.size === 2 && re instanceof ArkConcreteVal && im instanceof ArkConcreteVal
        ? new DisplayedNum(complexToString(re, im))
        : new DisplayedStruct(struct)
    },
  )
}

// Show a complex number as an expression that has its value, given its parts.
function complexToString(re: ArkVal, im: ArkVal): string {
  const [realPart, imagPart] = [re, im].map((part) => String(toDisplay(part)))
  const isNegative = imagPart.startsWith('-')
  const size = isNegative ? imagPart.slice(1) : imagPart
  // Only a decimal can be part of a literal.
  const imaginary = /^[\d.]+(?:e.*)?$/.test(size) ? `${size}i` : `${size}*1i`
  return `${realPart} ${isNegative ? '-' : '+'} ${imaginary}`
}

export function toJs(val: ArkVal): unknown {
  return convertToJs(val, numToJs)
}

// Convert a value to a JavaScript value, given how to convert Nums and sized whole
// numbers, Float32s, and structs, which by default are converted to objects.
export function convertToJs(
  val: ArkVal,
  convertNum: (n: Exact) => unknown,
  convertFloat32 = (x: number): number => x,
  convertStruct?: (struct: ArkStruct) => unknown,
): unknown {
  const convert = (val: ArkVal) => convertToJs(val, convertNum, convertFloat32, convertStruct)
  if (val instanceof ArkNumberVal || val instanceof ArkIntVal) {
    return convertNum(val.val)
  } else if (val instanceof ArkFloat32Val) {
    return convertFloat32(val.val)
  } else if (val instanceof ArkBytes) {
    // JavaScript could change the array, so give it a copy.
    return val.val.slice()
  } else if (val instanceof ArkConcreteVal) {
    return val.val
  } else if (val instanceof ArkStruct) {
    if (convertStruct !== undefined) {
      return convertStruct(val)
    }
    const obj: {[key: string]: unknown} = {}
    for (const [k, v] of (val.constructor as typeof ArkStructBase).methods) {
      obj[k] = convert(v)
    }
    for (const [k, v] of val.members) {
      obj[k] = convert(v)
    }
    return obj
  } else if (val instanceof ArkMap) {
    const jsMap = new Map<unknown, unknown>()
    for (const [k, v] of val.map) {
      jsMap.set(convert(k), convert(v))
    }
    return jsMap
  } else if (val instanceof ArkList) {
    return val.list.map(convert)
  } else if (val instanceof NativeFn) {
    return async (...args: unknown[]) => toJs(await val.body(...args.map((arg) => fromJs(arg))))
  }
  return val
}

export const globalTypes = new Map<string, ArkType>([
  ['Unknown', ArkUnknownType],
  ['Any', ArkAnyType],
  ['Void', ArkVoidTraitType],
  ['Bool', ArkBooleanTraitType],
  ['Num', ArkNumberTraitType],
  ['Float', ArkFloatTraitType],
  ['Float32', ArkFloat32TraitType],
  ...Object.entries(intTypes),
  ['Str', ArkStringTraitType],
  ['Bytes', ArkBytesTraitType],

  ['Eq', ArkEqTraitType],
  ['Arith', ArkArithTraitType],
  ['List', ArkListTraitType],
  ['Map', ArkMapTraitType],
  ['Dir', ArkDirTraitType],
  ['DirValue', ArkDirValueType],
  ['Operation', ArkOperationTraitType],
  ['Prompt', ArkPromptTraitType],
  ['Option', ArkOptionType],
  ['Result', ArkResultType],
  ['Step', ArkStepType],
  ['Fn', new ArkFnType(undefined, ArkAnyType)],
])

// In debugging output, show only the names of built-in types. Their methods refer to
// each other's types, so to show them in full would take many megabytes.
for (const [name, ty] of globalTypes) {
  if (ty instanceof ArkTraitType) {
    Object.defineProperty(ty, Symbol.for('nodejs.util.inspect.custom'), {value: () => `[${name}]`})
  }
}

// The names of types that are in scope in every program.
export const globalTypeNames = new Map<string, ArkType | ArkTypeAlias>([
  ...globalTypes,
  ['Gen', new ArkTypeAlias('Gen', [StepSendType, StepYieldType], () => genType(StepSendType, StepYieldType))],
])
