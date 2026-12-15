// Type-check ArkExps.
// © Reuben Thomas 2025
// Released under the MIT license.

import assert from 'assert'

import {type Interval} from 'ohm-js'

import {
  ArkAnd, ArkAwait, ArkBreak, ArkCall, type ArkExp, ArkFn, ArkIf,
  ArkInvoke, ArkLaunch, ArkLet, ArkListLiteral, ArkLoop, ArkMapLiteral,
  ArkStructLiteral, ArkOr, ArkReturn, ArkSequence, ArkSet, ArkYield, ArkProperty,
} from './code.js'
import {
  ArkBooleanTraitType,
} from './data.js'
import {
  typeName,
  type ArkType, ArkFnType, ArkUnknownType, ArkNonterminatingType, ArkAnyType,
  ArkSelfType, ArkStructType, ArkTraitType, ArkUnionType, ArkUndefinedType,
} from './type.js'
import {
  debug,
} from './util.js'
import {ArkCompilerError} from './error.js'

export function typeEquals(
  t1_: ArkType,
  t2_: ArkType,
  sourceLoc: Interval | undefined,
  selfType?: ArkType,
): boolean {
  const t1 = t1_ === ArkSelfType ? selfType : t1_
  const t2 = t2_ === ArkSelfType ? selfType : t2_
  if (t1 === undefined || t2 === undefined) {
    throw new ArkCompilerError('Self does not exist in this context', sourceLoc)
  }
  if (t1 === ArkUnknownType || t2 === ArkUnknownType) {
    return false // Unknown doesn't match anything
  }
  if (t1 === t2) {
    return true
  }
  if (t1 === ArkAnyType || t2 === ArkAnyType) {
    return true // Any matches anything
  }
  if (t1 instanceof ArkFnType && t2 instanceof ArkFnType) {
    if (!typeEquals(t1.returnType, t2.returnType, sourceLoc, selfType)) {
      return false
    }
    if (t1.params !== undefined && t2.params !== undefined) {
      if (t1.params.length !== t2.params.length) {
        return false
      }
      for (let i = 0; i < t1.params.length; i += 1) {
        if (!typeEquals(t1.params[i].type, t2.params[i].type, sourceLoc, selfType)) {
          return false
        }
      }
    }
    return true
  }
  if (t1 instanceof ArkUnionType && t2 instanceof ArkUnionType) {
    // Each union's members must all match some member of the other.
    const subset = (u1: ArkUnionType, u2: ArkUnionType) => [...u1.types].every(
      (ty1) => [...u2.types].some((ty2) => typeEquals(ty1, ty2, sourceLoc, selfType)),
    )
    return subset(t1, t2) && subset(t2, t1)
  }
  // All remaining cases are pairs of types that are not equal: two
  // different named types (struct, trait or special type, which are
  // compared by identity above), or two types of different kinds.
  assert(isKnownType(t1) && isKnownType(t2))
  return false
}

function isKnownType(ty: ArkType): boolean {
  return typeof ty === 'string' || ty instanceof ArkStructType
    || ty instanceof ArkTraitType || ty instanceof ArkFnType || ty instanceof ArkUnionType
}

export function typecheck(exp: ArkExp): ArkCompilerError[] {
  const errors: ArkCompilerError[] = []

  function safeTypeEquals(
    t1_: ArkType,
    t2_: ArkType,
    sourceLoc: Interval | undefined,
    selfType?: ArkType,
  ): boolean {
    try {
      return typeEquals(t1_, t2_, sourceLoc, selfType)
    } catch (e) {
      if (!(e instanceof ArkCompilerError)) {
        throw e
      }
      errors.push(e)
      return false
    }
  }

  function makeUnion(ty: ArkType, extraTy: ArkType, sourceLoc?: Interval): ArkType {
    assert(ty !== ArkSelfType && extraTy !== ArkSelfType)
    // T ∪ T = T
    if (ty === extraTy) {
      return ty
    }
    // Any ∪ T = Any
    if (ty === ArkAnyType || extraTy === ArkAnyType) {
      return ArkAnyType
    }
    // Unknown | Nonterminating ∪ T = T
    if (ty === ArkUnknownType || ty === ArkNonterminatingType) {
      return extraTy
    }
    if (extraTy === ArkUnknownType || extraTy === ArkNonterminatingType) {
      return ty
    }
    // Take union of two regular types
    if (!(ty instanceof ArkUnionType) && !(extraTy instanceof ArkUnionType)) {
      if (safeTypeEquals(ty, extraTy, sourceLoc)) {
        return ty
      }
      return new ArkUnionType(new Set([ty, extraTy]))
    }
    // Take union of Union type and non-Union type
    if (ty instanceof ArkUnionType && !(extraTy instanceof ArkUnionType)) {
      return new ArkUnionType(new Set([extraTy, ...ty.types]))
    }
    if (extraTy instanceof ArkUnionType && !(ty instanceof ArkUnionType)) {
      return new ArkUnionType(new Set([...extraTy.types, ty]))
    }
    // Take union of two Union types
    assert(ty instanceof ArkUnionType && extraTy instanceof ArkUnionType)
    return new ArkUnionType(new Set([...ty.types, ...extraTy.types]))
  }

  function checkArgsMatchParams(
    fnType: ArkType,
    args: ArkExp[],
    sourceLoc: Interval | undefined,
    selfType?: ArkType,
  ) {
    if (fnType === ArkAnyType) {
      return
    }
    if (!(fnType instanceof ArkFnType)) {
      errors.push(new ArkCompilerError('Invalid call', sourceLoc))
    } else if (fnType.params !== undefined) {
      const paramTypes = fnType.params
      if (paramTypes.length !== args.length) {
        errors.push(new ArkCompilerError(`Function with ${paramTypes.length} parameters passed ${args.length} arguments`, sourceLoc))
      }
      for (let i = 0; i < args.length; i += 1) {
        if (!safeTypeEquals(args[i].type, paramTypes[i].type, sourceLoc, selfType)) {
          errors.push(new ArkCompilerError(`Expecting ${typeName(paramTypes[i].type)} found ${typeName(args[i].type)}`, args[i].sourceLoc))
        }
      }
    }
  }

  function doTypecheck(exp: ArkExp) {
    if (exp instanceof ArkLaunch) {
      doTypecheck(exp.exp)
    } else if (exp instanceof ArkAwait) {
      doTypecheck(exp.exp)
    } else if (exp instanceof ArkBreak) {
      doTypecheck(exp.exp)
      exp.loop.type = makeUnion(exp.loop.type, exp.type, exp.sourceLoc)
    } else if (exp instanceof ArkYield) {
      doTypecheck(exp.exp)
      // FIXME: Type-check generators
      // if (!typeEquals_(exp.type, exp.fn.returnType, exp.sourceLoc)) {
      //   errors.push(new ArkCompilerError('Type of `yield\' expression does not match function return type'))
      // }
    } else if (exp instanceof ArkReturn) {
      doTypecheck(exp.exp)
      // FIXME: Type-check generators
      if (!exp.fn.type.isGenerator && !safeTypeEquals(exp.type, exp.fn.returnType, exp.sourceLoc)) {
        errors.push(new ArkCompilerError('Type of `return\' expression does not match function return type', exp.sourceLoc))
      }
    } else if (exp instanceof ArkFn) {
      doTypecheck(exp.body)
      if (exp.body.type !== ArkNonterminatingType
        && !safeTypeEquals(exp.returnType, exp.body.type, exp.sourceLoc)) {
        errors.push(new ArkCompilerError('Type of function body does not match function return type', exp.sourceLoc))
      }
    } else if (exp instanceof ArkCall) {
      doTypecheck(exp.fn)
      exp.args.map((a) => doTypecheck(a))
      checkArgsMatchParams(exp.fn.type, exp.args, exp.sourceLoc)
    } else if (exp instanceof ArkInvoke) {
      if (exp.type === ArkUndefinedType) {
        errors.push(new ArkCompilerError(`Invalid method \`${exp.prop}'`, exp.sourceLoc))
      }
      doTypecheck(exp.obj)
      exp.args.map((a) => doTypecheck(a))
      const objTy = exp.obj.type
      if (objTy !== ArkAnyType) { // Can't assume anything about Any values
        if (!(objTy instanceof ArkStructType || objTy instanceof ArkTraitType)) {
          errors.push(new ArkCompilerError('Invalid method invocation', exp.sourceLoc))
        } else {
          const method = objTy.getMethod(exp.prop)
          if (method === undefined) {
            errors.push(new ArkCompilerError(`Invalid method \`${exp.prop}'`, exp.sourceLoc))
          } else {
            checkArgsMatchParams(method.type, [exp.obj, ...exp.args], exp.sourceLoc, objTy)
          }
        }
      }
    } else if (exp instanceof ArkSet) {
      if (!safeTypeEquals(exp.lexp.type, exp.type, exp.sourceLoc)) {
        errors.push(new ArkCompilerError('Type error in assignment', exp.sourceLoc))
      }
    } else if (exp instanceof ArkStructLiteral) {
      for (const v of exp.members.values()) {
        doTypecheck(v)
      }
    } else if (exp instanceof ArkListLiteral) {
      for (const v of exp.list) {
        doTypecheck(v)
      }
    } else if (exp instanceof ArkMapLiteral) {
      for (const [k, v] of exp.map) {
        doTypecheck(k)
        doTypecheck(v)
      }
    } else if (exp instanceof ArkLet) {
      doTypecheck(exp.body)
      exp.boundVars.map((bv) => doTypecheck(bv.init))
    } else if (exp instanceof ArkSequence) {
      exp.exps.map(doTypecheck)
    } else if (exp instanceof ArkIf) {
      doTypecheck(exp.cond)
      if (!safeTypeEquals(exp.cond.type, ArkBooleanTraitType, exp.sourceLoc)) {
        errors.push(new ArkCompilerError('Condition of `if\' must be Bool', exp.sourceLoc))
      }
      doTypecheck(exp.thenExp)
      exp.type = exp.thenExp.type
      if (exp.elseExp !== undefined) {
        doTypecheck(exp.elseExp)
        exp.type = makeUnion(exp.type, exp.elseExp.type, exp.sourceLoc)
      }
    } else if (exp instanceof ArkAnd) {
      doTypecheck(exp.left)
      doTypecheck(exp.right)
      if (!safeTypeEquals(exp.left.type, ArkBooleanTraitType, exp.sourceLoc)
        || !safeTypeEquals(exp.right.type, ArkBooleanTraitType, exp.sourceLoc)) {
        errors.push(new ArkCompilerError('Arguments to `and\' must be Bool', exp.sourceLoc))
      }
    } else if (exp instanceof ArkOr) {
      doTypecheck(exp.left)
      doTypecheck(exp.right)
      if (!safeTypeEquals(exp.left.type, ArkBooleanTraitType, exp.sourceLoc)
        || !safeTypeEquals(exp.right.type, ArkBooleanTraitType, exp.sourceLoc)) {
        errors.push(new ArkCompilerError('Arguments to `or\' must be Bool', exp.sourceLoc))
      }
    } else if (exp instanceof ArkLoop) {
      doTypecheck(exp.body)
    } else if (exp instanceof ArkProperty) {
      doTypecheck(exp.obj)
      if (exp.type === ArkUndefinedType) {
        errors.push(new ArkCompilerError(`Invalid property \`${exp.prop}'`, exp.sourceLoc))
      }
    }
    assert(exp.type !== ArkUnknownType)
  }

  doTypecheck(exp)
  return errors
}
