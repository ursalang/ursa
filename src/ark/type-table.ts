// Convert Ark types to and from JSON.
// © Reuben Thomas 2026
// Released under the MIT license.
//
// In Ark JSON, a type is either the name of a built-in type, or the index of
// an entry in the program's table of types. Structs, enums, traits and type
// parameters each have one entry, so that they keep their identity, and may
// refer to themselves. An entry is one of:
//
// {"struct": name, "params": [type…], "members": [["const"|"var", name, type]…]}
// {"enum": name, "params": [type…], "variants": {name: [["const"|"var", name, type]…] | null…}}
// {"trait": name, "params": [type…]}
// {"param": name, "bounds": [type…]}
// {"generic": type, "args": [type…]}
// {"fn": [[name, type]…] | null, "returns": type, "params": [type…]}
//
// "params" are the type parameters, and "bounds" the traits that a type
// parameter must implement; either is left out if it is empty. A unit variant
// is null. The parameters of a function are null if it takes any arguments.

import {ArkTypedId, globalTypes, ArkStructTraitType} from './data.js'
import {ArkCompilerError} from './error.js'
import {
  ArkAnyType, ArkEnumType, ArkFnType, ArkInstantiatedType, ArkMemberType, ArkNonterminatingType, ArkSelfType,
  ArkStructType, ArkTraitType, type ArkType, ArkTypeVar, ArkUnknownType, prune,
} from './type.js'

export type TypeRef = string | number

type MemberEntry = ['const' | 'var', string, TypeRef]

type TypeEntry = {
  struct?: string
  enum?: string
  trait?: string
  param?: string
  generic?: TypeRef
  fn?: [string, TypeRef][] | null
  params?: TypeRef[]
  members?: MemberEntry[]
  variants?: Record<string, MemberEntry[] | null>
  bounds?: TypeRef[]
  args?: TypeRef[]
  returns?: TypeRef
}

const typesByName = new Map<string, ArkType>([
  ...globalTypes,
  ...[ArkUnknownType, ArkAnyType, ArkNonterminatingType, ArkSelfType].map((ty): [string, ArkType] => [ty, ty]),
  // The type of descriptors.
  ['Struct', ArkStructTraitType],
])

const typeNames = new Map([...typesByName].map(([name, ty]) => [ty, name]))

export class TypeWriter {
  readonly entries: TypeEntry[] = []

  // The entries of types that are compared by identity, and of others, by
  // their JSON.
  private readonly nominal = new Map<ArkType, number>()

  private readonly structural = new Map<string, number>()

  ref(ty_: ArkType): TypeRef {
    const ty = prune(ty_)
    const known = typeNames.get(ty) ?? this.nominal.get(ty)
    if (known !== undefined) {
      return known
    }
    if (ty instanceof ArkFnType) {
      return this.addStructural({
        fn: ty.params?.map((p) => [p.name, this.ref(p.type)]) ?? null,
        returns: this.ref(ty.returnType),
        ...this.refs('params', ty.typeParameters),
      })
    }
    if (ty instanceof ArkInstantiatedType) {
      return this.addStructural({
        generic: this.ref(ty.baseType), args: [...ty.typeArguments.values()].map((t) => this.ref(t)),
      })
    }
    return this.addNominal(ty as ArkStructType | ArkTraitType | ArkTypeVar)
  }

  private refs(key: 'params' | 'bounds', types: ArkType[]): TypeEntry {
    return types.length === 0 ? {} : {[key]: types.map((t) => this.ref(t))}
  }

  private addStructural(entry: TypeEntry): number {
    const key = JSON.stringify(entry)
    let index = this.structural.get(key)
    if (index === undefined) {
      index = this.entries.length
      this.entries.push(entry)
      this.structural.set(key, index)
    }
    return index
  }

  private addNominal(ty: ArkStructType | ArkTraitType | ArkTypeVar): number {
    // Add the entry before its contents, which may refer to it.
    const entry: TypeEntry = {}
    const index = this.entries.length
    this.nominal.set(ty, index)
    this.entries.push(entry)
    if (ty instanceof ArkTypeVar) {
      Object.assign(entry, {param: ty.name ?? `T${ty.id}`, ...this.refs('bounds', ty.bounds)})
    } else if (ty instanceof ArkEnumType) {
      const variants = [...ty.variants].map(([name, variant]) => [
        name, ty.unitVariants.has(name) ? null : this.members(variant),
      ])
      Object.assign(entry, {
        enum: ty.name, ...this.refs('params', ty.typeParameters), variants: Object.fromEntries(variants) as unknown,
      })
    } else if (ty instanceof ArkStructType) {
      Object.assign(entry, {
        struct: ty.name, ...this.refs('params', ty.typeParameters), members: this.members(ty),
      })
    } else {
      Object.assign(entry, {trait: ty.name, ...this.refs('params', ty.typeParameters)})
    }
    return index
  }

  private members(ty: ArkStructType): MemberEntry[] {
    return [...ty.members].map(([name, m]) => [m.isVar ? 'var' : 'const', name, this.ref(m.type)])
  }
}

export class TypeReader {
  private readonly types = new Map<number, ArkType>()

  // Work to be done when the types that others refer to have been made.
  private pending: (() => void)[] = []

  constructor(private readonly entries: TypeEntry[] = []) {}

  get(ref: unknown): ArkType {
    const ty = this.find(ref)
    while (this.pending.length > 0) {
      this.pending.pop()!()
    }
    return ty
  }

  private find(ref: unknown): ArkType {
    const known = typeof ref === 'string' ? typesByName.get(ref) : this.types.get(ref as number)
    if (known !== undefined) {
      return known
    }
    const entry = typeof ref === 'number' ? this.entries[ref] : undefined
    if (entry === undefined) {
      throw new ArkCompilerError(`Unknown type ${String(ref)}`)
    }
    const index = ref as number
    if (entry.fn !== undefined) {
      const params = entry.fn?.map(([name, type]) => new ArkTypedId(name, this.find(type)))
      return this.add(index, new ArkFnType(params, this.find(entry.returns), this.findParams(entry)))
    }
    if (entry.generic !== undefined) {
      const base = this.find(entry.generic) as ArkStructType | ArkTraitType
      return this.add(index, new ArkInstantiatedType(base, entry.args!.map((t) => this.find(t))))
    }
    if (entry.param !== undefined) {
      const param = new ArkTypeVar(undefined, entry.param)
      this.pending.push(() => {
        param.bounds = (entry.bounds ?? []).map((t) => this.find(t))
      })
      return this.add(index, param)
    }
    let ty: ArkStructType | ArkTraitType
    if (entry.trait !== undefined) {
      ty = new ArkTraitType(entry.trait)
    } else if (entry.enum === undefined) {
      if (entry.struct === undefined) {
        throw new ArkCompilerError(`Invalid type ${JSON.stringify(entry)}`)
      }
      ty = new ArkStructType(entry.struct, new Map())
      this.findMembers(ty, entry.members!)
    } else {
      ty = new ArkEnumType(entry.enum)
      for (const [name, members] of Object.entries(entry.variants!)) {
        this.findMembers((ty as ArkEnumType).addVariant(name, members === null), members ?? [])
      }
    }
    this.add(index, ty)
    ty.typeParameters = this.findParams(entry)
    return ty
  }

  private add(index: number, ty: ArkType): ArkType {
    this.types.set(index, ty)
    return ty
  }

  private findParams(entry: TypeEntry): ArkTypeVar[] {
    return (entry.params ?? []).map((t) => this.find(t) as ArkTypeVar)
  }

  private findMembers(ty: ArkStructType, members: MemberEntry[]) {
    for (const [kind, name] of members) {
      ty.members.set(name, new ArkMemberType(ArkUnknownType, kind === 'var'))
    }
    this.pending.push(() => {
      for (const [, name, type] of members) {
        ty.members.get(name)!.type = this.find(type)
      }
    })
  }
}
