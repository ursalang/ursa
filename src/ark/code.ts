// Compiled Ark code.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {type Interval} from 'ohm-js'

import {type Location} from './compiler-utils.js'
import {
  ArkNull, type ArkVal, type ArkTypedId,
  ArkBooleanTraitType, ArkListTraitType, ArkMapTraitType,
} from './data.js'
import {
  type ArkType, ArkFnType, ArkUnknownType,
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

export class ArkInvoke extends ArkExp {
  constructor(
    public obj: ArkExp,
    public prop: string,
    public args: ArkExp[],
    sourceLoc?: Interval,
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

export class ArkStructLiteral extends ArkExp {
  constructor(type: ArkType, public members: Map<string, ArkExp>, sourceLoc?: Interval) {
    super(sourceLoc)
    this.type = type
  }
}

export class ArkProperty extends ArkLvalue {
  constructor(public obj: ArkExp, public prop: string, sourceLoc?: Interval) {
    super(sourceLoc)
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
