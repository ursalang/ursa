// Type-check ArkExps.
// © Reuben Thomas 2025
// Released under the MIT license.

// Types are inferred with Hindley-Milner type inference. The algorithm
// is Algorithm W, implemented in the style of Algorithm J: rather than
// building and composing substitutions, type variables are mutable, and
// unification binds them in place. Let-generalization uses levels: each
// type variable records the let-nesting depth at which it was created, and
// variables whose level is deeper than that of a `let` are generalized when
// the `let` has been checked.
//
// Ursa's type system goes beyond HM in a few ways:
//
// * `Any` is a dynamic type: it unifies with every type, and a type
//   variable unified with `Any` becomes `Any`.
// * Method invocation is resolved using the type of the receiver. When the
//   receiver's type is not yet known, the invocation is deferred until the
//   enclosing `let` is generalized. At that point, if the method name
//   belongs to exactly one trait, the receiver is given that trait's type;
//   otherwise the result of the invocation is `Any`.
// * `return`, `break` and `continue` have type `Nonterminating`, which
//   unifies with every type without constraining it.
// * When the value of an `if` is used, its branches must have the same
//   type, and an `if` without an `else` has type `Union<T, Null>`. When
//   the value is discarded, the branches may have different types.

import {type Interval} from 'ohm-js'

import {
  ArkAnd, ArkAwait, ArkBreak, ArkCall, ArkContinue, type ArkExp, ArkFn, ArkGenerator,
  ArkGlobal, ArkIf, ArkInvoke, ArkLaunch, ArkLet, ArkListLiteral, ArkLiteral, ArkLoop,
  ArkMapLiteral, ArkNamedLoc, ArkStructLiteral, ArkOr, ArkReturn, ArkSequence, ArkSet,
  ArkYield, ArkProperty,
} from './code.js'
import {type Location} from './compiler-utils.js'
import {
  ArkBooleanTraitType, ArkNullTraitType, ArkStructBase, ArkStructTraitType, ArkTypedId,
  globalTypes,
} from './data.js'
import {
  typeName, prune,
  type ArkType, ArkFnType, ArkUnknownType, ArkNonterminatingType, ArkAnyType,
  ArkSelfType, ArkStructType, ArkTraitType, ArkUnionType, ArkTypeVar, type ArkMethodType,
} from './type.js'
import {ArkCompilerError} from './error.js'

// Structural type equality, without unification. Distinct type variables
// are different types.
export function typeEquals(
  t1_: ArkType,
  t2_: ArkType,
  sourceLoc: Interval | undefined,
  selfType?: ArkType,
): boolean {
  const t1 = prune(t1_) === ArkSelfType ? selfType : prune(t1_)
  const t2 = prune(t2_) === ArkSelfType ? selfType : prune(t2_)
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
  // compared by identity above), two different type variables, or two
  // types of different kinds.
  return false
}

// Types that unify with any type without constraining it.
function isDynamic(ty: ArkType): boolean {
  return ty === ArkAnyType || ty === ArkUnknownType
}

// Rebuild a type, replacing the types for which `f` returns a value.
function mapType(ty_: ArkType, f: (ty: ArkType) => ArkType | undefined): ArkType {
  const ty = prune(ty_)
  const mapped = f(ty)
  if (mapped !== undefined) {
    return mapped
  }
  if (ty instanceof ArkFnType) {
    return new ArkFnType(
      ty.isGenerator,
      ty.params?.map((p) => new ArkTypedId(p.name, mapType(p.type, f))),
      mapType(ty.returnType, f),
    )
  }
  if (ty instanceof ArkUnionType) {
    return new ArkUnionType(new Set([...ty.types].map((t) => mapType(t, f))))
  }
  return ty
}

// Call `f` on each unbound type variable in a type.
function forEachTypeVar(ty_: ArkType, f: (v: ArkTypeVar) => void) {
  const ty = prune(ty_)
  if (ty instanceof ArkTypeVar) {
    f(ty)
  } else if (ty instanceof ArkFnType) {
    ty.params?.forEach((p) => forEachTypeVar(p.type, f))
    forEachTypeVar(ty.returnType, f)
  } else if (ty instanceof ArkUnionType) {
    ty.types.forEach((t) => forEachTypeVar(t, f))
  }
}

// Substitute the type of the receiver for Self in a method type.
function substSelf(ty: ArkFnType, selfType: ArkType): ArkFnType {
  return mapType(ty, (t) => (t === ArkSelfType ? selfType : undefined)) as ArkFnType
}

// All the traits we know about, other than Struct, whose methods every
// type has.
function knownTraits(): Set<ArkTraitType> {
  const traits = new Set<ArkTraitType>()
  function addTrait(t: ArkTraitType) {
    if (t !== ArkStructTraitType && !traits.has(t)) {
      traits.add(t)
      t.superTraits.forEach(addTrait)
    }
  }
  for (const ty of globalTypes.values()) {
    if (ty instanceof ArkTraitType) {
      addTrait(ty)
    }
  }
  return traits
}

type Deferred = {
  exp: ArkInvoke | ArkProperty
  receiver: ArkType
  argTypes: ArkType[]
  result: ArkTypeVar
}

class TypeChecker {
  errors: ArkCompilerError[] = []

  // The current let-nesting depth.
  level = 0

  // Generalized variables of let-bound locations.
  schemes = new Map<Location, Set<ArkTypeVar>>()

  // The result type of each loop, and whether it has any `break`s.
  loops = new Map<ArkLoop, {type: ArkType, broken: boolean}>()

  // Method invocations and property accesses whose receiver's type is not
  // yet known.
  deferred: Deferred[] = []

  // Expressions and locations whose types must be resolved at the end.
  exps: ArkExp[] = []

  locations = new Set<Location>()

  traits = knownTraits()

  error(message: string, sourceLoc?: Interval) {
    this.errors.push(new ArkCompilerError(message, sourceLoc))
  }

  newVar(): ArkTypeVar {
    return new ArkTypeVar(this.level)
  }

  // Give a level to type variables made by the compiler, which have none.
  adopt(ty: ArkType, level: number) {
    forEachTypeVar(ty, (v) => {
      v.level ??= level
    })
  }

  // Check whether `v` occurs in `ty`, and lower the levels of the type
  // variables in `ty` to at most that of `v`, as `ty` is about to become
  // the instance of `v`.
  occursAndAdjustLevels(v: ArkTypeVar, ty: ArkType): boolean {
    let occurs = false
    forEachTypeVar(ty, (w) => {
      if (w === v) {
        occurs = true
      } else if (w.level === undefined || w.level > v.level!) {
        w.level = v.level
      }
    })
    return occurs
  }

  bindVar(v: ArkTypeVar, ty: ArkType): boolean {
    if (ty === ArkNonterminatingType) {
      return true // Nonterminating does not constrain v.
    }
    v.level ??= this.level
    if (this.occursAndAdjustLevels(v, ty)) {
      return false
    }
    v.instance = isDynamic(ty) ? ArkAnyType : ty
    return true
  }

  unify(t1_: ArkType, t2_: ArkType): boolean {
    const t1 = prune(t1_)
    const t2 = prune(t2_)
    if (t1 === t2) {
      return true
    }
    if (t1 instanceof ArkTypeVar) {
      return this.bindVar(t1, t2)
    }
    if (t2 instanceof ArkTypeVar) {
      return this.bindVar(t2, t1)
    }
    if (isDynamic(t1) || isDynamic(t2)
      || t1 === ArkNonterminatingType || t2 === ArkNonterminatingType) {
      return true
    }
    if (t1 instanceof ArkFnType && t2 instanceof ArkFnType) {
      let ok = this.unify(t1.returnType, t2.returnType)
      // Undefined parameters (a variadic function) match any parameters.
      if (t1.params !== undefined && t2.params !== undefined) {
        if (t1.params.length !== t2.params.length) {
          return false
        }
        for (let i = 0; i < t1.params.length; i += 1) {
          ok = this.unify(t1.params[i].type, t2.params[i].type) && ok
        }
      }
      return ok
    }
    if (t1 instanceof ArkUnionType && t2 instanceof ArkUnionType) {
      // FIXME: unify unions irrespective of the order of their members.
      const types1 = [...t1.types]
      const types2 = [...t2.types]
      if (types1.length !== types2.length) {
        return false
      }
      let ok = true
      for (let i = 0; i < types1.length; i += 1) {
        ok = this.unify(types1[i], types2[i]) && ok
      }
      return ok
    }
    return false
  }

  generalize(ty: ArkType, level: number): Set<ArkTypeVar> {
    const vars = new Set<ArkTypeVar>()
    forEachTypeVar(ty, (v) => {
      if (v.level === undefined || v.level > level) {
        vars.add(v)
      }
    })
    return vars
  }

  instantiate(ty: ArkType, vars: Set<ArkTypeVar>): ArkType {
    const fresh = new Map<ArkTypeVar, ArkTypeVar>()
    return mapType(ty, (t) => {
      if (t instanceof ArkTypeVar && vars.has(t)) {
        if (!fresh.has(t)) {
          fresh.set(t, this.newVar())
        }
        return fresh.get(t)
      }
      return undefined
    })
  }

  checkArgs(
    params: ArkTypedId[] | undefined,
    argTypes: ArkType[],
    args: ArkExp[],
    sourceLoc: Interval | undefined,
  ) {
    if (params === undefined) {
      return // Variadic function: nothing to check.
    }
    if (params.length !== args.length) {
      this.error(`Function with ${params.length} parameters passed ${args.length} arguments`, sourceLoc)
    }
    for (let i = 0; i < Math.min(params.length, args.length); i += 1) {
      if (!this.unify(argTypes[i], params[i].type)) {
        this.error(`Expecting ${typeName(params[i].type)} found ${typeName(argTypes[i])}`, args[i].sourceLoc)
      }
    }
  }

  applyMethod(
    method: ArkMethodType,
    exp: ArkInvoke,
    receiver: ArkType,
    argTypes: ArkType[],
  ): ArkType {
    const fnType = substSelf(method.type, receiver)
    this.checkArgs(fnType.params, [receiver, ...argTypes], [exp.obj, ...exp.args], exp.sourceLoc)
    return fnType.returnType
  }

  // Find the type of a method invocation, given the type of the receiver.
  invoke(exp: ArkInvoke, receiver_: ArkType, argTypes: ArkType[]): ArkType {
    const receiver = prune(receiver_)
    if (isDynamic(receiver) || receiver === ArkNonterminatingType) {
      return ArkAnyType // Can't assume anything about Any values
    }
    const universalMethod = ArkStructTraitType.getMethod(exp.prop)
    if (receiver instanceof ArkStructType || receiver instanceof ArkTraitType) {
      const method = receiver.getMethod(exp.prop)
      if (method === undefined) {
        this.error(`Invalid method \`${exp.prop}'`, exp.sourceLoc)
        return ArkAnyType
      }
      return this.applyMethod(method, exp, receiver, argTypes)
    }
    if (universalMethod !== undefined) {
      return this.applyMethod(universalMethod, exp, receiver, argTypes)
    }
    if (receiver instanceof ArkTypeVar) {
      const result = this.newVar()
      this.deferred.push({
        exp, receiver, argTypes, result,
      })
      return result
    }
    this.error('Invalid method invocation', exp.sourceLoc)
    return ArkAnyType
  }

  // Find the type of a property access, given the type of the object.
  property(exp: ArkProperty, objType_: ArkType): ArkType {
    const objType = prune(objType_)
    if (isDynamic(objType)) {
      return ArkAnyType
    }
    if (exp.obj instanceof ArkGlobal && exp.obj.val instanceof ArkStructBase) {
      const member = exp.obj.val.members.get(exp.prop)
      if (member === undefined) {
        this.error(`Invalid property \`${exp.prop}'`, exp.sourceLoc)
        return ArkAnyType
      }
      return member.type
    }
    if (objType instanceof ArkStructType) {
      const member = objType.members.get(exp.prop)
      if (member === undefined) {
        this.error(`Invalid property \`${exp.prop}'`, exp.sourceLoc)
        return ArkAnyType
      }
      return member.type
    }
    if (objType instanceof ArkTypeVar) {
      const result = this.newVar()
      this.deferred.push({
        exp, receiver: objType, argTypes: [], result,
      })
      return result
    }
    return ArkAnyType
  }

  resolveDeferred(d: Deferred, receiver: ArkType) {
    const ty = d.exp instanceof ArkInvoke
      ? this.invoke(d.exp, receiver, d.argTypes)
      : this.property(d.exp, receiver)
    if (!this.unify(d.result, ty)) {
      this.error(`Expecting ${typeName(d.result)} found ${typeName(ty)}`, d.exp.sourceLoc)
    }
  }

  // Infer the type of an eligible deferred invocation's receiver from a
  // method name belonging to only one trait. Return true if successful.
  inferReceiverFromMethodName(eligible: (d: Deferred) => boolean): boolean {
    for (const d of this.deferred) {
      if (d.exp instanceof ArkInvoke && eligible(d)) {
        const prop = d.exp.prop
        const traits = [...this.traits].filter((t) => t.methods.has(prop))
        if (traits.length === 1) {
          this.unify(d.receiver, traits[0])
          return true
        }
      }
    }
    return false
  }

  // Resolve deferred invocations and property accesses whose receiver's
  // type variable is deeper than `level`, or all of them if `level` is
  // undefined.
  resolveAllDeferred(level?: number) {
    const eligible = (d: Deferred) => {
      const receiver = prune(d.receiver)
      return !(receiver instanceof ArkTypeVar) || level === undefined
        || receiver.level === undefined || receiver.level > level
    }
    for (;;) {
      // Resolve those whose receiver's type is now known.
      let progress = false
      for (const d of [...this.deferred]) {
        const receiver = prune(d.receiver)
        if (!(receiver instanceof ArkTypeVar)) {
          this.deferred.splice(this.deferred.indexOf(d), 1)
          this.resolveDeferred(d, receiver)
          progress = true
        }
      }
      if (progress) {
        continue
      }
      if (!this.inferReceiverFromMethodName(eligible)) {
        break
      }
    }
    // Give up on the rest: their type is Any.
    for (const d of [...this.deferred]) {
      if (eligible(d)) {
        this.deferred.splice(this.deferred.indexOf(d), 1)
        if (d.exp instanceof ArkInvoke) {
          const prop = d.exp.prop
          if ([...this.traits].every((t) => !t.methods.has(prop))) {
            this.error(`Invalid method \`${prop}'`, d.exp.sourceLoc)
          }
        }
        this.unify(d.result, ArkAnyType)
      }
    }
  }

  // Infer the type of `exp`. `used` is false when the value of `exp` is
  // discarded, as for a statement in the middle of a sequence.
  infer(exp: ArkExp, used = true): ArkType {
    const ty = this.doInfer(exp, used)
    exp.type = ty
    this.exps.push(exp)
    return ty
  }

  doInfer(exp: ArkExp, used: boolean): ArkType {
    if (exp instanceof ArkLiteral || exp instanceof ArkGlobal) {
      return exp.type
    } else if (exp instanceof ArkNamedLoc) {
      const location = exp.location
      this.locations.add(location)
      const scheme = this.schemes.get(location)
      return scheme === undefined ? location.type : this.instantiate(location.type, scheme)
    } else if (exp instanceof ArkLaunch) {
      return this.infer(exp.exp) // FIXME: should be Operation<T>
    } else if (exp instanceof ArkAwait) {
      return this.infer(exp.exp) // FIXME: should be T where exp is Operation<T>
    } else if (exp instanceof ArkBreak) {
      const ty = this.infer(exp.exp)
      const loop = this.loops.get(exp.loop)
      if (loop !== undefined) {
        loop.broken = true
        if (!this.unify(loop.type, ty)) {
          this.error(`Type of \`break' expression ${typeName(ty)} does not match other \`break's (${typeName(loop.type)})`, exp.sourceLoc)
        }
      }
      return ArkNonterminatingType
    } else if (exp instanceof ArkContinue) {
      return ArkNonterminatingType
    } else if (exp instanceof ArkYield) {
      const ty = this.infer(exp.exp)
      // A generator whose return type is a union may yield any member of it.
      // FIXME: give generators proper types.
      const returnType = prune(exp.fn.returnType)
      const isMember = returnType instanceof ArkUnionType
        && [...returnType.types].some((t) => typeEquals(t, ty, exp.sourceLoc))
      if (!isMember && !this.unify(ty, returnType)) {
        this.error('Type of `yield\' expression does not match generator return type', exp.sourceLoc)
      }
      return ArkAnyType // FIXME: the type of the value passed to the generator
    } else if (exp instanceof ArkReturn) {
      const ty = this.infer(exp.exp)
      // FIXME: Type-check generators
      if (!(exp.fn instanceof ArkGenerator) && !this.unify(ty, exp.fn.returnType)) {
        this.error('Type of `return\' expression does not match function return type', exp.sourceLoc)
      }
      return ArkNonterminatingType
    } else if (exp instanceof ArkFn) {
      this.adopt(exp.type, this.level)
      // A generator's body's value is not returned.
      const bodyType = this.infer(exp.body, !(exp instanceof ArkGenerator))
      if (!(exp instanceof ArkGenerator) && prune(bodyType) !== ArkNonterminatingType
        && !this.unify(exp.returnType, bodyType)) {
        this.error('Type of function body does not match function return type', exp.sourceLoc)
      }
      return exp.type
    } else if (exp instanceof ArkCall) {
      const fnType = prune(this.infer(exp.fn))
      const argTypes = exp.args.map((a) => this.infer(a))
      if (isDynamic(fnType) || fnType === ArkNonterminatingType) {
        return ArkAnyType
      } else if (fnType instanceof ArkFnType) {
        this.checkArgs(fnType.params, argTypes, exp.args, exp.sourceLoc)
        return fnType.returnType
      } else if (fnType instanceof ArkTypeVar) {
        const returnType = this.newVar()
        this.unify(fnType, new ArkFnType(
          false,
          argTypes.map((ty, i) => new ArkTypedId(`arg${i}`, ty)),
          returnType,
        ))
        return returnType
      }
      this.error('Invalid call', exp.sourceLoc)
      return ArkAnyType
    } else if (exp instanceof ArkInvoke) {
      const objType = this.infer(exp.obj)
      const argTypes = exp.args.map((a) => this.infer(a))
      return this.invoke(exp, objType, argTypes)
    } else if (exp instanceof ArkProperty) {
      return this.property(exp, this.infer(exp.obj))
    } else if (exp instanceof ArkSet) {
      const lvalType = this.infer(exp.lexp)
      const ty = this.infer(exp.exp)
      if (!this.unify(lvalType, ty)) {
        this.error('Type error in assignment', exp.sourceLoc)
      }
      return ty
    } else if (exp instanceof ArkStructLiteral) {
      for (const v of exp.members.values()) {
        this.infer(v)
      }
      return exp.type
    } else if (exp instanceof ArkListLiteral) {
      for (const v of exp.list) {
        this.infer(v)
      }
      return exp.type
    } else if (exp instanceof ArkMapLiteral) {
      for (const [k, v] of exp.map) {
        this.infer(k)
        this.infer(v)
      }
      return exp.type
    } else if (exp instanceof ArkLet) {
      const outerLevel = this.level
      this.level += 1
      for (const bv of exp.boundVars) {
        this.locations.add(bv.location)
        this.adopt(bv.location.type, this.level)
      }
      for (const bv of exp.boundVars) {
        const ty = this.infer(bv.init)
        if (!this.unify(bv.location.type, ty)) {
          this.error(`Type of \`${bv.location.name}' does not match its uses`, bv.init.sourceLoc)
        }
      }
      this.resolveAllDeferred(outerLevel)
      for (const bv of exp.boundVars) {
        // Generalize only immutable bindings of functions (the "value
        // restriction"); lower the levels of the type variables of other
        // bindings so that they are not generalized by an outer `let`.
        if (!bv.location.isVar && bv.init instanceof ArkFn) {
          this.schemes.set(bv.location, this.generalize(bv.location.type, outerLevel))
        } else {
          forEachTypeVar(bv.location.type, (v) => {
            if (v.level === undefined || v.level > outerLevel) {
              v.level = outerLevel
            }
          })
        }
      }
      this.level = outerLevel
      return this.infer(exp.body, used)
    } else if (exp instanceof ArkSequence) {
      const types = exp.exps.map((e, i) => this.infer(e, used && i === exp.exps.length - 1))
      return types.length === 0 ? ArkNullTraitType : types[types.length - 1]
    } else if (exp instanceof ArkIf) {
      const condType = this.infer(exp.cond)
      if (!this.unify(condType, ArkBooleanTraitType)) {
        this.error('Condition of `if\' must be Bool', exp.sourceLoc)
      }
      const thenType = this.infer(exp.thenExp, used)
      if (exp.elseExp === undefined) {
        if (!used) {
          return ArkNullTraitType
        }
        const ty = prune(thenType)
        if (ty === ArkNonterminatingType || ty === ArkNullTraitType) {
          return ArkNullTraitType
        }
        if (ty === ArkAnyType) {
          return ArkAnyType
        }
        return new ArkUnionType(new Set([thenType, ArkNullTraitType]))
      }
      const elseType = this.infer(exp.elseExp, used)
      if (prune(thenType) === ArkNonterminatingType) {
        return elseType
      }
      if (prune(elseType) === ArkNonterminatingType) {
        return thenType
      }
      // When the value of the `if' is discarded, as in imperative code, its
      // branches may have different types.
      if (!used) {
        return typeEquals(thenType, elseType, exp.sourceLoc)
          ? thenType
          : new ArkUnionType(new Set([thenType, elseType]))
      }
      if (!this.unify(thenType, elseType)) {
        this.error(`Branches of \`if' have different types: ${typeName(thenType)} and ${typeName(elseType)}`, exp.sourceLoc)
      }
      return thenType
    } else if (exp instanceof ArkAnd || exp instanceof ArkOr) {
      const leftType = this.infer(exp.left)
      const rightType = this.infer(exp.right)
      if (!this.unify(leftType, ArkBooleanTraitType)
        || !this.unify(rightType, ArkBooleanTraitType)) {
        const op = exp instanceof ArkAnd ? 'and' : 'or'
        this.error(`Arguments to \`${op}' must be Bool`, exp.sourceLoc)
      }
      return ArkBooleanTraitType
    } else if (exp instanceof ArkLoop) {
      const loop = {type: this.newVar() as ArkType, broken: false}
      this.loops.set(exp, loop)
      this.infer(exp.body, false)
      return loop.broken ? loop.type : ArkNonterminatingType
    }
    return exp.type
  }

  // Replace type variables by the types they stand for, and unbound type
  // variables by Any, in the types of every expression and location.
  resolveTypes() {
    const resolve = (ty: ArkType) => mapType(
      ty,
      (t) => (t instanceof ArkTypeVar ? ArkAnyType : undefined),
    )
    const resolveParams = (params: ArkTypedId[] | undefined) => {
      params?.forEach((p) => {
        p.type = resolve(p.type)
      })
    }
    for (const exp of this.exps) {
      if (exp instanceof ArkFn) {
        resolveParams(exp.params)
        exp.returnType = resolve(exp.returnType)
      }
      exp.type = resolve(exp.type)
    }
    for (const location of this.locations) {
      location.type = resolve(location.type)
    }
  }
}

export function typecheck(exp: ArkExp): ArkCompilerError[] {
  const checker = new TypeChecker()
  checker.infer(exp)
  checker.resolveAllDeferred()
  checker.resolveTypes()
  return checker.errors
}
