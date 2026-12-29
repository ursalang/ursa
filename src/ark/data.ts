// Compiled Ark values.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {
  call, type Operation, run, sleep,
} from 'effection'

import {
  ArkFnType, type ArkType, ArkTraitType,
  ArkMethodType, ArkAnyType, ArkSelfType, ArkUnknownType,
  ArkTypeVar, ArkInstantiatedType, ArkEnumType, ArkMemberType, ArkTypeAlias,
} from './type.js'
import {ArkError, ArkNativeError} from './error.js'
import {FsMap, FsMapError, type ValueTree} from './fsmap.js'
import programVersion from '../version.js'
import {debug, decodeUtf8} from './util.js'
import {type ArkState} from './interpreter.js'

// A hack that works for us, as browsers do not have util/types library, and
// is-generator-function doesn't play nice with rollup.
function isGeneratorFunction(obj: object) {
  const constructor = obj.constructor
  return constructor !== undefined && constructor.name === 'GeneratorFunction'
}

export class ArkTypedId {
  constructor(public name: string, public type: ArkType) {}
}

export class ArkVal {
  type: ArkType = ArkAnyType
}

abstract class ArkAbstractStructBase extends ArkVal {
  abstract getMethod(prop: string): ArkCallable | undefined

  abstract get(prop: string): ArkVal

  abstract set(prop: string, val: ArkVal): ArkVal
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

// The `next` of a generator's `Step.Yielded`: the state of the generator
// where it yielded. The state is never changed, so the continuation can be
// resumed any number of times; each resumption runs a copy of it.
export class ArkContinuation extends ArkCallable {
  constructor(public state: ArkState) {
    super([new ArkTypedId('x', ArkAnyType)], ArkAnyType)
  }
}

export class NativeFn<T extends ArkVal[]> extends ArkCallable {
  public body: (...args: [...T]) => Operation<ArkVal>

  constructor(
    params: ArkTypedId[] | undefined,
    returnType: ArkType,
    innerBody: (...args: [...T]) => ArkVal | Operation<ArkVal>,
  ) {
    super(params, returnType)
    if (isGeneratorFunction(innerBody)) {
      this.body = innerBody as (...args: [...T]) => Operation<ArkVal>
    } else {
      // eslint-disable-next-line require-yield
      this.body = function* gen(...args: [...T]) {
        return innerBody(...args)
      } as (...args: [...T]) => Operation<ArkVal>
    }
    this.type = new ArkFnType(params, returnType)
  }
}

export const ArkStructTraitType = new ArkTraitType('Struct')
// Need to define ArkBooleanTraitType before setting methods

class ArkStructBase extends ArkAbstractStructBase {
  type: ArkType = ArkStructTraitType

  public members: Map<string, ArkVal> = new Map()

  public static methods = new Map<string, ArkCallable>()

  static addMethods(methods: [string, ArkCallable][]) {
    methods.forEach(([name, val]) => this.methods.set(name, val))
  }

  getMethod(prop: string): ArkCallable | undefined {
    return (this.constructor as typeof ArkStructBase).methods.get(prop)
  }

  get(prop: string) {
    return this.members.get(prop) ?? ArkUndefined()
  }

  set(prop: string, val: ArkVal) {
    this.members.set(prop, val)
    return val
  }
}

export abstract class ArkConcreteVal<T> extends ArkStructBase {
  constructor(public val: T) {
    super()
  }
}

export const ArkVoidTraitType = new ArkTraitType('Void', new Map(), new Set([ArkStructTraitType]))

// The value `void', which expressions with no useful value have.
export class ArkVoidVal extends ArkConcreteVal<undefined> {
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

// Now we have set up super-class methods, wire up ArkBoolean
ArkBooleanVal.methods = new Map([
  ...ArkConcreteVal.methods,
  ['not', new NativeFn([], ArkBooleanTraitType, (thisVal: ArkBooleanVal) => ArkBoolean(!thisVal.val))],
])

// ts-unused-exports:disable-next-line
export class ArkUndefinedVal extends ArkConcreteVal<undefined> {
  type = ArkUnknownType

  static methods: Map<string, ArkCallable> = new Map([...ArkConcreteVal.methods])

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
])

ArkNumberTraitType.methods = new Map([
  ['toString', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkStringTraitType))],
  ['pos', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['neg', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['bitwiseNot', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['lt', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['leq', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['gt', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['geq', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['add', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['add', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['sub', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['mul', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['div', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['mod', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['exp', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['bitwiseAnd', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['bitwiseOr', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['bitwiseXor', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['shiftLeft', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['shiftRight', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['shiftRightArith', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
])
ArkNumberTraitType.superTraits = new Set([ArkStructTraitType, ArkEqTraitType])

export class ArkNumberVal extends ArkConcreteVal<number> {
  type = ArkNumberTraitType

  static methods: Map<string, ArkCallable> = new Map([...ArkConcreteVal.methods])

  static {
    ArkNumberVal.addMethods(
      [
        ['toString', new NativeFn([], ArkNumberTraitType, (thisVal: ArkNumberVal) => ArkString(thisVal.val.toString()))],
        ['pos', new NativeFn([], ArkNumberTraitType, (thisVal: ArkNumberVal) => ArkNumber(+thisVal.val))],
        ['neg', new NativeFn([], ArkNumberTraitType, (thisVal: ArkNumberVal) => ArkNumber(-thisVal.val))],
        ['bitwiseNot', new NativeFn([], ArkNumberTraitType, (thisVal: ArkNumberVal) => ArkNumber(~thisVal.val))],
        ['lt', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkBooleanTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkBoolean(thisVal.val < right.val))],
        ['leq', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkBooleanTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkBoolean(thisVal.val <= right.val))],
        ['gt', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkBooleanTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkBoolean(thisVal.val > right.val))],
        ['geq', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkBooleanTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkBoolean(thisVal.val >= right.val))],
        ['add', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val + right.val))],
        ['sub', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val - right.val))],
        ['mul', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val * right.val))],
        ['div', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val / right.val))],
        ['mod', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val % right.val))],
        ['exp', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val ** right.val))],
        ['bitwiseAnd', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val & right.val))],
        ['bitwiseOr', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val | right.val))],
        ['bitwiseXor', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val ^ right.val))],
        ['shiftLeft', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val << right.val))],
        ['shiftRight', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val >> right.val))],
        ['shiftRightArith', new NativeFn([new ArkTypedId('right', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkNumberVal, right: ArkNumberVal) => ArkNumber(thisVal.val >>> right.val))],
      ],
    )
  }
}

// Get an element of a string or list, raising an error if there is none.
function element<T>(items: ArrayLike<T>, index: ArkNumberVal): T {
  checkIndex(index, items.length, 'get')
  return items[index.val]
}

// Check that an index is a whole number less than `end'.
function checkIndex(index: ArkNumberVal, end: number, method: string) {
  if (!Number.isSafeInteger(index.val) || index.val < 0 || index.val >= end) {
    throw new ArkNativeError(`${method}: no element at index ${index.val}`)
  }
}

export class ArkStringVal extends ArkConcreteVal<string> {
  type = ArkStringTraitType

  static methods: Map<string, ArkCallable> = new Map([...ArkConcreteVal.methods])

  static {
    ArkStringVal.addMethods(
      [
        ['add', new NativeFn([new ArkTypedId('right', ArkStringTraitType)], ArkStringTraitType, (thisVal: ArkStringVal, right: ArkStringVal) => ArkString(thisVal.val + right.val))],
        ['len', new NativeFn([], ArkNumberTraitType, (thisVal: ArkStringVal) => ArkNumber(thisVal.val.length))],
        ['get', new NativeFn([new ArkTypedId('index', ArkNumberTraitType)], ArkStringTraitType, (thisVal: ArkStringVal, index: ArkNumberVal) => ArkString(element(thisVal.val, index)))],
        ['iter', new NativeFn([], ArkAnyType, (thisVal: ArkStringVal) => stepsOf([...thisVal.val].map((c) => ArkString(c))))],
      ],
    )
  }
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
export function ArkVoid(): ArkVoidVal {
  return voidVal
}
function ArkJsNull() {
  return intern<ArkJsNullVal, null>(ArkJsNullVal, null)
}
export function ArkBoolean(b: boolean) {
  return intern<ArkBooleanVal, boolean>(ArkBooleanVal, b)
}
export function ArkNumber(n: number) {
  return intern<ArkNumberVal, number>(ArkNumberVal, n)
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

export abstract class ArkClosure extends ArkCallable {
  constructor(
    params: ArkTypedId[],
    returnType: ArkType,
    public captures: ArkRef[],
  ) {
    super(params, returnType)
  }

  abstract call(locals: ArkRef[]): Promise<ArkVal>
}

export class NativeOperation extends ArkCallable {
  constructor(
    params: ArkTypedId[],
    returnType: ArkType,
    public body: (...args: ArkVal[]) => Operation<ArkVal>,
  ) {
    super(params, returnType)
  }
}

// A function whose result may be a promise.
// ts-unused-exports:disable-next-line
export class NativeAsyncFn<T extends ArkVal[]> extends ArkCallable {
  public body: (...args: [...T]) => Operation<ArkVal>

  constructor(
    params: ArkTypedId[] | undefined,
    returnType: ArkType,
    innerBody: (...args: [...T]) => ArkVal | Promise<ArkVal>,
  ) {
    super(params, returnType)
    this.body = function* body(...args: [...T]) {
      try {
        const result = innerBody(...args)
        return result instanceof Promise ? yield* call(() => result) : result
      } catch (error) {
        // An error from a function of the program that JavaScript called
        // already has a location.
        if (error instanceof ArkError || error instanceof ArkNativeError) {
          throw error
        }
        // Report other errors at the call. The new error is made here, not
        // where the old one was, as here the program is on the stack, which
        // is how the JavaScript target finds the location.
        throw new ArkNativeError(
          error instanceof ArkFromJsError ? error.message : String(error),
          {cause: error},
        )
      }
    }
  }
}

// The run-time descriptor of a struct: its name, the names of its members,
// a closure for each member that has a default, which computes the
// default, and its methods. The default closures are the descriptor's
// members, as are its associated functions, under names that cannot be those
// of members. Methods and associated functions are added by impls when they
// run.
export function associatedFnName(name: string): string {
  return `Self.${name}`
}

export class ArkStructDescriptor extends ArkStructBase {
  public methods = new Map<string, ArkCallable>()

  constructor(
    public name: string,
    public memberNames: string[],
    defaults: Map<string, ArkVal> = new Map(),
  ) {
    super()
    this.members = defaults
  }

  addMethods(methods: Map<string, ArkVal>) {
    for (const [name, method] of methods) {
      if (name.startsWith(associatedFnName(''))) {
        this.members.set(name, method)
      } else {
        this.methods.set(name, method as ArkCallable)
      }
    }
  }
}

// The run-time descriptor of an enum. Each variant has a struct
// descriptor, which shares the enum's methods. The enum's members are, for
// each variant with members, its descriptor, used to make its values; and
// for each unit variant, its one value.
export class ArkEnumDescriptor extends ArkStructDescriptor {
  public variantDescriptors = new Map<string, ArkStructDescriptor>()

  constructor(
    name: string,
    // For each variant, the names of its members, and the closures that
    // compute its members' defaults; or, for a unit variant, undefined.
    variants: [string, string[] | undefined, Map<string, ArkVal>][],
  ) {
    super(name, [])
    for (const [variantName, memberNames, defaults] of variants) {
      const descriptor = new ArkStructDescriptor(`${name}.${variantName}`, memberNames ?? [], defaults)
      descriptor.methods = this.methods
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

  getMethod(prop: string): ArkCallable | undefined {
    return this.descriptor.methods.get(prop) ?? super.getMethod(prop)
  }
}

// The run-time descriptor of a built-in type, to which impls refer.
class ArkBuiltinDescriptor extends ArkStructDescriptor {
  constructor(name: string, public valueClass: object) {
    super(name, [])
  }
}

// What identifies the type of a value, or the type that a descriptor
// describes. The variants of an enum share its methods.
function typeKey(val: ArkVal): object {
  if (val instanceof ArkBuiltinDescriptor) {
    return val.valueClass
  }
  if (val instanceof ArkStructDescriptor) {
    return val.methods
  }
  return val instanceof ArkStruct ? val.descriptor.methods : val.constructor
}

// Run-time checks, needed in relaxed mode, where the type checker cannot
// tell that a value of type Any is misused.
function checkIsObject(val: ArkVal): asserts val is ArkAbstractStructBase {
  if (!(val instanceof ArkAbstractStructBase)) {
    throw new ArkNativeError('Invalid object')
  }
}

export function checkCallable(val: ArkVal): ArkCallable {
  if (!(val instanceof ArkCallable)) {
    throw new ArkNativeError('Invalid call')
  }
  return val
}

// The methods that a program's impls give to values. Those of built-in types
// are kept here, not in the types, as they belong only to the program.
export class ProgramImpls {
  private methods = new Map<object, Map<string, ArkCallable>>()

  // While not undefined, the methods and members that descriptors had before
  // methods were added to them.
  private saved: Map<ArkStructDescriptor, {methods: Map<string, ArkCallable>, members: Map<string, ArkVal>}> | undefined

  addMethods(descriptor: ArkStructDescriptor, methods: Map<string, ArkVal>) {
    if ([...builtinDescriptors.values()].includes(descriptor)) {
      const key = typeKey(descriptor)
      this.methods.set(key, new Map([...this.methods.get(key) ?? [], ...methods as Map<string, ArkCallable>]))
    } else {
      if (this.saved !== undefined && !this.saved.has(descriptor)) {
        this.saved.set(descriptor, {methods: new Map(descriptor.methods), members: new Map(descriptor.members)})
      }
      descriptor.addMethods(methods)
    }
  }

  // Start recording changes; the function returned undoes them.
  checkpoint(): () => void {
    const builtinMethods = new Map(this.methods)
    const saved: typeof this.saved = new Map()
    this.saved = saved
    return () => {
      this.methods = builtinMethods
      for (const [descriptor, {methods, members}] of saved) {
        // An enum's methods are shared with its variants.
        descriptor.methods.clear()
        methods.forEach((method, name) => descriptor.methods.set(name, method))
        descriptor.members = members
      }
    }
  }

  getMethod(obj: ArkVal, prop: string): ArkCallable {
    checkIsObject(obj)
    const method = (this.methods.size > 0 ? this.methods.get(typeKey(obj))?.get(prop) : undefined)
      ?? obj.getMethod(prop)
    if (method === undefined) {
      throw new ArkNativeError('Invalid method')
    }
    return method
  }

  // Get a member of a value. The associated functions of a built-in type
  // belong to the program.
  getProperty(obj: ArkVal, prop: string): ArkVal {
    checkIsObject(obj)
    const val = (obj instanceof ArkStructDescriptor ? this.methods.get(typeKey(obj))?.get(prop) : undefined)
      ?? obj.get(prop)
    if (val === ArkUndefined()) {
      throw new ArkNativeError('Invalid property')
    }
    return val
  }

  // Set a member of a value, which must already have it.
  setProperty(obj: ArkVal, prop: string, val: ArkVal): ArkVal {
    checkIsObject(obj)
    if (obj.get(prop) === ArkUndefined()) {
      throw new ArkNativeError('Invalid property')
    }
    return obj.set(prop, val)
  }

  // Whether `obj.equals(other)` should be called to compare two values. An
  // `equals` from an impl of Eq can only compare values of its type; a value
  // of another type, such as `void', is not equal.
  mayEqual(obj: ArkVal, other: ArkVal): boolean {
    const key = typeKey(obj)
    const isUserDefined = this.methods.get(key)?.has('equals')
      || (obj instanceof ArkStruct && obj.descriptor.methods.has('equals'))
    return !isUserDefined || typeKey(other) === key
  }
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
    return val
  }
}

// The type parameter of List: the type of its elements.
const ListElemType = new ArkTypeVar(undefined, 'T')
export const ArkListTraitType = new ArkTraitType('List', new Map(), new Set(), [ListElemType])
ArkListTraitType.methods = new Map([
  // `pop' is added below, as it needs Option.
  ['len', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['get', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', ArkNumberTraitType)], ListElemType))],
  ['set', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', ArkNumberTraitType), new ArkTypedId('val', ListElemType)], ArkSelfType))],
  ['push', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('item', ListElemType)], ArkSelfType))],
  ['slice', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('from', ArkNumberTraitType), new ArkTypedId('to', ArkNumberTraitType)], ArkSelfType))],
  ['sorted', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkSelfType))],
  // FIXME: This should only work for List<Str>
  ['join', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('sep', ArkStringTraitType)], ArkStringTraitType))],
])
ArkListTraitType.superTraits = new Set([ArkStructTraitType])

export class ArkList extends ArkStructBase {
  static methods: Map<string, ArkCallable> = new Map([...ArkStructBase.methods])

  static {
    ArkList.addMethods([
      ['len', new NativeFn([], ArkNumberTraitType, (thisVal: ArkList) => ArkNumber(thisVal.list.length))],
      ['get', new NativeFn([new ArkTypedId('index', ArkNumberTraitType)], ArkAnyType, (thisVal: ArkList, index: ArkNumberVal) => element(thisVal.list, index))],
      ['set', new NativeFn(
        [new ArkTypedId('index', ArkNumberTraitType), new ArkTypedId('val', ArkAnyType)],
        ArkListTraitType,
        (thisVal: ArkList, index: ArkNumberVal, val: ArkVal) => {
          // Setting the element after the last extends the list.
          checkIndex(index, thisVal.list.length + 1, 'set')
          thisVal.list[index.val] = val
          return thisVal
        },
      )],
      ['push', new NativeFn([new ArkTypedId('item', ArkAnyType)], ArkListTraitType, (thisVal: ArkList, item: ArkVal) => {
        thisVal.list.push(item)
        return thisVal
      })],
      ['pop', new NativeFn([], ArkAnyType, (thisVal: ArkList) => toOption(thisVal.list.pop()))],
      ['slice', new NativeFn([new ArkTypedId('from', ArkNumberTraitType), new ArkTypedId('to', ArkNumberTraitType)], ArkListTraitType, (thisVal: ArkList, from: ArkNumberVal, to: ArkNumberVal) => new ArkList(
        // FIXME: type of from and to is Maybe<Num>
        thisVal.list.slice(
          from instanceof ArkNumberVal ? from.val : 0,
          to instanceof ArkNumberVal ? to.val : undefined,
        ),
      ))],
      ['iter', new NativeFn([], ArkAnyType, (thisVal: ArkList) => stepsOf(thisVal.list))],
      ['sorted', new NativeFn([], ArkListTraitType, (thisVal: ArkList) => new ArkList(thisVal.list.map(toJs).toSorted().map((v) => fromJs(v))))],
      // FIXME: This should only work for List<Str>
      ['join', new NativeFn([new ArkTypedId('sep', ArkStringTraitType)], ArkStringTraitType, (thisVal: ArkList, sep: ArkStringVal) => ArkString(thisVal.list.map(toJs).join(sep.val)))],
    ])
  }

  constructor(public list: ArkVal[]) {
    super()
    this.type = ArkListTraitType
  }
}

// Avoid a forward reference to ArkList
ArkStringVal.addMethods([
  ['split', new NativeFn([new ArkTypedId('sep', ArkStringTraitType)], ArkListTraitType, (thisVal: ArkStringVal, sep: ArkStringVal) => new ArkList(thisVal.val.split(sep.val).map((s) => ArkString(s))))],
])
ArkStringTraitType.methods.set('split', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('sep', ArkStringTraitType)], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType]))))

// The type parameters of Map: the types of its keys and values.
const MapKeyType = new ArkTypeVar(undefined, 'K')
const MapValueType = new ArkTypeVar(undefined, 'V')
export const ArkMapTraitType = new ArkTraitType('Map', new Map(), new Set(), [MapKeyType, MapValueType])
ArkMapTraitType.methods = new Map([
  // `get' is added below, as it needs Option.
  ['set', new ArkMethodType(new ArkFnType(
    [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType), new ArkTypedId('val', MapValueType)],
    ArkSelfType,
  ))],
  ['delete', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType)], ArkSelfType))],
  ['has', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType)], ArkBooleanTraitType))],
])
ArkMapTraitType.superTraits = new Set([ArkStructTraitType])

export class ArkMap extends ArkStructBase {
  static methods: Map<string, ArkCallable> = new Map([...ArkStructBase.methods])

  static {
    ArkMap.addMethods([
      ['get', new NativeFn([new ArkTypedId('index', ArkAnyType)], ArkAnyType, (thisVal: ArkMap, index: ArkVal) => toOption(thisVal.map.get(index)))],
      ['set', new NativeFn(
        [new ArkTypedId('index', ArkAnyType), new ArkTypedId('val', ArkAnyType)],
        ArkMapTraitType,
        (thisVal: ArkMap, index: ArkVal, val: ArkVal) => {
          thisVal.map.set(index, val)
          return thisVal
        },
      )],
      ['delete', new NativeFn([new ArkTypedId('index', ArkAnyType)], ArkMapTraitType, (thisVal: ArkMap, index: ArkVal) => {
        thisVal.map.delete(index)
        return thisVal
      })],
      ['has', new NativeFn([new ArkTypedId('index', ArkAnyType)], ArkBooleanTraitType, (thisVal: ArkMap, index: ArkVal) => ArkBoolean(thisVal.map.has(index)))],
      ['iter', new NativeFn([], ArkAnyType, (thisVal: ArkMap) => stepsOf([...thisVal.map.entries()].map(([k, v]) => new ArkList([k, v]))))],
      ['keys', new NativeFn([], ArkAnyType, (thisVal: ArkMap) => stepsOf([...thisVal.map.keys()]))],
      ['values', new NativeFn([], ArkAnyType, (thisVal: ArkMap) => stepsOf([...thisVal.map.values()]))],
    ])
  }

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
    ([variantName, members]) => [variantName, members?.map(([m]) => m), new Map<string, ArkVal>()],
  ))
  return [enumType, descriptor]
}

// Add methods to a built-in enum.
function addEnumMethods(
  enumType: ArkEnumType,
  descriptor: ArkEnumDescriptor,
  methods: [string, ArkFnType, (...args: ArkVal[]) => ArkVal][],
) {
  for (const [name, fnType, body] of methods) {
    enumType.methods.set(name, new ArkMethodType(fnType))
    descriptor.methods.set(name, new NativeFn(fnType.params!.slice(1), fnType.returnType, body))
  }
}

// Option<T>: a value that may be missing.
const OptionValueType = new ArkTypeVar(undefined, 'T')
const [ArkOptionType, ArkOptionDescriptor] = makeEnum('Option', [OptionValueType], [
  ['Some', [['value', OptionValueType]]],
  ['None', undefined],
])
addEnumMethods(ArkOptionType, ArkOptionDescriptor, [
  ['isSome', new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType), (self) => ArkBoolean(ArkEnumDescriptor.isVariant(self, 'Option.Some'))],
  ['isNone', new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType), (self) => ArkBoolean(ArkEnumDescriptor.isVariant(self, 'Option.None'))],
  ['unwrapOr', new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('default', OptionValueType)], OptionValueType), (self, d) => (ArkEnumDescriptor.isVariant(self, 'Option.Some') ? (self as ArkStruct).get('value') : d)],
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
addEnumMethods(ArkResultType, ArkResultDescriptor, [
  ['isOk', new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType), (self) => ArkBoolean(ArkEnumDescriptor.isVariant(self, 'Result.Ok'))],
  ['isErr', new ArkFnType([new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType), (self) => ArkBoolean(ArkEnumDescriptor.isVariant(self, 'Result.Err'))],
  ['unwrapOr', new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('default', ResultValueType)], ResultValueType), (self, d) => (ArkEnumDescriptor.isVariant(self, 'Result.Ok') ? (self as ArkStruct).get('value') : d)],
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

// The value Step.Done.
export function ArkDone(): ArkVal {
  return ArkStepDescriptor.members.get('Done')!
}

// The value Step.Yielded {value; next}.
export function ArkYielded(value: ArkVal, next: ArkCallable): ArkVal {
  return new ArkStruct(
    ArkStepDescriptor.variantDescriptors.get('Yielded')!,
    new Map([['value', value], ['next', next]]),
  )
}

// The steps of an iterator over a list of values, from index `i`. The
// iterator is immutable, so any step can be resumed again.
function stepsOf(items: ArkVal[], i = 0): ArkVal {
  if (i >= items.length) {
    return ArkDone()
  }
  return ArkYielded(items[i], new NativeFn([new ArkTypedId('x', ArkVoidTraitType)], ArkAnyType, () => stepsOf(items, i + 1)))
}

// The state of a compiled generator, and the function that runs it: see
// flatToJs.
type GenState = {pc: number, m: Record<string, ArkVal>, l: ArkVal[]}
type GenStep = (s: GenState, x: ArkVal) => Operation<[ArkVal] | undefined>

// Run a copy of a generator's state, and give the resulting Step.
export function* genRun(step: GenStep, state: GenState, x: ArkVal): Operation<ArkVal> {
  const s = {pc: state.pc, m: {...state.m}, l: [...state.l]}
  const result = yield* step(s, x)
  if (result === undefined) {
    return ArkDone()
  }
  return ArkYielded(result[0], new NativeFn(
    [new ArkTypedId('x', ArkAnyType)],
    ArkAnyType,
    function* resume(y?: ArkVal) {
      return yield* genRun(step, s, y ?? ArkVoid())
    },
  ))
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
  ['slice', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('from', ArkNumberTraitType), new ArkTypedId('to', ArkNumberTraitType)], ArkSelfType))],
  ['toStr', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], optionType(ArkStringTraitType)))],
  ['iter', iterMethodType(ArkNumberTraitType)],
])

function sameBytes(left: ArkBytes, right: ArkVal): boolean {
  return right instanceof ArkBytes
    && left.val.length === right.val.length
    && left.val.every((byte, i) => byte === right.val[i])
}

export class ArkBytes extends ArkConcreteVal<Uint8Array> {
  type = ArkBytesTraitType

  static methods: Map<string, ArkCallable> = new Map([...ArkConcreteVal.methods])

  static {
    ArkBytes.addMethods([
      ['equals', new NativeFn([new ArkTypedId('right', ArkBytesTraitType)], ArkBooleanTraitType, (thisVal: ArkBytes, right: ArkVal) => ArkBoolean(sameBytes(thisVal, right)))],
      ['notEquals', new NativeFn([new ArkTypedId('right', ArkBytesTraitType)], ArkBooleanTraitType, (thisVal: ArkBytes, right: ArkVal) => ArkBoolean(!sameBytes(thisVal, right)))],
      ['add', new NativeFn([new ArkTypedId('right', ArkBytesTraitType)], ArkBytesTraitType, (thisVal: ArkBytes, right: ArkBytes) => {
        const sum = new Uint8Array(thisVal.val.length + right.val.length)
        sum.set(thisVal.val)
        sum.set(right.val, thisVal.val.length)
        return new ArkBytes(sum)
      })],
      ['len', new NativeFn([], ArkNumberTraitType, (thisVal: ArkBytes) => ArkNumber(thisVal.val.length))],
      ['get', new NativeFn([new ArkTypedId('index', ArkNumberTraitType)], ArkNumberTraitType, (thisVal: ArkBytes, index: ArkNumberVal) => ArkNumber(element(thisVal.val, index)))],
      ['slice', new NativeFn(
        [new ArkTypedId('from', ArkNumberTraitType), new ArkTypedId('to', ArkNumberTraitType)],
        ArkBytesTraitType,
        (thisVal: ArkBytes, from: ArkNumberVal, to: ArkNumberVal) => new ArkBytes(thisVal.val.slice(from.val, to.val)),
      )],
      ['toStr', new NativeFn([], optionType(ArkStringTraitType), (thisVal: ArkBytes) => {
        const str = decodeUtf8(thisVal.val)
        return toOption(str === undefined ? undefined : ArkString(str))
      })],
      ['iter', new NativeFn([], ArkAnyType, (thisVal: ArkBytes) => stepsOf(Array.from(thisVal.val, (byte) => ArkNumber(byte))))],
    ])
  }
}

// Avoid a forward reference to ArkBytes
ArkStringVal.addMethods([
  ['toBytes', new NativeFn([], ArkBytesTraitType, (thisVal: ArkStringVal) => new ArkBytes(new TextEncoder().encode(thisVal.val)))],
])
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
    const byte = toJs(elem)
    if (!isByte(byte)) {
      throw notByteError(byte)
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
    ArkSelfType,
  ))],
  ['mkdir', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkSelfType))],
  ['delete', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType))],
  ['has', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType))],
  ['isDir', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType))],
  ['bytes', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], new ArkInstantiatedType(ArkDirTraitType, [ArkBytesTraitType])))],
  ['toMap', new ArkMethodType(new ArkFnType([new ArkTypedId('self', ArkSelfType)], DirMapType))],
  ['keys', iterMethodType(ArkStringTraitType)],
  ['iter', iterMethodType(ArkStringTraitType)],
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
  static methods: Map<string, ArkCallable> = new Map([...ArkStructBase.methods])

  static {
    const keys = new NativeFn([], ArkAnyType, (thisVal: ArkDir) => stepsOf([...thisVal.dir.keys()].map((k) => ArkString(k))))
    ArkDir.addMethods([
      ['get', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], optionType(ArkAnyType), (thisVal: ArkDir, name: ArkStringVal) => {
        const contents = thisVal.dir.getFile(name.val)
        return toOption(contents === undefined ? undefined : contentsToArk(contents))
      })],
      ['dir', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], ArkDirTraitType, (thisVal: ArkDir, name: ArkStringVal) => new ArkDir(thisVal.dir.getDir(name.val)))],
      ['set', new NativeFn(
        [new ArkTypedId('name', ArkStringTraitType), new ArkTypedId('val', ArkDirValueType)],
        ArkDirTraitType,
        (thisVal: ArkDir, name: ArkStringVal, val: ArkVal) => {
          thisVal.dir.set(name.val, valueTreeFromArk(val))
          return thisVal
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
      ['bytes', new NativeFn([], ArkDirTraitType, (thisVal: ArkDir) => new ArkDir(new FsMap(thisVal.dir.directory, true)))],
      ['toMap', new NativeFn([], DirMapType, (thisVal: ArkDir) => dirMapToArk(thisVal.dir.toStruct()))],
    ])
  }

  constructor(public dir: FsMap) {
    super()
    this.type = ArkDirTraitType
  }
}

export class ArkRef {
  constructor(public val: ArkVal = ArkVoid()) {}

  get(): ArkVal {
    return this.val
  }

  set(val: ArkVal): ArkVal {
    this.val = val
    return val
  }
}

// A reference to a variable of a program compiled to JavaScript, for use in
// interactive mode.
export class ArkJsRef extends ArkRef {
  constructor(private readonly getter: () => ArkVal, private readonly setter: (val: ArkVal) => void) {
    super()
  }

  get(): ArkVal {
    return this.getter()
  }

  set(val: ArkVal): ArkVal {
    this.setter(val)
    return val
  }
}

// Write a string to standard output without a trailing newline. Where
// there is no process.stdout (e.g. in a web browser), buffer output and
// send complete lines to console.log.
let pendingOutput = ''
function writeString(str: string) {
  const stdout = globalThis.process?.stdout
  if (stdout !== undefined) {
    stdout.write(str)
    return
  }
  pendingOutput += str
  const lastNewline = pendingOutput.lastIndexOf('\n')
  if (lastNewline !== -1) {
    console.log(pendingOutput.slice(0, lastNewline))
    pendingOutput = pendingOutput.slice(lastNewline + 1)
  }
}

// Make the list of command-line arguments.
export function argvList(args: string[]): ArkList {
  const list = new ArkList(args.map((s) => ArkString(s)))
  list.type = new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])
  return list
}

// The descriptors of the built-in types that may have impls.
export const builtinDescriptors = new Map<ArkType, ArkStructDescriptor>([
  [ArkVoidTraitType, new ArkBuiltinDescriptor('Void', ArkVoidVal)],
  [ArkBooleanTraitType, new ArkBuiltinDescriptor('Bool', ArkBooleanVal)],
  [ArkNumberTraitType, new ArkBuiltinDescriptor('Num', ArkNumberVal)],
  [ArkStringTraitType, new ArkBuiltinDescriptor('Str', ArkStringVal)],
  [ArkBytesTraitType, new ArkBuiltinDescriptor('Bytes', ArkBytes)],
  [ArkListTraitType, new ArkBuiltinDescriptor('List', ArkList)],
  [ArkMapTraitType, new ArkBuiltinDescriptor('Map', ArkMap)],
  [ArkDirTraitType, new ArkBuiltinDescriptor('Dir', ArkDir)],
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
    [new ArkTypedId('x', ArkNumberTraitType)], ArkNumberTraitType, (x: ArkNumberVal) => ArkNumber(fn(x.val)),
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
    console.log(...args.map((arg) => (arg === ArkVoid() ? 'void' : toJs(arg))))
    return ArkVoid()
  })],
  ['write', new NativeFn([new ArkTypedId('str', ArkStringTraitType)], ArkVoidTraitType, (str: ArkStringVal) => {
    writeString(str.val)
    return ArkVoid()
  })],
  ['bytes', new NativeFn([new ArkTypedId('list', new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType]))], ArkBytesTraitType, listToBytes)],
  ['fs', new NativeFn(
    [new ArkTypedId('path', ArkStringTraitType)],
    new ArkInstantiatedType(ArkDirTraitType, [ArkStringTraitType]),
    (path: ArkStringVal) => new ArkDir(new FsMap(path.val)),
  )],
  // FIXME: type
  ['sleep', new NativeOperation([new ArkTypedId('ms', ArkNumberTraitType)], ArkVoidTraitType, function* gen(ms) {
    yield* sleep((ms as ArkNumberVal).val)
    return ArkVoid()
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
  ['pi', ArkNumber(Math.PI)],
  ['infinity', ArkNumber(Infinity)],
  mathFn('sqrt', Math.sqrt),
  mathFn('exp', Math.exp),
  mathFn('log', Math.log),
  mathFn('sin', Math.sin),
  mathFn('cos', Math.cos),
  mathFn('tan', Math.tan),

  // Various JavaScript facilities.
  ...['JSON', 'RegExp', 'process', 'document', 'setTimeout'].map((name): [string, ArkVal] => [name, jsGlobal(name)]),

  // JavaScript bindings—globals (with "use").
  ['js', new ArkStruct(ArkAnonymousStruct, new Map([[
    'use', new NativeFn([new ArkTypedId('id', ArkStringTraitType)], ArkAnyType, (arg: ArkStringVal) => jsGlobal(arg.val)),
  ]]), ArkAnyType)],

  // JavaScript bindings—imported libraries (with "use").
  ['jslib', new ArkStruct(ArkAnonymousStruct, new Map([[
    'use', new NativeAsyncFn([new ArkTypedId('id', ArkStringTraitType)], ArkAnyType, async (arg: ArkStringVal) => {
      const importPath = arg.val
      const module: unknown = await import(importPath)
      return fromJs(module)
    }),
  ]]), ArkAnyType)],
])

// Clone interpreter globals
export const jsGlobals = new ArkStruct(ArkAnonymousStruct, new Map(), ArkAnyType)
for (const [k, v] of globals.entries()) {
  jsGlobals.set(k, v)
}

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
    return new NativeAsyncFn(undefined, ArkAnyType, asMethod ? (_this, ...args) => callFn(...args) : callFn)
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

export function toJs(val: ArkVal): unknown {
  if (val instanceof ArkBytes) {
    // JavaScript could change the array, so give it a copy.
    return val.val.slice()
  } else if (val instanceof ArkConcreteVal) {
    return val.val
  } else if (val instanceof ArkStruct) {
    const obj: {[key: string]: unknown} = {}
    for (const [k, v] of (val.constructor as typeof ArkStructBase).methods) {
      obj[k] = toJs(v)
    }
    for (const [k, v] of val.members) {
      obj[k] = toJs(v)
    }
    return obj
  } else if (val instanceof ArkMap) {
    const jsMap = new Map<unknown, unknown>()
    for (const [k, v] of val.map) {
      jsMap.set(toJs(k), toJs(v))
    }
    return jsMap
  } else if (val instanceof ArkList) {
    return val.list.map(toJs)
  } else if (val instanceof ArkClosure) {
    return async (...args: unknown[]) => {
      const locals = args.map((arg) => new ArkRef(fromJs(arg)))
      return val.call(locals)
    }
  } else if (val instanceof ArkContinuation) {
    return async (x?: unknown) => {
      const yieldInst = val.state.inst!
      const state = val.state.resumeFrom()
      state.frame.memory.set(yieldInst.id, fromJs(x))
      state.inst = yieldInst.next
      return toJs(await state.run())
    }
  } else if (val instanceof NativeFn || val instanceof NativeAsyncFn) {
    return async (...args: unknown[]) => toJs(
      await run(() => val.body(...args.map((arg) => fromJs(arg)))),
    )
  }
  return val
}

export const globalTypes = new Map<string, ArkType>([
  ['Unknown', ArkUnknownType],
  ['Any', ArkAnyType],
  ['Void', ArkVoidTraitType],
  ['Bool', ArkBooleanTraitType],
  ['Num', ArkNumberTraitType],
  ['Str', ArkStringTraitType],
  ['Bytes', ArkBytesTraitType],

  ['Eq', ArkEqTraitType],
  ['List', ArkListTraitType],
  ['Map', ArkMapTraitType],
  ['Dir', ArkDirTraitType],
  ['DirValue', ArkDirValueType],
  ['Operation', ArkOperationTraitType],
  ['Option', ArkOptionType],
  ['Result', ArkResultType],
  ['Step', ArkStepType],
  ['Fn', new ArkFnType(undefined, ArkAnyType)],
])

// The names of types that are in scope in every program.
export const globalTypeNames = new Map<string, ArkType | ArkTypeAlias>([
  ...globalTypes,
  ['Gen', new ArkTypeAlias('Gen', [StepSendType, StepYieldType], () => genType(StepSendType, StepYieldType))],
])

// Re-export types from type.js for standalone scripts, which import only
// from this module.
// ts-unused-exports:disable-next-line
export {ArkUnknownType, ArkAnyType} from './type.js'
