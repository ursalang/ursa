// Compiled Ark code.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {type Interval} from 'ohm-js'

import {type Location} from './compiler-utils.js'
import {
  ArkNull, type ArkVal, type ArkTypedId,
  ArkBooleanTraitType, ArkListTraitType, ArkMapTraitType, ArkStructTraitType, ArkNullTraitType,
  stepType, associatedFnName,
} from './data.js'
import {
  type ArkType, ArkFnType, ArkUnknownType, type ArkStructType, type ArkTraitType,
  type ArkEnumType, type ArkInstantiatedType,
} from './type.js'

export class ArkDebugInfo {
  uid: number | undefined

  name: string | undefined

  env: string | undefined
}

export class ArkExp {
  static nextId = 0

  static debugEnumerable = process.env.DEBUG_ARK !== undefined

  // The type of the expression. It is filled in by the type checker,
  // except for expressions whose type is known when they are constructed.
  type: ArkType = ArkUnknownType

  constructor(public sourceLoc?: Interval) {
    Object.defineProperty(this, 'debug', {enumerable: ArkExp.debugEnumerable})
    Object.defineProperty(this, 'sourceLoc', {enumerable: ArkExp.debugEnumerable})
    Object.defineProperty(this, 'type', {enumerable: ArkExp.debugEnumerable, writable: true})
    this.debug.uid = ArkExp.nextId
    ArkExp.nextId += 1
  }

  debug = new ArkDebugInfo()
}

export class ArkLiteral extends ArkExp {
  constructor(public val: ArkVal = ArkNull(), sourceLoc?: Interval) {
    super(sourceLoc)
    this.type = val.type
  }
}

export class ArkGlobal extends ArkExp {
  constructor(public name: string, public val: ArkVal, type: ArkType) {
    super()
    this.type = type
  }
}

export class ArkLaunch extends ArkExp {
  constructor(public exp: ArkExp, sourceLoc?: Interval) {
    super(sourceLoc)
  }
}

export class ArkAwait extends ArkExp {
  constructor(public exp: ArkExp, sourceLoc?: Interval) {
    super(sourceLoc)
  }
}

export class ArkBreak extends ArkExp {
  constructor(
    public loop: ArkLoop,
    public exp: ArkExp = new ArkLiteral(ArkNull()),
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }
}

export class ArkContinue extends ArkExp {}

export class ArkReturn extends ArkExp {
  constructor(
    public fn: ArkFn,
    public exp: ArkExp = new ArkLiteral(ArkNull()),
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }
}

export class ArkYield extends ArkReturn {}

export class ArkFn extends ArkExp {
  declare type: ArkFnType

  constructor(
    public params: ArkTypedId[],
    public returnType: ArkType,
    public capturedVars: ArkNamedLoc[],
    public body: ArkExp,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
    this.type = new ArkFnType(params, returnType)
  }
}

// A generator function. Calling it runs its body until it yields or ends,
// giving a Step<T, R>: `yieldType` is R, the type of the values it yields,
// and `sendType` is T, the type of the value of a `yield` expression,
// which is passed to the `next` of the step.
export class ArkGenerator extends ArkFn {
  constructor(
    params: ArkTypedId[],
    public yieldType: ArkType,
    public sendType: ArkType,
    capturedVars: ArkNamedLoc[],
    body: ArkExp,
    sourceLoc?: Interval,
  ) {
    super(params, stepType(sendType, yieldType), capturedVars, body, sourceLoc)
  }
}

export class ArkCall extends ArkExp {
  constructor(public fn: ArkExp, public args: ArkExp[], sourceLoc?: Interval) {
    super(sourceLoc)
  }
}

// The user-defined types in scope at an expression, used to infer the type
// of an object from the name of a property or method.
export type ArkTypeScope = {
  structs: ArkStructType[]
  traits: ArkTraitType[]
}

export const emptyTypeScope: ArkTypeScope = {structs: [], traits: []}

export class ArkInvoke extends ArkExp {
  constructor(
    public obj: ArkExp,
    public prop: string,
    public args: ArkExp[],
    sourceLoc?: Interval,
    public scope: ArkTypeScope = emptyTypeScope,
  ) {
    super(sourceLoc)
  }
}

export class ArkLvalue extends ArkExp {}

export abstract class ArkNamedLoc extends ArkLvalue {
  constructor(
    public index: number,
    public location: Location,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }
}
export class ArkLocal extends ArkNamedLoc {}
export class ArkCapture extends ArkNamedLoc {}

export class ArkSet extends ArkExp {
  constructor(public lexp: ArkLvalue, public exp: ArkExp, sourceLoc?: Interval) {
    super(sourceLoc)
  }
}

// A struct declaration. Its value is the struct's run-time descriptor,
// which holds a closure for each default, that computes the default.
export class ArkStructDecl extends ArkExp {
  constructor(
    public structType: ArkStructType,
    public defaults: Map<string, ArkFn>,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
    this.type = ArkStructTraitType
  }
}

// An enum declaration. Its value is the enum's run-time descriptor, which
// holds a descriptor for each variant with members, and the value of each
// unit variant. `defaults` holds, for each variant with members, a closure
// for each member default.
export class ArkEnumDecl extends ArkExp {
  constructor(
    public enumType: ArkEnumType,
    public defaults: Map<string, Map<string, ArkFn>>,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
    this.type = ArkStructTraitType
  }
}

// A test of whether the value of `exp` is the given variant of an enum,
// named by its qualified name, such as `Shape.Circle`.
export class ArkIsVariant extends ArkExp {
  constructor(
    public exp: ArkExp,
    public variant: string,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
    this.type = ArkBooleanTraitType
  }
}

// A variant named without its enum, as `Empty` or `Circle {radius = 1}`.
// Its enum is found by the type checker from the type the context requires,
// among the enums in scope that have a variant of that name, which
// `candidates` maps to their descriptors. The type checker then sets
// `resolved` to the equivalent qualified expression.
export class ArkBareVariant extends ArkExp {
  public resolved: ArkExp | undefined = undefined

  constructor(
    public variant: string,
    public candidates: Map<ArkEnumType, ArkExp>,
    // For a literal, its members; for a unit variant, undefined.
    public inits: Map<string, ArkExp> | undefined,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }
}

// An expression that raises a run-time error.
export class ArkError extends ArkExp {
  constructor(public message: string, sourceLoc?: Interval) {
    super(sourceLoc)
  }
}

// A pattern that matches a variant of an enum, as in an arm of a `match` or
// an `is` test. `variant` is undefined for an `else` arm. A qualified
// pattern gives its enum; the enum of a bare one is found by the type
// checker, which also sets `variantType` and `matchedType`.
export class ArkPattern {
  public variantType: ArkStructType | undefined = undefined

  public matchedType: ArkType | undefined = undefined

  constructor(
    public enumType: ArkEnumType | undefined,
    public variant: string | undefined,
    public sourceLoc?: Interval,
  ) {}

  // The qualified name of the variant.
  qualifiedName(): string {
    return this.variantType?.name ?? `${this.enumType?.name}.${this.variant}`
  }
}

// An arm of a `match`.
export class ArkMatchArm extends ArkPattern {
  constructor(
    enumType: ArkEnumType | undefined,
    variant: string | undefined,
    // The members bound by the pattern, by name.
    public members: Set<string>,
    public body: ArkExp,
    sourceLoc?: Interval,
  ) {
    super(enumType, variant, sourceLoc)
  }
}

// A test of whether the value of `exp` matches `pattern`: `exp is Pattern`.
export class ArkIs extends ArkExp {
  constructor(
    public exp: ArkExp,
    public pattern: ArkPattern,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
    this.type = ArkBooleanTraitType
  }

  // The test, once the type checker has resolved the pattern.
  desugar(): ArkExp {
    return new ArkIsVariant(this.exp, this.pattern.qualifiedName(), this.sourceLoc)
  }
}

// A `match`. `subject` is a variable holding the value matched; each arm's
// body binds the members it names with `let`s of `ArkVariantMember`s.
export class ArkMatch extends ArkExp {
  constructor(
    public subject: ArkExp,
    public arms: ArkMatchArm[],
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }

  // The `match` as a chain of `if`s. A value that matches no arm raises an
  // error.
  desugar(): ArkExp {
    let res: ArkExp = new ArkError('No arm of `match\' matches the value', this.sourceLoc)
    for (const arm of [...this.arms].reverse()) {
      res = arm.variant === undefined
        ? arm.body
        : new ArkIf(new ArkIsVariant(this.subject, arm.qualifiedName(), arm.sourceLoc), arm.body, res, arm.sourceLoc)
    }
    return res
  }
}

// A struct literal. A literal of a declared struct has the struct's type,
// and `descriptor` evaluates to the struct's descriptor; the members it
// does not give, which have defaults, are given by calls of the defaults'
// closures. The type of an anonymous `Struct {…}` literal is inferred from
// its members, and it has no descriptor.
export class ArkStructLiteral extends ArkExp {
  constructor(
    public structType: ArkStructType | undefined,
    public members: Map<string, ArkExp>,
    public descriptor?: ArkExp,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
    if (structType !== undefined) {
      this.type = structType
    }
  }
}

export class ArkProperty extends ArkLvalue {
  constructor(
    public obj: ArkExp,
    public prop: string,
    sourceLoc?: Interval,
    public scope: ArkTypeScope = emptyTypeScope,
  ) {
    super(sourceLoc)
  }
}

// A reference to an associated function of a struct or enum, such as
// `Point.new`: a property of its descriptor.
export class ArkAssociatedFn extends ArkProperty {
  constructor(
    descriptor: ArkExp,
    public name: string,
    public structType: ArkStructType,
    sourceLoc?: Interval,
    // The struct type with its type arguments, if they are given, as in
    // `Stack<Num>.new`.
    public instance?: ArkInstantiatedType,
  ) {
    super(descriptor, associatedFnName(name), sourceLoc)
  }
}

// A reference to a variant of an enum, a property of the enum's descriptor:
// for a unit variant, its value; otherwise, its descriptor.
export class ArkVariantRef extends ArkProperty {
  constructor(
    descriptor: ArkExp,
    prop: string,
    public enumType: ArkEnumType,
    sourceLoc?: Interval,
    // The enum type with its type arguments, if they are given, as in
    // `Option<Num>.None`.
    public instance?: ArkInstantiatedType,
  ) {
    super(descriptor, prop, sourceLoc)
  }
}

// A member of a value known to match a pattern: bound by an arm of a
// `match`, or read from a variable narrowed by an `is` test or a `match`.
// For the latter, `narrowed` is true, and the type checker reports a member
// that the variant does not have.
export class ArkVariantMember extends ArkProperty {
  constructor(
    subject: ArkExp,
    prop: string,
    public arm: ArkPattern,
    sourceLoc?: Interval,
    public narrowed = false,
  ) {
    super(subject, prop, sourceLoc)
  }
}

// An impl: adds methods to a struct's descriptor when it runs. Its methods
// are closures, or, for a trait's default methods, expressions giving the
// trait's closures.
export class ArkImpl extends ArkExp {
  constructor(
    public descriptor: ArkExp,
    public methods: Map<string, ArkExp>,
    sourceLoc?: Interval,
    // The struct type and trait, if any, of the impl, for the type checker.
    public structType?: ArkType,
    public trait?: ArkTraitType,
    public traitArgs?: ArkType[],
  ) {
    super(sourceLoc)
    this.type = ArkNullTraitType
  }
}

// The closure that computes the default value of a struct member: a
// property of the struct's descriptor.
export class ArkStructDefault extends ArkProperty {
  constructor(
    descriptor: ArkExp,
    prop: string,
    public structType: ArkStructType,
  ) {
    super(descriptor, prop)
  }
}

export class ArkListLiteral extends ArkExp {
  constructor(public list: ArkExp[], sourceLoc?: Interval) {
    super(sourceLoc)
    this.type = ArkListTraitType // FIXME Generics
  }
}

export class ArkMapLiteral extends ArkExp {
  constructor(public map: Map<ArkExp, ArkExp>, sourceLoc?: Interval) {
    super(sourceLoc)
    this.type = ArkMapTraitType // FIXME Generics
  }
}

export class ArkBoundVar {
  constructor(
    public location: Location,
    public index: number,
    public init: ArkExp,
  ) {}
}

export class ArkLet extends ArkExp {
  constructor(public boundVars: ArkBoundVar[], public body: ArkExp, sourceLoc?: Interval) {
    super(sourceLoc)
  }
}

export class ArkSequence extends ArkExp {
  constructor(public exps: ArkExp[], sourceLoc?: Interval) {
    super(sourceLoc)
  }
}

export class ArkIf extends ArkExp {
  constructor(
    public cond: ArkExp,
    public thenExp: ArkExp,
    public elseExp?: ArkExp,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }
}

export class ArkAnd extends ArkExp {
  constructor(public left: ArkExp, public right: ArkExp, sourceLoc?: Interval) {
    super(sourceLoc)
    this.type = ArkBooleanTraitType
  }
}

export class ArkOr extends ArkExp {
  constructor(public left: ArkExp, public right: ArkExp, sourceLoc?: Interval) {
    super(sourceLoc)
    this.type = ArkBooleanTraitType
  }
}

export class ArkLoop extends ArkExp {
  constructor(public body: ArkExp, public localsDepth: number, sourceLoc?: Interval) {
    super(sourceLoc)
  }
}
