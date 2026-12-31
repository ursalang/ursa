// Ark types.
// © Reuben Thomas 2025
// Released under the MIT license.

import {type Interval} from 'ohm-js'

import {type ArkTypedId} from './data.js'
import {
  debug,
} from './util.js'

export type ArkType =
  ArkStructType | ArkTraitType | ArkFnType
  | ArkInstantiatedType | ArkTypeVariable | ArkTypeVar

// FIXME: use symbol, not string
type ArkTypeVariable = string

export const ArkUnknownType = 'Unknown'
export const ArkNonterminatingType = 'Nonterminating'
export const ArkAnyType = 'Any'
export const ArkSelfType = 'Self'

// A type variable, used by type inference.
// While unbound, `instance` is undefined; once unification binds the
// variable, `instance` is the type it stands for.
// `level` is the let-nesting depth at which the variable was created, used
// to decide which variables to generalize; it is undefined until the type
// checker first meets the variable.
// `bounds` are the traits that the type the variable stands for must
// implement, from a bound on a type parameter such as `T: Num`. A bound may
// also be an instance of a generic trait, such as `List<Num>`.
export class ArkTypeVar {
  static nextId = 0

  public id: number

  public instance: ArkType | undefined = undefined

  public bounds: ArkType[] = []

  // Whether the variable stands for Self in a user-defined trait: it is
  // bounded by the trait, and is replaced by the type of the receiver when
  // a method of the trait is used.
  public isSelf = false

  // Whether the variable is a type parameter, as opposed to an instance of
  // one: it is never bound, as nothing is known about the type it stands
  // for but its bounds.
  public isRigid = false

  constructor(public level?: number, public name?: string) {
    this.id = ArkTypeVar.nextId
    ArkTypeVar.nextId += 1
  }
}

// Follow the bindings of type variables to find the type a type stands for.
// The bindings are not shortened, as they may later be undone.
export function prune(ty: ArkType): ArkType {
  while (ty instanceof ArkTypeVar && ty.instance !== undefined) {
    ty = ty.instance
  }
  return ty
}

// The state of a type variable, saved so that changes to it can be undone.
export type SavedTypeVar = {
  v: ArkTypeVar
  instance: ArkType | undefined
  level: number | undefined
  bounds: ArkType[]
}

// Undo changes to type variables, given their states before each change.
export function undoTypeVars(trail: SavedTypeVar[]) {
  for (const {
    v, instance, level, bounds,
  } of trail.toReversed()) {
    v.instance = instance
    v.level = level
    v.bounds = bounds
  }
}

export class ArkMemberType {
  constructor(
    public type: ArkType,
    public isVar: boolean = false,
    // Whether the member has a default value, so that a struct literal
    // need not give it.
    public hasDefault: boolean = false,
  ) {}
}

// An impl.
export class Impl {
  constructor(
    // The source of the impl, and of the block that it is in.
    public impl: Interval,
    public block: Interval,
    // The impl's type parameters, in the order of the type parameters of the
    // type it is for that they stand for. The types of the impl's methods
    // are in terms of them. A bound on one is a condition: the impl is only
    // for the types whose arguments satisfy it.
    public typeParameters: ArkTypeVar[] = [],
    // For an impl of a generic trait, the trait's type arguments.
    public traitArgs: ArkType[] = [],
  ) {}

  // Whether code at `use` may use the impl: like a variable, it is in scope
  // from where it is to the end of its block. Code without a location, or
  // from other source (which cannot name the struct), is allowed.
  contains(use: Interval | undefined): boolean {
    return use === undefined || use.sourceString !== this.impl.sourceString
      || (use.startIdx >= this.impl.startIdx && use.endIdx <= this.block.endIdx)
  }

  // Whether code at `use` comes after the start of the impl, in its scope or
  // not.
  isBefore(use: Interval | undefined): boolean {
    return use === undefined || use.sourceString !== this.impl.sourceString
      || use.startIdx >= this.impl.startIdx
  }
}

// The impls of traits for built-in types in a program. They are not kept in
// the types, as they belong only to the program.
export type BuiltinImpls = Map<ArkType, Map<ArkTraitType, Impl>>

// The traits that a type implements, and the impls of them.
export function implsFor(ty: ArkType, builtinImpls: BuiltinImpls): Map<ArkTraitType, Impl> {
  return builtinImpls.get(ty) ?? (ty instanceof ArkStructType ? ty.traits : new Map<ArkTraitType, Impl>())
}

// Whether a type has an associated function that a trait gives: the one of the
// given name, or any if no name is given.
export function hasTraitFunction(ty: ArkType, builtinImpls: BuiltinImpls, name?: string): boolean {
  for (const trait of implsFor(ty, builtinImpls).keys()) {
    if (name === undefined ? trait.functions.size > 0 : trait.functions.has(name)) {
      return true
    }
  }
  return false
}

// A struct type. A declared struct has a name, and is compared by
// identity (nominally).
export class ArkStructType {
  constructor(
    public name: string,
    // public superType: ArkStructType,
    public members: Map<string, ArkMemberType>,
    public typeParameters: ArkTypeVar[] = [],
  ) {}

  // The struct's inherent methods, and the impls that give them.
  public methods = new Map<string, ArkMethodType>()
  public methodImpls = new Map<string, Impl>()

  // The traits the struct implements, and the impls of them.
  public traits = new Map<ArkTraitType, Impl>()

  // The struct's associated functions: the functions in its impls that do
  // not have a `self` parameter.
  public functions = new Map<string, {type: ArkFnType, impl: Impl}>()

  // Whether the struct is Complex, whose values can be written as literals.
  public isComplex = false

  // For a variant of an enum, the enum.
  public enumType: ArkEnumType | undefined = undefined
}

// An enum: a nominal type whose values are each one of its variants.
// An enum is a struct type with no members of its own, so that it can have
// impls, methods and traits as a struct can. Each variant is a struct type
// (whose name is qualified by the enum's name) giving the variant's
// members; the value of a variant has the enum's type.
export class ArkEnumType extends ArkStructType {
  constructor(
    name: string,
    // The variants, in order of declaration.
    public variants: Map<string, ArkStructType> = new Map(),
    // The names of the variants that have no members, and are written
    // without braces.
    public unitVariants: Set<string> = new Set(),
  ) {
    super(name, new Map())
  }

  public addVariant(name: string, isUnit: boolean): ArkStructType {
    const variant = new ArkStructType(`${this.name}.${name}`, new Map())
    variant.enumType = this
    this.variants.set(name, variant)
    if (isUnit) {
      this.unitVariants.add(name)
    }
    return variant
  }
}

export class ArkMethodType {
  constructor(
    public type: ArkFnType,
    public isPub: boolean = false,
    // The number of parameters, at the end, whose arguments may be left out. Only
    // built-in methods have them.
    public optionalParams = 0,
  ) {}

  // Whether the method can be given this many arguments, besides `self'.
  acceptsArgs(num: number): boolean {
    const max = this.type.params!.length - 1
    return num <= max && num >= max - this.optionalParams
  }
}

export class ArkTraitType {
  constructor(
    public name: string,
    public methods: Map<string, ArkMethodType> = new Map(),
    public superTraits: Set<ArkTraitType> = new Set(),
    public typeParameters: ArkTypeVar[] = [],
  ) {}

  // The trait's associated functions, which do not have a `self` parameter.
  public functions = new Map<string, ArkFnType>()

  // The associated functions of the trait and its super-traits.
  public allFunctions(): Map<string, ArkFnType> {
    return new Map([
      ...[...this.superTraits].flatMap((t) => [...t.allFunctions()]),
      ...this.functions,
    ])
  }

  public getMethod(name: string): ArkMethodType | undefined {
    const m = this.methods.get(name)
    if (m !== undefined) {
      return m
    }
    for (const s of this.superTraits) {
      const m = s.getMethod(name)
      if (m !== undefined) {
        return m
      }
    }
    return undefined
  }
}

// A type alias: a name for a type, which may have type parameters. The type
// checker does not see aliases, as the compiler expands them.
export class ArkTypeAlias {
  // The type that the alias stands for, or, until it is first needed, a
  // function that finds it, as it may use aliases declared later.
  // Undefined while the function is running.
  private type: ArkType | (() => ArkType) | undefined

  constructor(
    public name: string,
    public typeParameters: ArkTypeVar[],
    findType: () => ArkType,
  ) {
    this.type = findType
  }

  // The type that the alias stands for, or undefined if the alias refers to
  // itself.
  getType(): ArkType | undefined {
    if (typeof this.type === 'function') {
      const findType = this.type
      this.type = undefined
      this.type = findType()
    }
    return this.type
  }
}

// The use of an alias that gave a type, which is shown in error messages.
type AliasUse = {
  name: string
  args: ArkType[]
}

// A generic struct or trait type applied to type arguments, such as
// `List<Num>`. `typeArguments` is the type environment of the instance: it
// maps each of the base type's type parameters to its argument. The
// parameters are type variables that appear in the types of the base type's
// members and methods; they are never bound, but are replaced by the
// arguments when a member or method of the instance is used.
export class ArkInstantiatedType {
  public typeArguments: Map<ArkTypeVar, ArkType>

  public alias?: AliasUse

  constructor(
    public baseType: ArkStructType | ArkTraitType,
    typeArguments: ArkType[],
  ) {
    if (typeArguments.length !== baseType.typeParameters.length) {
      /* c8 ignore next 2 */
      throw new Error(`wrong number of type arguments for ${baseType.name}`)
    }
    this.typeArguments = new Map(
      baseType.typeParameters.map((param, i) => [param, typeArguments[i]]),
    )
  }
}

// Whether a type is generic, that is, has type parameters.
export function isGeneric(ty: ArkType): ty is ArkStructType | ArkTraitType {
  return (ty instanceof ArkStructType || ty instanceof ArkTraitType)
    && ty.typeParameters.length > 0
}

// FIXME: just a trait with one method, 'call'
export class ArkFnType {
  public alias?: AliasUse

  constructor(
    public params: ArkTypedId[] | undefined,
    public returnType: ArkType,
    // The type variables bound by the function's type parameters, as in
    // `fn<T>`.
    public typeParameters: ArkTypeVar[] = [],
  ) {}
}

// The name of a type, as shown in error messages. If the type was given by an
// alias, both are shown, but only the alias if it is inside another type.
export function typeName(ty_: ArkType): string {
  const ty = prune(ty_)
  const expanded = expandedTypeName(ty)
  return isAliased(ty) ? `${shortTypeName(ty)} (${expanded})` : expanded
}

function isAliased(ty: ArkType): ty is (ArkFnType | ArkInstantiatedType) & {alias: AliasUse} {
  return (ty instanceof ArkFnType || ty instanceof ArkInstantiatedType) && ty.alias !== undefined
}

function shortTypeName(ty_: ArkType): string {
  const ty = prune(ty_)
  return isAliased(ty) ? ty.alias.name + typeArgsName(ty.alias.args) : expandedTypeName(ty)
}

function typeArgsName(args: ArkType[]): string {
  return args.length === 0 ? '' : `<${args.map(shortTypeName).join(', ')}>`
}

function expandedTypeName(ty: ArkType): string {
  if (ty instanceof ArkTypeVar) {
    return ty.name ?? `T${ty.id}`
  } else if (typeof ty === 'string') {
    return ty
  } else if (ty instanceof ArkStructType || ty instanceof ArkTraitType) {
    return ty.name
  } else if (ty instanceof ArkFnType) {
    const types = []
    for (const t of ty.params ?? []) {
      types.push(`${t.name}: ${shortTypeName(t.type)}`)
    }
    const params = ty.params === undefined ? '...' : types.join(', ')
    const typeParams = ty.typeParameters.length === 0
      ? ''
      : `<${ty.typeParameters.map((p) => {
        const bounds = p.bounds.length === 0 ? '' : `: ${p.bounds.map(shortTypeName).join(' + ')}`
        return `${shortTypeName(p)}${bounds}`
      }).join(', ')}>`
    return `fn${typeParams}(${params}): ${shortTypeName(ty.returnType)}`
  } else { // ArkInstantiatedType
    return ty.baseType.name + typeArgsName([...ty.typeArguments.values()])
  }
}

// The trait of a type-parameter bound, which may be a generic trait's
// instance.
export function boundTrait(bound: ArkType): ArkTraitType | undefined {
  const ty = prune(bound)
  const base = ty instanceof ArkInstantiatedType ? ty.baseType : ty
  return base instanceof ArkTraitType ? base : undefined
}

// Whether the type that a type parameter stands for is needed when the
// program runs: it is if one of its bounds has associated functions, as they
// are called without a value of the type. Such a type parameter is passed as
// a hidden argument, whose value has the functions as members: see
// ArkTypeFn.
export function isReified(param: ArkTypeVar): boolean {
  return param.bounds.some((b) => boundTrait(b)!.allFunctions().size > 0)
}
