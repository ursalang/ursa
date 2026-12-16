// Ark types.
// © Reuben Thomas 2025
// Released under the MIT license.

import assert from 'assert'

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

// A type variable, used by type inference.
// While unbound, `instance` is undefined; once unification binds the
// variable, `instance` is the type it stands for.
// `level` is the let-nesting depth at which the variable was created, used
// to decide which variables to generalize; it is undefined until the type
// checker first meets the variable.
export class ArkTypeVar {
  static nextId = 0

  public id: number

  public instance: ArkType | undefined = undefined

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
  ) {}
}

export class ArkStructType {
  constructor(
    public name: string,
    // public superType: ArkStructType,
    public members: Map<string, ArkMemberType>,
    public traits: Set<ArkTraitType> = new Set(),
    public typeParameters: Set<ArkTypeVariable> = new Set(),
  ) {}

  public getMethod(name: string): ArkMethodType | undefined {
    for (const t of this.traits) {
      const m = t.getMethod(name)
      if (m !== undefined) {
        return m
      }
    }
    return undefined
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
    public typeParameters: Set<ArkTypeVariable> = new Set(),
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

class ArkInstantiatedType {
  constructor(
    public baseType: ArkStructType | ArkTraitType | ArkFnType,
    public typeArguments: Map<string, ArkType> = new Map(),
  ) {
    for (const ty of baseType.typeParameters) {
      assert(typeArguments.get(ty))
    }
  }
}

// FIXME: just a trait with one method, 'call'
export class ArkFnType {
  constructor(
    public isGenerator: boolean,
    public params: ArkTypedId[] | undefined,
    public returnType: ArkType,
    public typeParameters: Set<string> = new Set(),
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
  } else if (ty instanceof ArkStructType || ty instanceof ArkTraitType) {
    return ty.name
  } else if (ty instanceof ArkFnType) {
    const types = []
    for (const t of ty.params ?? []) {
      types.push(typeName(t.type))
    }
    // FIXME: Generics
    const params = ty.params === undefined ? '...' : types.join(', ')
    return `fn (${params}): ${typeName(ty.returnType)}`
  } else if (ty instanceof ArkInstantiatedType) {
    return 'FIXME: generics'
  } else { // ArkUnionType
    const types = []
    for (const t of ty.types) {
      types.push(typeName(t))
    }
    return `Union<${types.join(', ')}>`
  }
}
