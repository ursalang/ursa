// Compiled Ark code.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {type Interval} from 'ohm-js'

import {type Location} from './compiler-utils.js'
import {
  ArkNull, type ArkVal, type ArkTypedId,
  ArkBooleanTraitType, ArkListTraitType, ArkMapTraitType, ArkStructTraitType, ArkNullTraitType,
} from './data.js'
import {
  type ArkType, ArkFnType, ArkUnknownType, type ArkStructType, type ArkTraitType,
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
    this.type = new ArkFnType(false, params, returnType)
  }
}

export class ArkGenerator extends ArkFn {
  constructor(
    params: ArkTypedId[],
    returnType: ArkType,
    capturedVars: ArkNamedLoc[],
    body: ArkExp,
    sourceLoc?: Interval,
  ) {
    super(params, returnType, capturedVars, body, sourceLoc)
    this.type = new ArkFnType(
      true,
      this.type.params,
      // FIXME: function is variadic because on the first call it takes zero
      // arguments, and on subsequent calls one. We need different types!
      new ArkFnType(false, undefined, this.type.returnType),
    ) // FIXME return type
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
