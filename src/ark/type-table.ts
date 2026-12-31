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
// {"enum": name, "params": [type…], "variants": [[name, [["const"|"var", name, type]…] | null]…]}
// {"trait": name, "params": [type…]}
// {"param": name, "bounds": [type…]}
// {"generic": type, "args": [type…]}
// {"fn": [[name, type]…] | null, "returns": type, "params": [type…]}
//
// "params" are the type parameters, and "bounds" the traits that a type
// parameter must implement; either is left out if it is empty. A unit variant
// is null. The parameters of a function are null if it takes any arguments.
// doc/ark-json.md specifies the format in full.

import {ArkTypedId, globalTypes, ArkStructTraitType} from './data.js'
import {ArkCompilerError} from './error.js'
import {
  ArkAnyType, ArkEnumType, ArkFnType, ArkInstantiatedType, ArkMemberType, ArkNonterminatingType, ArkSelfType,
  ArkStructType, ArkTraitType, type ArkType, ArkTypeVar, ArkUnknownType, prune,
} from './type.js'

export type TypeRef = string | number

export function isTypeRef(ref: unknown): ref is TypeRef {
  return typeof ref === 'string' || typeof ref === 'number'
}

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
  variants?: [string, MemberEntry[] | null][]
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
      const variants = [...ty.variants].map(([name, variant]): [string, MemberEntry[] | null] => [
        name, ty.unitVariants.has(name) ? null : this.members(variant),
      ])
      Object.assign(entry, {
        enum: ty.name, ...this.refs('params', ty.typeParameters), variants,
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

const isName = (value: unknown) => typeof value === 'string'

const isListOf = (isItem: (item: unknown) => boolean) => (value: unknown) => (
  value instanceof Array && value.every(isItem)
)

const isTuple = (...parts: ((part: unknown) => boolean)[]) => (value: unknown) => (
  value instanceof Array && value.length === parts.length && parts.every((isPart, i) => isPart(value[i]))
)

const isNullOr = (isValue: (value: unknown) => boolean) => (value: unknown) => value === null || isValue(value)

const isMembers = isListOf(isTuple((kind) => kind === 'const' || kind === 'var', isName, isTypeRef))

// What each field of an entry holds, by the kind of entry. The first field says
// which kind it is, and those whose names end with `?' may be left out.
const entryKinds: Record<string, (value: unknown) => boolean>[] = [
  {struct: isName, 'params?': isListOf(isTypeRef), members: isMembers},
  {enum: isName, 'params?': isListOf(isTypeRef), variants: isListOf(isTuple(isName, isNullOr(isMembers)))},
  {trait: isName, 'params?': isListOf(isTypeRef)},
  {param: isName, 'bounds?': isListOf(isTypeRef)},
  {generic: isTypeRef, args: isListOf(isTypeRef)},
  {fn: isNullOr(isListOf(isTuple(isName, isTypeRef))), returns: isTypeRef, 'params?': isListOf(isTypeRef)},
]

function isEntry(entry: unknown): entry is TypeEntry {
  if (typeof entry !== 'object' || entry === null) {
    return false
  }
  const fields = new Map<string, unknown>(Object.entries(entry))
  const kind = entryKinds.find((kind) => fields.has(Object.keys(kind)[0]))
  return kind !== undefined
    && Object.entries(kind).every(([key, isValid]) => {
      const name = key.replace('?', '')
      const isGiven = fields.has(name)
      const value = fields.get(name)
      fields.delete(name)
      return isGiven ? isValid(value) : key !== name
    })
    && fields.size === 0
}

export class TypeReader {
  private readonly types = new Map<number, ArkType>()

  // Work to be done when the types that others refer to have been made.
  private pending: (() => void)[] = []

  // The indices of entries that are being read, and cannot be referred to.
  private readonly unfinished = new Set<number>()

  constructor(private readonly entries: TypeEntry[] = []) {
    for (const entry of entries) {
      if (!isEntry(entry)) {
        throw new ArkCompilerError(`Invalid type ${JSON.stringify(entry)}`)
      }
    }
    for (const index of entries.keys()) {
      this.get(index)
    }
  }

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
    if (this.unfinished.has(index)) {
      throw new ArkCompilerError(`Type ${index} contains itself`)
    }
    if (entry.fn !== undefined || entry.generic !== undefined) {
      this.unfinished.add(index)
      const type = entry.fn === undefined ? this.findInstance(entry) : this.findFn(entry)
      this.unfinished.delete(index)
      return this.add(index, type)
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
    } else if (entry.struct !== undefined) {
      ty = new ArkStructType(entry.struct, new Map())
      this.findMembers(ty, entry.members!)
    } else {
      ty = new ArkEnumType(entry.enum!)
      for (const [name, members] of entry.variants!) {
        this.findMembers((ty as ArkEnumType).addVariant(name, members === null), members ?? [])
      }
    }
    this.add(index, ty)
    ty.typeParameters = this.findParams(entry)
    return ty
  }

  private findFn(entry: TypeEntry): ArkType {
    const params = entry.fn?.map(([name, type]) => new ArkTypedId(name, this.find(type)))
    return new ArkFnType(params, this.find(entry.returns), this.findParams(entry))
  }

  private findInstance(entry: TypeEntry): ArkType {
    const base = this.find(entry.generic)
    const args = entry.args!.map((t) => this.find(t))
    if (!(base instanceof ArkStructType || base instanceof ArkTraitType) || args.length !== base.typeParameters.length) {
      throw new ArkCompilerError(`Invalid type ${JSON.stringify(entry)}`)
    }
    return new ArkInstantiatedType(base, args)
  }

  private add(index: number, ty: ArkType): ArkType {
    this.types.set(index, ty)
    return ty
  }

  private findParams(entry: TypeEntry): ArkTypeVar[] {
    return (entry.params ?? []).map((t) => {
      const param = this.find(t)
      if (!(param instanceof ArkTypeVar)) {
        throw new ArkCompilerError(`Invalid type ${JSON.stringify(entry)}`)
      }
      return param
    })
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
