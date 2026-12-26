// Generate instruction lists from ArkExps.
// © Reuben Thomas 2024-2025
// Released under the GPL version 3, or (at your option) any later version.

import assert from 'assert'
import {type Interval} from 'ohm-js'

import {
  ArkAnd, ArkAwait, ArkBreak, ArkCall, ArkCapture, ArkContinue, ArkDebugInfo,
  type ArkExp, ArkFn, ArkGenerator, ArkGlobal, ArkIf, ArkInvoke, ArkLaunch, ArkLet,
  ArkListLiteral, ArkLiteral, ArkLocal, ArkLoop, ArkMapLiteral, type ArkNamedLoc,
  ArkStructLiteral, ArkStructDecl, ArkEnumDecl, ArkIsVariant, ArkError, ArkMatch, ArkIs, ArkInstantiate, ArkTypeFn, ArkAssociatedFn, ArkBareVariant, ArkImpl, ArkOr, ArkProperty, ArkReturn, ArkSequence, ArkSet, ArkTyped,
  ArkYield,
} from './code.js'
import {type Location} from './compiler-utils.js'
import {
  ArkBoolean, ArkVoid, ArkTypedId, type ArkVal,
  globals, ProgramImpls,
} from './data.js'
import {type ArkType, ArkAnyType} from './type.js'

export class ArkInst {
  private static nextId = 0

  private static debugEnumerable = process.env.DEBUG_ARK !== undefined

  public next: ArkInst | undefined

  public prev: ArkInst | undefined

  public readonly id: symbol

  debug = new ArkDebugInfo()

  constructor(public sourceLoc: Interval | undefined) {
    Object.defineProperty(this, 'debug', {enumerable: ArkInst.debugEnumerable})
    Object.defineProperty(this, 'sourceLoc', {enumerable: ArkInst.debugEnumerable})
    this.id = Symbol.for(`$${ArkInst.nextId}`)
    ArkInst.nextId += 1
  }
}

// A non-empty chain of instructions, linked through their `next' and
// `prev' fields, represented by its first and last instructions.
export class ArkInsts {
  private constructor(public readonly first: ArkInst, public readonly last: ArkInst) {}

  // Link the given instructions and chains, in order, into one chain.
  static chain(...parts: (ArkInst | ArkInsts)[]): ArkInsts {
    assert(parts.length > 0)
    let first: ArkInst | undefined
    let last: ArkInst | undefined
    for (const part of parts) {
      const [partFirst, partLast] = part instanceof ArkInsts
        ? [part.first, part.last]
        : [part, part]
      if (last === undefined) {
        first = partFirst
      } else {
        last.next = partFirst
        partFirst.prev = last
      }
      last = partLast
    }
    return new ArkInsts(first!, last!)
  }

  get id() {
    return this.last.id
  }

  * [Symbol.iterator](): Generator<ArkInst> {
    let inst = this.first
    while (inst !== this.last) {
      yield inst
      assert(inst.next !== undefined)
      inst = inst.next
    }
    yield inst
  }
}

export class ArkLiteralInst extends ArkInst {
  constructor(sourceLoc: Interval | undefined, public val: ArkVal = ArkVoid()) {
    super(sourceLoc)
  }
}

export class ArkGlobalInst extends ArkLiteralInst {
  constructor(sourceLoc: Interval | undefined, public val: ArkVal, public name: string) {
    super(sourceLoc)
  }
}

export class ArkLetCopyInst extends ArkInst {
  constructor(sourceLoc: Interval | undefined, public argId: symbol) {
    super(sourceLoc)
  }
}

export class ArkBlockOpenInst extends ArkInst {
  public matchingClose!: ArkBlockCloseInst
}

export class ArkLoopBlockOpenInst extends ArkBlockOpenInst {
  constructor(sourceLoc: Interval | undefined, public localsDepth: number) {
    super(sourceLoc)
  }
}

export class ArkLaunchBlockOpenInst extends ArkBlockOpenInst {}

export class ArkIfBlockOpenInst extends ArkBlockOpenInst {
  constructor(sourceLoc: Interval | undefined, public condId: symbol) {
    super(sourceLoc)
  }
}

export class ArkCallableBlockOpenInst extends ArkBlockOpenInst {
  constructor(
    sourceLoc: Interval | undefined,
    public params: ArkTypedId[],
    public returnType: ArkType,
    public capturedVars: ArkNamedLoc[],
    public name?: string,
  ) {
    super(sourceLoc)
  }
}
export class ArkFnBlockOpenInst extends ArkCallableBlockOpenInst {}
export class ArkGeneratorBlockOpenInst extends ArkCallableBlockOpenInst {}

export class ArkLetBlockOpenInst extends ArkBlockOpenInst {
  constructor(
    sourceLoc: Interval | undefined,
    public vars: Location[],
    public valIds: symbol[],
    public keepVars: boolean,
  ) {
    super(sourceLoc)
  }
}

export class ArkBlockCloseInst extends ArkInst {
  public matchingOpen!: ArkBlockOpenInst

  constructor(sourceLoc: Interval | undefined, public blockId: symbol) {
    super(sourceLoc)
  }
}

export class ArkLetBlockCloseInst extends ArkBlockCloseInst {}

export class ArkElseBlockInst extends ArkBlockCloseInst {
  public matchingClose!: ArkBlockCloseInst

  constructor(sourceLoc: Interval | undefined, public ifBlockId: symbol, blockId: symbol) {
    super(sourceLoc, blockId)
  }
}
export class ArkElseBlockCloseInst extends ArkBlockCloseInst {}

export class ArkLoopBlockCloseInst extends ArkBlockCloseInst {}
export class ArkLaunchBlockCloseInst extends ArkBlockCloseInst {}
export class ArkFnBlockCloseInst extends ArkBlockCloseInst {}

function block(
  sourceLoc: Interval | undefined,
  bodyInsts: ArkInsts,
  openInst: ArkBlockOpenInst,
  closeInst = new ArkBlockCloseInst(sourceLoc, bodyInsts.id),
): ArkInsts {
  openInst.matchingClose = closeInst
  closeInst.matchingOpen = openInst
  return ArkInsts.chain(openInst, bodyInsts, closeInst)
}

export class ArkAwaitInst extends ArkInst {
  constructor(sourceLoc: Interval | undefined, public argId: symbol) {
    super(sourceLoc)
  }
}

export class ArkContinueInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public loopInst: ArkLoopBlockOpenInst,
  ) {
    super(sourceLoc)
  }
}

export class ArkBreakInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public argId: symbol,
    public loopInst: ArkLoopBlockOpenInst,
  ) {
    super(sourceLoc)
  }
}

class ArkResultInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public argId: symbol,
    public fnInst: ArkFnBlockOpenInst,
  ) {
    super(sourceLoc)
  }
}
export class ArkReturnInst extends ArkResultInst {}
export class ArkYieldInst extends ArkResultInst {}

export class ArkCallInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public fnId: symbol,
    public argIds: symbol[],
    public name?: string,
  ) {
    super(sourceLoc)
  }
}

export class ArkInvokeInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public impls: ProgramImpls,
    public objId: symbol,
    public prop: string,
    public argIds: symbol[],
    public name?: string,
  ) {
    super(sourceLoc)
  }
}

export class ArkSetNamedLocInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public lexpId: symbol,
    public lexpIndex: number,
    public valId: symbol,
  ) {
    super(sourceLoc)
  }
}
export class ArkSetLocalInst extends ArkSetNamedLocInst {}
export class ArkSetCaptureInst extends ArkSetNamedLocInst {}

export class ArkSetPropertyInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public impls: ProgramImpls,
    public lexpId: symbol,
    public prop: string,
    public valId: symbol,
  ) {
    super(sourceLoc)
  }
}

export class ArkStructDeclInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public name: string,
    public memberNames: string[],
    public defaults: Map<string, symbol>,
  ) {
    super(sourceLoc)
  }
}

export class ArkEnumDeclInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public name: string,
    // For each variant, the names of its members (undefined for a unit
    // variant), and the ids of its members' defaults.
    public variants: [string, string[] | undefined, Map<string, symbol>][],
  ) {
    super(sourceLoc)
  }
}

export class ArkIsVariantInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public valId: symbol,
    public variant: string,
  ) {
    super(sourceLoc)
  }
}

export class ArkErrorInst extends ArkInst {
  constructor(sourceLoc: Interval | undefined, public message: string) {
    super(sourceLoc)
  }
}

export class ArkImplInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public impls: ProgramImpls,
    public descriptorId: symbol,
    public methods: Map<string, symbol>,
  ) {
    super(sourceLoc)
  }
}

export class ArkStructLiteralInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    // The id of the struct's descriptor, or undefined for an anonymous
    // struct.
    public descriptorId: symbol | undefined,
    public members: Map<string, symbol>,
  ) {
    super(sourceLoc)
  }
}

export class ArkListLiteralInst extends ArkInst {
  constructor(sourceLoc: Interval | undefined, public valIds: symbol[]) {
    super(sourceLoc)
  }
}

export class ArkMapLiteralInst extends ArkInst {
  constructor(sourceLoc: Interval | undefined, public map: Map<symbol, symbol>) {
    super(sourceLoc)
  }
}

class ArkNamedLocInst extends ArkInst {
  constructor(sourceLoc: Interval | undefined, public index: number, public name: string) {
    super(sourceLoc)
  }
}
export class ArkLocalInst extends ArkNamedLocInst {}
export class ArkCaptureInst extends ArkNamedLocInst {}

export class ArkPropertyInst extends ArkInst {
  constructor(
    sourceLoc: Interval | undefined,
    public impls: ProgramImpls,
    public objId: symbol,
    public prop: string,
  ) {
    super(sourceLoc)
  }
}

export function expToInsts(exp: ArkExp, externalSyms = globals, impls = new ProgramImpls()): ArkInsts {
  function ifElseBlock(
    sourceLoc: Interval | undefined,
    cond: ArkExp,
    thenExp: ArkExp,
    elseExp?: ArkExp,
    innerLoop?: ArkLoopBlockOpenInst,
    innerFn?: ArkFnBlockOpenInst,
  ): ArkInsts {
    const condInsts = doExpToInsts(cond, innerLoop, innerFn)
    const thenInsts = doExpToInsts(thenExp, innerLoop, innerFn)
    const ifOpenInst = new ArkIfBlockOpenInst(thenExp.sourceLoc, condInsts.id)
    if (elseExp === undefined) {
      // The value of an `if' without an `else' is always `void'.
      const voidInst = new ArkLiteralInst(thenExp.sourceLoc, ArkVoid())
      return ArkInsts.chain(condInsts, block(sourceLoc, ArkInsts.chain(thenInsts, voidInst), ifOpenInst))
    }
    // The `ArkElseBlockInst' instruction closes the `then' block and opens the
    // `else' block.
    const elseInsts = doExpToInsts(elseExp, innerLoop, innerFn)
    const elseInst = new ArkElseBlockInst(
      elseExp.sourceLoc,
      thenInsts.id,
      elseInsts.id,
    )
    elseInst.matchingOpen = ifOpenInst
    ifOpenInst.matchingClose = elseInst
    const elseBlockInsts = block(
      elseExp.sourceLoc,
      elseInsts,
      elseInst,
      new ArkElseBlockCloseInst(elseExp.sourceLoc, elseInsts.id),
    )
    return ArkInsts.chain(
      condInsts,
      ifOpenInst,
      thenInsts,
      elseBlockInsts,
      new ArkLetCopyInst(elseExp.sourceLoc, elseInst.id),
    )
  }

  function loopBlock(
    sourceLoc: Interval | undefined,
    localsDepth: number,
    bodyExp: ArkExp,
    innerFn?: ArkFnBlockOpenInst,
  ): ArkInsts {
    const loopInst = new ArkLoopBlockOpenInst(sourceLoc, localsDepth)
    const bodyInsts = doExpToInsts(bodyExp, loopInst, innerFn)
    return block(
      sourceLoc,
      bodyInsts,
      loopInst,
      new ArkLoopBlockCloseInst(loopInst.sourceLoc, bodyInsts.id),
    )
  }

  function doExpToInsts(
    exp: ArkExp,
    innerLoop?: ArkLoopBlockOpenInst,
    innerFn?: ArkFnBlockOpenInst,
    sym?: string,
  ): ArkInsts {
    if (exp instanceof ArkLiteral) {
      return ArkInsts.chain(new ArkLiteralInst(exp.sourceLoc, exp.val))
    } else if (exp instanceof ArkGlobal) {
      // FIXME: error if no value
      return ArkInsts.chain(new ArkGlobalInst(exp.sourceLoc, externalSyms.get(exp.name)!, exp.name))
    } else if (exp instanceof ArkLaunch) {
      const insts = doExpToInsts(exp.exp, innerLoop, innerFn)
      return block(
        exp.sourceLoc,
        insts,
        new ArkLaunchBlockOpenInst(exp.sourceLoc),
        new ArkLaunchBlockCloseInst(exp.sourceLoc, insts.id),
      )
    } else if (exp instanceof ArkAwait) {
      const insts = doExpToInsts(exp.exp, innerLoop, innerFn)
      return ArkInsts.chain(insts, new ArkAwaitInst(exp.sourceLoc, insts.id))
    } else if (exp instanceof ArkBreak) {
      const insts = doExpToInsts(exp.exp, innerLoop, innerFn)
      if (innerLoop === undefined) {
        /* c8 ignore next 2 */
        throw new Error('break outside loop')
      }
      return ArkInsts.chain(insts, new ArkBreakInst(exp.sourceLoc, insts.id, innerLoop))
    } else if (exp instanceof ArkContinue) {
      if (innerLoop === undefined) {
        /* c8 ignore next 2 */
        throw new Error('continue outside loop')
      }
      return ArkInsts.chain(new ArkContinueInst(exp.sourceLoc, innerLoop))
    } else if (exp instanceof ArkYield) {
      if (innerFn === undefined) {
        /* c8 ignore next 2 */
        throw new Error('yield may only be used in a generator')
      }
      const insts = doExpToInsts(exp.exp, innerLoop, innerFn)
      return ArkInsts.chain(insts, new ArkYieldInst(exp.sourceLoc, insts.id, innerFn))
    } else if (exp instanceof ArkReturn) {
      if (innerFn === undefined) {
        /* c8 ignore next 2 */
        throw new Error('return outside function')
      }
      const insts = doExpToInsts(exp.exp, innerLoop, innerFn)
      return ArkInsts.chain(insts, new ArkReturnInst(exp.sourceLoc, insts.id, innerFn))
    } else if (exp instanceof ArkTypeFn) {
      return doExpToInsts(exp.desugar(), innerLoop, innerFn, sym)
    } else if (exp instanceof ArkFn) {
      const Constructor = exp instanceof ArkGenerator
        ? ArkGeneratorBlockOpenInst
        : ArkFnBlockOpenInst
      const fnInst = new Constructor(
        exp.sourceLoc,
        [...exp.params, ...exp.hiddenParams.map((name) => new ArkTypedId(name, ArkAnyType))].map((p) => new ArkTypedId(p.name, p.type)),
        exp.returnType,
        exp.capturedVars,
        sym,
      )
      const bodyValueInsts = doExpToInsts(exp.body, innerLoop, fnInst)
      const bodyInsts = ArkInsts.chain(
        bodyValueInsts,
        new ArkReturnInst(exp.sourceLoc, bodyValueInsts.id, fnInst),
      )
      return block(
        exp.sourceLoc,
        bodyInsts,
        fnInst,
        new ArkFnBlockCloseInst(exp.sourceLoc, bodyInsts.id),
      )
    } else if (exp instanceof ArkCall) {
      const fnInsts = doExpToInsts(exp.fn, innerLoop, innerFn)
      const argInsts = exp.args.map((exp) => doExpToInsts(exp, innerLoop, innerFn))
      const argIds = argInsts.map((insts) => insts.id)
      return ArkInsts.chain(
        fnInsts,
        ...argInsts,
        new ArkCallInst(exp.fn.sourceLoc, fnInsts.id, argIds, (exp.fn instanceof ArkInstantiate ? exp.fn.ref : exp.fn).debug.name),
      )
    } else if (exp instanceof ArkInvoke) {
      const objInsts = doExpToInsts(exp.obj, innerLoop, innerFn)
      const args = [...exp.args, ...exp.typeArgs?.args.flat() ?? []]
      const argInsts = args.map((exp) => doExpToInsts(exp, innerLoop, innerFn))
      const argIds = argInsts.map((insts) => insts.id)
      return ArkInsts.chain(
        objInsts,
        ...argInsts,
        new ArkInvokeInst(exp.sourceLoc, impls, objInsts.id, exp.prop, argIds, `${exp.obj.debug.name}.${exp.prop}`),
      )
    } else if (exp instanceof ArkSet) {
      const insts = doExpToInsts(exp.exp, innerLoop, innerFn)
      if (exp.lexp instanceof ArkProperty) {
        const objInsts = doExpToInsts(exp.lexp.obj, innerLoop, innerFn)
        return ArkInsts.chain(
          objInsts,
          insts,
          new ArkSetPropertyInst(exp.lexp.sourceLoc, impls, objInsts.id, exp.lexp.prop, insts.id),
        )
      }
      let SetInst
      if (exp.lexp instanceof ArkLocal) {
        SetInst = ArkSetLocalInst
      } else if (exp.lexp instanceof ArkCapture) {
        SetInst = ArkSetCaptureInst
      } else {
        /* c8 ignore next 2 */
        throw new Error('bad ArkLvalue')
      }
      return ArkInsts.chain(
        insts,
        new SetInst(exp.sourceLoc, Symbol.for(exp.lexp.debug.name!), exp.lexp.index, insts.id),
      )
    } else if (exp instanceof ArkStructLiteral) {
      const insts: ArkInsts[] = []
      const valMap = new Map([...exp.members.entries()].map(
        ([prop, exp]) => {
          const valInsts = doExpToInsts(exp, innerLoop, innerFn)
          insts.push(valInsts)
          return [prop, valInsts.id]
        },
      ))
      let descriptorId: symbol | undefined
      if (exp.descriptor !== undefined) {
        const descriptorInsts = doExpToInsts(exp.descriptor, innerLoop, innerFn)
        insts.unshift(descriptorInsts)
        descriptorId = descriptorInsts.id
      }
      return ArkInsts.chain(...insts, new ArkStructLiteralInst(exp.sourceLoc, descriptorId, valMap))
    } else if (exp instanceof ArkImpl) {
      const descriptorInsts = doExpToInsts(exp.descriptor, innerLoop, innerFn)
      const insts: ArkInsts[] = [descriptorInsts]
      const methodIds = new Map([...exp.methods.entries()].map(
        ([name, method]) => {
          const methodInsts = doExpToInsts(method, innerLoop, innerFn, name)
          insts.push(methodInsts)
          return [name, methodInsts.id]
        },
      ))
      return ArkInsts.chain(...insts, new ArkImplInst(exp.sourceLoc, impls, descriptorInsts.id, methodIds))
    } else if (exp instanceof ArkStructDecl) {
      const insts: ArkInsts[] = []
      const defaultIds = new Map([...exp.defaults.entries()].map(
        ([prop, fn]) => {
          const fnInsts = doExpToInsts(fn, innerLoop, innerFn, `${exp.structType.name}.${prop}`)
          insts.push(fnInsts)
          return [prop, fnInsts.id]
        },
      ))
      return ArkInsts.chain(...insts, new ArkStructDeclInst(
        exp.sourceLoc,
        exp.structType.name,
        [...exp.structType.members.keys()],
        defaultIds,
      ))
    } else if (exp instanceof ArkEnumDecl) {
      const insts: ArkInsts[] = []
      const variants: [string, string[] | undefined, Map<string, symbol>][] = []
      for (const [name, variant] of exp.enumType.variants) {
        const defaults = exp.defaults.get(name) ?? new Map<string, ArkFn>()
        const defaultIds = new Map([...defaults.entries()].map(
          ([prop, fn]) => {
            const fnInsts = doExpToInsts(fn, innerLoop, innerFn, `${variant.name}.${prop}`)
            insts.push(fnInsts)
            return [prop, fnInsts.id]
          },
        ))
        variants.push([
          name,
          exp.enumType.unitVariants.has(name) ? undefined : [...variant.members.keys()],
          defaultIds,
        ])
      }
      return ArkInsts.chain(...insts, new ArkEnumDeclInst(exp.sourceLoc, exp.enumType.name, variants))
    } else if (exp instanceof ArkIsVariant) {
      const valInsts = doExpToInsts(exp.exp, innerLoop, innerFn)
      return ArkInsts.chain(valInsts, new ArkIsVariantInst(exp.sourceLoc, valInsts.id, exp.variant))
    } else if (exp instanceof ArkError) {
      return ArkInsts.chain(new ArkErrorInst(exp.sourceLoc, exp.message))
    } else if (exp instanceof ArkMatch || exp instanceof ArkIs || exp instanceof ArkInstantiate
      || exp instanceof ArkAssociatedFn) {
      return doExpToInsts(exp.desugar(), innerLoop, innerFn)
    } else if (exp instanceof ArkBareVariant) {
      return doExpToInsts(exp.resolved!, innerLoop, innerFn)
    } else if (exp instanceof ArkListLiteral) {
      const valInsts = exp.list.map((v) => doExpToInsts(v, innerLoop, innerFn))
      const valIds = valInsts.map((insts) => insts.id)
      return ArkInsts.chain(...valInsts, new ArkListLiteralInst(exp.sourceLoc, valIds))
    } else if (exp instanceof ArkMapLiteral) {
      const insts: ArkInsts[] = []
      const valMap = new Map([...exp.map.entries()].map(
        ([key, val]) => {
          const keyInsts = doExpToInsts(key, innerLoop, innerFn)
          const valInsts = doExpToInsts(val, innerLoop, innerFn)
          insts.push(keyInsts, valInsts)
          return [keyInsts.id, valInsts.id]
        },
      ))
      return ArkInsts.chain(...insts, new ArkMapLiteralInst(exp.sourceLoc, valMap))
    } else if (exp instanceof ArkLet) {
      const insts: (ArkInst | ArkInsts)[] = []
      const bvIds: symbol[] = []
      for (const bv of exp.boundVars) {
        const bvInsts = doExpToInsts(bv.init, innerLoop, innerFn, bv.location.name)
        insts.push(
          bvInsts,
          new ArkSetLocalInst(exp.sourceLoc, Symbol.for(bv.location.name), bv.index, bvInsts.id),
        )
        bvIds.push(bvInsts.id)
      }
      const bodyInsts = doExpToInsts(exp.body, innerLoop, innerFn)
      const blockInsts = ArkInsts.chain(...insts, bodyInsts)
      return block(
        exp.sourceLoc,
        blockInsts,
        new ArkLetBlockOpenInst(
          exp.sourceLoc,
          exp.boundVars.map((bv) => bv.location),
          bvIds,
          exp.keepVars,
        ),
        new ArkLetBlockCloseInst(exp.sourceLoc, blockInsts.id),
      )
    } else if (exp instanceof ArkTyped) {
      return doExpToInsts(exp.exp, innerLoop, innerFn, sym)
    } else if (exp instanceof ArkSequence) {
      if (exp.exps.length === 0) {
        return ArkInsts.chain(new ArkLiteralInst(exp.sourceLoc, ArkVoid()))
      }
      return ArkInsts.chain(...exp.exps.map((exp) => doExpToInsts(exp, innerLoop, innerFn)))
    } else if (exp instanceof ArkIf) {
      return ifElseBlock(exp.sourceLoc, exp.cond, exp.thenExp, exp.elseExp, innerLoop, innerFn)
    } else if (exp instanceof ArkAnd) {
      return ifElseBlock(
        exp.sourceLoc,
        exp.left,
        exp.right,
        new ArkLiteral(ArkBoolean(false)),
        innerLoop,
        innerFn,
      )
    } else if (exp instanceof ArkOr) {
      return ifElseBlock(
        exp.sourceLoc,
        exp.left,
        new ArkLiteral(ArkBoolean(true)),
        exp.right,
        innerLoop,
        innerFn,
      )
    } else if (exp instanceof ArkLoop) {
      return loopBlock(exp.sourceLoc, exp.localsDepth, exp.body, innerFn)
    } else if (exp instanceof ArkProperty) {
      const objInsts = doExpToInsts(exp.obj, innerLoop, innerFn)
      return ArkInsts.chain(objInsts, new ArkPropertyInst(exp.sourceLoc, impls, objInsts.id, exp.prop))
    } else if (exp instanceof ArkLocal) {
      return ArkInsts.chain(new ArkLocalInst(exp.sourceLoc, exp.index, exp.location.name))
    } else if (exp instanceof ArkCapture) {
      return ArkInsts.chain(new ArkCaptureInst(exp.sourceLoc, exp.index, exp.location.name))
    } else {
      /* c8 ignore next 2 */
      throw new Error('invalid ArkExp')
    }
  }

  return doExpToInsts(exp)
}

// `impls` holds the program's impls for built-in types: in interactive mode,
// they are shared by all the lines.
export function expToInst(exp: ArkExp, impls?: ProgramImpls): ArkInst {
  return expToInsts(exp, undefined, impls).first
}
