// Compiled Ark code.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {type Interval} from 'ohm-js'

import {type Location} from './compiler-utils.js'
import {
  ArkVoid, type ArkVal, ArkTypedId,
  ArkBooleanTraitType, ArkListTraitType, ArkMapTraitType, ArkStructTraitType, ArkVoidTraitType,
  stepType, associatedFnName,
} from './data.js'
import {
  type ArkType, ArkFnType, ArkUnknownType, type ArkStructType, type ArkTraitType,
  type ArkEnumType, type ArkInstantiatedType, type ArkTypeVar, ArkAnyType,
  ArkNonterminatingType,
} from './type.js'

class ArkDebugInfo {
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

  // For a literal number that the type checker finds to be a complex number,
  // the expression that makes it one.
  replacement?: ArkExp

  constructor(public sourceLoc?: Interval) {
    Object.defineProperty(this, 'debug', {enumerable: ArkExp.debugEnumerable})
    Object.defineProperty(this, 'sourceLoc', {enumerable: ArkExp.debugEnumerable})
    Object.defineProperty(this, 'type', {enumerable: ArkExp.debugEnumerable, writable: true})
    this.debug.uid = ArkExp.nextId
    ArkExp.nextId += 1
  }

  debug = new ArkDebugInfo()
}

// An expression that is defined in terms of simpler ones, for the type
// checker's benefit. After type-checking, `desugar' gives the equivalent.
abstract class ArkSugar extends ArkExp {
  private desugared: ArkExp | undefined

  protected abstract makeDesugared(): ArkExp

  desugar(): ArkExp {
    this.desugared ??= this.makeDesugared()
    return this.desugared
  }
}

// Remove type annotations, and expressions defined in terms of others, from
// the outside of a type-checked expression.
export function desugar(exp: ArkExp): ArkExp {
  if (exp instanceof ArkSugar || exp instanceof ArkAssociatedFn) {
    return desugar(exp.desugar())
  }
  if (exp instanceof ArkTyped) {
    return desugar(exp.exp)
  }
  return exp.replacement === undefined ? exp : desugar(exp.replacement)
}

export class ArkLiteral extends ArkExp {
  // In a program that uses complex numbers, the descriptor of Complex, for a
  // number that turns out to be one.
  public complexDescriptor?: ArkExp

  constructor(public val: ArkVal = ArkVoid(), sourceLoc?: Interval) {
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
    public exp: ArkExp = new ArkLiteral(ArkVoid()),
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }
}

export class ArkContinue extends ArkExp {}

export class ArkReturn extends ArkExp {
  constructor(
    public fn: ArkFn,
    public exp: ArkExp = new ArkLiteral(ArkVoid()),
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }
}

export class ArkYield extends ArkReturn {}

export class ArkFn extends ArkExp {
  declare type: ArkFnType

  // For a method, the variables that hold its type arguments.
  public hiddenParams: string[] = []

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

// The types passed as hidden arguments where a generic function is used: see
// ArkTypeFn. The type checker finds them, and sets `args`. `values` gives
// the values that can be passed, or used to make them: for each type in
// scope that implements a trait with associated functions, its descriptor;
// and for each type parameter that is itself passed, its argument.
export class ArkTypeArgs {
  // The arguments of each call to be made, for functions nested as
  // described under ArkTypeFn.
  public args: ArkExp[][] = []

  constructor(
    public values: Map<ArkType, ArkExp>,
    public sourceLoc?: Interval,
  ) {}

  // The result of passing the arguments to `fn'. It has type `type'.
  apply(fn: ArkExp, type: ArkType): ArkExp {
    let res = fn
    for (const args of this.args) {
      if (args.length > 0) {
        res = new ArkCall(res, args, fn.sourceLoc)
        res.type = ArkAnyType
      }
    }
    res.type = type
    return res
  }
}

// A generic function that uses the associated functions of some of its type
// parameters, as in `fn<T: Default>(): T { T.default() }'. Such a type
// parameter is passed, as a hidden argument, to a function that returns the
// function itself: here, `fn($type_T) { fn() { … } }'. The type checker sees
// only the inner function.
//
// The type parameters of an impl are passed in the same way to its associated
// functions; if they also have their own, there are two nested functions
// around the inner one. A method cannot be given the type parameters of its
// impl, as a value does not record its type arguments; its own type
// parameters are passed after its other arguments, and are given by
// `hiddenParams' of ArkFn.
export class ArkTypeFn extends ArkSugar {
  // The arguments, for a function that is used where it is, rather than
  // being bound by a `let'.
  public typeArgs: ArkTypeArgs | undefined = undefined

  constructor(
    // The names of the variables that hold the type arguments.
    public params: string[],
    public capturedVars: ArkNamedLoc[],
    public fn: ArkExp,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }

  makeDesugared(): ArkExp {
    const fn = new ArkFn(
      this.params.map((name) => new ArkTypedId(name, ArkAnyType)),
      ArkAnyType,
      this.capturedVars,
      this.fn,
      this.sourceLoc,
    )
    return this.typeArgs === undefined ? fn : this.typeArgs.apply(fn, this.type)
  }
}

// The function in an expression that is a function, if it is one.
export function innerFn(exp: ArkExp): ArkFn | undefined {
  if (exp instanceof ArkTypeFn) {
    return innerFn(exp.fn)
  }
  return exp instanceof ArkFn ? exp : undefined
}

// A use of a variable bound by a `let' to a function whose type parameters
// are passed as hidden arguments.
export class ArkInstantiate extends ArkSugar {
  constructor(
    public ref: ArkNamedLoc,
    // The function's type parameters.
    public typeParameters: ArkTypeVar[],
    public typeArgs: ArkTypeArgs,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }

  makeDesugared(): ArkExp {
    return this.typeArgs.apply(this.ref, this.type)
  }
}

export class ArkInvoke extends ArkExp {
  // If the method may have type parameters that are passed as hidden
  // arguments, their arguments.
  public typeArgs: ArkTypeArgs | undefined = undefined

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

// A test of whether the value of `exp` is the given variant of an enum.
export class ArkIsVariant extends ArkExp {
  constructor(
    public exp: ArkExp,
    public enumType: ArkEnumType,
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
export class ArkBareVariant extends ArkSugar {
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

  makeDesugared(): ArkExp {
    const res = this.resolved!
    res.type = this.type
    return res
  }
}

// An expression that raises a run-time error.
export class ArkError extends ArkExp {
  constructor(public message: string, sourceLoc?: Interval) {
    super(sourceLoc)
    this.type = ArkNonterminatingType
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

  // A test of whether the value of `exp` matches the pattern, once the type
  // checker has resolved it.
  makeTest(exp: ArkExp, sourceLoc?: Interval): ArkExp {
    return new ArkIsVariant(exp, this.variantType!.enumType!, this.variant!, sourceLoc)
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
export class ArkIs extends ArkSugar {
  constructor(
    public exp: ArkExp,
    public pattern: ArkPattern,
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
    this.type = ArkBooleanTraitType
  }

  makeDesugared(): ArkExp {
    return this.pattern.makeTest(this.exp, this.sourceLoc)
  }
}

// A `match`. `subject` is a variable holding the value matched, that of
// `matchedExp`; each arm's body binds the members it names with `let`s of
// `ArkVariantMember`s.
export class ArkMatch extends ArkSugar {
  constructor(
    public subject: ArkExp,
    public matchedExp: ArkExp,
    public arms: ArkMatchArm[],
    sourceLoc?: Interval,
  ) {
    super(sourceLoc)
  }

  // The `match` as a chain of `if`s. A value that matches no arm raises an
  // error.
  makeDesugared(): ArkExp {
    let res: ArkExp = new ArkError('No arm of `match\' matches the value', this.sourceLoc)
    for (const arm of [...this.arms].reverse()) {
      res = arm.variant === undefined
        ? arm.body
        : new ArkIf(arm.makeTest(this.subject, arm.sourceLoc), arm.body, res, arm.sourceLoc)
      res.type = this.type
    }
    return res
  }
}

// A struct literal. A literal of a declared struct has the struct's type,
// and `descriptor` evaluates to the struct's descriptor; the members it
// does not give, which have defaults, are given by calls of the defaults'
// closures. The type of an anonymous `Struct {…}` literal is inferred from
// its members, and it has no descriptor. (The descriptor of a trait is one.)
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

// A literal such as `4i'. Its members are literal numbers.
export class ArkImaginary extends ArkStructLiteral {}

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

// A reference to an associated function of a type, such as `Point.new`: a
// property of its descriptor. The type may be a type parameter.
export class ArkAssociatedFn extends ArkProperty {
  private desugared: ArkExp | undefined

  constructor(
    descriptor: ArkExp,
    public name: string,
    public ownerType: ArkStructType | ArkTraitType | ArkTypeVar,
    public typeArgs: ArkTypeArgs,
    sourceLoc?: Interval,
    // The type with its type arguments, if they are given, as in
    // `Stack<Num>.new`.
    public instance?: ArkInstantiatedType,
  ) {
    super(descriptor, associatedFnName(name), sourceLoc)
  }

  desugar(): ArkExp {
    this.desugared ??= this.typeArgs.apply(new ArkProperty(this.obj, this.prop, this.sourceLoc), this.type)
    return this.desugared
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

// A member of a value matched by a `match`, bound by the pattern of an arm.
export class ArkVariantMember extends ArkProperty {
  constructor(
    subject: ArkExp,
    prop: string,
    public arm: ArkPattern,
    sourceLoc?: Interval,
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
    this.type = ArkVoidTraitType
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

// An expression annotated with its type.
export class ArkTyped extends ArkExp {
  constructor(public exp: ArkExp, public annotation: ArkType, sourceLoc?: Interval) {
    super(sourceLoc)
  }
}

export class ArkBoundVar {
  constructor(
    public location: Location,
    public index: number,
    public init: ArkExp,
    // Whether the location's type is given by a type annotation.
    public isAnnotated = false,
  ) {}
}

export class ArkLet extends ArkExp {
  // Whether the variables stay on the stack at the end of the `let', for use
  // by later lines in interactive mode.
  public keepVars = false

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
