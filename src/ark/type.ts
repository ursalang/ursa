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
  | ArkUnionType | ArkInstantiatedType | ArkTypeVariable | ArkTypeVar

// FIXME: use symbol, not string
type ArkTypeVariable = string

export const ArkUnknownType = 'Unknown'
export const ArkNonterminatingType = 'Nonterminating'
export const ArkAnyType = 'Any'
export const ArkSelfType = 'Self'
// `Gen<T, R>`, which the compiler expands to fn(T): Step<T, R>.
export const ArkGenAlias = 'Gen'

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
export function prune(ty: ArkType): ArkType {
  if (ty instanceof ArkTypeVar && ty.instance !== undefined) {
    ty.instance = prune(ty.instance)
    return ty.instance
  }
  return ty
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

// A struct type. A declared struct has a name, and is compared by
// identity (nominally). The type of an anonymous `Struct {…}` literal has
// no name, and is compared structurally: two anonymous struct types are the
// same type if they have the same members, whose types are the same.
// Where an impl's methods may be used: like a variable, from the impl to
// the end of its block.
export class ImplScope {
  constructor(public impl: Interval, public block: Interval) {}

  // Whether code at `use` is in the scope. Code without a location, or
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

export class ArkStructType {
  constructor(
    public name: string | undefined,
    // public superType: ArkStructType,
    public members: Map<string, ArkMemberType>,
    public traits: Set<ArkTraitType> = new Set(),
    public typeParameters: ArkTypeVar[] = [],
  ) {}

  // The struct's methods, from its impls: its inherent methods, and the
  // methods of the traits it implements, with their types as they are for
  // this struct.
  public methods = new Map<string, ArkMethodType>()

  // The type arguments of the generic traits the struct implements, in
  // terms of its type parameters.
  public traitArgs = new Map<ArkTraitType, ArkType[]>()

  // The struct's associated functions: the functions in its impls that do
  // not have a `self` parameter.
  public functions = new Map<string, {type: ArkFnType, impl: ImplScope}>()

  // The scopes of the impls that give the struct's methods and traits.
  public methodImpls = new Map<string, ImplScope>()
  public traitImpls = new Map<ArkTraitType, ImplScope>()

  // For a variant of an enum, the enum.
  public enumType: ArkEnumType | undefined = undefined

  public isAnonymous(): boolean {
    return this.name === undefined
  }

  public getMethod(name: string): ArkMethodType | undefined {
    const method = this.methods.get(name)
    if (method !== undefined) {
      return method
    }
    for (const t of this.traits) {
      const m = t.getMethod(name)
      if (m !== undefined) {
        return m
      }
    }
    return undefined
  }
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
  ) {}
}

export class ArkTraitType {
  constructor(
    public name: string,
    public methods: Map<string, ArkMethodType> = new Map(),
    public superTraits: Set<ArkTraitType> = new Set(),
    public typeParameters: ArkTypeVar[] = [],
  ) {}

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

// A generic struct or trait type applied to type arguments, such as
// `List<Num>`. `typeArguments` is the type environment of the instance: it
// maps each of the base type's type parameters to its argument. The
// parameters are type variables that appear in the types of the base type's
// members and methods; they are never bound, but are replaced by the
// arguments when a member or method of the instance is used.
export class ArkInstantiatedType {
  public typeArguments: Map<ArkTypeVar, ArkType>

  constructor(
    public baseType: ArkStructType | ArkTraitType,
    typeArguments: ArkType[],
  ) {
    if (typeArguments.length !== baseType.typeParameters.length) {
      throw new Error(`wrong number of type arguments for ${baseType.name ?? 'Struct'}`)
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
  constructor(
    public params: ArkTypedId[] | undefined,
    public returnType: ArkType,
    // The type variables bound by the function's type parameters, as in
    // `fn<T>`.
    public typeParameters: ArkTypeVar[] = [],
  ) {}
}

export class ArkUnionType {
  constructor(
    public types: Set<ArkType>,
  ) {}
}

export function typeName(ty_: ArkType): string {
  const ty = prune(ty_)
  if (ty instanceof ArkTypeVar) {
    return ty.name ?? `T${ty.id}`
  } else if (typeof ty === 'string') {
    return ty
  } else if (ty instanceof ArkStructType && ty.name === undefined) {
    const members = [...ty.members].map(([name, m]) => `${name}: ${typeName(m.type)}`)
    return `{${members.join(', ')}}`
  } else if (ty instanceof ArkStructType || ty instanceof ArkTraitType) {
    return ty.name!
  } else if (ty instanceof ArkFnType) {
    const types = []
    for (const t of ty.params ?? []) {
      types.push(typeName(t.type))
    }
    const params = ty.params === undefined ? '...' : types.join(', ')
    const typeParams = ty.typeParameters.length === 0
      ? ''
      : `<${ty.typeParameters.map((p) => {
        const bounds = p.bounds.length === 0 ? '' : `: ${p.bounds.map(typeName).join(' + ')}`
        return `${typeName(p)}${bounds}`
      }).join(', ')}>`
    return `fn${typeParams} (${params}): ${typeName(ty.returnType)}`
  } else if (ty instanceof ArkInstantiatedType) {
    const args = [...ty.typeArguments.values()].map(typeName)
    return `${ty.baseType.name ?? 'Struct'}<${args.join(', ')}>`
  } else { // ArkUnionType
    const types = []
    for (const t of ty.types) {
      types.push(typeName(t))
    }
    return `Union<${types.join(', ')}>`
  }
}
