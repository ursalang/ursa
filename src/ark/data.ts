// Compiled Ark values.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {
  action, call, type Operation, type Reject, type Resolve, run, sleep,
} from 'effection'

import {
  ArkFnType, type ArkType, ArkTraitType, ArkUnionType,
  ArkMethodType, ArkAnyType, ArkSelfType, ArkUnknownType,
  ArkTypeVar, ArkInstantiatedType, ArkEnumType, ArkMemberType,
} from './type.js'
import {FsMap, FsMapError, type ValueTree} from './fsmap.js'
import programVersion from '../version.js'
import {debug} from './util.js'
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

export abstract class ArkAbstractStructBase extends ArkVal {
  abstract getMethod(prop: string): ArkCallable | undefined

  abstract get(prop: string): ArkVal

  abstract set(prop: string, val: ArkVal): ArkVal
}

export abstract class ArkCallable extends ArkVal {
  constructor(
    isGenerator: boolean,
    public params: ArkTypedId[] | undefined,
    public returnType: ArkType,
  ) {
    super()
    this.type = new ArkFnType(isGenerator, this.params, this.returnType)
  }
}

export class ArkContinuation extends ArkCallable {
  public done = false

  constructor(public state: ArkState) {
    super(false, [new ArkTypedId('x', ArkAnyType)], ArkAnyType) // FIXME: correct type
  }
}

export class NativeFn<T extends ArkVal[]> extends ArkCallable {
  public body: (...args: [...T]) => Operation<ArkVal>

  constructor(
    params: ArkTypedId[] | undefined,
    returnType: ArkType,
    innerBody: (...args: [...T]) => ArkVal | Operation<ArkVal>,
  ) {
    super(false, params, returnType)
    if (isGeneratorFunction(innerBody)) {
      this.body = innerBody as (...args: [...T]) => Operation<ArkVal>
    } else {
      // eslint-disable-next-line require-yield
      this.body = function* gen(...args: [...T]) {
        return innerBody(...args)
      } as (...args: [...T]) => Operation<ArkVal>
    }
    this.type = new ArkFnType(false, params, returnType)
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

export const ArkNullTraitType = new ArkTraitType('Null', new Map(), new Set([ArkStructTraitType]))

export class ArkNullVal extends ArkConcreteVal<null> {
  type = ArkNullTraitType

  constructor() {
    super(null)
  }
}

export const ArkBooleanTraitType = new ArkTraitType('Bool', new Map(), new Set([ArkStructTraitType]))
ArkBooleanTraitType.methods = new Map([
  ['not', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType))],
])

export class ArkBooleanVal extends ArkConcreteVal<boolean> {
  type = ArkBooleanTraitType
}

ArkStructTraitType.methods = new Map([
  ['equals', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['notEquals', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
])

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

export const ArkStringTraitType = new ArkTraitType('Str', new Map(), new Set([ArkStructTraitType]))

export const ArkNumberTraitType = new ArkTraitType('Num')

ArkStringTraitType.methods = new Map([
  ['len', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['get', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', ArkNumberTraitType)], ArkStringTraitType))],
  ['iter', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], new ArkFnType(true, undefined, ArkStringTraitType)))],
])

ArkNumberTraitType.methods = new Map([
  ['toString', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkStringTraitType))],
  ['pos', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['neg', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['bitwiseNot', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['lt', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['leq', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['gt', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['geq', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkBooleanTraitType))],
  ['add', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['add', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['sub', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['mul', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['div', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['mod', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['exp', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['bitwiseAnd', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['bitwiseOr', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['bitwiseXor', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['shiftLeft', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['shiftRight', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
  ['shiftRightArith', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('right', ArkSelfType)], ArkNumberTraitType))],
])
ArkNumberTraitType.superTraits = new Set([ArkStructTraitType])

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

export class ArkStringVal extends ArkConcreteVal<string> {
  type = ArkStringTraitType

  static methods: Map<string, ArkCallable> = new Map([...ArkConcreteVal.methods])

  static {
    ArkStringVal.addMethods(
      [
        ['len', new NativeFn([], ArkNumberTraitType, (thisVal: ArkStringVal) => ArkNumber(thisVal.val.length))],
        ['get', new NativeFn([new ArkTypedId('index', ArkNumberTraitType)], ArkStringTraitType, (thisVal: ArkStringVal, index: ArkNumberVal) => ArkString(thisVal.val[index.val]))],
        ['iter', new NativeFn([], ArkStringTraitType, (thisVal: ArkStringVal) => {
          const str = thisVal.val
          const generator = (function* stringGenerator() {
            for (const elem of str) {
              yield ArkString(elem)
            }
            return ArkNull()
          }())
          return new NativeFn([], ArkStringTraitType, () => generator.next().value)
        })],
      ],
    )
  }
}

class ConcreteInterned {
  constructor() {
    throw new Error('use ConcreteInterned.value, not constructor')
  }

  private static intern: Map<unknown, WeakRef<ArkConcreteVal<unknown>>> = new Map()

  private static registry: FinalizationRegistry<unknown> = new FinalizationRegistry(
    (key) => this.intern.delete(key),
  )

  static value<T extends ArkConcreteVal<U>, U>(TConstructor: new (val: U) => T, rawVal: U): T {
    let ref = ConcreteInterned.intern.get(rawVal)
    let val: T
    if (ref === undefined || ref.deref() === undefined) {
      val = new TConstructor(rawVal)
      ref = new WeakRef(val)
      ConcreteInterned.intern.set(rawVal, ref)
      ConcreteInterned.registry.register(val, rawVal, val)
    } else {
      val = ref.deref()! as T
    }
    return val
  }
}

export function ArkUndefined() {
  return ConcreteInterned.value<ArkUndefinedVal, undefined>(ArkUndefinedVal, undefined)
}
export function ArkNull() {
  return ConcreteInterned.value<ArkNullVal, null>(ArkNullVal, null)
}
export function ArkBoolean(b: boolean) {
  return ConcreteInterned.value<ArkBooleanVal, boolean>(ArkBooleanVal, b)
}
export function ArkNumber(n: number) {
  return ConcreteInterned.value<ArkNumberVal, number>(ArkNumberVal, n)
}
export function ArkString(s: string) {
  return ConcreteInterned.value<ArkStringVal, string>(ArkStringVal, s)
}

export class ArkOperation extends ArkVal {
  constructor(public operation: Operation<ArkVal>) {
    super()
  }
}

export abstract class ArkClosure extends ArkCallable {
  constructor(
    isGenerator: boolean,
    params: ArkTypedId[],
    returnType: ArkType,
    public captures: ArkRef[],
  ) {
    super(isGenerator, params, returnType)
  }

  abstract call(locals: ArkRef[]): Promise<ArkVal>
}

// ts-unused-exports:disable-next-line
export abstract class ArkGeneratorClosure extends ArkClosure {
  constructor(params: ArkTypedId[], returnType: ArkType, public captures: ArkRef[]) {
    super(true, params, returnType, captures)
  }
}

export class NativeOperation extends ArkCallable {
  constructor(
    params: ArkTypedId[],
    returnType: ArkType,
    public body: (...args: ArkVal[]) => Operation<ArkVal>,
  ) {
    super(false, params, returnType)
  }
}

// ts-unused-exports:disable-next-line
export class NativeAsyncFn<T extends ArkVal[]> extends ArkCallable {
  public body: (...args: [...T]) => Operation<ArkVal>

  constructor(
    params: ArkTypedId[] | undefined,
    returnType: ArkType,
    innerBody: (...args: [...T]) => Promise<ArkVal>,
  ) {
    super(false, params, returnType)
    this.body = (...args: [...T]) => call(() => innerBody(...args))
  }
}

// The run-time descriptor of a struct: its name, the names of its members,
// a closure for each member that has a default, which computes the
// default, and its methods. The default closures are the descriptor's
// members. Methods are added by impls when they run.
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
      this.methods.set(name, method as ArkCallable)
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

// The descriptor shared by all anonymous `Struct {…}` values.
export const ArkAnonymousStruct = new ArkStructDescriptor('Struct', [])

export class ArkStruct extends ArkStructBase {
  static members: Map<string, ArkVal> = new Map()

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

export class NativeStruct extends ArkAbstractStructBase {
  constructor(public obj: object) {
    super()
  }

  getMethod(prop: string): ArkCallable {
    return fromJs((this.obj as {[key: string]: unknown})[prop], this.obj, true) as ArkCallable
  }

  get(prop: string): ArkVal {
    return fromJs((this.obj as {[key: string]: unknown})[prop], this.obj) ?? ArkUndefined()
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
  ['len', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkNumberTraitType))],
  ['get', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', ArkNumberTraitType)], ListElemType))],
  ['set', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', ArkNumberTraitType), new ArkTypedId('val', ListElemType)], ArkSelfType))],
  ['push', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('item', ListElemType)], ArkSelfType))],
  ['pop', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkSelfType))],
  ['slice', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('from', ArkNumberTraitType), new ArkTypedId('to', ArkNumberTraitType)], ArkSelfType))],
  ['iter', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], new ArkFnType(true, undefined, ListElemType)))],
  ['sorted', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkSelfType))],
  // FIXME: This should only work for List<Str>
  ['join', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('sep', ArkStringTraitType)], ArkStringTraitType))],
])
ArkListTraitType.superTraits = new Set([ArkStructTraitType])

export class ArkList extends ArkStructBase {
  static methods: Map<string, ArkCallable> = new Map([...ArkStructBase.methods])

  static {
    ArkList.addMethods([
      ['len', new NativeFn([], ArkNumberTraitType, (thisVal: ArkList) => ArkNumber(thisVal.list.length))],
      ['get', new NativeFn([new ArkTypedId('index', ArkNumberTraitType)], ArkAnyType, (thisVal: ArkList, index: ArkNumberVal) => (thisVal.list[index.val]))],
      ['set', new NativeFn(
        [new ArkTypedId('index', ArkNumberTraitType), new ArkTypedId('val', ArkAnyType)],
        ArkListTraitType,
        (thisVal: ArkList, index: ArkNumberVal, val: ArkVal) => {
          thisVal.list[index.val] = val
          return thisVal
        },
      )],
      ['push', new NativeFn([new ArkTypedId('item', ArkAnyType)], ArkListTraitType, (thisVal: ArkList, item: ArkVal) => {
        thisVal.list.push(item)
        return thisVal
      })],
      ['pop', new NativeFn([], ArkListTraitType, (thisVal: ArkList) => {
        thisVal.list.pop()
        return thisVal
      })],
      ['slice', new NativeFn([new ArkTypedId('from', ArkNumberTraitType), new ArkTypedId('to', ArkNumberTraitType)], ArkListTraitType, (thisVal: ArkList, from: ArkNumberVal, to: ArkNumberVal) => new ArkList(
        // FIXME: type of from and to is Maybe<Num>
        thisVal.list.slice(
          from instanceof ArkNumberVal ? from.val : 0,
          to instanceof ArkNumberVal ? to.val : undefined,
        ),
      ))],
      ['iter', new NativeFn([], new ArkFnType(true, undefined, ArkAnyType), (thisVal: ArkList) => {
        const list = thisVal.list
        const generator = (function* listGenerator() {
          for (const elem of list) {
            yield elem
          }
          return ArkNull()
        }())
        return new NativeFn([], ArkAnyType, () => generator.next().value)
      })],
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
ArkStringTraitType.methods.set('split', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('sep', ArkStringTraitType)], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType]))))

// The type parameters of Map: the types of its keys and values.
const MapKeyType = new ArkTypeVar(undefined, 'K')
const MapValueType = new ArkTypeVar(undefined, 'V')
export const ArkMapTraitType = new ArkTraitType('Map', new Map(), new Set(), [MapKeyType, MapValueType])
ArkMapTraitType.methods = new Map([
  // FIXME: `get' returns null for a missing key, so its type should be
  // Union<V, Null>.
  ['get', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType)], MapValueType))],
  ['set', new ArkMethodType(new ArkFnType(
    false,
    [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType), new ArkTypedId('val', MapValueType)],
    ArkSelfType,
  ))],
  ['delete', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType)], ArkSelfType))],
  ['has', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('index', MapKeyType)], ArkBooleanTraitType))],
  // FIXME: the entries are [key, value] pairs, which need tuple types.
  ['iter', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], new ArkFnType(true, undefined, new ArkInstantiatedType(ArkListTraitType, [ArkAnyType]))))],
  ['keys', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], new ArkFnType(true, undefined, MapKeyType)))],
  ['values', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], new ArkFnType(true, undefined, MapValueType)))],
])
ArkMapTraitType.superTraits = new Set([ArkStructTraitType])

export class ArkMap extends ArkStructBase {
  static methods: Map<string, ArkCallable> = new Map([...ArkStructBase.methods])

  static {
    ArkMap.addMethods([
      ['get', new NativeFn([new ArkTypedId('index', ArkNumberTraitType)], ArkAnyType, (thisVal: ArkMap, index: ArkVal) => thisVal.map.get(index) ?? ArkNull())],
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
      ['iter', new NativeFn([new ArkTypedId('self', ArkSelfType)], new ArkFnType(false, undefined, ArkAnyType), (thisVal: ArkMap) => {
        const map = thisVal.map
        const generator = (function* mapEntriesGenerator() {
          for (const [key, value] of map.entries()) {
            yield new ArkList([key, value])
          }
          return ArkNull()
        }())
        return new NativeFn([], ArkAnyType, () => generator.next().value)
      })],
      ['keys', new NativeFn([], new ArkFnType(true, undefined, ArkAnyType), (thisVal: ArkMap) => {
        const map = thisVal.map
        const generator = (function* mapKeysGenerator() {
          for (const key of map.keys()) {
            yield key
          }
          return ArkNull()
        }())
        return new NativeFn([], ArkAnyType, () => generator.next().value)
      })],
      ['values', new NativeFn([], new ArkFnType(true, undefined, ArkAnyType), (thisVal: ArkMap) => {
        const map = thisVal.map
        const generator = (function* mapValuesGenerator() {
          for (const value of map.values()) {
            yield value
          }
          return ArkNull()
        }())
        return new NativeFn([], ArkAnyType, () => generator.next().value)
      })],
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
  ['isSome', new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType), (self) => ArkBoolean(ArkEnumDescriptor.isVariant(self, 'Option.Some'))],
  ['isNone', new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType), (self) => ArkBoolean(ArkEnumDescriptor.isVariant(self, 'Option.None'))],
  ['unwrapOr', new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('default', OptionValueType)], OptionValueType), (self, d) => (ArkEnumDescriptor.isVariant(self, 'Option.Some') ? (self as ArkStruct).get('value') : d)],
])

// Result<T, E>: the result of an operation that may fail.
const ResultValueType = new ArkTypeVar(undefined, 'T')
const ResultErrorType = new ArkTypeVar(undefined, 'E')
const [ArkResultType, ArkResultDescriptor] = makeEnum('Result', [ResultValueType, ResultErrorType], [
  ['Ok', [['value', ResultValueType]]],
  ['Err', [['error', ResultErrorType]]],
])
addEnumMethods(ArkResultType, ArkResultDescriptor, [
  ['isOk', new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType), (self) => ArkBoolean(ArkEnumDescriptor.isVariant(self, 'Result.Ok'))],
  ['isErr', new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], ArkBooleanTraitType), (self) => ArkBoolean(ArkEnumDescriptor.isVariant(self, 'Result.Err'))],
  ['unwrapOr', new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('default', ResultValueType)], ResultValueType), (self, d) => (ArkEnumDescriptor.isVariant(self, 'Result.Ok') ? (self as ArkStruct).get('value') : d)],
])

// The values that a directory holds: a file, with its contents, or a
// subdirectory, with its entries.
const [ArkDirValueType, ArkDirValueDescriptor] = makeEnum('DirValue', [], [
  ['File', [['contents', ArkStringTraitType]]],
  ['Subdir', [['entries', ArkUnknownType]]],
])
const DirMapType = new ArkInstantiatedType(ArkMapTraitType, [ArkStringTraitType, ArkDirValueType])
ArkDirValueType.variants.get('Subdir')!.members.get('entries')!.type = DirMapType
export {ArkDirValueDescriptor}

// A directory on disk, as a map from names to file contents (strings) and
// subdirectories. See FsMap.
// FIXME: `get' returns null for a missing file, so its type should be
// Union<Str, Null>.
export const ArkDirTraitType = new ArkTraitType('Dir', new Map(), new Set([ArkStructTraitType]))
ArkDirTraitType.methods = new Map([
  ['get', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkStringTraitType))],
  ['dir', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkSelfType))],
  ['set', new ArkMethodType(new ArkFnType(
    false,
    [new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType), new ArkTypedId('val', ArkDirValueType)],
    ArkSelfType,
  ))],
  ['mkdir', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkSelfType))],
  ['delete', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType))],
  ['has', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType))],
  ['isDir', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType), new ArkTypedId('name', ArkStringTraitType)], ArkBooleanTraitType))],
  ['keys', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], new ArkFnType(true, undefined, ArkStringTraitType)))],
  ['iter', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], new ArkFnType(true, undefined, ArkStringTraitType)))],
  ['toMap', new ArkMethodType(new ArkFnType(false, [new ArkTypedId('self', ArkSelfType)], DirMapType))],
])

// Convert a DirValue to a ValueTree that can be stored in the file system.
// FsMap checks the names.
function valueTreeFromArk(val: ArkVal): ValueTree {
  if (ArkEnumDescriptor.isVariant(val, 'DirValue.File')) {
    return ((val as ArkStruct).get('contents') as ArkStringVal).val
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

// Convert a ValueTree read from the file system to a DirValue.
function valueTreeToArk(value: ValueTree): ArkVal {
  if (typeof value === 'string') {
    return new ArkStruct(
      ArkDirValueDescriptor.variantDescriptors.get('File')!,
      new Map([['contents', ArkString(value)]]),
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
    const keys = new NativeFn([], new ArkFnType(true, undefined, ArkStringTraitType), (thisVal: ArkDir) => {
      const generator = (function* dirKeysGenerator() {
        for (const key of thisVal.dir.keys()) {
          yield ArkString(key)
        }
        return ArkNull()
      }())
      return new NativeFn([], ArkStringTraitType, () => generator.next().value)
    })
    ArkDir.addMethods([
      ['get', new NativeFn([new ArkTypedId('name', ArkStringTraitType)], ArkStringTraitType, (thisVal: ArkDir, name: ArkStringVal) => {
        const contents = thisVal.dir.getFile(name.val)
        return contents === undefined ? ArkNull() : ArkString(contents)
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
      ['toMap', new NativeFn([], DirMapType, (thisVal: ArkDir) => dirMapToArk(thisVal.dir.toStruct()))],
    ])
  }

  constructor(public dir: FsMap) {
    super()
    this.type = ArkDirTraitType
  }
}

export class ArkRef {
  constructor(public val: ArkVal = ArkNull()) {}

  get(): ArkVal {
    return this.val
  }

  set(val: ArkVal): ArkVal {
    this.val = val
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

export const globals = new Map<string, ArkVal>([
  // Placeholder (will be set at start-up).
  ['argv', argvList([])],

  // The descriptors of the built-in enums.
  ['$DirValue', ArkDirValueDescriptor],
  ['$Option', ArkOptionDescriptor],
  ['$Result', ArkResultDescriptor],

  // Ursa's prelude (see also prelude.ursa).
  ['version', ArkString(programVersion)],
  ['debug', new NativeFn([new ArkTypedId('obj', ArkAnyType)], ArkNullTraitType, (obj) => {
    debug(obj)
    return ArkNull()
  })],
  ['print', new NativeFn(undefined, ArkNullTraitType, (...args: ArkVal[]) => {
    console.log(...args.map(toJs))
    return ArkNull()
  })],
  ['write', new NativeFn([new ArkTypedId('str', ArkStringTraitType)], ArkNullTraitType, (str: ArkStringVal) => {
    writeString(str.val)
    return ArkNull()
  })],
  ['fs', new NativeFn([new ArkTypedId('path', ArkStringTraitType)], ArkDirTraitType, (path: ArkStringVal) => new ArkDir(new FsMap(path.val)))],
  // FIXME: type
  ['sleep', new NativeOperation([new ArkTypedId('ms', ArkNumberTraitType)], ArkNullTraitType, function* gen(ms) {
    yield* sleep((ms as ArkNumberVal).val)
    return ArkNull()
  })],
  ['action', new NativeFn(
    [new ArkTypedId('resolve', new ArkFnType(false, undefined, ArkAnyType)), new ArkTypedId('reject', new ArkFnType(false, undefined, ArkAnyType))],
    ArkAnyType,
    function* gen(fn) {
      const result = yield* action(
        toJs(fn) as (resolve: Resolve<unknown>, reject: Reject) => Operation<void>,
      )
      return fromJs(result)
    },
  )],

  // JavaScript bindings—globals (with "use").
  ['js', new ArkStruct(ArkAnonymousStruct, new Map([[
    'use', new NativeFn([new ArkTypedId('id', ArkStringTraitType)], ArkAnyType, (arg: ArkStringVal) => {
      const name = arg.val
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      return fromJs((globalThis as any)[name])
    }),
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

function fromJs(x: unknown, thisObj?: object, asMethod: boolean = false): ArkVal {
  if (x === null || x === undefined) {
    return ArkNull()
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
    if (asMethod) {
      return new NativeAsyncFn(
        undefined,
        ArkAnyType,
        async (_this, ...args) => fromJs(await fn(...args.map(toJs))),
      )
    }
    return new NativeAsyncFn(
      undefined,
      ArkAnyType,
      async (...args) => fromJs(await fn(...args.map(toJs))),
    )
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
  throw new ArkFromJsError(`Cannot convert JavaScript value ${x}`)
}

export function toJs(val: ArkVal): unknown {
  if (val instanceof ArkConcreteVal) {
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
  ['Null', ArkNullTraitType],
  ['Bool', ArkBooleanTraitType],
  ['Num', ArkNumberTraitType],
  ['Str', ArkStringTraitType],

  ['Struct', ArkStructTraitType],
  ['List', ArkListTraitType],
  ['Map', ArkMapTraitType],
  ['Dir', ArkDirTraitType],
  ['DirValue', ArkDirValueType],
  ['Option', ArkOptionType],
  ['Result', ArkResultType],
  ['Fn', new ArkFnType(false, undefined, ArkAnyType)],

  // TODO: implement union types.
  ['Union', new ArkUnionType(new Set())],
])

// Re-export types from type.js for standalone scripts, which import only
// from this module.
// ts-unused-exports:disable-next-line
export {ArkUnknownType, ArkAnyType} from './type.js'
