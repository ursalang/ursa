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
//   belongs to exactly one trait, or to exactly one whose method fits the
//   types of the arguments and result, the receiver is given that trait's
//   type; otherwise the result of the invocation is `Any`.
// * A number literal is a `Num`, unless it is used where a `Float`, or a number
//   of a fixed size such as an `Int32`, is wanted, such as an operand of an
//   operator whose other operand is one. It is an error if it does not fit. The
//   same goes for arithmetic on literals, such as `-1` or `1 / 3`. No other
//   value is converted from one type of number to another.
// * `return`, `break` and `continue` have type `Nonterminating`, which
//   unifies with every type without constraining it.
// * When the value of an `if` is used, its branches must have the same
//   type. When it is discarded, they may have different types, and the
//   `if' has type `Void`. An `if` without an `else` always has type `Void`:
//   its branch's value is discarded.
// * Generic types such as `List<T>` and `Map<K, V>` are instantiated
//   types: a generic base type with a type environment that maps its type
//   parameters to type arguments. When a method of an instantiated type is
//   used, its type parameters are replaced by their arguments. A generic
//   type with no type arguments, such as the type of a list made at run
//   time, has `Any` for each of them.
// * The elements of a list literal, and the keys and the values of a map
//   literal, must all have the same type; if they do not, that type is
//   `Any`.
// * Unless the checker is in relaxed mode, a statement may not have a value: its
//   type must be `Void`. A value is discarded with `let _ = ...`. The value of an
//   `if` or `match` used as a statement is an exception.
// * Unless the checker is in relaxed mode, no expression whose value is
//   used may have a type that involves `Any`, or a type that cannot be
//   inferred. Function types are not checked, as the results of calls
//   are; so a function may accept arguments of any type. Type variables of polymorphic functions
//   that remain unbound are not errors.
// * Structs are compared by identity (nominally). A struct member may be
//   assigned only if it is declared `var`.
//   When the type of an object whose property is used is not yet known, it
//   is inferred to be the declared struct in scope that has a member of
//   that name, if there is exactly one.
// * A type parameter may have a trait bound, as in `fn<T: Num>`. A type
//   variable with bounds may only be bound to a type that implements its
//   bounds' traits, and methods of those traits may be invoked on values of
//   its type. When two type variables are unified, their bounds are
//   combined.
// * In the body of the declaration that it belongs to, a type parameter is
//   rigid: it is an unknown type, equal only to itself, that has only the
//   methods of its bounds. Where a generic function is used, its type
//   parameters are replaced by ordinary type variables.

import {type Interval} from 'ohm-js'

import {
  ArkAnd, ArkAwait, type ArkBoundVar, ArkBreak, ArkCall, ArkContinue, type ArkExp, ArkFn, ArkGenerator,
  ArkGlobal, ArkIf, ArkInvoke, ArkLaunch, ArkLet, ArkListLiteral, ArkLiteral, ArkLoop,
  ArkMapLiteral, ArkNamedLoc, ArkStructLiteral, ArkImaginary, ArkStructDecl, ArkStructDefault, ArkImpl, ArkOr,
  ArkEnumDecl, ArkVariantRef, ArkIsVariant, ArkError, ArkMatch, type ArkMatchArm, type ArkPattern, ArkIs, ArkVariantMember, ArkBareVariant, ArkAssociatedFn, type ArkTypeArgs, ArkTypeFn, ArkInstantiate, ArkTyped, innerFn,
  ArkReturn, ArkSequence, ArkSet, ArkYield, ArkProperty,
} from './code.js'
import {type Location} from './compiler-utils.js'
import {
  ArkBooleanTraitType, ArkFloat, ArkFloat32TraitType, ArkFloat32Val, ArkFloatTraitType, ArkIntVal, ArkListTraitType, ArkMapTraitType,
  ArkNumber, ArkNumberTraitType, ArkNumberVal, type ArkVal, ArkVoidTraitType, sizedTypes,
  ArkOperationTraitType, ArkStructTraitType, implementableTraits, ArkTypedId, ArkStepType, globalTypes, associatedFnName,
} from './data.js'
import {
  typeName, prune, isGeneric, type ArkTypeAlias, type SavedTypeVar, undoTypeVars,
  type ArkType, ArkFnType, ArkUnknownType, ArkNonterminatingType, ArkAnyType,
  ArkSelfType, ArkStructType, type BuiltinImpls, hasTraitFunction, implsFor, boundTrait, isReified, type Impl, ArkTraitType, ArkTypeVar, type ArkMethodType,
  ArkInstantiatedType, ArkMemberType, ArkEnumType,
} from './type.js'
import {ArkCompilerError, ArkNativeError} from './error.js'
import {
  type Exact, exactOps, exactToFloat32, exactToNumber,
} from './exact.js'
import {type Session} from './session.js'
import {checkInt, type IntName, isIntName} from './sized.js'

// Whether a function type is that of a generator's step, fn(T): Step<T, R>.
function isGenType(ty: ArkFnType): boolean {
  const returnType = prune(ty.returnType)
  return ty.params?.length === 1 && returnType instanceof ArkInstantiatedType
    && returnType.baseType === ArkStepType
}

// The corresponding type arguments of two instances of the same generic
// type.
function typeArgumentPairs(
  t1: ArkInstantiatedType,
  t2: ArkInstantiatedType,
): [ArkType, ArkType][] {
  const pairs: [ArkType, ArkType][] = []
  for (const [param, ty] of t1.typeArguments) {
    pairs.push([ty, t2.typeArguments.get(param)!])
  }
  return pairs
}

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
  if (t1 instanceof ArkInstantiatedType && t2 instanceof ArkInstantiatedType) {
    if (t1.baseType !== t2.baseType) {
      return false
    }
    return typeArgumentPairs(t1, t2).every(
      ([ty1, ty2]) => typeEquals(ty1, ty2, sourceLoc, selfType),
    )
  }
  // A generic type without type arguments matches any instance of it.
  if (t1 instanceof ArkInstantiatedType && t1.baseType === t2) {
    return true
  }
  if (t2 instanceof ArkInstantiatedType && t2.baseType === t1) {
    return true
  }
  // All remaining cases are pairs of types that are not equal: two
  // different named types (struct, trait or special type, which are
  // compared by identity above), two different type variables, or two
  // types of different kinds.
  return false
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function isWithin(inner: Interval, outer: Interval): boolean {
  return inner.startIdx >= outer.startIdx && inner.endIdx <= outer.endIdx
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
  let res: ArkFnType | ArkInstantiatedType
  if (ty instanceof ArkFnType) {
    res = new ArkFnType(
      ty.params?.map((p) => new ArkTypedId(p.name, mapType(p.type, f))),
      mapType(ty.returnType, f),
      // Keep the type parameters that are still type variables.
      ty.typeParameters.map((p) => prune(mapType(p, f)))
        .filter((p) => p instanceof ArkTypeVar),
    )
  } else if (ty instanceof ArkInstantiatedType) {
    res = new ArkInstantiatedType(
      ty.baseType,
      [...ty.typeArguments.values()].map((t) => mapType(t, f)),
    )
  } else {
    return ty
  }
  if (ty.alias !== undefined) {
    res.alias = {name: ty.alias.name, args: ty.alias.args.map((t) => mapType(t, f))}
  }
  return res
}

// Call `f` on each unbound type variable in a type, including those in the
// bounds of the type variables.
function forEachTypeVar(
  ty_: ArkType,
  f: (v: ArkTypeVar) => void,
  seen = new Set<ArkTypeVar>(),
) {
  const ty = prune(ty_)
  if (ty instanceof ArkTypeVar) {
    if (!seen.has(ty)) {
      seen.add(ty)
      f(ty)
      ty.bounds.forEach((b) => forEachTypeVar(b, f, seen))
    }
  } else if (ty instanceof ArkFnType) {
    ty.params?.forEach((p) => forEachTypeVar(p.type, f, seen))
    forEachTypeVar(ty.returnType, f, seen)
  } else if (ty instanceof ArkInstantiatedType) {
    ty.typeArguments.forEach((t) => forEachTypeVar(t, f, seen))
  }
}

// Whether a type mentions Self.
export function mentionsSelf(ty: ArkType): boolean {
  let found = false
  mapType(ty, (t) => {
    found ||= t === ArkSelfType || (t instanceof ArkTypeVar && t.isSelf)
    return undefined
  })
  return found
}

// The type environment of a struct or trait type: the arguments of its type
// parameters. A generic type without type arguments has Any for each.
function typeEnvironment(ty: ArkType): Map<ArkTypeVar, ArkType> {
  if (ty instanceof ArkInstantiatedType) {
    return ty.typeArguments
  }
  if (isGeneric(ty)) {
    return new Map(ty.typeParameters.map((p) => [p, ArkAnyType]))
  }
  return new Map()
}

// Substitute types for type variables in a type.
export function substitute(ty: ArkType, env: Map<ArkTypeVar, ArkType>): ArkType {
  return mapType(ty, (t) => (t instanceof ArkTypeVar ? env.get(t) : undefined))
}

// The type that a use of an alias stands for, given the type of the alias. Type
// arguments that are not given, either to the alias or in its type, are to be
// inferred, separately for each use.
export function expandAlias(alias: ArkTypeAlias, aliasType: ArkType, typeArgs?: ArkType[]): ArkType {
  const args = typeArgs ?? alias.typeParameters.map((p) => new ArkTypeVar(undefined, p.name))
  const env = new Map(alias.typeParameters.map((p, i) => [p, args[i]]))
  // Type arguments that are not given must still satisfy the alias's bounds.
  if (typeArgs === undefined) {
    alias.typeParameters.forEach((p, i) => {
      (args[i] as ArkTypeVar).bounds = p.bounds.map((b) => substitute(b, env))
    })
  }
  const ty = mapType(aliasType, (t) => {
    if (t instanceof ArkTypeVar && !t.isRigid && !env.has(t)) {
      env.set(t, new ArkTypeVar(undefined, t.name))
    }
    return t instanceof ArkTypeVar ? env.get(t) : undefined
  })
  // Other types are shared by all their uses, so cannot record the alias.
  // A type parameter may stand for a type that has its own.
  if ((ty instanceof ArkFnType || ty instanceof ArkInstantiatedType) && !args.includes(ty)) {
    ty.alias = {name: alias.name, args}
  }
  return ty
}

// Substitute the type of the receiver for Self, and the types given by `env`
// (by default, the receiver's type arguments) for type parameters, in the
// type of a method or member.
function substSelf<T extends ArkType>(ty: T, selfType: ArkType, env = typeEnvironment(selfType)): T {
  return mapType(ty, (t) => {
    if (t === ArkSelfType || (t instanceof ArkTypeVar && t.isSelf)) {
      return selfType
    }
    return t instanceof ArkTypeVar ? env.get(t) : undefined
  }) as T
}

// The type that has a type's methods and impls: for an instance of a generic
// type, the generic type.
function baseType(ty: ArkType): ArkType {
  return ty instanceof ArkInstantiatedType ? ty.baseType : ty
}

// The type environment in which to use an impl on a receiver: the
// receiver's type arguments for the impl's type parameters, and, if the impl
// is of a generic trait, its arguments for the trait's type parameters.
function implEnvironment(impl: Impl, receiver: ArkType, trait?: ArkTraitType): Map<ArkTypeVar, ArkType> {
  const args = [...typeEnvironment(receiver).values()]
  const env = new Map(impl.typeParameters.map((p, i) => [p, args[i]]))
  const traitEnv = impl.traitArgs.map(
    (arg, i): [ArkTypeVar, ArkType] => [trait!.typeParameters[i], substitute(arg, env)],
  )
  return new Map([...env, ...traitEnv])
}

// A method of a type, with the type environment in which to use it, and the
// impl that gives it, if any.
type FoundMethod = {
  method: ArkMethodType
  env: Map<ArkTypeVar, ArkType>
  impl?: Impl
}

// Find a method of a type: a method of a trait that it implements, a method
// of a built-in type, or an inherent method of a struct.
function findMethod(receiver: ArkType, name: string, builtinImpls: BuiltinImpls): FoundMethod | undefined {
  const base = baseType(receiver)
  for (const [trait, impl] of implsFor(base, builtinImpls)) {
    const method = trait.methods.get(name)
    if (method !== undefined) {
      return {method, env: implEnvironment(impl, receiver, trait), impl}
    }
  }
  if (base instanceof ArkTraitType) {
    const method = base.getMethod(name)
    return method && {method, env: typeEnvironment(receiver)}
  }
  if (base instanceof ArkStructType) {
    const method = base.methods.get(name)
    // The methods of a built-in enum do not come from an impl.
    const impl = base.methodImpls.get(name)
    const env = impl === undefined ? typeEnvironment(receiver) : implEnvironment(impl, receiver)
    return method && {method, env, impl}
  }
  return undefined
}

// Whether a type is a type variable that may be bound.
function isBindable(ty: ArkType): ty is ArkTypeVar {
  return ty instanceof ArkTypeVar && !ty.isRigid
}

// Whether a type is a type variable about which nothing is known yet.
function isUnknown(ty: ArkType): ty is ArkTypeVar {
  return isBindable(ty) && ty.bounds.length === 0
}

// Whether a type is a type parameter, in the body of its declaration.
function isRigid(ty: ArkType): ty is ArkTypeVar {
  return ty instanceof ArkTypeVar && ty.isRigid
}

const globalTypeSet = new Set([...globalTypes.values(), ArkStructTraitType])

// Whether a type is a user-defined trait, used as the type of a value.
function isTraitValueType(ty: ArkType): boolean {
  const base = baseType(ty)
  return base instanceof ArkTraitType && !globalTypeSet.has(base)
}

// Whether a type is or contains one to which values may be converted: a
// user-defined trait. The types of functions' parameters and results do not
// count, as functions are not converted.
function mentionsTrait(ty_: ArkType): boolean {
  const ty = prune(ty_)
  const args = ty instanceof ArkInstantiatedType ? [...ty.typeArguments.values()] : []
  return isTraitValueType(ty) || args.some(mentionsTrait)
}

// If a type is a type of number other than Num, or a type parameter that can only
// stand for one, that type. It is the type of literals used where it is wanted.
function literalType(ty_: ArkType): ArkType | undefined {
  const ty = prune(ty_)
  if (ty === ArkFloatTraitType || sizedTypes.has(ty)) {
    return ty
  }
  return ty instanceof ArkTypeVar ? firstLiteralType(ty.bounds) : undefined
}

function firstLiteralType(types: ArkType[]): ArkType | undefined {
  return types.map(literalType).find((ty) => ty !== undefined)
}

// Whether a type is or contains such a type.
function mentionsLiteralType(ty_: ArkType): boolean {
  const ty = prune(ty_)
  const args = ty instanceof ArkInstantiatedType ? [...ty.typeArguments.values()] : []
  return literalType(ty) !== undefined || args.some(mentionsLiteralType)
}

const arithmeticMethods = new Set(['pos', 'neg', 'add', 'sub', 'mul', 'div', 'mod', 'exp'])

// The part of an expression that gives its value.
function resultPart(exp: ArkExp): ArkExp {
  if (exp instanceof ArkLet) {
    return exp.body
  }
  return exp instanceof ArkSequence ? exp.exps.at(-1) ?? exp : exp
}

// Whether an expression is a number literal, or arithmetic on them, so may be of
// another type of number instead of a Num.
function isLiteralNumber(exp: ArkExp): boolean {
  const part = resultPart(exp)
  if (part !== exp) {
    return isLiteralNumber(part)
  }
  if (exp instanceof ArkInvoke) {
    return arithmeticMethods.has(exp.prop) && [exp.obj, ...exp.args].every(isLiteralNumber)
  }
  return exp instanceof ArkLiteral && exp.val instanceof ArkNumberVal
}

// The exact value of an expression for which `isLiteralNumber' is true, or undefined
// if it does something else first.
function literalValue(exp: ArkExp): Exact | undefined {
  if (exp instanceof ArkInvoke) {
    const operands = [exp.obj, ...exp.args].map(literalValue)
    if (operands.includes(undefined)) {
      return undefined
    }
    const [x, y] = operands as Exact[]
    switch (exp.prop) {
      case 'pos':
        return x
      case 'neg':
        return exactOps.sub(0n, x)
      default:
        return exactOps[exp.prop](x, y)
    }
  }
  return exp instanceof ArkLiteral ? (exp.val as ArkNumberVal).val : undefined
}

// Convert the value of a literal to a type given by `literalType'.
function convertNumber(val: Exact, type: ArkType): ArkVal {
  if (type === ArkFloatTraitType) {
    return ArkFloat(exactToNumber(val))
  }
  if (type === ArkFloat32TraitType) {
    const res = exactToFloat32(val)
    if (!Number.isFinite(res)) {
      throw new ArkNativeError(`${val} does not fit in Float32`)
    }
    return new ArkFloat32Val(res)
  }
  const name = (type as ArkTraitType).name as IntName
  return new ArkIntVal(name, checkInt(val, name))
}

// The type of the parts of a complex number, given its type, or undefined if it
// is another type.
function complexPart(ty_: ArkType): ArkType | undefined {
  const ty = prune(ty_)
  return ty instanceof ArkInstantiatedType && ty.baseType instanceof ArkStructType && ty.baseType.isComplex
    ? prune([...ty.typeArguments.values()][0])
    : undefined
}

// Whether a type is or contains that of complex numbers, which is the type of
// literals used where it is wanted.
function mentionsComplex(ty_: ArkType): boolean {
  const ty = prune(ty_)
  const args = ty instanceof ArkInstantiatedType ? [...ty.typeArguments.values()] : []
  return complexPart(ty) !== undefined || args.some(mentionsComplex)
}

const complexMethods = new Set(['pos', 'neg', 'add', 'sub', 'mul', 'div'])

// Whether an expression is a literal number or an imaginary one, or arithmetic on
// them, so may be a complex number whose parts are not of type Num.
function isLiteralComplex(exp: ArkExp): boolean {
  const part = resultPart(exp)
  if (part !== exp) {
    return isLiteralComplex(part)
  }
  if (exp instanceof ArkInvoke && complexMethods.has(exp.prop)) {
    return [exp.obj, ...exp.args].every(isLiteralComplex)
  }
  return exp instanceof ArkImaginary || isLiteralNumber(exp)
}

// The descriptor of Complex, given an expression for which isLiteralNumber is
// true.
function complexDescriptor(exp: ArkExp): ArkExp {
  const part = resultPart(exp)
  if (part !== exp) {
    return complexDescriptor(part)
  }
  return exp instanceof ArkInvoke ? complexDescriptor(exp.obj) : (exp as ArkLiteral).complexDescriptor!
}

// If a type is a type parameter bounded by a built-in type, such as `Num`,
// that type, which is the only one that the parameter can stand for;
// otherwise, the type itself.
function onlyInstance(ty: ArkType): ArkType {
  if (isRigid(ty)) {
    for (const bound of ty.bounds) {
      const trait = boundTrait(bound)!
      if (globalTypeSet.has(trait) && trait !== ArkStructTraitType && !implementableTraits.has(trait)) {
        return prune(bound)
      }
    }
  }
  return ty
}

// All the traits we know about, other than Struct, whose methods every type has,
// and those that user-defined types can implement.
function knownTraits(): Set<ArkTraitType> {
  const traits = new Set<ArkTraitType>()
  function addTrait(t: ArkTraitType) {
    if (t !== ArkStructTraitType && !implementableTraits.has(t) && !traits.has(t)) {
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

// What is known about the value of an immutable variable, or of an
// immutable member of one: that it is one of some variants of an enum.
type Fact = {
  enumType: ArkEnumType
  // The type of the value.
  matched: ArkType
  variants: Set<string>
}

// Facts, by path: see TypeChecker.path.
type Facts = ReadonlyMap<string, Fact>

// The facts true if either all of `facts1' or all of `facts2' are.
function eitherFacts(facts1: Facts, facts2: Facts): Facts {
  const facts = new Map<string, Fact>()
  for (const [path, fact1] of facts1) {
    const fact2 = facts2.get(path)
    if (fact2 !== undefined) {
      facts.set(path, {...fact1, variants: new Set([...fact1.variants, ...fact2.variants])})
    }
  }
  return facts
}

class TypeChecker {
  constructor(
    // The program's impls for built-in types.
    public builtinImpls: BuiltinImpls,
  ) {}

  // Whether the checker is in relaxed mode.
  relaxed = false

  errors: ArkCompilerError[] = []

  // The current let-nesting depth.
  level = 0

  // Generalized variables of let-bound locations.
  schemes = new Map<Location, Set<ArkTypeVar>>()

  // For the generic functions bound by the `let's being checked, the type
  // variables that were unbound in their types when they were used by other
  // functions in the same `let', with the location of the first such use.
  earlyUses = new Map<Location, Map<ArkTypeVar, Interval | undefined>>()

  // The result type of each loop, and whether it has any `break`s.
  loops = new Map<ArkLoop, {type: ArkType, broken: boolean}>()

  // Method invocations and property accesses whose receiver's type is not
  // yet known.
  deferred: Deferred[] = []

  // Expressions and locations whose types must be resolved at the end.
  exps: ArkExp[] = []

  locations = new Set<Location>()

  traits = knownTraits()

  // While not undefined, a record of the changes made to type variables,
  // so that they can be undone.
  trail: SavedTypeVar[] | undefined = undefined

  // Why the last attempt to bind a type variable with bounds failed.
  boundFailure: string | undefined

  // The location of the argument being checked, if any, at which a trait
  // bound must be satisfied.
  useLoc: Interval | undefined

  // Type variables of polymorphic functions: the generalized variables. (An
  // instance of one that remains unbound is an uninferred type.)
  polymorphic = new Set<ArkTypeVar>()

  // Functions bound by `let`s, whose types keep their type parameters until
  // they are generalized.
  rigidFns = new Set<ArkFn>()

  // Uses of functions with type parameters that are passed as hidden
  // arguments, with, for each call that passes some, the type parameters and
  // the types they stand for (by default, themselves).
  typeArgUses: {
    typeArgs: ArkTypeArgs
    calls: [params: ArkTypeVar[], env: Map<ArkTypeVar, ArkType>][]
  }[] = []

  // Expressions whose value is discarded.
  unused = new Set<ArkExp>()

  // Statements, whose values should be `void'.
  statements: ArkExp[] = []

  // Why the checker gave some expressions the type Any.
  anyReasons = new Map<ArkExp, string>()

  // Variants named without their enums, whose enums are not yet known, with
  // the type variable of each and the types of its members.
  bareVariants: {exp: ArkBareVariant, ty: ArkTypeVar, initTypes: Map<string, ArkType>}[] = []

  // What is known, from tests with `is' and `match', at the expression being
  // checked. As it is only about things that cannot change, it holds inside
  // closures too.
  facts: Facts = new Map()

  locationIds = new Map<Location, number>()

  // The members of variants used by means of such facts.
  narrowed = new Set<ArkProperty>()

  error(message: string, sourceLoc?: Interval) {
    this.errors.push(new ArkCompilerError(message, sourceLoc))
  }

  newVar(): ArkTypeVar {
    return new ArkTypeVar(this.level)
  }

  // Record the state of a type variable before changing it.
  save(v: ArkTypeVar) {
    this.trail?.push({
      v, instance: v.instance, level: v.level, bounds: v.bounds,
    })
  }

  // Run `f`, which unifies types and returns whether it succeeded; if it
  // fails, undo its changes to type variables. Calls are not nested.
  tryUnifying(f: () => boolean): boolean {
    const outerTrail = this.trail
    this.trail = []
    const ok = f()
    if (!ok) {
      undoTypeVars(this.trail)
    } else if (outerTrail !== undefined) {
      outerTrail.push(...this.trail)
    }
    this.trail = outerTrail
    return ok
  }

  // Find the common type of the elements of a list literal, or of the keys
  // or values of a map literal: Any if they do not all have the same type.
  elementType(types: ArkType[]): ArkType {
    const elemType = this.newVar()
    const ok = this.tryUnifying(
      () => types.every((ty) => this.unify(elemType, ty)),
    )
    return ok ? elemType : ArkAnyType
  }

  // Find the type of a list or map literal, recording why it involves Any
  // if its elements, keys or values have different types.
  literalType(exp: ArkExp, base: ArkTraitType, typeLists: [ArkType[], string][]): ArkType {
    const args = typeLists.map(([types, what]) => {
      const ty = this.elementType(types)
      if (ty === ArkAnyType) {
        this.anyReasons.set(exp, `${what} have different types`)
      }
      return ty
    })
    return new ArkInstantiatedType(base, args)
  }

  // An instance of a generic type whose type arguments are to be inferred.
  freshInstance(ty: ArkStructType | ArkTraitType): ArkInstantiatedType {
    return new ArkInstantiatedType(ty, ty.typeParameters.map((p) => new ArkTypeVar(this.level, p.name)))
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
        this.save(w)
        w.level = v.level
      }
    })
    return occurs
  }

  bindVar(v: ArkTypeVar, ty: ArkType): boolean {
    if (ty === ArkNonterminatingType) {
      return true // Nonterminating does not constrain v.
    }
    this.save(v)
    v.level ??= this.level
    if (this.occursAndAdjustLevels(v, ty)) {
      return false
    }
    if (!this.satisfiesBounds(ty, v.bounds, v)) {
      return false
    }
    v.instance = isDynamic(ty) ? ArkAnyType : ty
    return true
  }

  // Check that `ty` satisfies `bounds`, the bounds of type parameter
  // `param`, recording why if it does not.
  satisfiesBounds(ty: ArkType, bounds: ArkType[], param: ArkTypeVar): boolean {
    return bounds.every((bound) => {
      this.boundFailure = undefined
      if (this.satisfiesBound(ty, bound)) {
        return true
      }
      this.boundFailure ??= `${typeName(ty)} does not implement ${typeName(bound)}, the bound of ${typeName(param)}`
      return false
    })
  }

  // Whether a type satisfies a bound, that is, implements a trait. If the
  // bound is an instance of a generic trait, the type must implement the
  // trait with type arguments that unify with the bound's. If the type is a
  // type variable, it acquires the bound, unless it is a type parameter,
  // whose own bounds must imply it.
  satisfiesBound(ty_: ArkType, bound_: ArkType): boolean {
    const ty = prune(ty_)
    if (isDynamic(ty)) {
      return true
    }
    const bound = prune(bound_)
    const trait = boundTrait(bound)!
    if (isBindable(ty)) {
      this.save(ty)
      ty.bounds = [...new Set([...ty.bounds, bound])]
      return true
    }
    if (isRigid(ty)) {
      return ty.bounds.some((b) => this.satisfiesBound(b, bound))
    }
    const base = baseType(ty)
    if (base === trait) {
      return this.unify(ty, bound)
    }
    const impl = implsFor(base, this.builtinImpls).get(trait)
    if (impl === undefined) {
      return base instanceof ArkTraitType
        && [...base.superTraits].some((t) => this.satisfiesBound(t, bound))
    }
    if (!impl.contains(this.useLoc)) {
      this.boundFailure = `${typeName(ty)} does not implement ${typeName(bound)} here: its impl can only be used after it, in the same block`
      return false
    }
    const env = implEnvironment(impl, ty, trait)
    const boundArgs = [...typeEnvironment(bound).values()]
    if (trait.typeParameters.some((p, i) => !this.unify(env.get(p)!, boundArgs[i]))) {
      return false
    }
    if (!this.meetsConditions(impl, env)) {
      this.boundFailure = `${typeName(ty)} does not implement ${typeName(bound)}, as ${this.boundFailure}`
      return false
    }
    return true
  }

  // The type of a value of type `ty_` when it is used where a value of type
  // `expected_` is wanted. A value may be used as a value of a user-defined
  // trait that its type implements; otherwise, its type does not change.
  convert(ty_: ArkType, expected_: ArkType): ArkType {
    const ty = prune(ty_)
    if (isBindable(ty) || isDynamic(ty) || ty === ArkNonterminatingType) {
      return ty
    }
    const expected = prune(expected_)
    return isTraitValueType(expected) && this.satisfiesBound(ty, expected) ? expected : ty
  }

  // Whether a value of type `ty` may be used at `loc` where a value of type
  // `expected` is wanted. If not, `boundFailure` may say why.
  accepts(expected: ArkType, ty: ArkType, loc: Interval | undefined): boolean {
    this.boundFailure = undefined
    this.useLoc = loc
    const ok = this.unify(this.convert(ty, expected), expected)
    this.useLoc = undefined
    return ok
  }

  // Whether the type arguments given by `env` satisfy the bounds of an
  // impl's type parameters.
  meetsConditions(impl: Impl, env: Map<ArkTypeVar, ArkType>): boolean {
    return impl.typeParameters.every(
      (p) => this.satisfiesBounds(env.get(p)!, p.bounds.map((b) => substitute(b, env)), p),
    )
  }

  unify(t1_: ArkType, t2_: ArkType): boolean {
    const t1 = prune(t1_)
    const t2 = prune(t2_)
    if (t1 === t2) {
      return true
    }
    // Bind an ordinary type variable rather than a polymorphic one.
    if (isBindable(t1) && !(this.polymorphic.has(t1) && isBindable(t2))) {
      return this.bindVar(t1, t2)
    }
    if (isBindable(t2)) {
      return this.bindVar(t2, t1)
    }
    if (isDynamic(t1) || isDynamic(t2)
      || t1 === ArkNonterminatingType || t2 === ArkNonterminatingType) {
      return true
    }
    if (isRigid(t1) || isRigid(t2)) {
      const only1 = onlyInstance(t1)
      const only2 = onlyInstance(t2)
      return (only1 !== t1 || only2 !== t2) && this.unify(only1, only2)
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
    if (t1 instanceof ArkInstantiatedType && t2 instanceof ArkInstantiatedType) {
      if (t1.baseType !== t2.baseType) {
        return false
      }
      let ok = true
      for (const [ty1, ty2] of typeArgumentPairs(t1, t2)) {
        ok = this.unify(ty1, ty2) && ok
      }
      return ok
    }
    // A generic type without type arguments has Any for each of them, so
    // it unifies with any instance of the type.
    return (t1 instanceof ArkInstantiatedType && t1.baseType === t2)
      || (t2 instanceof ArkInstantiatedType && t2.baseType === t1)
  }

  // Whether nothing in a function's type is to be inferred.
  isDeclared(ty: ArkType): boolean {
    let declared = true
    forEachTypeVar(ty, (v) => {
      declared &&= isRigid(v)
    })
    return declared
  }

  // The type of a use of a variable, given its generalized variables.
  useLocation(exp: ArkNamedLoc, scheme: Set<ArkTypeVar>, fresh?: Map<ArkTypeVar, ArkType>): ArkType {
    const uses = this.earlyUses.get(exp.location)
    if (uses !== undefined) {
      forEachTypeVar(exp.location.type, (v) => {
        if (isBindable(v) && !uses.has(v)) {
          uses.set(v, exp.sourceLoc)
        }
      })
    }
    return this.instantiate(exp.location.type, scheme, fresh)
  }

  // Check the uses of generic functions by the others in the same `let' that
  // were made before the functions' types were fully known. The parts then
  // unknown are the same in every use, so they cannot involve the function's
  // type parameters, which differ. If there are errors in the `let', such a
  // part that involves another function's type parameters may be the cause.
  checkEarlyUses(boundVars: ArkBoundVar[], typeParams: Set<ArkTypeVar>, outerErrors: number) {
    const errors: ArkCompilerError[] = []
    for (const {location, init} of boundVars) {
      const uses = this.earlyUses.get(location)
      if (uses === undefined) {
        continue
      }
      this.earlyUses.delete(location)
      const params = this.errors.length > outerErrors
        ? typeParams
        : new Set(innerFn(init)!.type.typeParameters)
      const use = [...uses].find(([v]) => {
        let found = false
        forEachTypeVar(v, (p) => {
          found ||= params.has(p)
        })
        return found
      })
      if (use !== undefined) {
        errors.push(new ArkCompilerError(`Cannot infer the type of \`${location.name}' for its use here: declare the types of its parameters and its return type`, use[1]))
      }
    }
    this.errors.splice(outerErrors, 0, ...errors)
  }

  generalize(ty: ArkType, level: number): Set<ArkTypeVar> {
    const vars = new Set<ArkTypeVar>()
    forEachTypeVar(ty, (v) => {
      if (v.level === undefined || v.level > level) {
        vars.add(v)
        this.polymorphic.add(v)
      }
    })
    return vars
  }

  // Replace type variables in a type by fresh ones, which are recorded in
  // `fresh`.
  instantiate(
    ty: ArkType,
    vars: Set<ArkTypeVar>,
    fresh = new Map<ArkTypeVar, ArkType>(),
  ): ArkType {
    const freshen = (t: ArkType): ArkType | undefined => {
      if (t instanceof ArkTypeVar && vars.has(t)) {
        if (!fresh.has(t)) {
          const v = new ArkTypeVar(this.level, t.name)
          fresh.set(t, v)
          // The bounds may refer to generalized variables too.
          v.bounds = t.bounds.map((b) => mapType(b, freshen))
        }
        return fresh.get(t)
      }
      return undefined
    }
    return mapType(ty, freshen)
  }

  // Record the types that type parameters stand for in a use of a function,
  // for those that are passed as hidden arguments.
  useTypeArgs(typeArgs: ArkTypeArgs, calls: [ArkTypeVar[], Map<ArkTypeVar, ArkType>][]) {
    this.typeArgUses.push({typeArgs, calls})
  }

  // Find the hidden arguments, once all types are known.
  resolveTypeArgs() {
    for (const {typeArgs, calls} of this.typeArgUses) {
      typeArgs.args = calls.map(([params, env]) => params.filter(isReified).map(
        (param) => this.typeValue(typeArgs, param, env.get(param) ?? param),
      ))
    }
  }

  // The value that represents a type that is passed as the argument for a type
  // parameter: something whose members include the associated functions of
  // the traits that bound the type parameter. Usually this is the descriptor
  // of the type; but if the type's own arguments must be passed to those
  // functions, it is a struct holding the functions with them already passed.
  typeValue(typeArgs: ArkTypeArgs, param: ArkTypeVar, ty_: ArkType): ArkExp {
    const ty = prune(ty_)
    const fail = (message: string) => {
      // Don't add to the errors about the types themselves.
      if (this.errors.length === 0) {
        this.error(message, typeArgs.sourceLoc)
      }
      return new ArkLiteral()
    }
    const base = baseType(ty)
    if (isDynamic(ty) || (ty instanceof ArkTypeVar && !ty.isRigid)) {
      return fail(`Cannot infer the type parameter ${param.name}, whose functions are used: if it is meant to vary, the enclosing function needs a type parameter for it, with the same bound`)
    }
    const value = typeArgs.values.get(base)
    if (value === undefined) {
      return fail(`The functions of ${typeName(ty)} are not available here, but are needed for the type parameter ${param.name}`)
    }
    if (ty instanceof ArkTypeVar) {
      return value
    }
    const traits = new Set<ArkTraitType>()
    const addTrait = (trait: ArkTraitType) => {
      if (trait.functions.size > 0) {
        traits.add(trait)
      }
      trait.superTraits.forEach(addTrait)
    }
    param.bounds.forEach((b) => addTrait(boundTrait(b)!))
    const members = new Map<string, ArkExp>()
    let needsArgs = false
    for (const trait of traits) {
      const impl = implsFor(base, this.builtinImpls).get(trait)!
      if (!impl.contains(typeArgs.sourceLoc)) {
        return fail(`${typeName(ty)} does not implement ${trait.name} here: its impl can only be used after it, in the same block`)
      }
      const env = implEnvironment(impl, ty, trait)
      const params = impl.typeParameters.filter(isReified)
      needsArgs ||= params.length > 0
      const args = params.map((p) => this.typeValue(typeArgs, p, env.get(p)!))
      for (const name of trait.functions.keys()) {
        const fn = new ArkProperty(value, associatedFnName(name), typeArgs.sourceLoc)
        members.set(fn.prop, args.length > 0 ? new ArkCall(fn, args, typeArgs.sourceLoc) : fn)
      }
    }
    return needsArgs ? new ArkStructLiteral(undefined, members, undefined, typeArgs.sourceLoc) : value
  }

  // The type of an expression of type `ty' where a value of type `wanted' is
  // wanted: a literal number becomes a Float, a sized number or a complex
  // number, if that is wanted.
  adaptLiteral(exp: ArkExp, ty: ArkType, wanted: ArkType): ArkType {
    const partType = complexPart(wanted)
    if (partType !== undefined) {
      if ((isRigid(partType) && literalType(partType) === undefined) || partType instanceof ArkStructType || !isLiteralComplex(exp) || (prune(ty) !== ArkNumberTraitType && complexPart(ty) !== ArkNumberTraitType)) {
        return ty
      }
      this.literalToComplex(exp, prune(wanted) as ArkInstantiatedType)
      return exp.type
    }
    const type = literalType(wanted)
    if (type === undefined || prune(ty) !== ArkNumberTraitType || !isLiteralNumber(exp)) {
      return ty
    }
    this.convertLiteral(exp, type)
    return type
  }

  // Convert an expression for which `isLiteralNumber' is true to a type given by
  // `literalType'.
  convertLiteral(exp: ArkExp, type: ArkType) {
    const part = resultPart(exp)
    exp.type = type
    try {
      if (part !== exp) {
        this.convertLiteral(part, type)
      } else if (exp instanceof ArkInvoke) {
        // For a whole number, only the result must fit, as in `2 ** 63 - 1'.
        const value = isIntName((type as ArkTraitType).name) ? literalValue(exp) : undefined
        if (value !== undefined) {
          exp.obj = new ArkLiteral(convertNumber(value, type), exp.sourceLoc)
          exp.prop = 'pos'
          exp.args = []
          return
        }
        for (const operand of [exp.obj, ...exp.args]) {
          this.convertLiteral(operand, type)
        }
      } else {
        const literal = exp as ArkLiteral
        literal.val = convertNumber((literal.val as ArkNumberVal).val, type)
      }
    } catch (error) {
      this.error((error as ArkNativeError).message, exp.sourceLoc)
    }
  }

  // Give an expression, for which isLiteralComplex is true, a type of complex
  // numbers.
  literalToComplex(exp: ArkExp, wanted: ArkInstantiatedType) {
    const part = resultPart(exp)
    if (part !== exp) {
      this.literalToComplex(part, wanted)
      exp.type = part.type
      return
    }
    const complex = exp.replacement ?? exp
    if (complex instanceof ArkStructLiteral) {
      const partType = complexPart(wanted)!
      const types = [...complex.members.values()].map((v) => this.adaptLiteral(v, v.type, partType))
      complex.type = new ArkInstantiatedType(wanted.baseType, [types[0]])
      exp.type = complex.type
    } else if (prune(exp.type) === ArkNumberTraitType) {
      // The real part is a copy of the expression.
      const real = Object.create(Object.getPrototypeOf(exp) as object, Object.getOwnPropertyDescriptors(exp)) as ArkExp
      exp.replacement = new ArkStructLiteral(
        wanted.baseType as ArkStructType,
        new Map([['re', real], ['im', new ArkLiteral(ArkNumber(0n), exp.sourceLoc)]]),
        complexDescriptor(exp),
        exp.sourceLoc,
      )
      exp.type = this.infer(exp.replacement, true, wanted)
    } else {
      const {obj, args} = exp as ArkInvoke
      for (const operand of [obj, ...args]) {
        this.literalToComplex(operand, wanted)
      }
      exp.type = obj.type
    }
  }

  // The types of expressions that should have the same type, given the type of
  // each: if any is a Float, a sized number or a complex number, literal numbers are too.
  adaptElements(exps: ArkExp[], types: ArkType[]): ArkType[] {
    const complexTypes = types.filter((ty) => complexPart(ty) !== undefined)
    if (complexTypes.length > 0) {
      // Imaginary literals may have parts of another type than Num.
      const wanted = complexTypes.find((ty) => complexPart(ty) !== ArkNumberTraitType) ?? complexTypes[0]
      return types.map((ty, i) => this.adaptLiteral(exps[i], ty, wanted))
    }
    const type = firstLiteralType(types)
    return type === undefined
      ? types
      : types.map((ty, i) => this.adaptLiteral(exps[i], ty, type))
  }

  // The types of the elements of a list literal, or of the keys or values of a map
  // literal.
  inferElements(exps: ArkExp[]): ArkType[] {
    return this.adaptElements(exps, exps.map((exp) => this.infer(exp)))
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
      argTypes[i] = this.adaptLiteral(args[i], argTypes[i], params[i].type)
      if (!this.accepts(params[i].type, argTypes[i], args[i].sourceLoc)) {
        this.error(this.boundFailure ?? `Expecting ${typeName(params[i].type)} found ${typeName(argTypes[i])}`, args[i].sourceLoc)
      }
    }
  }

  // The type of a method as invoked on a receiver: Self is replaced by the
  // type of the receiver, the type parameters in `env` by their arguments,
  // and the method's own type parameters by fresh type variables, which are
  // recorded in `fresh`.
  methodInstance(
    method: ArkMethodType,
    receiver: ArkType,
    env: Map<ArkTypeVar, ArkType>,
    fresh = new Map<ArkTypeVar, ArkType>(),
  ): ArkFnType {
    const type = substSelf(method.type, receiver, env)
    const params = method.type.typeParameters
    const vars = params.map((p): [ArkTypeVar, ArkTypeVar] => [p, new ArkTypeVar(this.level, p.name)])
    vars.forEach(([p, v]) => fresh.set(p, v))
    for (const [p, v] of vars) {
      v.bounds = p.bounds.map((b) => substitute(substSelf(b, receiver, env), fresh))
    }
    return substitute(type, fresh) as ArkFnType
  }

  applyMethod(
    method: ArkMethodType,
    exp: ArkInvoke,
    receiver: ArkType,
    argTypes: ArkType[],
    env = typeEnvironment(receiver),
  ): ArkType {
    this.adaptLiteral(exp.obj, exp.obj.type, receiver)
    const fresh = new Map<ArkTypeVar, ArkType>()
    const fnType = this.methodInstance(method, receiver, env, fresh)
    if (exp.typeArgs !== undefined) {
      this.useTypeArgs(exp.typeArgs, [[method.type.typeParameters, fresh]])
    }
    const params = method.acceptsArgs(argTypes.length)
      ? fnType.params!.slice(0, argTypes.length + 1)
      : fnType.params
    this.checkArgs(params, [receiver, ...argTypes], [exp.obj, ...exp.args], exp.sourceLoc)
    return fnType.returnType
  }

  // The types of the parameters, other than `self`, of the method invoked by
  // `exp`, if known, for use as the expected types of its arguments.
  paramTypes(exp: ArkInvoke, receiver_: ArkType): ArkType[] {
    const receiver = prune(receiver_)
    const bounds = receiver instanceof ArkTypeVar ? receiver.bounds : [receiver]
    for (const ty of bounds) {
      const found = findMethod(prune(ty), exp.prop, this.builtinImpls)
      if (found !== undefined) {
        const fnType = substSelf(found.method.type, receiver, found.env)
        return fnType.params?.slice(1).map((p) => p.type) ?? []
      }
    }
    return []
  }

  // Whether a type has an associated function of the given name.
  hasFunction(ty: ArkType, name: string): boolean {
    return (ty instanceof ArkStructType && ty.functions.has(name))
      || hasTraitFunction(ty, this.builtinImpls, name)
  }

  // Find the type of an associated function of a type.
  inferAssociatedFn(exp: ArkAssociatedFn): ArkType {
    const {name, ownerType, instance, typeArgs, sourceLoc} = exp
    const fresh = new Map<ArkTypeVar, ArkType>()
    if (ownerType instanceof ArkTypeVar) {
      // A function of a trait that bounds a type parameter.
      const bound = ownerType.bounds.find((b) => boundTrait(b)!.allFunctions().has(name))!
      const type = boundTrait(bound)!.allFunctions().get(name)!
      const res = this.instantiate(
        substSelf(type, ownerType, typeEnvironment(bound)),
        new Set(type.typeParameters),
        fresh,
      )
      this.useTypeArgs(typeArgs, [[type.typeParameters, fresh]])
      return res
    }
    let {type, impl} = (ownerType instanceof ArkStructType ? ownerType.functions.get(name) : undefined)
      ?? {type: undefined, impl: undefined}
    let trait: ArkTraitType | undefined
    if (type === undefined) {
      [trait, impl] = [...implsFor(ownerType, this.builtinImpls)].find(([t]) => t.functions.has(name))!
      type = trait.functions.get(name)!
    }
    const typeArgsOk = instance === undefined || this.checkTypeArguments(instance, sourceLoc)
    const receiver = instance ?? (isGeneric(ownerType)
      ? new ArkInstantiatedType(ownerType, impl!.typeParameters.map((p) => new ArkTypeVar(this.level, p.name)))
      : ownerType)
    const env = implEnvironment(impl!, receiver, trait)
    this.useLoc = sourceLoc
    if (!impl!.contains(sourceLoc)) {
      this.error(`Function \`${name}' of ${typeName(ownerType)} is not available here: it can only be used after its impl, in the same block`, sourceLoc)
    } else if (typeArgsOk && !this.meetsConditions(impl!, env)) {
      this.error(`Function \`${name}' of ${typeName(receiver)} is not available, as ${this.boundFailure}`, sourceLoc)
    }
    this.useLoc = undefined
    const res = this.instantiate(substSelf(type, receiver, env), new Set(type.typeParameters), fresh)
    this.useTypeArgs(typeArgs, [[impl!.typeParameters, env], [type.typeParameters, fresh]])
    return res
  }

  // Find the type of a method invocation, given the type of the receiver.
  invoke(exp: ArkInvoke, receiver_: ArkType, argTypes: ArkType[]): ArkType {
    const receiver = prune(receiver_)
    if (isDynamic(receiver) || receiver === ArkNonterminatingType) {
      return ArkAnyType // Can't assume anything about Any values
    }
    const universalMethod = ArkStructTraitType.getMethod(exp.prop)
    if (receiver instanceof ArkStructType || receiver instanceof ArkTraitType
      || receiver instanceof ArkInstantiatedType) {
      const found = findMethod(receiver, exp.prop, this.builtinImpls)
      if (found?.impl !== undefined) {
        // Values may be compared outside the block of an impl of Eq.
        const isInScope = exp.prop === 'equals'
          ? found.impl.isBefore(exp.sourceLoc)
          : found.impl.contains(exp.sourceLoc)
        this.useLoc = exp.sourceLoc
        if (!isInScope) {
          this.error(`Method \`${exp.prop}' of ${typeName(receiver)} is not available here: it can only be used after its impl, in the same block`, exp.sourceLoc)
        } else if (!this.meetsConditions(found.impl, found.env)) {
          this.error(`Method \`${exp.prop}' of ${typeName(receiver)} is not available, as ${this.boundFailure}`, exp.sourceLoc)
        }
        this.useLoc = undefined
      }
      // Structs and values of trait types have the methods of every type, such
      // as `equals`.
      const base = baseType(receiver)
      const isUserType = base instanceof ArkStructType || isTraitValueType(receiver)
      const method = found?.method ?? (isUserType ? universalMethod : undefined)
      if (method === undefined) {
        const hint = this.hasFunction(base, exp.prop)
          ? `: it is a function without \`self', so write ${typeName(base)}.${exp.prop}(…)`
          : ''
        this.error(`Invalid method \`${exp.prop}'${hint}`, exp.sourceLoc)
        return ArkAnyType
      }
      return this.applyMethod(method, exp, receiver, argTypes, found?.env)
    }
    // A type variable with bounds has the methods of its bounds' traits.
    if (receiver instanceof ArkTypeVar && receiver.bounds.length > 0) {
      for (const bound of receiver.bounds) {
        const method = boundTrait(bound)!.getMethod(exp.prop)
        if (method !== undefined) {
          return this.applyMethod(method, exp, receiver, argTypes, typeEnvironment(bound))
        }
      }
      // A type parameter bounded by a built-in type has all its methods.
      const only = onlyInstance(receiver)
      if (findMethod(only, exp.prop, this.builtinImpls) !== undefined) {
        return this.invoke(exp, only, argTypes)
      }
    }
    if (universalMethod !== undefined) {
      return this.applyMethod(universalMethod, exp, receiver, argTypes)
    }
    if (isRigid(receiver)) {
      this.error(`Invalid method \`${exp.prop}': ${this.noMethod(receiver)}`, exp.sourceLoc)
      return ArkAnyType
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

  // Why a type parameter does not have a method.
  noMethod(param: ArkTypeVar): string {
    const bounds = param.bounds.map(typeName).join(' and ')
    return param.bounds.length === 0
      ? `nothing is known about type parameter ${typeName(param)}, which has no bound`
      : `type parameter ${typeName(param)} has only the methods of ${bounds}`
  }

  // Find the type of a property access, given the type of the object.
  property(exp: ArkProperty, objType_: ArkType): ArkType {
    const objType = prune(objType_)
    if (isDynamic(objType)) {
      return ArkAnyType
    }
    const structType = objType instanceof ArkInstantiatedType ? objType.baseType : objType
    if (structType instanceof ArkStructType) {
      const member = structType.members.get(exp.prop)
      if (member === undefined) {
        const variants = structType instanceof ArkEnumType
          ? [...structType.variants.values()].filter((v) => v.members.has(exp.prop)).map((v) => v.name)
          : []
        this.error(`Invalid property \`${exp.prop}'${variants.length === 0 ? '' : `: only ${variants.join(' and ')} ${variants.length === 1 ? 'has' : 'have'} it, so use \`match', or test the value with \`is' first`}`, exp.sourceLoc)
        return ArkAnyType
      }
      return substSelf(member.type, objType)
    }
    if (isTraitValueType(objType)) {
      this.error(`Invalid property \`${exp.prop}': a value of trait ${typeName(objType)} has only the trait's methods`, exp.sourceLoc)
      return ArkAnyType
    }
    if (isRigid(objType)) {
      this.error(`Invalid property \`${exp.prop}': type parameter ${typeName(objType)} has no members`, exp.sourceLoc)
      return ArkAnyType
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

  // Whether a method of a type or trait `candidate` could be the one invoked
  // by a deferred invocation, given what is known about the types of its
  // arguments and result.
  fitsInvocation(d: Deferred, candidate: ArkStructType | ArkTraitType): boolean {
    // A literal number may be of any type of number.
    const fitsLiteral = (exp: ArkExp, type: ArkType) => literalType(type) !== undefined && isLiteralNumber(exp)
    if (d.exp.obj.type === ArkNumberTraitType && candidate !== ArkNumberTraitType && !fitsLiteral(d.exp.obj, candidate)) {
      return false
    }
    let fits = false
    // Undo the unification whether or not it succeeds.
    this.tryUnifying(() => {
      const receiver = isGeneric(candidate) ? this.freshInstance(candidate) : candidate
      const {method, env} = findMethod(receiver, d.exp.prop, this.builtinImpls)!
      const fnType = this.methodInstance(method, receiver, env)
      const argsFit = method.acceptsArgs(d.argTypes.length)
        && d.argTypes.every((ty, i) => {
          const paramType = prune(fnType.params![i + 1].type)
          return fitsLiteral((d.exp as ArkInvoke).args[i], paramType) || this.unify(paramType, ty)
        })
      fits = argsFit && this.unify(fnType.returnType, d.result)
      return false
    })
    return fits
  }

  // Infer the type of an eligible deferred invocation's receiver from a
  // method name belonging to only one trait or struct, or to only one whose
  // method fits the types of the arguments and result. A type of number of a fixed
  // size is only considered if no other type fits. If `assumeNum' is true, and
  // it could be a Num, or else a Float or Bool, assume that it is a Num. Return true if
  // successful.
  inferReceiverFromMethodName(eligible: (d: Deferred) => boolean, assumeNum: boolean): boolean {
    for (const d of this.deferred) {
      if (d.exp instanceof ArkInvoke && eligible(d)) {
        const prop = d.exp.prop
        const traits = [...this.traits, ...d.exp.scope.traits].filter((t) => t.methods.has(prop))
        const structs = d.exp.scope.structs.filter((s) => s.methods.has(prop))
        const all = [...structs, ...traits]
        const unsized = all.filter((c) => !sizedTypes.has(c))
        let candidates = unsized
        if (all.length > 1) {
          candidates = unsized.filter((c) => this.fitsInvocation(d, c))
          if (candidates.length === 0) {
            candidates = all.filter((c) => sizedTypes.has(c) && this.fitsInvocation(d, c))
          }
          if (candidates.length === 0 && unsized.length === 1) {
            // Report why it does not fit.
            candidates = unsized
          }
        }
        if (assumeNum && candidates.includes(ArkNumberTraitType)) {
          candidates = candidates.filter((c) => c !== ArkFloatTraitType && c !== ArkBooleanTraitType)
        }
        if (candidates.length === 1) {
          // The receiver may have a bound that the type does not satisfy.
          if (this.unifyWithCandidate(d.receiver, candidates[0])) {
            return true
          }
        }
      }
    }
    return false
  }

  // If all that is known of the operands of an eligible deferred comparison is
  // that they could be either Nums or Strs, assume that they are Nums. Return
  // true if successful.
  assumeNumComparison(eligible: (d: Deferred) => boolean): boolean {
    const d = this.deferred.find((d) => d.exp instanceof ArkInvoke
      && ['lt', 'leq', 'gt', 'geq'].includes(d.exp.prop) && eligible(d)
      && [...d.exp.scope.traits, ...d.exp.scope.structs].every((t) => !t.methods.has(d.exp.prop))
      && this.fitsInvocation(d, ArkNumberTraitType))
    return d !== undefined && this.unifyWithCandidate(d.receiver, ArkNumberTraitType)
  }

  // Infer the type of an eligible deferred property access's object from a
  // property name belonging to only one declared struct in scope. Return
  // true if successful.
  inferReceiverFromPropertyName(eligible: (d: Deferred) => boolean): boolean {
    for (const d of this.deferred) {
      if (d.exp instanceof ArkProperty && eligible(d)) {
        const prop = d.exp.prop
        const structs = d.exp.scope.structs.filter((s) => s.members.has(prop))
        if (structs.length === 1 && this.unifyWithCandidate(d.receiver, structs[0])) {
          return true
        }
      }
    }
    return false
  }

  // Constrain a receiver to have a trait's methods: a built-in trait is
  // also a type, which the receiver becomes; a user-defined trait is only a
  // bound, which the receiver's type variable acquires.
  unifyWithCandidate(receiver_: ArkType, candidate: ArkStructType | ArkTraitType): boolean {
    const receiver = prune(receiver_)
    const ty = isGeneric(candidate) ? this.freshInstance(candidate) : candidate
    if (candidate instanceof ArkStructType || globalTypeSet.has(candidate) || !(receiver instanceof ArkTypeVar)) {
      return this.unify(receiver, ty)
    }
    this.save(receiver)
    receiver.bounds = [...receiver.bounds, ty]
    return true
  }

  // Resolve deferred invocations and property accesses whose receiver's
  // type variable is deeper than `level`, or all of them if `level` is
  // undefined.
  // Resolve the variants named without their enums whose types are now
  // known, and, if checking is done, report those whose types are still
  // unknown.
  resolveBareVariants(final: boolean) {
    // Resolving a variant may make the types of others known, as when one
    // is a member of another.
    for (let progress = true; progress;) {
      progress = false
      for (const b of [...this.bareVariants]) {
        const ty = prune(b.ty)
        if (!isUnknown(ty)) {
          this.bareVariants.splice(this.bareVariants.indexOf(b), 1)
          this.resolveBareVariant(b.exp, ty, b.initTypes)
          progress = true
        }
      }
    }
    // Report the rest only when checking is done, as the type of a variable
    // may be found from its later uses.
    if (final) {
      for (const b of this.bareVariants) {
        const [enumType] = b.exp.candidates.keys()
        this.error(`Cannot tell which enum \`${b.exp.variant}' belongs to; qualify it, as in ${enumType.name}.${b.exp.variant}`, b.exp.sourceLoc)
        this.anyReasons.set(b.exp, '')
      }
      this.bareVariants = []
    }
  }

  resolveBareVariant(exp: ArkBareVariant, ty: ArkType, initTypes: Map<string, ArkType>) {
    let base = ty instanceof ArkInstantiatedType ? ty.baseType : ty
    // In relaxed mode, a value of type Any may be any enum's variant; use
    // the enum if there is only one.
    if (isDynamic(ty)) {
      if (exp.candidates.size > 1) {
        this.error(`Cannot tell which enum \`${exp.variant}' belongs to; qualify it, as in ${[...exp.candidates.keys()][0].name}.${exp.variant}`, exp.sourceLoc)
        return
      }
      [base] = exp.candidates.keys()
    }
    const descriptor = base instanceof ArkEnumType ? exp.candidates.get(base) : undefined
    if (descriptor === undefined) {
      this.error(`\`${exp.variant}' is not a variant of ${typeName(ty)}`, exp.sourceLoc)
      return
    }
    const enumType = base as ArkEnumType
    const variantType = enumType.variants.get(exp.variant)!
    const isUnit = enumType.unitVariants.has(exp.variant)
    if (isUnit !== (exp.inits === undefined)) {
      this.error(isUnit
        ? `Variant ${variantType.name} has no members: write ${exp.variant}`
        : `Variant ${variantType.name} has members: write ${exp.variant} {…}`, exp.sourceLoc)
      return
    }
    const ref = new ArkVariantRef(descriptor, exp.variant, enumType, exp.sourceLoc)
    ref.type = isUnit ? ty : ArkStructTraitType
    if (isUnit) {
      exp.resolved = ref
      return
    }
    const inits = new Map(exp.inits)
    for (const [name, initType] of initTypes) {
      const member = variantType.members.get(name)
      if (member === undefined) {
        this.error(`Variant ${variantType.name} has no member \`${name}'`, inits.get(name)!.sourceLoc ?? exp.sourceLoc)
        continue
      }
      const memberType = substSelf(member.type, ty)
      if (!this.unifyMember(memberType, this.adaptLiteral(inits.get(name)!, initType, memberType))) {
        this.error(`Member \`${name}' of variant ${variantType.name} should be ${typeName(memberType)}, but is ${typeName(initType)}`, inits.get(name)!.sourceLoc ?? exp.sourceLoc)
      }
    }
    // Members that are not given take their defaults.
    for (const [name, member] of variantType.members) {
      if (!inits.has(name)) {
        if (member.hasDefault) {
          const call = new ArkCall(new ArkStructDefault(ref, name, variantType), [])
          call.type = substSelf(member.type, ty)
          inits.set(name, call)
        } else {
          this.error(`Missing member of variant ${variantType.name}: \`${name}'`, exp.sourceLoc)
        }
      }
    }
    const literal = new ArkStructLiteral(variantType, inits, ref, exp.sourceLoc)
    literal.type = ty
    exp.resolved = literal
  }

  // Whether enough is known about the type of the receiver of a deferred
  // invocation or property access to resolve it.
  canResolve(d: Deferred, receiver: ArkType): boolean {
    if (!isBindable(receiver)) {
      return true
    }
    const {prop} = d.exp
    return d.exp instanceof ArkInvoke && receiver.bounds.length > 0
      && (receiver.bounds.some((b) => boundTrait(b)!.getMethod(prop) !== undefined)
        || findMethod(onlyInstance(receiver), prop, this.builtinImpls) !== undefined
        || ArkStructTraitType.getMethod(prop) !== undefined)
  }

  resolveAllDeferred(level?: number) {
    this.resolveBareVariants(false)
    const eligible = (d: Deferred) => {
      const receiver = prune(d.receiver)
      return this.canResolve(d, receiver) || level === undefined || !(receiver instanceof ArkTypeVar)
        || receiver.level === undefined || receiver.level > level
    }
    for (;;) {
      // Resolve those whose receiver's type is now known.
      let progress = false
      for (const d of [...this.deferred]) {
        const receiver = prune(d.receiver)
        if (this.canResolve(d, receiver)) {
          this.deferred.splice(this.deferred.indexOf(d), 1)
          this.resolveDeferred(d, receiver)
          progress = true
        }
      }
      if (progress) {
        continue
      }
      if (!this.inferReceiverFromMethodName(eligible, false)
        && !this.inferReceiverFromPropertyName(eligible)
        && !this.inferReceiverFromMethodName(eligible, true)
        && !this.assumeNumComparison(eligible)) {
        break
      }
    }
    this.resolveBareVariants(level === undefined)
    // Give up on the rest: their type is Any.
    for (const d of [...this.deferred]) {
      if (eligible(d)) {
        this.deferred.splice(this.deferred.indexOf(d), 1)
        const prop = d.exp.prop
        if (d.exp instanceof ArkInvoke) {
          if ([...this.traits, ...d.exp.scope.traits].every((t) => !t.getMethod(prop))
            && d.exp.scope.structs.every((st) => !st.methods.has(prop))) {
            this.error(`Invalid method \`${prop}'`, d.exp.sourceLoc)
            this.anyReasons.set(d.exp, '')
          } else {
            this.unknownReceiver(d.exp, `Cannot infer the type of the object whose method \`${prop}' is called`)
          }
        } else {
          const structs = d.exp.scope.structs.filter((s) => s.members.has(prop))
          const advice = structs.length === 0
            ? 'declare a struct with that member, and give it as the type'
            : `give its type, which could be ${structs.map((s) => s.name).join(' or ')}`
          this.unknownReceiver(d.exp, `Cannot infer the type of the object whose property \`${prop}' is used: ${advice}`)
        }
        this.unify(d.result, ArkAnyType)
      }
    }
  }

  // Report a member of an object of unknown type. It is an error in strict
  // mode even if the type of the member itself is known from its use, as in
  // `r.a + 1`, because the object may not have the member.
  unknownReceiver(exp: ArkExp, message: string) {
    if (this.relaxed) {
      this.anyReasons.set(exp, message)
    } else {
      this.error(message, exp.sourceLoc)
      this.anyReasons.set(exp, '')
    }
  }

  // Unify the type of a struct member with the type of a value given to it.
  unifyMember(memberType: ArkType, ty: ArkType): boolean {
    return this.unify(memberType, this.convert(ty, memberType))
  }

  // Check that the type arguments given for a generic type satisfy the
  // bounds of its type parameters. Return whether they do.
  checkTypeArguments(ty: ArkInstantiatedType, sourceLoc?: Interval): boolean {
    this.adopt(ty, this.level)
    this.useLoc = sourceLoc
    let ok = true
    const env = ty.typeArguments
    for (const [param, arg] of env) {
      if (!this.satisfiesBounds(arg, param.bounds.map((b) => substitute(b, env)), param)) {
        this.error(this.boundFailure!, sourceLoc)
        ok = false
      }
    }
    this.useLoc = undefined
    return ok
  }

  // Check that the type arguments of a type or alias written in the program
  // satisfy the bounds of its type parameters. The impls that they need may
  // come after the type, so that the type of a struct's member may need an impl
  // for the struct.
  checkWrittenType(typeArgs: Map<ArkTypeVar, ArkType>, source: Interval) {
    for (const [param, arg] of typeArgs) {
      this.adopt(arg, this.level)
      if (!this.satisfiesBounds(arg, param.bounds.map((b) => substitute(b, typeArgs)), param)
        && !this.isReported(this.boundFailure!, source)) {
        this.error(this.boundFailure!, source)
      }
    }
  }

  // Whether an error has been reported for an expression that includes
  // `source`, such as a literal of the type there.
  isReported(message: string, source: Interval): boolean {
    return this.errors.some((e) => e.source !== undefined
      && e.source.startIdx <= source.startIdx && e.source.endIdx >= source.endIdx
      && e.message === new ArkCompilerError(message, e.source).message)
  }

  // Check the members of a literal of a declared struct.
  checkStructLiteral(exp: ArkStructLiteral, structType: ArkStructType, expected?: ArkType): ArkType {
    // A literal of a generic struct is an instance of it, whose type
    // arguments are inferred unless they are given.
    // The literal of a variant has the type of its enum.
    const baseType = structType.enumType ?? structType
    const kind = structType.enumType === undefined ? 'struct' : 'variant'
    let literalType = prune(exp.type)
    if (isGeneric(baseType) && !(literalType instanceof ArkInstantiatedType)) {
      literalType = this.freshInstance(baseType)
    }
    if (literalType instanceof ArkInstantiatedType) {
      this.checkTypeArguments(literalType, exp.sourceLoc)
      if (expected instanceof ArkInstantiatedType && expected.baseType === baseType) {
        const ty = literalType
        this.tryUnifying(() => this.unify(ty, expected))
      }
    }
    for (const [name, v] of exp.members) {
      const member = structType.members.get(name)
      const ty = this.infer(v, true, member && substSelf(member.type, literalType))
      if (member === undefined) {
        this.error(`${capitalize(kind)} ${structType.name} has no member \`${name}'`, v.sourceLoc ?? exp.sourceLoc)
        continue
      }
      const memberType = substSelf(member.type, literalType)
      // A default has already been checked against the member's type;
      // the value of a default of a generic member has the instance's type.
      if (v instanceof ArkCall && v.fn instanceof ArkStructDefault) {
        v.type = memberType
        continue
      }
      this.boundFailure = undefined
      this.useLoc = v.sourceLoc
      const ok = this.unifyMember(memberType, ty)
      this.useLoc = undefined
      if (!ok) {
        this.error(this.boundFailure ?? `Member \`${name}' of ${kind} ${structType.name} should be ${typeName(memberType)}, but is ${typeName(ty)}`, v.sourceLoc ?? exp.sourceLoc)
      }
    }
    const missing = [...structType.members.keys()].filter((name) => !exp.members.has(name))
    if (missing.length > 0) {
      this.error(`Missing member${missing.length > 1 ? 's' : ''} of ${kind} ${structType.name}: ${missing.map((m) => `\`${m}'`).join(', ')}`, exp.sourceLoc)
    }
    return literalType
  }

  // Find the enum of a value matched against `patterns`, from its type, or
  // from a qualified pattern. `what` describes the value in error messages.
  // Returns the enum, if found, and the type of the value.
  subjectEnum(
    subject: ArkExp,
    patterns: ArkPattern[],
    what: string,
    sourceLoc?: Interval,
  ): [ArkEnumType | undefined, ArkType] {
    const subjectType = this.infer(subject)
    let matched = prune(subjectType)
    const base = matched instanceof ArkInstantiatedType ? matched.baseType : matched
    let enumType = base instanceof ArkEnumType ? base : undefined
    const qualified = patterns.find((p) => p.enumType !== undefined)
    if (enumType === undefined && qualified !== undefined) {
      enumType = qualified.enumType!
      const ty = isGeneric(enumType) ? this.freshInstance(enumType) : enumType
      if (isDynamic(matched)) {
        matched = ty
      } else if (this.unify(subjectType, ty)) {
        matched = prune(subjectType)
      } else {
        this.error(`The value ${what} has type ${typeName(subjectType)}, which is not an enum`, subject.sourceLoc ?? sourceLoc)
        enumType = undefined
      }
    }
    if (enumType === undefined && qualified === undefined) {
      this.error(`Cannot tell which enum the value ${what} belongs to; qualify a variant name, as in Enum.${patterns.find((p) => p.variant !== undefined)?.variant ?? 'Variant'}`, sourceLoc)
    }
    return [enumType, matched]
  }

  // Resolve a pattern to a variant of `enumType`, the enum of a value of
  // type `matched`; `what` is as for `subjectEnum`. Return the variant's
  // type, or undefined if there is an error.
  resolvePattern(pattern: ArkPattern, enumType: ArkEnumType, matched: ArkType, what: string): ArkStructType | undefined {
    if (pattern.enumType !== undefined && pattern.enumType !== enumType) {
      this.error(`Pattern is a variant of ${pattern.enumType.name}, but the value ${what} is ${typeName(matched)}`, pattern.sourceLoc)
      return undefined
    }
    const variantType = enumType.variants.get(pattern.variant!)
    if (variantType === undefined) {
      this.error(`Enum ${enumType.name} has no variant \`${pattern.variant}'`, pattern.sourceLoc)
      return undefined
    }
    pattern.variantType = variantType
    pattern.matchedType = matched
    return variantType
  }

  // Check a `match`: find the enum of the value matched, resolve each arm's
  // pattern to a variant of it, and check that the arms cover all its
  // variants (or, in relaxed mode, let an unmatched value raise an error at
  // run time).
  checkMatch(exp: ArkMatch, used: boolean, expected?: ArkType): ArkType {
    const [enumType, matched] = this.subjectEnum(exp.subject, exp.arms, 'matched', exp.sourceLoc)
    if (enumType === undefined) {
      exp.arms.forEach((arm) => this.infer(arm.body, used))
      this.anyReasons.set(exp, '')
      return ArkAnyType
    }
    const covered = new Set<string>()
    let wildcard = false
    for (const arm of exp.arms) {
      if (wildcard) {
        this.error('Unreachable arm of `match\': it comes after an `else\' arm', arm.sourceLoc)
      }
      if (arm.variant === undefined) {
        if (!wildcard && covered.size === enumType.variants.size) {
          this.error(`Unreachable \`else' arm: every variant of ${enumType.name} is matched by an earlier arm`, arm.sourceLoc)
        }
        wildcard = true
        continue
      }
      const variantType = this.resolvePattern(arm, enumType, matched, 'matched')
      if (variantType === undefined) {
        continue
      }
      if (covered.has(arm.variant)) {
        this.error(`Unreachable arm of \`match': variant ${variantType.name} is matched by an earlier arm`, arm.sourceLoc)
      }
      covered.add(arm.variant)
      if (enumType.unitVariants.has(arm.variant) && arm.members.size > 0) {
        this.error(`Variant ${variantType.name} has no members`, arm.sourceLoc)
        arm.variantType = undefined
        continue
      }
      for (const m of arm.members) {
        if (!variantType.members.has(m)) {
          this.error(`Variant ${variantType.name} has no member \`${m}'`, arm.sourceLoc)
        }
      }
    }
    const missing = [...enumType.variants.keys()].filter((v) => !covered.has(v))
    if (!wildcard && missing.length > 0 && !this.relaxed) {
      this.error(`\`match' does not cover variant${missing.length > 1 ? 's' : ''} ${missing.map((v) => `${enumType.name}.${v}`).join(', ')}: add ${missing.length > 1 ? 'arms for them' : 'an arm for it'}, or an \`else' arm`, exp.sourceLoc)
    }
    return this.armsType(exp, used, enumType, matched, expected)
  }

  // Check an `is` test.
  checkIs(exp: ArkIs): ArkType {
    const [enumType, matched] = this.subjectEnum(exp.exp, [exp.pattern], 'tested', exp.sourceLoc)
    if (enumType !== undefined) {
      this.resolvePattern(exp.pattern, enumType, matched, 'tested')
    }
    return ArkBooleanTraitType
  }

  // The type of the arms of a `match`. As with `if`, when the value is used,
  // the arms must have the same type; otherwise, they may differ.
  armsType(exp: ArkMatch, used: boolean, enumType: ArkEnumType, matched: ArkType, expected?: ArkType): ArkType {
    const {arms, matchedExp, sourceLoc} = exp
    // What is known about the value matched: an `else' arm is for the
    // variants that have no arm.
    const others = arms.map((arm) => arm.variant).filter((v) => v !== undefined)
    const armTypes = this.alternatives(arms.map((arm) => [
      arm.variant === undefined
        ? this.narrow(this.facts, matchedExp, enumType, matched, new Set(others), false)
        : this.narrow(this.facts, matchedExp, enumType, matched, new Set([arm.variant])),
      () => this.infer(arm.body, used, expected),
    ]))
    const types = (used ? this.adaptElements(arms.map((arm) => arm.body), armTypes) : armTypes)
      .filter((ty) => prune(ty) !== ArkNonterminatingType)
    if (types.length === 0) {
      return ArkNonterminatingType
    }
    if (!used) {
      return types.every((ty) => typeEquals(types[0], ty, sourceLoc)) ? types[0] : ArkVoidTraitType
    }
    for (const ty of types.slice(1)) {
      if (!this.unify(types[0], ty)) {
        this.error(`Arms of \`match' have different types: ${typeName(types[0])} and ${typeName(ty)}`, sourceLoc)
        break
      }
    }
    return types[0]
  }

  // Identify a variable that is not `var', or a member that is not `var' of
  // something with a path; undefined if `exp' is neither.
  path(exp: ArkExp): string | undefined {
    if (exp instanceof ArkNamedLoc) {
      if (exp.location.isVar) {
        return undefined
      }
      let id = this.locationIds.get(exp.location)
      if (id === undefined) {
        id = this.locationIds.size
        this.locationIds.set(exp.location, id)
      }
      return id.toString()
    }
    if (exp instanceof ArkProperty) {
      const obj = this.path(exp.obj)
      const structType = baseType(prune(exp.obj.type))
      // The members of variants are not `var'.
      if (obj !== undefined && structType instanceof ArkStructType
        && (structType instanceof ArkEnumType || structType.members.get(exp.prop)?.isVar === false)) {
        return `${obj}.${exp.prop}`
      }
    }
    return undefined
  }

  // The facts when what is known about `exp' is narrowed to `variants', or,
  // if `matches' is false, to the other variants.
  narrow(facts: Facts, exp: ArkExp, enumType: ArkEnumType, matched: ArkType, variants: Set<string>, matches = true): Facts {
    const path = this.path(exp)
    if (path === undefined) {
      return facts
    }
    const known = facts.get(path)?.variants ?? new Set(enumType.variants.keys())
    return new Map([...facts, [path, {
      enumType,
      matched,
      variants: new Set([...known].filter((v) => variants.has(v) === matches)),
    }]])
  }

  // The facts when the value of `cond', which has been checked, is `value'.
  assume(facts: Facts, cond: ArkExp, value: boolean): Facts {
    if (cond instanceof ArkIs) {
      const {variant, variantType, matchedType} = cond.pattern
      return variantType === undefined
        ? facts
        : this.narrow(facts, cond.exp, variantType.enumType!, matchedType!, new Set([variant!]), value)
    }
    if (cond instanceof ArkInvoke && cond.prop === 'not') {
      return this.assume(facts, cond.obj, !value)
    }
    if (cond instanceof ArkAnd || cond instanceof ArkOr) {
      // The value of the left operand for which the right is evaluated.
      const goesOn = cond instanceof ArkAnd
      const both = this.assume(this.assume(facts, cond.left, goesOn), cond.right, value)
      return value === goesOn ? both : eitherFacts(this.assume(facts, cond.left, value), both)
    }
    return facts
  }

  // Check `f', which checks code that is evaluated given `facts', and may not
  // be evaluated, or may be later; the facts are then restored.
  given<T>(facts: Facts, f: () => T): T {
    const outer = this.facts
    this.facts = facts
    const res = f()
    this.facts = outer
    return res
  }

  // Infer the types of alternatives, only one of which is evaluated, each
  // given some facts. What is known afterwards is what is known at the end
  // of each alternative that does not leave the code that they are part of.
  alternatives(alternatives: [Facts, () => ArkType][]): ArkType[] {
    const before = this.facts
    let after: Facts | undefined
    const types = alternatives.map(([facts, infer]) => {
      this.facts = facts
      const ty = infer()
      if (prune(ty) !== ArkNonterminatingType) {
        after = after === undefined ? this.facts : eitherFacts(after, this.facts)
      }
      return ty
    })
    this.facts = after ?? before
    return types
  }

  // The type of a member of an enum value that is known to be a given
  // variant, or undefined if it is not known to be one.
  narrowedMember(exp: ArkProperty): ArkType | undefined {
    const path = this.path(exp.obj)
    const fact = path === undefined ? undefined : this.facts.get(path)
    if (fact?.variants.size !== 1) {
      return undefined
    }
    const variantType = fact.enumType.variants.get([...fact.variants][0])!
    const member = variantType.members.get(exp.prop)
    if (member === undefined) {
      this.error(`Variant ${variantType.name} has no member \`${exp.prop}'`, exp.sourceLoc)
      this.anyReasons.set(exp, '')
      return ArkAnyType
    }
    this.narrowed.add(exp)
    return substSelf(member.type, fact.matched)
  }

  // Check that the member assigned by an assignment to a property of a
  // struct is declared `var`.
  checkVarMember(lexp: ArkProperty) {
    const objType = prune(lexp.obj.type)
    const structType = objType instanceof ArkInstantiatedType ? objType.baseType : objType
    if (structType instanceof ArkStructType) {
      const member = structType.members.get(lexp.prop)
      // The members of variants are not `var'.
      if (member === undefined ? this.narrowed.has(lexp) : !member.isVar) {
        this.error(`Cannot assign to non-'var' member \`${lexp.prop}'`, lexp.sourceLoc)
      }
    }
  }

  // Infer the type of `exp`. `used` is false when the value of `exp` is
  // discarded, as for a statement in the middle of a sequence. `expected_`
  // is the type wanted where `exp` is used, if known; if it involves a
  // user-defined trait, to which values may be converted, or a type that literal
  // numbers may have, it is passed on to the parts of `exp` that make its value.
  infer(exp: ArkExp, used = true, expected_?: ArkType): ArkType {
    if (!used) {
      this.unused.add(exp)
    }
    const expected = expected_ !== undefined && (mentionsTrait(expected_) || mentionsLiteralType(expected_) || mentionsComplex(expected_))
      ? prune(expected_)
      : undefined
    let ty = this.doInfer(exp, used, expected)
    if (expected !== undefined) {
      this.useLoc = exp.sourceLoc
      ty = this.convert(this.adaptLiteral(exp, ty, expected), expected)
      this.useLoc = undefined
    }
    exp.type = ty
    this.exps.push(exp)
    return ty
  }

  // Infer the type of a statement.
  inferStatement(exp: ArkExp): ArkType {
    this.statements.push(exp)
    return this.infer(exp, false)
  }

  doInfer(exp: ArkExp, used: boolean, expected?: ArkType): ArkType {
    if (exp instanceof ArkGlobal && exp.type instanceof ArkFnType) {
      // Each use of a generic function has its own type arguments.
      return this.instantiate(exp.type, new Set(exp.type.typeParameters))
    } else if (exp instanceof ArkLiteral || exp instanceof ArkGlobal) {
      return exp.type
    } else if (exp instanceof ArkNamedLoc) {
      const location = exp.location
      this.locations.add(location)
      const scheme = this.schemes.get(location)
      return scheme === undefined ? location.type : this.useLocation(exp, scheme)
    } else if (exp instanceof ArkInstantiate) {
      const {location} = exp.ref
      this.locations.add(location)
      const scheme = this.schemes.get(location)
      const fresh = new Map<ArkTypeVar, ArkType>()
      this.useTypeArgs(exp.typeArgs, [[exp.typeParameters, fresh]])
      if (scheme === undefined) {
        // In its own body, a function has its own type arguments.
        return location.type
      }
      const ty = this.useLocation(exp.ref, scheme, fresh)
      for (const p of exp.typeParameters) {
        if (!fresh.has(p)) { // It is not used in the function's type.
          fresh.set(p, this.newVar())
        }
      }
      return ty
    } else if (exp instanceof ArkTyped) {
      this.adopt(exp.annotation, this.level)
      this.inferAnnotated(exp.exp, exp.annotation)
      return exp.annotation
    } else if (exp instanceof ArkLaunch) {
      const ty = this.given(this.facts, () => this.infer(exp.exp))
      return new ArkInstantiatedType(ArkOperationTraitType, [ty])
    } else if (exp instanceof ArkAwait) {
      const ty = this.infer(exp.exp)
      if (isDynamic(prune(ty))) {
        return ArkAnyType
      }
      const resultType = this.newVar()
      if (!this.unify(new ArkInstantiatedType(ArkOperationTraitType, [resultType]), ty)) {
        this.error(`Only an Operation can be awaited, not a value of type ${typeName(ty)}`, exp.sourceLoc)
      }
      return resultType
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
      // The value yielded has the generator's yield type, and the value of
      // the `yield' expression, which is passed to the step's `next', has
      // its send type.
      const gen = exp.fn as ArkGenerator
      const ty = this.infer(exp.exp, true, gen.yieldType)
      if (!this.accepts(gen.yieldType, ty, exp.exp.sourceLoc)) {
        this.error(`Type of \`yield' expression ${typeName(ty)} does not match generator's yield type ${typeName(gen.yieldType)}`, exp.sourceLoc)
      }
      return gen.sendType
    } else if (exp instanceof ArkReturn) {
      const ty = this.infer(exp.exp, true, exp.fn instanceof ArkGenerator ? undefined : exp.fn.returnType)
      if (exp.fn instanceof ArkGenerator) {
        // Returning from a generator ends it, giving Step.Done.
        if (!this.unify(ty, ArkVoidTraitType)) {
          this.error('A generator may not return a value', exp.sourceLoc)
        }
      } else if (!this.accepts(exp.fn.returnType, ty, exp.exp.sourceLoc)) {
        this.error('Type of `return\' expression does not match function return type', exp.sourceLoc)
      }
      return ArkNonterminatingType
    } else if (exp instanceof ArkFn) {
      this.adopt(exp.type, this.level)
      exp.type.typeParameters.forEach((p) => this.adopt(p, this.level))
      if (exp instanceof ArkGenerator) {
        this.adopt(exp.yieldType, this.level)
        this.adopt(exp.sendType, this.level)
      }
      // A generator's body's value is not returned.
      const bodyType = this.given(this.facts, () => (exp instanceof ArkGenerator
        ? this.inferStatement(exp.body)
        : this.infer(exp.body, true, exp.returnType)))
      if (exp instanceof ArkGenerator) {
        // A generator whose `yield' expressions' values are not used is
        // sent `void'.
        const sendType = prune(exp.sendType)
        if (sendType instanceof ArkTypeVar && !this.polymorphic.has(sendType)
          && sendType.name === undefined) {
          this.unify(sendType, ArkVoidTraitType)
        }
      } else if (prune(bodyType) !== ArkNonterminatingType
        && !this.accepts(exp.returnType, bodyType, exp.body.sourceLoc)) {
        this.error('Type of function body does not match function return type', exp.sourceLoc)
      }
      // A generic function that is not generalized by a `let' is used once.
      return this.rigidFns.has(exp)
        ? exp.type
        : this.instantiate(exp.type, new Set(exp.type.typeParameters))
    } else if (exp instanceof ArkTypeFn) {
      const fn = innerFn(exp)!
      // The functions in impls and traits have no type arguments here, and
      // nor does a function bound by a `let'.
      if (exp.typeArgs === undefined || this.rigidFns.has(fn)) {
        exp.typeArgs = undefined
        return this.infer(exp.fn)
      }
      this.rigidFns.add(fn)
      const ty = this.infer(exp.fn)
      const fresh = new Map<ArkTypeVar, ArkType>()
      const res = this.instantiate(ty, new Set(fn.type.typeParameters), fresh)
      this.useTypeArgs(exp.typeArgs, [[fn.type.typeParameters, fresh]])
      return res
    } else if (exp instanceof ArkCall) {
      const fnType = prune(this.infer(exp.fn))
      const paramTypes = fnType instanceof ArkFnType ? fnType.params : undefined
      const argTypes = exp.args.map((a, i) => this.infer(a, true, paramTypes?.[i]?.type))
      if (isDynamic(fnType) || fnType === ArkNonterminatingType) {
        return ArkAnyType
      } else if (fnType instanceof ArkFnType) {
        // A generator's `next' may be called without an argument when it is
        // sent `void'.
        if (exp.args.length === 0 && isGenType(fnType)
          && this.unify(fnType.params![0].type, ArkVoidTraitType)) {
          return fnType.returnType
        }
        this.checkArgs(fnType.params, argTypes, exp.args, exp.sourceLoc)
        return fnType.returnType
      } else if (isUnknown(fnType)) {
        const returnType = this.newVar()
        this.unify(fnType, new ArkFnType(
          argTypes.map((ty, i) => new ArkTypedId(`arg${i}`, ty)),
          returnType,
        ))
        return returnType
      }
      this.error('Invalid call', exp.sourceLoc)
      return ArkAnyType
    } else if (exp instanceof ArkInvoke) {
      const objType = this.infer(exp.obj)
      // A literal complex number may yet have the type of the argument.
      const paramTypes = complexPart(objType) !== undefined && isLiteralComplex(exp.obj) ? [] : this.paramTypes(exp, objType)
      const argTypes = exp.args.map((a, i) => this.infer(a, true, paramTypes[i]))
      // If the object is a literal number, it has the type of the other operand.
      const [otherType] = argTypes.map(prune)
      const isOtherComplex = argTypes.length === 1 && complexPart(otherType) !== undefined && isLiteralComplex(exp.obj)
      const hasOtherType = argTypes.length === 1 && isLiteralNumber(exp.obj) && !ArkStructTraitType.methods.has(exp.prop)
        ? literalType(otherType) !== undefined || isUnknown(otherType) || (otherType === ArkAnyType && arithmeticMethods.has(exp.prop))
        : exp.prop === 'equals' && literalType(otherType) !== undefined && isLiteralNumber(exp.obj)
      return this.invoke(exp, isOtherComplex || hasOtherType ? otherType : objType, argTypes)
    } else if (exp instanceof ArkAssociatedFn) {
      this.infer(exp.obj)
      return this.inferAssociatedFn(exp)
    } else if (exp instanceof ArkVariantRef) {
      // The value of a unit variant, or the descriptor of a variant with
      // members.
      this.infer(exp.obj)
      if (exp.enumType.unitVariants.has(exp.prop)) {
        if (exp.instance !== undefined) {
          this.checkTypeArguments(exp.instance, exp.sourceLoc)
          return exp.instance
        }
        return isGeneric(exp.enumType) ? this.freshInstance(exp.enumType) : exp.enumType
      }
      return ArkStructTraitType
    } else if (exp instanceof ArkIsVariant) {
      this.infer(exp.exp)
      return ArkBooleanTraitType
    } else if (exp instanceof ArkError) {
      return ArkNonterminatingType
    } else if (exp instanceof ArkBareVariant) {
      const initTypes = new Map<string, ArkType>()
      for (const [name, v] of exp.inits ?? []) {
        initTypes.set(name, this.infer(v))
      }
      const ty = this.newVar()
      this.bareVariants.push({exp, ty, initTypes})
      return ty
    } else if (exp instanceof ArkMatch) {
      return this.checkMatch(exp, used, expected)
    } else if (exp instanceof ArkIs) {
      return this.checkIs(exp)
    } else if (exp instanceof ArkVariantMember) {
      this.infer(exp.obj)
      const member = exp.arm.variantType?.members.get(exp.prop)
      if (member === undefined) {
        this.anyReasons.set(exp, '') // An error has been reported.
        return ArkAnyType
      }
      return substSelf(member.type, exp.arm.matchedType!)
    } else if (exp instanceof ArkStructDefault) {
      // The closure that computes a member's default.
      this.infer(exp.obj)
      const member = exp.structType.members.get(exp.prop)!
      return new ArkFnType([], member.type)
    } else if (exp instanceof ArkProperty) {
      const objType = this.infer(exp.obj)
      return this.narrowedMember(exp) ?? this.property(exp, objType)
    } else if (exp instanceof ArkSet) {
      const lvalType = this.infer(exp.lexp)
      const ty = this.infer(exp.exp, true, lvalType)
      if (exp.lexp instanceof ArkProperty) {
        this.checkVarMember(exp.lexp)
      }
      const ok = exp.lexp instanceof ArkProperty
        ? this.unifyMember(lvalType, ty)
        : this.accepts(lvalType, ty, exp.exp.sourceLoc)
      if (!ok) {
        this.error('Type error in assignment', exp.sourceLoc)
      }
      return ArkVoidTraitType
    } else if (exp instanceof ArkImpl) {
      this.infer(exp.descriptor)
      // The conditions of an impl of a trait must imply those of the impls
      // of its super-traits.
      for (const superTrait of exp.trait?.superTraits ?? []) {
        const impl = implsFor(baseType(exp.structType!), this.builtinImpls).get(superTrait)
        if (impl !== undefined && !this.meetsConditions(impl, implEnvironment(impl, exp.structType!))) {
          this.error(`Implementing ${exp.trait!.name} for ${typeName(exp.structType!)} requires it to implement ${superTrait.name}, but ${this.boundFailure}`, exp.sourceLoc)
        }
      }
      for (const [name, method] of exp.methods) {
        // The type of a method of a trait impl is that of the trait's
        // method, for the impl's struct.
        const fn = innerFn(method)
        const functionName = [...exp.trait?.functions.keys() ?? []].find((f) => associatedFnName(f) === name)
        const traitType = functionName === undefined
          ? exp.trait?.methods.get(name)?.type
          : exp.trait!.functions.get(functionName)
        if (fn !== undefined && traitType !== undefined) {
          const {expected, sameParams} = this.expectedMethodType(exp, fn.type, traitType)
          if (!sameParams || !this.unify(fn.type, expected)) {
            this.error(`Method \`${functionName ?? name}' should have type ${typeName(expected)}, as in trait ${exp.trait!.name}, but has type ${typeName(fn.type)}`, method.sourceLoc)
          }
        }
        this.infer(method)
      }
      return ArkVoidTraitType
    } else if (exp instanceof ArkStructDecl) {
      // A generic struct's type parameters are polymorphic.
      for (const v of exp.structType.typeParameters) {
        this.polymorphic.add(v)
      }
      for (const [name, fn] of exp.defaults) {
        this.checkDefault(name, exp.structType.members.get(name)!.type, fn)
      }
      return exp.type
    } else if (exp instanceof ArkEnumDecl) {
      // A generic enum's type parameters are polymorphic.
      for (const v of exp.enumType.typeParameters) {
        this.polymorphic.add(v)
      }
      for (const [variantName, defaults] of exp.defaults) {
        const variant = exp.enumType.variants.get(variantName)!
        for (const [name, fn] of defaults) {
          this.checkDefault(name, variant.members.get(name)!.type, fn)
        }
      }
      return exp.type
    } else if (exp instanceof ArkStructLiteral) {
      if (exp.descriptor !== undefined) {
        this.infer(exp.descriptor)
      }
      if (exp.structType === undefined) {
        // The default methods of a trait, or a struct read from Ark code,
        // which has no static types.
        exp.members.forEach((v) => this.infer(v))
        return ArkStructTraitType
      }
      return this.checkStructLiteral(exp, exp.structType, expected)
    } else if (exp instanceof ArkListLiteral) {
      if (expected instanceof ArkInstantiatedType && expected.baseType === ArkListTraitType) {
        const [elemType] = expected.typeArguments.values()
        exp.list.forEach((v) => this.inferElement(v, elemType))
        return expected
      }
      return this.literalType(
        exp,
        ArkListTraitType,
        [[this.inferElements(exp.list), 'List elements']],
      )
    } else if (exp instanceof ArkMapLiteral) {
      if (expected instanceof ArkInstantiatedType && expected.baseType === ArkMapTraitType) {
        const [keyType, valueType] = expected.typeArguments.values()
        for (const [k, v] of exp.map) {
          this.inferElement(k, keyType)
          this.inferElement(v, valueType)
        }
        return expected
      }
      const keyTypes = this.inferElements([...exp.map.keys()])
      const valueTypes = this.inferElements([...exp.map.values()])
      return this.literalType(
        exp,
        ArkMapTraitType,
        [[keyTypes, 'Map keys'], [valueTypes, 'Map values']],
      )
    } else if (exp instanceof ArkLet) {
      const outerLevel = this.level
      this.level += 1
      for (const bv of exp.boundVars) {
        this.locations.add(bv.location)
        this.adopt(bv.location.type, this.level)
      }
      // The functions may use each other with any type arguments. First check
      // those whose types are not fully declared, so that as much as possible
      // is known about them when they are used by the rest.
      const declared: ArkBoundVar[] = []
      const undeclared: ArkBoundVar[] = []
      const typeParams = new Set<ArkTypeVar>()
      const outerErrors = this.errors.length
      for (const bv of exp.boundVars) {
        const fn = bv.location.isVar || bv.isAnnotated ? undefined : innerFn(bv.init)
        if (fn !== undefined) {
          this.rigidFns.add(fn)
          if (fn.type.typeParameters.length > 0) {
            this.adopt(fn.type, this.level)
            fn.type.typeParameters.forEach((p) => {
              this.adopt(p, this.level)
              typeParams.add(p)
            })
            this.unify(bv.location.type, fn.type)
            this.schemes.set(bv.location, new Set(fn.type.typeParameters))
            this.earlyUses.set(bv.location, new Map())
          }
        }
        const isDeclared = bv.isAnnotated || (fn !== undefined && this.isDeclared(fn.type));
        (isDeclared ? declared : undeclared).push(bv)
      }
      for (const bv of [...undeclared, ...declared]) {
        if (bv.isAnnotated) {
          this.inferAnnotated(bv.init, bv.location.type)
          continue
        }
        // In its own body, a function has its own type arguments.
        const scheme = this.schemes.get(bv.location)
        this.schemes.delete(bv.location)
        const ty = this.infer(bv.init)
        if (!this.unify(bv.location.type, ty)) {
          this.error(`Type of \`${bv.location.name}' does not match its uses`, bv.init.sourceLoc)
        }
        if (scheme !== undefined) {
          this.schemes.set(bv.location, scheme)
        }
      }
      this.resolveAllDeferred(outerLevel)
      this.checkEarlyUses(exp.boundVars, typeParams, outerErrors)
      for (const bv of exp.boundVars) {
        // Generalize only immutable bindings of functions (the "value
        // restriction"); lower the levels of the type variables of other
        // bindings so that they are not generalized by an outer `let`. A
        // binding with a type annotation has just that type.
        if (!bv.location.isVar && !bv.isAnnotated && innerFn(bv.init) !== undefined) {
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
      return this.infer(exp.body, used, expected)
    } else if (exp instanceof ArkSequence) {
      const last = exp.exps.length - 1
      const types = exp.exps.map((e, i) => (i === last ? this.infer(e, used, expected) : this.inferStatement(e)))
      return types.length === 0 ? ArkVoidTraitType : types[types.length - 1]
    } else if (exp instanceof ArkIf) {
      const condType = this.infer(exp.cond)
      if (!this.unify(condType, ArkBooleanTraitType)) {
        this.error('Condition of `if\' must be Bool', exp.sourceLoc)
      }
      const [thenType, elseType] = this.alternatives([
        [this.assume(this.facts, exp.cond, true), () => (exp.elseExp === undefined ? this.infer(exp.thenExp, false) : this.infer(exp.thenExp, used, expected))],
        [
          this.assume(this.facts, exp.cond, false),
          () => (exp.elseExp === undefined ? ArkVoidTraitType : this.infer(exp.elseExp, used, expected)),
        ],
      ])
      if (exp.elseExp === undefined) {
        return ArkVoidTraitType
      }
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
          : ArkVoidTraitType
      }
      const [thenAdapted, elseAdapted] = this.adaptElements([exp.thenExp, exp.elseExp], [thenType, elseType])
      if (!this.unify(thenAdapted, elseAdapted)) {
        this.error(`Branches of \`if' have different types: ${typeName(thenType)} and ${typeName(elseType)}`, exp.sourceLoc)
      }
      return thenAdapted
    } else if (exp instanceof ArkAnd || exp instanceof ArkOr) {
      const leftType = this.infer(exp.left)
      // The right operand is evaluated only if the left is true, for `and',
      // or false, for `or'.
      const rightType = this.given(
        this.assume(this.facts, exp.left, exp instanceof ArkAnd),
        () => this.infer(exp.right),
      )
      if (!this.unify(leftType, ArkBooleanTraitType)
        || !this.unify(rightType, ArkBooleanTraitType)) {
        const op = exp instanceof ArkAnd ? 'and' : 'or'
        this.error(`Arguments to \`${op}' must be Bool`, exp.sourceLoc)
      }
      return ArkBooleanTraitType
    } else if (exp instanceof ArkLoop) {
      const loop = {type: this.newVar() as ArkType, broken: false}
      this.loops.set(exp, loop)
      this.given(this.facts, () => this.inferStatement(exp.body))
      return loop.broken ? loop.type : ArkNonterminatingType
    }
    /* c8 ignore next 2 -- All kinds of expression are dealt with above. */
    return exp.type
  }

  // Check an expression whose type is given by a type annotation.
  inferAnnotated(exp: ArkExp, annotation: ArkType) {
    if (exp instanceof ArkFn && exp.type.typeParameters.length === 0) {
      // Let the annotation give the types that the function leaves out, and
      // its result be converted to the annotation's. If they do not match,
      // the error is reported below.
      this.adopt(exp.type, this.level)
      this.tryUnifying(() => this.unify(exp.type, annotation))
    }
    const ty = this.infer(exp, true, annotation)
    if (!this.accepts(annotation, ty, exp.sourceLoc)) {
      this.error(this.boundFailure ?? `Expecting ${typeName(annotation)} found ${typeName(ty)}`, exp.sourceLoc)
    }
  }

  // Infer the type of an element of a list or map literal whose elements'
  // type is known.
  inferElement(exp: ArkExp, elemType: ArkType) {
    const ty = this.infer(exp, true, elemType)
    if (!this.accepts(elemType, ty, exp.sourceLoc)) {
      this.error(this.boundFailure ?? `Expecting ${typeName(elemType)} found ${typeName(ty)}`, exp.sourceLoc)
    }
  }

  // Check a closure that computes the default of a member of a struct or
  // variant.
  checkDefault(name: string, memberType: ArkType, fn: ArkFn) {
    if (mentionsTrait(memberType) || mentionsLiteralType(memberType) || mentionsComplex(memberType)) {
      // Let the default be converted to the member's type.
      this.unify(fn.returnType, memberType)
    }
    this.infer(fn)
    if (!this.unifyMember(memberType, fn.returnType)) {
      this.error(`Default of member \`${name}' does not match its type`, fn.body.sourceLoc)
    }
  }

  // The type that a method of a trait impl should have, given its type as
  // declared, and that of the trait's method. The method's type parameters
  // correspond to those of the trait's method; `sameParams` is whether there
  // are as many, with the same bounds.
  expectedMethodType(
    impl: ArkImpl,
    type: ArkFnType,
    traitType: ArkFnType,
  ): {expected: ArkFnType, sameParams: boolean} {
    const trait = impl.trait!
    const params = traitType.typeParameters
    const traitEnv = new Map(impl.traitArgs?.map((arg, i) => [trait.typeParameters[i], arg]))
    const inImpl = (ty: ArkType) => substSelf(ty, impl.structType!, traitEnv)
    if (params.length !== type.typeParameters.length) {
      return {expected: inImpl(traitType) as ArkFnType, sameParams: false}
    }
    const renaming = new Map(params.map((p, i) => [p, type.typeParameters[i]]))
    const rename = (ty: ArkType) => substitute(inImpl(ty), renaming)
    const sameParams = params.every((p, i) => {
      const expected = p.bounds.map(rename)
      const given = type.typeParameters[i].bounds
      return expected.length === given.length
        && expected.every((b, j) => typeEquals(b, given[j], undefined))
    })
    // If the bounds differ, keep the trait's type parameters, to show them in
    // the error message.
    return {expected: (sameParams ? rename : inImpl)(traitType) as ArkFnType, sameParams}
  }

  // Report statements that discard a value. Those whose types are not known
  // could not be stored in a variable either, so are not reported, and nor are
  // those that contain other errors.
  checkStatements() {
    const errorLocs = this.errors.map((e) => e.source).filter((l) => l !== undefined)
    for (const statement of this.statements) {
      let exp = statement
      for (let part = resultPart(exp); part !== exp; part = resultPart(exp)) {
        exp = part
      }
      const ty = prune(exp.type)
      const hasValue = ty !== ArkVoidTraitType && ty !== ArkNonterminatingType && !isDynamic(ty)
        && !isBindable(ty)
      const loc = exp.sourceLoc
      if (hasValue && !(exp instanceof ArkIf || exp instanceof ArkMatch) && loc !== undefined
        && errorLocs.every((l) => !isWithin(l, loc))) {
        this.error(`This statement discards a value of type ${typeName(ty)}: use \`let _ = ...' to discard it`, loc)
      }
    }
  }

  // How a type involves Any, other than in function types: 'any' if it
  // contains Any, 'unknown' if it contains a type
  // variable that is unbound and not polymorphic, or undefined if neither.
  anyIn(ty_: ArkType): 'any' | 'unknown' | undefined {
    const ty = prune(ty_)
    if (ty === ArkAnyType) {
      return 'any'
    }
    if (ty instanceof ArkTypeVar) {
      return this.polymorphic.has(ty) || ty.isRigid ? undefined : 'unknown'
    }
    // A function's type is not checked: its result will be. Nor is a
    // generator's Step: the values taken from it will be.
    if (ty instanceof ArkInstantiatedType && ty.baseType === ArkStepType) {
      return undefined
    }
    let types: ArkType[] = []
    if (ty instanceof ArkInstantiatedType) {
      types = [...ty.typeArguments.values()]
    }
    const kinds = types.map((t) => this.anyIn(t))
    return kinds.includes('any') ? 'any' : kinds.find((k) => k !== undefined)
  }

  // Report used expressions whose types involve Any. To avoid reporting
  // the consequences of an Any, report only the innermost such expressions,
  // and not references to variables, whose types come from elsewhere.
  checkForAny() {
    const found: {exp: ArkExp, kind: 'any' | 'unknown'}[] = []
    for (const exp of this.exps) {
      const kind = this.anyIn(exp.type)
      if (kind !== undefined && !this.unused.has(exp) && exp.sourceLoc !== undefined) {
        found.push({exp, kind})
      }
    }
    const reported = new Set<ArkExp>()
    const errorLocs = this.errors.map((e) => e.source).filter((l) => l !== undefined)
    for (const [i, {exp, kind}] of found.entries()) {
      const loc = exp.sourceLoc!
      // Don't report the consequences of other errors.
      if (errorLocs.some((l) => isWithin(l, loc))) {
        continue
      }
      // Expressions are found children first, so any inner expression is an
      // earlier one.
      const hasInner = found.slice(0, i).some((other) => isWithin(other.exp.sourceLoc!, loc))
      // A variable's type, and the type of a `let` or sequence, which is that
      // of its body or last expression, come from elsewhere.
      const passedOn = exp instanceof ArkNamedLoc || exp instanceof ArkLet
        || exp instanceof ArkSequence
      if (!hasInner && !passedOn && !reported.has(exp)) {
        reported.add(exp)
        const reason = this.anyReasons.get(exp)
        if (reason !== '') {
          const message = reason ?? (kind === 'any'
            ? `Expression has type ${typeName(exp.type)}, but Any is only allowed in relaxed mode`
            : 'Cannot infer the type of this expression')
          this.error(message, loc)
        }
      }
    }
  }

  // Replace type variables by the types they stand for, and unbound type
  // variables by Any, in the types of every expression and location. The
  // type variables of polymorphic functions, those that are generalized or
  // named by type parameters (and their instances), are kept.
  resolveTypes() {
    const keep = (v: ArkTypeVar) => this.polymorphic.has(v) || v.name !== undefined
    const resolve = (ty: ArkType) => mapType(
      ty,
      (t) => (t instanceof ArkTypeVar && !keep(t) ? ArkAnyType : undefined),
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
      if (exp instanceof ArkGenerator) {
        exp.yieldType = resolve(exp.yieldType)
        exp.sendType = resolve(exp.sendType)
      }
      exp.type = resolve(exp.type)
    }
    for (const location of this.locations) {
      location.type = resolve(location.type)
    }
  }
}

// Type-check an expression. In relaxed mode, types may involve Any.
export function typecheck(
  exp: ArkExp,
  relaxed = false,
  // The program's impls for built-in types.
  builtinImpls: BuiltinImpls = new Map(),
  // In interactive mode, what is known from earlier lines.
  session?: Session,
  // The type arguments written in the program, and where.
  typeUses: [Map<ArkTypeVar, ArkType>, Interval][] = [],
): ArkCompilerError[] {
  const checker = new TypeChecker(builtinImpls)
  if (session !== undefined) {
    checker.schemes = session.schemes
    checker.polymorphic = session.polymorphic
    checker.trail = session.trail
  }
  checker.relaxed = relaxed
  checker.infer(exp)
  checker.resolveAllDeferred()
  checker.resolveTypeArgs()
  if (!relaxed) {
    checker.checkForAny()
  }
  // Checking the types must not affect inference, so undo any changes.
  checker.tryUnifying(() => {
    for (const [typeArgs, source] of typeUses) {
      checker.checkWrittenType(typeArgs, source)
    }
    return false
  })
  if (!relaxed) {
    checker.checkStatements()
  }
  checker.resolveTypes()
  return checker.errors
}
