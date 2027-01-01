// The representation of Ark's values in WebAssembly, and the functions that
// work on them.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {type Interval} from 'ohm-js'

import {
  ArkArithTraitType, ArkBooleanTraitType, ArkBytesTraitType, ArkDirTraitType, ArkEqTraitType, ArkFloat32TraitType, ArkFloatTraitType, ArkListTraitType, ArkMapTraitType,
  ArkNumberTraitType, ArkPromptTraitType, ArkStepType, ArkStringTraitType, ArkStructTraitType, ArkVoidTraitType, builtinDescriptors, globalTypes, intTypes,
} from '../data.js'
import {ArkCompilerError} from '../error.js'
import {type IntName, intNames, isIntName} from '../sized.js'
import {
  ArkAnyType, ArkEnumType, ArkFnType, ArkInstantiatedType, ArkNonterminatingType, ArkSelfType, ArkStructType, type ArkTraitType,
  type ArkType, ArkUnknownType, prune, typeName,
} from '../type.js'
import {boxedFalse, boxedVoid, kinds} from './constants.js'
import {Continuations} from './continuations.js'
import {
  anyref, arrayref, type Assembler, assembler, type Code, externref, f32, f64, type Func, funcref, type Global, i32,
  i64, i8, ModuleBuilder, nonNullExtern, refNull, type ValType,
} from './encoder.js'
import {Ints} from './ints.js'
import {Numbers} from './numbers.js'
import {baseType} from './variables.js'

// How a value is represented. The static type of a value gives its
// representation:
// - Num is an anyref: see `Numbers';
// - Float is an f64, Float32 an f32, and Bool an i32;
// - an IntName, for a sized whole number, is an i64: see `Ints';
// - Void has no representation, as it has only one value;
// - Never is for expressions that do not return a value;
// - Str is a string of the host, and Map a map of the host, both externrefs;
// - Bytes is a reference to an array, and List to a struct: see `Runtime';
// - Fn is a reference to a closure: see `Runtime.closureType';
// - a StructRep is a reference to an object: see `Runtime.objectType';
// - Any, which is also used for type parameters and traits, is an anyref to a
//   boxed value: numbers other than Nums are in structs, a Bool is the i31 `boxedFalse' or
//   `boxedTrue', `void' is the i31 `boxedVoid', and others are the same as above. It may also be an object
//   of the host, such as a Dir, an Operation, or a JavaScript object or
//   function: see `Runtime.host'.
export type Rep = 'Num' | 'Float' | 'Float32' | IntName | 'Bool' | 'Void' | 'Never' | 'Str' | 'Bytes' | 'List' | 'Map' | 'Fn' | 'Any' | StructRep

// The representation of a struct or enum. Each struct, and each variant of an
// enum, has an id; those of an enum are consecutive.
export class StructRep {
  readonly variants: ArkStructType[]

  constructor(readonly type: ArkStructType, readonly firstId: number) {
    this.variants = type instanceof ArkEnumType ? [...type.variants.values()] : [type]
  }
}

// The fields of the objects of a struct, or of a variant of an enum.
type Layout = {
  id: number
  name: string
  // The type of the object, whose first field is its descriptor.
  objectType: number
  // Members of type Void have no index.
  fields: Map<string, {index: number | undefined, rep: Rep}>
}

// What JavaScript needs to know about a struct, or a variant of an enum.
export type StructInfo = {id: number, name: string, members: string[], isBuiltin: boolean}

// What the modules that share values must agree on. The lines of an interactive
// session, each of which is a module, share one of these.
export class SharedState {
  // The number of parameters of each type given by `codeType'.
  readonly arities = new Set<number>()

  readonly methodIndices = new Map<string, number>()

  readonly memberIndices = new Map<string, number>()

  readonly structReps = new Map<ArkStructType, StructRep>()

  // The representations of the members of each struct, or variant of an enum.
  readonly members = new Map<ArkStructType, Map<string, Rep>>()

  nextId = 1

  // For a session, the types of the globals that earlier modules export, by
  // name.
  readonly globals: Map<string, {type: ValType, isMutable: boolean}> | undefined

  constructor(readonly isSession: boolean) {
    if (isSession) {
      this.globals = new Map()
      // Functions may be passed to those of earlier modules, which must be able to
      // call them.
      for (let i = 0; i <= maxSharedArity; i += 1) {
        this.arities.add(i)
      }
    }
  }
}

const maxSharedArity = 16

// The number of names of methods, and of other members, for which there is room
// in the descriptors of a session, as later lines may add to them.
const maxSharedNames = 4096

// How many times round loops, and calls, a session's program goes between
// checks for whether it has been interrupted.
const ticksPerPause = 2 ** 22

// A method of a built-in type. `code' follows its operands: the object and
// the arguments.
export type BuiltinMethod = {
  params: Rep[]
  result: Rep
  code: Code
}

const asm = assembler([])

// Give a source location to each call of a function in some code.
export function locate(code: Code, loc: Interval | undefined): Code {
  if (loc === undefined) {
    return code
  }
  // The instruction before each function is `call' or `ref.func', of one byte.
  return code.flatMap((item, i) => (typeof code[i + 1] === 'object' && 'code' in (code[i + 1] as object) ? [loc, item] : [item]))
}

const binary = (result: Rep, code: Code, params: Rep[]): BuiltinMethod => ({params, result, code})
const unary = (result: Rep, code: Code): BuiltinMethod => ({params: [], result, code})

const floatMethods = new Map<string, BuiltinMethod>([
  ['pos', unary('Float', [])],
  ['neg', unary('Float', asm`f64.neg`)],
  ['add', binary('Float', asm`f64.add`, ['Float'])],
  ['sub', binary('Float', asm`f64.sub`, ['Float'])],
  ['mul', binary('Float', asm`f64.mul`, ['Float'])],
  ['div', binary('Float', asm`f64.div`, ['Float'])],
  ['floor', unary('Float', asm`f64.floor`)],
  ['ceil', unary('Float', asm`f64.ceil`)],
  ['trunc', unary('Float', asm`f64.trunc`)],
  ['abs', unary('Float', asm`f64.abs`)],
  ['min', binary('Float', asm`f64.min`, ['Float'])],
  ['max', binary('Float', asm`f64.max`, ['Float'])],
  ['isFinite', unary('Bool', asm`f64.abs f64.const ${Infinity} f64.lt`)],
])

const float32Methods = new Map<string, BuiltinMethod>([
  ['pos', unary('Float32', [])],
  ['neg', unary('Float32', asm`f32.neg`)],
  ['add', binary('Float32', asm`f32.add`, ['Float32'])],
  ['sub', binary('Float32', asm`f32.sub`, ['Float32'])],
  ['mul', binary('Float32', asm`f32.mul`, ['Float32'])],
  ['div', binary('Float32', asm`f32.div`, ['Float32'])],
  ['toFloat', unary('Float', asm`f64.promote_f32`)],
])

const floatComparisons = new Map<string, Code>([
  ['equals', asm`f64.eq`],
  ['lt', asm`f64.lt`],
  ['leq', asm`f64.le`],
  ['gt', asm`f64.gt`],
  ['geq', asm`f64.ge`],
])

// Functions in Ark's globals that the host implements, but that programs can call
// directly, as they do not suspend the task: the module and name from which each is
// imported, and the representations of its parameters and result.
const directFns = new Map<string, {from: [string, string], params: Rep[], result: Rep}>([
  ['atan2', {from: ['math', 'atan2'], params: ['Float', 'Float'], result: 'Float'}],
  ['random', {from: ['random', 'random'], params: [], result: 'Float'}],
  ['randomInt', {from: ['random', 'randomInt'], params: ['Num'], result: 'Num'}],
  ['randomSeed', {from: ['random', 'randomSeed'], params: ['Num'], result: 'Void'}],
  ['Str.char', {from: ['str', 'char'], params: ['Num'], result: 'Str'}],
])

const builtinReps = new Map<ArkType, Rep>([
  [ArkNumberTraitType, 'Num'],
  [ArkFloatTraitType, 'Float'],
  [ArkFloat32TraitType, 'Float32'],
  ...intNames.map((name): [ArkType, Rep] => [intTypes[name], name]),
  [ArkBooleanTraitType, 'Bool'],
  [ArkVoidTraitType, 'Void'],
  [ArkNonterminatingType, 'Never'],
  [ArkStringTraitType, 'Str'],
  [ArkBytesTraitType, 'Bytes'],
  [ArkListTraitType, 'List'],
  [ArkMapTraitType, 'Map'],
  [ArkAnyType, 'Any'],
  [ArkUnknownType, 'Any'],
  [ArkSelfType, 'Any'],
  // The type of descriptors.
  [ArkStructTraitType, 'Any'],
  [ArkEqTraitType, 'Any'],
  [ArkArithTraitType, 'Any'],
])

const sizedReps = new Set<Rep>(['Float32', ...intNames])

export class Runtime {
  readonly module = new ModuleBuilder()

  readonly numbers = new Numbers(this)

  readonly ints = new Ints(this)

  // A boxed Float.
  readonly boxedFloatType = this.module.structType([{type: f64}])

  private readonly boxedFloat32Type = this.module.structType([{type: f32}])

  // A closure: a struct whose first field is a function with the type given by
  // `codeType'. The closure of a function with captures has a subtype, with a
  // field for each capture. In a program that uses continuations, the second
  // field is the suspendable version of the function, which has the same type, or
  // null if it can't be suspended: see `Continuations'.
  readonly closureFields: {type: ValType}[]

  readonly closureType: number

  readonly closureRef: ValType

  // A descriptor: an id, which is 0 except for the descriptors of structs and
  // variants; the closures of its methods; and its other members, such as
  // associated functions. The latter are in arrays, indexed by the numbers
  // given to their names by `methodIndex' and `memberIndex'.
  readonly methodsType: number

  readonly membersType = this.module.arrayType(anyref)

  readonly descriptorType: number

  readonly descriptorRef: ValType

  // An object: the value of a struct or enum. Its first field is its
  // descriptor. Each struct, or variant of an enum, has a subtype, with a field
  // for each member.
  readonly objectType: number

  readonly objectRef: ValType

  // A list: the array that holds its items, which may be longer than the list;
  // and its length. If every item so far is a Float, the array may be of f64s;
  // otherwise it is of anyrefs.
  readonly floatsType = this.module.arrayType(f64)

  readonly itemsType = this.membersType

  readonly listType = this.module.structType([{type: arrayref, isMutable: true}, {type: i32, isMutable: true}])

  readonly listRef = refNull(this.listType)

  readonly bytesType = this.module.arrayType(i8)

  readonly bytesRef = refNull(this.bytesType)

  // Code to run at the start of the program.
  readonly init: Code = []

  // The representations of sized numbers that the program uses. The lines of a
  // session must allow for later ones to use any of them.
  private readonly usedSized: Set<Rep>

  // Whether JavaScript needs to look inside values.
  isInspected = false

  // Whether the program uses functions and other objects of the host.
  usesHost = false

  // The closure of a function of the host: its first field is null, and its
  // second is the function.
  private readonly hostClosureType: number

  // The current task: see `callHost'.
  private readonly currentTask: Global

  // The globals that later modules may use, by name.
  readonly exportedGlobals = new Map<string, Global>()

  private readonly helpers = new Map<string, Func>()

  private readonly constants = new Map<string, Global>()

  // The names of methods that are looked up when the program runs.
  private readonly dynamicMethods = new Set<string>()

  private readonly layouts = new Map<ArkStructType, Layout>()

  // The lengths of the arrays in descriptors, which are not known until all the
  // code has been generated.
  private readonly methodCount = this.module.addGlobal({type: i32, isMutable: false, init: []})

  private readonly memberCount = this.module.addGlobal({type: i32, isMutable: false, init: []})

  // Functions whose code depends on which structs the program has.
  private readonly unfinished: (() => void)[] = []

  // How many names there were before this program.
  private readonly methodCountBefore: number

  private readonly memberCountBefore: number

  // Undefined if the program does not use continuations.
  readonly continuations: Continuations | undefined

  constructor(private readonly shared: SharedState, usesContinuations: boolean) {
    this.closureFields = Array.from({length: usesContinuations ? 2 : 1}, () => ({type: funcref}))
    this.closureType = this.module.structType(this.closureFields)
    this.closureRef = refNull(this.closureType)
    this.methodsType = this.module.arrayType(this.closureRef)
    this.descriptorType = this.module.structType(
      [{type: i32}, {type: refNull(this.methodsType)}, {type: refNull(this.membersType)}],
    )
    this.descriptorRef = refNull(this.descriptorType)
    this.objectType = this.module.structType([{type: this.descriptorRef}])
    this.objectRef = refNull(this.objectType)
    this.hostClosureType = this.module.structType([...this.closureFields, {type: anyref}], this.closureType)
    this.continuations = usesContinuations ? new Continuations(this) : undefined
    this.methodCountBefore = shared.methodIndices.size
    this.memberCountBefore = shared.memberIndices.size
    this.usedSized = new Set(shared.isSession ? sizedReps : [])
    this.usesHost = shared.isSession
    this.isInspected = shared.isSession
    this.currentTask = this.module.addGlobal(shared.isSession
      ? {
        type: externref, isMutable: true, init: [], importFrom: ['session', 'task'],
      }
      : {type: externref, isMutable: true, init: asm`ref.null externref`})
  }

  // Representations.

  repOf(ty_: ArkType): Rep {
    const ty = baseType(ty_)
    const rep = builtinReps.get(ty)
    if (rep !== undefined) {
      this.useRep(rep)
      return rep
    }
    if (ty instanceof ArkFnType) {
      return 'Fn'
    }
    // Otherwise, it is a type parameter, a trait, or a type of the host's.
    return ty instanceof ArkStructType ? this.structRep(ty) : 'Any'
  }

  private useRep(rep: Rep) {
    if (sizedReps.has(rep)) {
      this.usedSized.add(rep)
    }
  }

  // The types of sized numbers that the program uses, so far.
  private sizedTypes(): ArkTraitType[] {
    return [ArkFloat32TraitType, ...Object.values(intTypes)].filter((ty) => this.usedSized.has(builtinReps.get(ty)!))
  }

  private structRep(ty: ArkStructType): StructRep {
    let rep = this.shared.structReps.get(ty)
    if (rep === undefined) {
      rep = new StructRep(ty, this.shared.nextId)
      this.shared.nextId += rep.variants.length
      this.shared.structReps.set(ty, rep)
    }
    return rep
  }

  // The value types that hold a representation: none or one.
  results(rep: Rep): ValType[] {
    if (rep instanceof StructRep) {
      return [this.objectRef]
    }
    if (isIntName(rep)) {
      return [i64]
    }
    switch (rep) {
      case 'Float32':
        return [f32]
      case 'Float':
        return [f64]
      case 'Bool':
        return [i32]
      case 'Str':
      case 'Map':
        return [externref]
      case 'Bytes':
        return [this.bytesRef]
      case 'List':
        return [this.listRef]
      case 'Fn':
        return [this.closureRef]
      case 'Num':
      case 'Any':
        return [anyref]
      case 'Void':
      case 'Never':
        return []
    }
  }

  // The value types that hold a representation when it is passed to JavaScript.
  jsResults(rep: Rep): ValType[] {
    return rep === 'Num' ? [externref] : this.results(rep)
  }

  // Convert the value on the stack to pass it to JavaScript.
  toJs(rep: Rep): Code {
    return rep === 'Num' ? asm`call ${this.numbers.toHost()}` : []
  }

  // The index of the first field of a closure after its functions.
  get firstCapture(): number {
    return this.closureFields.length
  }

  // Make a closure of the given functions. If there is no suspendable version, the
  // function is one that can't be suspended.
  newClosure(func: Func, suspendable?: Func, captures: Code = [], type = this.closureType): Code {
    const second = suspendable === undefined ? asm`ref.null funcref` : asm`ref.func ${suspendable}`
    return asm`
      ref.func ${func} ${this.continuations === undefined ? [] : second} ${captures} struct.new ${type}`
  }

  // The type of the function in a closure: it takes the closure and boxed
  // arguments, and returns a boxed result.
  codeType(arity: number): number {
    this.shared.arities.add(arity)
    return this.module.funcType([this.closureRef, ...Array.from({length: arity}, () => anyref)], [anyref])
  }

  // Convert the value on the stack from one representation to another.
  convert(from: Rep, to: Rep, sourceLoc?: Interval): Code {
    if (from === to) {
      return []
    }
    if (from === 'Never') {
      return asm`unreachable`
    }
    if (to === 'Void' || to === 'Never') {
      return from === 'Void' ? [] : asm`drop`
    }
    if (to === 'Any') {
      return this.box(from)
    }
    // If the types of the program are correct, `from' is Any.
    return [
      ...this.convert(from, 'Any'),
      ...sourceLoc === undefined ? [] : [sourceLoc],
      ...locate(this.unbox(to), sourceLoc),
    ]
  }

  private box(rep: Rep): Code {
    if (rep instanceof StructRep) {
      return []
    }
    this.useRep(rep)
    if (isIntName(rep)) {
      return this.ints.box(rep)
    }
    switch (rep) {
      case 'Float32':
        return asm`struct.new ${this.boxedFloat32Type}`
      case 'Float':
        return asm`struct.new ${this.boxedFloatType}`
      case 'Bool':
        return asm`i32.const ${boxedFalse} i32.or ref.i31`
      case 'Void':
        return asm`i32.const ${boxedVoid} ref.i31`
      case 'Str':
      case 'Map':
        return asm`any.convert_extern`
      case 'Num':
      case 'Bytes':
      case 'List':
      case 'Fn':
      case 'Any':
      case 'Never':
        return []
    }
  }

  private unbox(rep: Rep): Code {
    if (rep instanceof StructRep) {
      return asm`call ${this.toStruct(rep)}`
    }
    if (isIntName(rep)) {
      return asm`call ${this.ints.unbox(rep)}`
    }
    switch (rep) {
      case 'Float32':
        return asm`ref.cast ${this.boxedFloat32Type} struct.get ${this.boxedFloat32Type} 0`
      case 'Num':
        return asm`call ${this.numbers.toNum()}`
      case 'Float':
        return asm`ref.cast ${this.boxedFloatType} struct.get ${this.boxedFloatType} 0`
      case 'Bool':
        return asm`call ${this.toBool()}`
      case 'Str':
        return asm`extern.convert_any call ${this.str('cast', [externref], [nonNullExtern])}`
      case 'Map':
        return asm`call ${this.toMap()}`
      case 'Bytes':
        return asm`ref.cast ${this.bytesType}`
      case 'List':
        return asm`ref.cast ${this.listType}`
      case 'Fn':
      case 'Any':
      case 'Void':
      case 'Never':
        return asm`call ${this.toFn()}`
    }
  }

  // Convert a literal number, boxed as a Num, to the type of the boxed value $other,
  // if that is a sized number.
  literalLike(): Func {
    return this.lateFunc('literal like', {n: anyref, other: anyref}, [anyref], {}, (a) => a`
      ${this.sizedTypes().flatMap((ty) => {
        const rep = builtinReps.get(ty)!
        return a`
          local.get $other ${this.isSized(rep)}
          if void local.get $n ${this.numbers.method(`to${ty.name}`)!.code} ${this.convert(rep, 'Any')} return end`
      })}
      local.get $n`)
  }

  // Whether the anyref on the stack is a boxed sized number of the given type.
  private isSized(rep: Rep): Code {
    return isIntName(rep) ? asm`call ${this.ints.isInt(rep)}` : asm`ref.test ${this.boxedFloat32Type}`
  }

  private toBool(): Func {
    return this.func('to Bool', {v: anyref}, [i32], {i: i32}, (a) => a`
      local.get $v ref.cast i31 i31.get_s i32.const ${boxedFalse} i32.sub local.tee $i i32.const 1 i32.gt_u
      if void unreachable end
      local.get $i`)
  }

  private toFn(): Func {
    return this.lateFunc('to Fn', {v: anyref}, [this.closureRef], {}, (a) => a`
      ${this.returnFn(a)} unreachable`)
  }

  // Get the closure of a boxed value that is called.
  toCallable(): Func {
    return this.lateFunc('to callable', {v: anyref}, [this.closureRef], {}, (a) => a`
      ${this.returnFn(a)} ${this.error('Invalid call')}`)
  }

  // Return the closure for the value $v, if it is a function.
  private returnFn(a: Assembler): Code {
    return a`
      local.get $v ref.test ${this.closureType}
      if void local.get $v ref.cast ${this.closureType} return end
      ${this.usesHost
        ? a`local.get $v call ${this.host('isFunction', [anyref], [i32])}
          if void ${this.hostClosure(a`local.get $v`)} return end`
        : []}`
  }

  private toStruct(rep: StructRep): Func {
    return this.func(`to ${rep.type.name} ${rep.firstId}`, {v: anyref}, [this.objectRef], {o: this.objectRef}, (a) => a`
      local.get $v ref.test ${this.objectType}
      if void
        local.get $v ref.cast ${this.objectType} local.tee $o
        ${this.typeId()} i32.const ${rep.firstId} i32.sub i32.const ${rep.variants.length} i32.lt_u
        if void local.get $o return end
      end
      unreachable`)
  }

  private toMap(): Func {
    return this.func('to Map', {v: anyref}, [externref], {}, (a) => a`
      local.get $v extern.convert_any call ${this.isMap()} i32.eqz
      if void unreachable end
      local.get $v extern.convert_any`)
  }

  // Helper functions.

  // Get a function, making it if necessary. `makeCode' is given a function for
  // template literals that use the names of the parameters and local variables.
  func(
    name: string,
    params: Record<string, ValType>,
    results: ValType[],
    locals: Record<string, ValType>,
    makeCode: (a: Assembler) => Code,
  ): Func {
    return this.helper(name, {
      name, type: this.module.funcType(Object.values(params), results), locals: Object.values(locals), code: [],
    }, (func) => {
      func.code = makeCode(assembler([...Object.keys(params), ...Object.keys(locals)]))
    })
  }

  // The same, for a function whose code depends on all the structs.
  private lateFunc(
    ...[name, params, results, locals, makeCode]: Parameters<Runtime['func']>
  ): Func {
    return this.helper(name, {
      name, type: this.module.funcType(Object.values(params), results), locals: Object.values(locals), code: [],
    }, (func) => {
      this.unfinished.push(() => {
        func.code = makeCode(assembler([...Object.keys(params), ...Object.keys(locals)]))
      })
    })
  }

  private helper(name: string, func: Func, finish: (func: Func) => void): Func {
    const found = this.helpers.get(name)
    if (found !== undefined) {
      return found
    }
    // Add the function before making its code, which may call it.
    this.helpers.set(name, this.module.addFunction(func))
    finish(func)
    return func
  }

  imported(module: string, name: string, params: ValType[], results: ValType[]): Func {
    return this.helper(`${module}.${name}`, {
      name, type: this.module.funcType(params, results), locals: [], code: [], importFrom: [module, name],
    }, () => {})
  }

  // WebAssembly's built-in functions for JavaScript strings.
  private str(name: string, params: ValType[], results: ValType[]): Func {
    return this.imported('wasm:js-string', name, params, results)
  }

  // Raise an error.
  error(message: string): Code {
    return asm`call ${this.imported('error', message, [], [])} unreachable`
  }

  constant(name: string, type: ValType, init: () => Code): Global {
    let global = this.constants.get(name)
    if (global === undefined) {
      global = this.module.addGlobal({type, isMutable: false, init: init()})
      this.constants.set(name, global)
    }
    return global
  }

  // The same, for a value of type Any that can only be computed when the program
  // starts.
  lateConstant(name: string, value: Code): Global {
    let global = this.constants.get(name)
    if (global === undefined) {
      global = this.module.addGlobal({type: anyref, isMutable: true, init: asm`ref.null any`})
      this.constants.set(name, global)
      this.init.push(...asm`${value} global.set ${global}`)
    }
    return global
  }

  // The same, for a value that the modules of a session must share. Its name is
  // that of a global variable of Ark, so is not the same as any of the names
  // given to a session's variables.
  private sharedConstant(name: string, type: ValType, init: () => Code, isMutable = false): Global {
    let global = this.constants.get(name)
    if (global === undefined) {
      global = this.sessionGlobal(name)
      if (global === undefined) {
        global = this.module.addGlobal({type, isMutable, init: init()})
        this.exportedGlobals.set(name, global)
      }
      this.constants.set(name, global)
    }
    return global
  }

  // The same, for a variable that starts as null.
  sharedVariable(name: string, type: ValType): Global {
    return this.sharedConstant(name, type, () => asm`ref.null ${type.length > 1 ? type.slice(1) : type}`, true)
  }

  // Import a global that was exported by an earlier module of a session.
  sessionGlobal(name: string): Global | undefined {
    const found = this.shared.globals?.get(name)
    return found && this.module.addGlobal({...found, init: [], importFrom: ['session', name]})
  }

  // A string constant is an imported global whose name is the string, or, if
  // that is not valid UTF-16, its JSON.
  stringConstant(s: string): Code {
    const key = `string ${s}`
    let global = this.constants.get(key)
    if (global === undefined) {
      global = this.module.addGlobal({
        type: externref,
        isMutable: false,
        init: [],
        importFrom: !/\p{Surrogate}/u.test(s) ? ['string', s] : ['string (JSON)', JSON.stringify(s)],
      })
      this.constants.set(key, global)
    }
    return asm`global.get ${global}`
  }

  bytesConstant(bytes: Uint8Array): Code {
    return asm`global.get ${this.constant(`bytes ${bytes.join(',')}`, this.bytesRef, () => asm`
      ${[...bytes].flatMap((byte) => asm`i32.const ${byte}`)} array.new_fixed ${this.bytesType} ${bytes.length}`)}`
  }

  // The host.
  //
  // A program can use objects and functions of the host: values in Ark's globals
  // that are implemented in JavaScript, those obtained from JavaScript by `js'
  // and `jslib', Dirs, and Operations. An object of the host is an Any. Its
  // members and methods are obtained by functions imported from `get', `set'
  // and `method', under their names. The host makes values that are not its
  // own objects with the functions given by `makers'.

  // Import a function that takes or returns values of any type.
  private host(name: string, params: ValType[], results: ValType[], module = 'host'): Func {
    this.usesHost = true
    return this.inspecting(module, name, params, results)
  }

  // The value of one of Ark's globals.
  hostValue(name: string): Code {
    return asm`global.get ${this.lateConstant(`value ${name}`, asm`call ${this.host(name, [], [anyref], 'value')}`)}`
  }

  private hostClosure(fn: Code): Code {
    return asm`${this.closureFields.flatMap(() => asm`ref.null funcref`)} ${fn} struct.new ${this.hostClosureType}`
  }

  private isHostObject(): Func {
    return this.host('isObject', [anyref], [i32])
  }

  // Call a function of the host that may suspend the current task, given code
  // for its arguments. Its first parameter is the current task; there may be a
  // different one when it returns, as others may have run. It does not raise
  // errors, as then they would have no traceback; `result' does that.
  private callHost(func: Func, args: Code): Code {
    const task = this.currentTask
    const context = this.continuations?.context
    return asm`
      global.get ${task} ${context === undefined ? [] : asm`global.get ${context}`}
      global.get ${task} ${args} call ${func}
      call ${this.func('resume task', {
        task: externref, ...context && {context: context.type}, outcome: externref,
      }, [anyref], {}, (a) => a`
        local.get $task global.set ${task}
        ${context === undefined ? [] : a`local.get $context global.set ${context}`}
        local.get $outcome call ${this.host('result', [externref], [anyref])}`)}`
  }

  // Start a task that calls the closure on the stack, and give an Operation.
  launch(): Func {
    return this.func('launch', {c: this.closureRef}, [anyref], {}, (a) => (
      this.callHost(this.host('launch', [externref, this.closureRef], [externref], 'task'), a`local.get $c`)
    ))
  }

  // Wait for the Operation on the stack, and give its result.
  await(): Func {
    return this.func('await', {v: anyref}, [anyref], {}, (a) => (
      this.callHost(this.host('await', [externref, anyref], [externref], 'task'), a`local.get $v`)
    ))
  }

  // Let the host interrupt the program now and then.
  tick(): Code {
    if (!this.shared.isSession) {
      return []
    }
    const reset = asm`i32.const ${ticksPerPause}`
    return asm`call ${this.func('tick', {}, [], {}, (a) => {
      const count = this.module.addGlobal({type: i32, isMutable: true, init: reset})
      return a`
        global.get ${count} i32.const 1 i32.sub global.set ${count}
        global.get ${count} i32.eqz
        if void
          ${reset} global.set ${count}
          ${this.callHost(this.host('pause', [externref], [externref], 'task'), [])} drop
        end`
    })}`
  }

  // Call any closure with a list of arguments. Extra arguments are ignored,
  // and missing ones are `void'. If the function that calls the closure can be
  // suspended, use the closure's suspendable version, if it has one.
  apply(isSuspendable = false): Func {
    return this.lateFunc(isSuspendable ? 'apply (suspendable)' : 'apply', {c: this.closureRef, l: this.listRef}, [anyref], {}, (a) => {
      const code = a`local.get $c struct.get ${this.closureType} ${isSuspendable ? 1 : 0}`
      const hostFn = a`local.get $c ref.cast ${this.hostClosureType} struct.get ${this.hostClosureType} ${this.firstCapture}`
      const callNull = isSuspendable
        ? a`local.get $c local.get $l call ${this.apply()}`
        : this.callHost(this.host('call', [externref, anyref, this.listRef], [externref]), a`${hostFn} local.get $l`)
      const callHost = isSuspendable || this.usesHost
        ? a`${code} ref.is_null if void ${callNull} return end`
        : []
      const item = this.func('argument', {l: this.listRef, i: i32}, [anyref], {}, (a) => a`
        local.get $i local.get $l ${this.listLength()} i32.lt_s
        if anyref local.get $l local.get $i call ${this.listItem()} else ${this.convert('Void', 'Any')} end`)
      return a`
        ${callHost}
        ${[...this.shared.arities].flatMap((arity) => {
          const type = this.codeType(arity)
          return a`
            ${code} ref.test ${type}
            if void
              local.get $c ${Array.from({length: arity}, (_, i) => a`local.get $l i32.const ${i} call ${item}`).flat()}
              ${code} ref.cast ${type} call_ref ${type} return
            end`
        })}
        unreachable`
    })
  }

  // The variants of the built-in enums.
  private builtinVariants(): ArkStructType[] {
    return [...builtinDescriptors.keys()].filter((ty) => ty instanceof ArkEnumType).flatMap((ty) => [...ty.variants.values()])
  }

  // The functions with which the host makes values, and calls closures.
  private makers(): Func[] {
    const list = {l: anyref}
    const theList = asm`local.get 0 ref.cast ${this.listType}`
    return [
      this.func('newNum', {n: externref}, [anyref], {}, (a) => a`local.get $n call ${this.numbers.fromHost()}`),
      this.func('newFloat', {n: f64}, [anyref], {}, (a) => a`local.get $n ${this.convert('Float', 'Any')}`),
      this.func('newFloat32', {n: f32}, [anyref], {}, (a) => a`local.get $n struct.new ${this.boxedFloat32Type}`),
      this.func('newInt', {kind: i32, n: i64}, [anyref], {}, (a) => a`
        local.get $kind local.get $n struct.new ${this.ints.boxType}`),
      this.func('newList', {}, [anyref], {}, (a) => a`
        i32.const 0 array.new_default ${this.itemsType} i32.const 0 struct.new ${this.listType}`),
      this.func('push', {...list, v: anyref}, [], {}, (a) => a`
        ${theList} local.get $v call ${this.addListItem(false)} drop`),
      this.func('newBytes', list, [anyref], {}, () => asm`${theList} call ${this.bytesFromList()}`),
      this.lateFunc('newObject', {id: i32, ...list}, [anyref], {}, (a) => a`
        ${this.builtinVariants().flatMap((variant) => {
          const {id, fields} = this.layout(variant)
          return a`
            local.get $id i32.const ${id} i32.eq
            if void
              ${this.newVariant(variant, [...fields.values()].flatMap(({rep}, i) => a`
                local.get $l ref.cast ${this.listType} i32.const ${i} call ${this.listItem()} ${this.convert('Any', rep)}`))}
              return
            end`
        })}
        unreachable`),
      // If a value is a closure of a function of the host, get the function.
      this.func('hostFunction', {v: anyref}, [anyref], {}, (a) => a`
        local.get $v ref.cast ${this.closureType} struct.get ${this.closureType} 0 ref.is_null
        if anyref local.get $v ref.cast ${this.hostClosureType} struct.get ${this.hostClosureType} ${this.firstCapture} else ref.null any end`),
      this.func('run', {task: externref, c: anyref, l: anyref}, [anyref], {}, (a) => a`
        local.get $task global.set ${this.currentTask}
        ${this.continuations === undefined ? [] : a`${this.continuations.noContext()} global.set ${this.continuations.context}`}
        local.get $c ref.cast ${this.closureType} local.get $l ref.cast ${this.listType} call ${this.apply()}`),
    ]
  }

  // Structs.

  layout(ty: ArkStructType): Layout {
    let layout = this.layouts.get(ty)
    if (layout === undefined) {
      const rep = this.structRep(ty.enumType ?? ty)
      let reps = this.shared.members.get(ty)
      if (reps === undefined) {
        reps = new Map([...ty.members].map(([name, member]) => [name, this.repOf(member.type)]))
        this.shared.members.set(ty, reps)
      }
      const fields: Layout['fields'] = new Map()
      const types: ValType[] = [this.descriptorRef]
      for (const [name, memberRep] of reps) {
        const [type] = this.results(memberRep) as (ValType | undefined)[]
        fields.set(name, {index: type === undefined ? undefined : types.length, rep: memberRep})
        if (type !== undefined) {
          types.push(type)
        }
      }
      layout = {
        id: rep.firstId + rep.variants.indexOf(ty),
        name: ty.name,
        objectType: this.module.structType(
          types.map((type, i) => ({type, isMutable: i > 0})),
          this.objectType,
        ),
        fields,
      }
      this.layouts.set(ty, layout)
    }
    return layout
  }

  // Replace the object on the stack by its id.
  typeId(): Code {
    return asm`struct.get ${this.objectType} 0 struct.get ${this.descriptorType} 0`
  }

  isVariant(ty: ArkStructType): Code {
    return asm`${this.typeId()} i32.const ${this.layout(ty).id} i32.eq`
  }

  // Whether a value of type Any is of the given variant.
  isAnyVariant(ty: ArkStructType): Func {
    const {id, name} = this.layout(ty)
    return this.func(`is ${name} ${id}`, {v: anyref}, [i32], {}, (a) => a`
      local.get $v ref.test ${this.objectType}
      if i32 local.get $v ref.cast ${this.objectType} ${this.isVariant(ty)} else i32.const 0 end`)
  }

  // Code for each struct that `makeCode' gives code for, which is run if the
  // object in the local $v is of that struct.
  private forEachLayout(
    a: Assembler,
    makeCode: (layout: Layout) => Code | undefined,
  ): Code {
    const cases = [...this.layouts.values()].flatMap((layout) => {
      const code = makeCode(layout)
      return code === undefined
        ? []
        : a`
        local.get $v ref.cast ${this.objectType} ${this.typeId()} i32.const ${layout.id} i32.eq
        if void ${code} end`
    })
    return a`local.get $v ref.test ${this.objectType} if void ${cases} end`
  }

  // Code to run if $v is an object. After the code for each layout, it must be
  // one whose struct was declared by a later line of the session; get the
  // host to deal with it, by using the newest module.
  private ifLaterObject(a: Assembler, code: Code): Code {
    return this.shared.isSession ? a`local.get $v ref.test ${this.objectType} if void ${code} end` : []
  }

  getField(layout: Layout, name: string): Code {
    const {index} = layout.fields.get(name)!
    return index === undefined
      ? asm`drop`
      : asm`ref.cast ${layout.objectType} struct.get ${layout.objectType} ${index}`
  }

  // Get a member of a value whose type is not known.
  getProperty(name: string): Func {
    return this.lateFunc(`get ${name}`, {v: anyref}, [anyref], {m: anyref}, (a) => a`
      local.get $v ref.test ${this.descriptorType}
      if void
        local.get $v ref.cast ${this.descriptorType} ${this.getMember(name)}
        local.tee $m ref.is_null i32.eqz
        if void local.get $m return end
      end
      ${this.forEachLayout(a, (layout) => (layout.fields.has(name)
        ? a`local.get $v ref.cast ${this.objectType} ${this.getField(layout, name)}
          ${this.convert(layout.fields.get(name)!.rep, 'Any')} return`
        : undefined))}
      ${this.ifLaterObject(a, a`
        local.get $v call ${this.host(name, [anyref], [anyref], 'get later')} local.tee $m ref.is_null i32.eqz
        if void local.get $m return end`)}
      ${this.ifHostObject(a, a`local.get $v call ${this.host(name, [anyref], [anyref], 'get')} return`)}
      ${this.invalidProperty(a)}
      unreachable`)
  }

  setProperty(name: string): Func {
    return this.lateFunc(`set ${name}`, {v: anyref, x: anyref}, [], {}, (a) => a`
      ${this.forEachLayout(a, (layout) => {
        const field = layout.fields.get(name)
        return field === undefined ? undefined : a`${this.setField(layout, name, a`local.get $v`, a`local.get $x ${this.convert('Any', field.rep)}`)} return`
      })}
      ${this.ifLaterObject(a, a`
        local.get $v local.get $x call ${this.host(name, [anyref, anyref], [i32], 'set later')}
        if void return end`)}
      ${this.ifHostObject(a, a`local.get $v local.get $x call ${this.host(name, [anyref, anyref], [], 'set')} return`)}
      ${this.invalidProperty(a)}`)
  }

  setField(layout: Layout, name: string, object: Code, value: Code): Code {
    const {index} = layout.fields.get(name)!
    return index === undefined
      ? value
      : asm`${object} ref.cast ${layout.objectType} ${value} struct.set ${layout.objectType} ${index}`
  }

  private invalidProperty(a: Assembler): Code {
    return a`
      local.get $v call ${this.descriptorOf()} ref.is_null local.get $v ref.test ${this.descriptorType} i32.eqz i32.and
      if void ${this.error('Invalid object')} end
      ${this.error('Invalid property')}`
  }

  // Descriptors.

  methodIndex(name: string): number {
    return indexOf(this.shared.methodIndices, name)
  }

  // Replace the descriptor on the stack by a member of it, or null.
  getMember(name: string): Code {
    return asm`struct.get ${this.descriptorType} 2 i32.const ${indexOf(this.shared.memberIndices, name)} array.get ${this.membersType}`
  }

  setMember(descriptor: Code, name: string, value: Code): Code {
    return asm`${descriptor} struct.get ${this.descriptorType} 2 i32.const ${indexOf(this.shared.memberIndices, name)}
      ${value} array.set ${this.membersType}`
  }

  // Replace the descriptor on the stack by the closure of a method, or null.
  getMethod(name: string): Code {
    return asm`struct.get ${this.descriptorType} 1 i32.const ${this.methodIndex(name)} array.get ${this.methodsType}`
  }

  setMethod(descriptor: Code, name: string, closure: Code): Code {
    return asm`${descriptor} struct.get ${this.descriptorType} 1 i32.const ${this.methodIndex(name)}
      ${closure} array.set ${this.methodsType}`
  }

  newMethods(): Code {
    return asm`global.get ${this.methodCount} array.new_default ${this.methodsType}`
  }

  newDescriptor(id: number, methods: Code = this.newMethods()): Code {
    return asm`i32.const ${id} ${methods} global.get ${this.memberCount} array.new_default ${this.membersType}
      struct.new ${this.descriptorType}`
  }

  // The descriptor of a built-in type.
  builtinDescriptor(ty: ArkType): Code {
    const {name} = builtinDescriptors.get(ty)!
    if (!(ty instanceof ArkEnumType)) {
      return asm`global.get ${this.sharedConstant(`$${name}`, this.descriptorRef, () => this.newDescriptor(0))}`
    }
    const isNew = !this.constants.has(`$${name}`) && !this.shared.globals?.has(`$${name}`)
    const methods = this.sharedConstant(`methods of ${name}`, refNull(this.methodsType), () => this.newMethods())
    const descriptor = asm`global.get ${this.sharedConstant(`$${name}`, this.descriptorRef, () => this.newDescriptor(0, asm`global.get ${methods}`))}`
    if (isNew) {
      for (const [variantName, variant] of ty.variants) {
        this.init.push(...this.setMember(descriptor, variantName, this.builtinVariant(variant)))
      }
    }
    return descriptor
  }

  // For a unit variant of a built-in enum, its value, and for another, its
  // descriptor.
  builtinVariant(variant: ArkStructType): Code {
    // Making the enum's descriptor makes its unit variants.
    this.builtinDescriptor(variant.enumType!)
    return variant.members.size === 0
      ? asm`global.get ${this.sharedConstant(variant.name, this.objectRef, () => (
        this.newObject(variant, this.builtinVariantDescriptor(variant))
      ))}`
      : this.builtinVariantDescriptor(variant)
  }

  private builtinVariantDescriptor(variant: ArkStructType): Code {
    const enumType = variant.enumType!
    this.builtinDescriptor(enumType)
    const {id} = this.layout(variant)
    const methods = this.constants.get(`methods of ${enumType.name}`)!
    return asm`global.get ${this.sharedConstant(`$${variant.name}`, this.descriptorRef, () => this.newDescriptor(id, asm`global.get ${methods}`))}`
  }

  newObject(ty: ArkStructType, descriptor: Code, members: Code = []): Code {
    return asm`${descriptor} ${members} struct.new ${this.layout(ty).objectType}`
  }

  // A value of a built-in enum.
  newBuiltin(enumName: string, variantName: string, members: Code = []): Code {
    return this.newVariant((globalTypes.get(enumName) as ArkEnumType).variants.get(variantName)!, members)
  }

  private newVariant(variant: ArkStructType, members: Code): Code {
    return members.length === 0
      ? this.builtinVariant(variant)
      : this.newObject(variant, this.builtinVariantDescriptor(variant), members)
  }

  // The descriptor of any value that has methods, or null.
  descriptorOf(): Func {
    const cases: [number, ArkType][] = [
      [this.boxedFloatType, ArkFloatTraitType],
      [this.listType, ArkListTraitType],
      [this.bytesType, ArkBytesTraitType],
      ...this.continuations === undefined ? [] : [[this.continuations.promptType, ArkPromptTraitType] as [number, ArkType]],
    ]
    return this.lateFunc('descriptor of', {v: anyref}, [this.descriptorRef], {}, (a) => a`
      local.get $v ref.test ${this.objectType}
      if void local.get $v ref.cast ${this.objectType} struct.get ${this.objectType} 0 return end
      ${cases.flatMap(([type, ty]) => a`
        local.get $v ref.test ${type} if void ${this.builtinDescriptor(ty)} return end`)}
      ${this.sizedTypes().flatMap((ty) => a`
        local.get $v ${this.isSized(builtinReps.get(ty)!)} if void ${this.builtinDescriptor(ty)} return end`)}
      local.get $v call ${this.numbers.isNum()}
      if void ${this.builtinDescriptor(ArkNumberTraitType)} return end
      local.get $v ref.test i31
      if void
        local.get $v ref.cast i31 i31.get_s i32.const ${boxedVoid} i32.eq
        if void ${this.builtinDescriptor(ArkVoidTraitType)} return end
        ${this.builtinDescriptor(ArkBooleanTraitType)} return
      end
      local.get $v extern.convert_any call ${this.isStr()}
      if void ${this.builtinDescriptor(ArkStringTraitType)} return end
      local.get $v extern.convert_any call ${this.isMap()}
      if void ${this.builtinDescriptor(ArkMapTraitType)} return end
      ${this.constants.has('$Dir') || this.shared.isSession
        ? a`local.get $v call ${this.host('isDir', [anyref], [i32])}
          if void ${this.builtinDescriptor(ArkDirTraitType)} return end`
        : []}
      ref.null ${this.descriptorType}`)
  }

  // Code to run if $v is an object of the host.
  private ifHostObject(a: Assembler, code: Code): Code {
    return this.usesHost ? a`local.get $v call ${this.isHostObject()} if void ${code} end` : []
  }

  // Look up a method of a value when the program runs.
  findMethod(name: string): Func {
    this.dynamicMethods.add(name)
    return this.lateFunc(`find ${name}`, {v: anyref}, [this.closureRef], {d: this.descriptorRef, m: this.closureRef}, (a) => a`
      local.get $v ref.test ${this.descriptorType}
      if void ${this.error('Invalid method')} end
      local.get $v call ${this.descriptorOf()} local.tee $d ref.is_null i32.eqz
      if void
        local.get $d ${this.getMethod(name)} local.tee $m ref.is_null i32.eqz
        if void local.get $m return end
      end
      ${this.ifHostObject(a, a`${this.hostClosure(a`local.get $v call ${this.host(name, [anyref], [anyref], 'method')}`)} return`)}
      local.get $d ref.is_null
      if void ${this.error('Invalid object')} end
      ${this.error('Invalid method')}`)
  }

  // Strings.

  private isStr(): Func {
    return this.str('test', [externref], [i32])
  }

  private isMap(): Func {
    return this.imported('map', 'test', [externref], [i32])
  }

  private strEquals(): Func {
    return this.str('equals', [externref, externref], [i32])
  }

  // Equality.

  // Compare two boxed values.
  equals(): Func {
    const methods = asm`struct.get ${this.descriptorType} 1`
    const bothAre = (a: Assembler, type: number) => a`
      local.get $x ref.test ${type} local.get $y ref.test ${type} i32.and`
    return this.lateFunc('equals', {x: anyref, y: anyref}, [i32], {
      d: this.descriptorRef, e: this.descriptorRef, m: this.closureRef,
    }, (a) => a`
      local.get $x ref.test ${this.descriptorType}
      if void
        local.get $y ref.test eq
        if i32 local.get $x ref.cast eq local.get $y ref.cast eq ref.eq else i32.const 0 end return
      end
      ${this.usesHost
        ? a`
          local.get $x call ${this.isHostObject()}
          if void local.get $x local.get $y call ${this.host('equals', [anyref, anyref], [i32])} return end`
        : []}
      local.get $x call ${this.descriptorOf()} local.tee $d ref.is_null
      if void ${this.error('Invalid object')} end
      local.get $d ${this.getMethod('equals')} local.tee $m ref.is_null i32.eqz
      if void
        local.get $y call ${this.descriptorOf()} local.tee $e ref.is_null
        if void i32.const 0 return end
        local.get $d ${methods} local.get $e ${methods} ref.eq i32.eqz
        if void i32.const 0 return end
        local.get $m local.get $x local.get $y
        local.get $m struct.get ${this.closureType} 0 ref.cast ${this.codeType(2)} call_ref ${this.codeType(2)}
        ${this.convert('Any', 'Bool')} return
      end
      local.get $x call ${this.numbers.isNum()} local.get $y call ${this.numbers.isNum()} i32.and
      if void local.get $x local.get $y ${this.numbers.method('equals')!.code} return end
      ${bothAre(a, this.boxedFloatType)}
      if void
        local.get $x ${this.convert('Any', 'Float')} local.get $y ${this.convert('Any', 'Float')}
        ${this.floatMethod('equals')!.code} return
      end
      ${bothAre(a, this.boxedFloat32Type)}
      if void
        local.get $x ${this.convert('Any', 'Float32')} f64.promote_f32
        local.get $y ${this.convert('Any', 'Float32')} f64.promote_f32
        ${this.floatMethod('equals')!.code} return
      end
      ${bothAre(a, this.ints.boxType)}
      if void local.get $x local.get $y call ${this.ints.boxedEquals()} return end
      ${bothAre(a, this.bytesType)}
      if void
        local.get $x ${this.convert('Any', 'Bytes')} local.get $y ${this.convert('Any', 'Bytes')}
        call ${this.bytesEqual()} return
      end
      local.get $x ref.test eq local.get $y ref.test eq i32.and
      if void local.get $x ref.cast eq local.get $y ref.cast eq ref.eq return end
      local.get $x extern.convert_any call ${this.isStr()} local.get $y extern.convert_any call ${this.isStr()} i32.and
      if void
        local.get $x extern.convert_any local.get $y extern.convert_any call ${this.strEquals()} return
      end
      local.get $x extern.convert_any local.get $y extern.convert_any
      call ${this.imported('map', 'same', [externref, externref], [i32])}`)
  }

  // Built-in methods.

  // A method of a built-in type, or undefined if the type does not have it.
  // `ofFloats' says that a list's items are known to be Floats.
  builtinMethod(rep: Rep, name: string, ofFloats = false): BuiltinMethod | undefined {
    if (rep instanceof StructRep) {
      return builtinDescriptors.has(rep.type) ? this.enumMethod(rep, name) : undefined
    }
    if (isIntName(rep)) {
      return this.ints.method(rep, name)
    }
    switch (rep) {
      case 'Float32':
        return this.float32Method(name)
      case 'Num':
        return this.numbers.method(name)
      case 'Float':
        return this.floatMethod(name)
      case 'Bool':
        return {
          equals: binary('Bool', asm`i32.eq`, ['Bool']),
          not: unary('Bool', asm`i32.eqz`),
          toString: unary('Str', asm`if externref ${this.stringConstant('true')} else ${this.stringConstant('false')} end`),
        }[name]
      case 'Void':
        return name === 'equals' ? binary('Bool', asm`i32.const 1`, ['Void']) : undefined
      case 'Str':
        return this.strMethod(name)
      case 'Bytes':
        return this.bytesMethod(name)
      case 'List':
        return this.listMethod(name, ofFloats)
      case 'Map':
        return this.mapMethod(name)
      case 'Fn':
      case 'Any':
      case 'Never':
        return undefined
    }
  }

  // Code for one of Ark's mathematical functions, if `name' is one.
  mathFn(name: string): Code | undefined {
    if (name === 'sqrt') {
      return asm`f64.sqrt`
    }
    return ['exp', 'log', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh'].includes(name)
      ? asm`call ${this.imported('math', name, [f64], [f64])}`
      : undefined
  }

  // One of `directFns', as if it were a method without an object.
  directFn(name: string): BuiltinMethod | undefined {
    const fn = directFns.get(name)
    if (fn === undefined) {
      return undefined
    }
    const {from, params, result} = fn
    const func = this.imported(...from, params.flatMap((p) => this.jsResults(p)), this.jsResults(result))
    // Only the last parameter can need converting.
    return {
      params,
      result,
      code: asm`
        ${params.flatMap((p) => this.toJs(p))} call ${func}
        ${result === 'Num' ? asm`call ${this.numbers.fromHost()}` : []}`,
    }
  }

  // The closure of one of Ark's mathematical functions.
  mathFnValue(name: string): Code | undefined {
    const code = this.mathFn(name)
    return code && asm`global.get ${this.constant(`closure of ${name}`, this.closureRef, () => {
      const func = this.helper(`${name} (boxed)`, {
        name, type: this.codeType(1), locals: [], code: [],
      }, (func) => {
        func.code = asm`local.get 1 ${this.convert('Any', 'Float')} ${code} ${this.convert('Float', 'Any')}`
      })
      return this.newClosure(func)
    })}`
  }

  private floatMethod(name: string): BuiltinMethod | undefined {
    const comparison = floatComparisons.get(name)
    if (comparison !== undefined) {
      // Every comparison of a NaN is false.
      return binary('Bool', asm`call ${this.func(`Float.${name}`, {x: f64, y: f64}, [i32], {}, (a) => a`
        local.get $x local.get $y ${comparison}
        if void i32.const 1 return end
        local.get $x local.get $x f64.eq local.get $y local.get $y f64.eq i32.and i32.eqz
        if void ${this.error('A NaN cannot be compared: use `isNan\' to test for one')} end
        i32.const 0`)}`, ['Float'])
    }
    switch (name) {
      case 'mod':
      case 'exp':
        return binary('Float', asm`call ${this.imported('float', name, [f64, f64], [f64])}`, ['Float'])
      case 'round':
        return unary('Float', asm`call ${this.round()}`)
      case 'isNan':
        return unary('Bool', asm`call ${this.func('Float.isNan', {x: f64}, [i32], {}, (a) => a`
          local.get $x local.get $x f64.ne`)}`)
      case 'toNum':
        return unary('Num', asm`call ${this.func('Float.toNum', {x: f64}, [anyref], {}, (a) => a`
          local.get $x f64.abs f64.const ${Infinity} f64.lt i32.eqz
          if void ${this.error('toNum: only a finite Float can be converted to a Num')} end
          local.get $x call ${this.numbers.fromFloat()}`)}`)
      case 'toString':
        return unary('Str', asm`call ${this.imported('float', name, [f64], [externref])}`)
      case 'toFixed':
        return binary('Str', asm`
          call ${this.numbers.toHost()} call ${this.imported('float', name, [f64, externref], [externref])}`, ['Num'])
      case 'toFloat32':
        return unary('Float32', asm`f32.demote_f64`)
      default: {
        const type = name.slice(2)
        return name === `to${type}` && isIntName(type) ? unary(type, asm`call ${this.ints.fromFloat(type)}`) : floatMethods.get(name)
      }
    }
  }

  private float32Method(name: string): BuiltinMethod | undefined {
    const method = float32Methods.get(name)
    if (method !== undefined) {
      return method
    }
    if (name === 'toString') {
      return unary('Str', asm`call ${this.imported('float32', name, [f32], [externref])}`)
    }
    // For other methods, use those of Float. The result is the same as if it were
    // rounded only once, except for that of `exp'.
    const floatMethod = this.floatMethod(name)
    if (floatMethod === undefined) {
      return undefined
    }
    const single = (rep: Rep) => (rep === 'Float' ? 'Float32' : rep)
    const params = floatMethod.params.map(single)
    const result = single(floatMethod.result)
    return {
      params,
      result,
      code: asm`call ${this.func(
        `Float32.${name}`,
        {x: f32, ...params.length > 0 && {y: this.results(params[0])[0]}},
        this.results(result),
        {},
        (a) => a`
          local.get $x f64.promote_f32
          ${params.length > 0 ? a`local.get $y` : []} ${params[0] === 'Float32' ? a`f64.promote_f32` : []}
          ${floatMethod.code} ${result === 'Float32' ? a`f32.demote_f64` : []}`,
      )}`,
    }
  }

  // Round to the nearest whole number, or, halfway between two, to the one
  // further from 0.
  private round(): Func {
    return this.func('Float.round', {x: f64}, [f64], {t: f64}, (a) => a`
      local.get $x f64.trunc local.set $t
      local.get $x local.get $t f64.sub f64.abs f64.const 0.5 f64.ge
      if f64 local.get $t f64.const 1 local.get $x f64.copysign f64.add else local.get $t end`)
  }

  private enumMethod(rep: StructRep, name: string): BuiltinMethod | undefined {
    const variants = (rep.type as ArkEnumType).variants
    const tested = {
      isSome: 'Some', isNone: 'None', isOk: 'Ok', isErr: 'Err',
    }[name]
    const variant = tested === undefined ? undefined : variants.get(tested)
    if (variant !== undefined) {
      return unary('Bool', this.isVariant(variant))
    }
    const full = variants.get('Some') ?? variants.get('Ok')
    return name === 'unwrapOr' && full !== undefined
      ? binary('Any', asm`call ${this.func(
        `${rep.type.name}.unwrapOr`,
        {o: this.objectRef, x: anyref},
        [anyref],
        {},
        (a) => a`
          local.get $o ${this.isVariant(full)}
          if anyref local.get $o ${this.getField(this.layout(full), 'value')} else local.get $x end`,
      )}`, ['Any'])
      : undefined
  }

  // Convert the index of an element to an i32, after checking that it is a
  // whole number less than `end'.
  private checkIndex(method: string): Func {
    return this.func(`check index for ${method}`, {n: anyref, end: i32}, [i32], {i: i32}, (a) => a`
      local.get $n ref.test i31
      if void
        local.get $n ref.cast i31 i31.get_s local.tee $i local.get $end i32.lt_u
        if void local.get $i return end
      end
      local.get $n call ${this.numbers.toHost()} call ${this.imported('index', method, [externref], [])} unreachable`)
  }

  // The position in a list that an argument of `slice' gives, or the default
  // if it is not a Num. A negative argument counts from the end.
  private sliceIndex(): Func {
    return this.func('slice index', {v: anyref, len: i32, default: i32}, [i32], {n: f64}, (a) => a`
      local.get $v call ${this.numbers.isNum()} i32.eqz
      if void local.get $default return end
      local.get $v ${this.numbers.method('trunc')!.code} call ${this.numbers.toFloat()} local.tee $n f64.const 0 f64.lt
      if void
        local.get $n local.get $len f64.convert_i32_s f64.add local.set $n
      end
      local.get $n f64.const 0 f64.max local.get $len f64.convert_i32_s f64.min i32.trunc_sat_f64_s`)
  }

  private strMethod(name: string): BuiltinMethod | undefined {
    const str = externref
    const option = this.repOf(globalTypes.get('Option')!)
    const length = asm`call ${this.imported('str', 'length', [str], [i32])}`
    switch (name) {
      case 'equals':
        return binary('Bool', asm`call ${this.strEquals()}`, ['Str'])
      case 'add':
        return binary('Str', asm`call ${this.str('concat', [str, str], [nonNullExtern])}`, ['Str'])
      case 'lt':
      case 'leq':
      case 'gt':
      case 'geq': {
        // Strings are compared by their UTF-16 code units.
        const test = {
          lt: asm`i32.lt_s`, leq: asm`i32.le_s`, gt: asm`i32.gt_s`, geq: asm`i32.ge_s`,
        }[name]
        return binary('Bool', asm`call ${this.str('compare', [str, str], [i32])} i32.const 0 ${test}`, ['Str'])
      }
      case 'padStart':
      case 'padEnd':
        return binary('Str', asm`call ${this.func(`Str.${name}`, {s: str, width: anyref, pad: anyref}, [externref], {}, (a) => a`
          local.get $s local.get $width call ${this.numbers.toHost()}
          local.get $pad extern.convert_any call ${this.isStr()}
          if externref local.get $pad extern.convert_any else ${this.stringConstant(' ')} end
          call ${this.imported('str', name, [str, externref, str], [externref])}`)}`, ['Num', 'Any'])
      case 'len':
        return unary('Num', asm`${length} ref.i31`)
      case 'get':
        return binary('Str', asm`call ${this.func('Str.get', {s: str, n: anyref}, [externref], {}, (a) => a`
          local.get $s local.get $n local.get $s ${length} call ${this.checkIndex('get')}
          call ${this.imported('str', name, [str, i32], [str])}`)}`, ['Num'])
      case 'slice':
        return binary('Str', asm`call ${this.func(
          'Str.slice',
          {s: str, from: anyref, to: anyref},
          [str],
          {length: i32, start: i32, len: i32},
          (a) => a`
            local.get $s ${length} local.set $length
            ${this.sliceBounds(a, a`local.get $length`)}
            local.get $s local.get $start local.get $len call ${this.imported('str', name, [str, i32, i32], [str])}`,
        )}`, ['Any', 'Any'])
      case 'contains':
      case 'startsWith':
      case 'endsWith':
        return binary('Bool', asm`call ${this.imported('str', name, [str, str], [i32])}`, ['Str'])
      case 'find':
        return binary(option, asm`call ${this.func('Str.find', {s: str, part: str}, [this.objectRef], {i: i32}, (a) => a`
          local.get $s local.get $part call ${this.imported('str', name, [str, str], [i32])}
          local.tee $i i32.const 0 i32.lt_s
          if ${this.objectRef} ${this.newBuiltin('Option', 'None')}
          else ${this.newBuiltin('Option', 'Some', a`local.get $i ref.i31`)}
          end`)}`, ['Str'])
      case 'lower':
      case 'upper':
      case 'reverse':
        return unary('Str', asm`call ${this.imported('str', name, [str], [str])}`)
      case 'code':
        return unary('Num', asm`call ${this.imported('str', name, [str], [i32])} ref.i31`)
      case 'toNum':
        return binary(option, asm`call ${this.func('Str.toNum', {s: str, base: anyref}, [this.objectRef], {n: externref}, (a) => a`
          local.get $s local.get $base call ${this.numbers.baseToHost()}
          call ${this.imported('str', name, [str, externref], [externref])} local.tee $n ref.is_null
          if ${this.objectRef} ${this.newBuiltin('Option', 'None')}
          else ${this.newBuiltin('Option', 'Some', a`local.get $n call ${this.numbers.fromHost()}`)}
          end`)}`, ['Any'])
      case 'split':
        return binary('List', asm`call ${this.imported('str', 'split', [str, str], [externref])} call ${this.listFromArray()}`, ['Str'])
      case 'iter':
        return unary(this.repOf(ArkStepType), asm`
          call ${this.imported('str', 'iter', [str], [externref])} call ${this.listFromArray()} ${this.listIter()}`)
      case 'toBytes':
        return unary('Bytes', asm`
          call ${this.imported('str', 'encode', [str], [externref])} call ${this.func(
            'bytes from array',
            {a: externref},
            [this.bytesRef],
            {b: this.bytesRef, i: i32},
            (a) => a`
              local.get $a call ${this.arrayLength()} array.new_default ${this.bytesType} local.set $b
              ${this.forEach(a, a`local.get $b array.len`, a`
                local.get $b local.get $i
                local.get $a local.get $i call ${this.imported('array', 'getInt', [externref, i32], [i32])}
                array.set ${this.bytesType}`)}
              local.get $b`,
          )}`)
      default:
        return undefined
    }
  }

  private arrayLength(): Func {
    return this.imported('array', 'length', [externref], [i32])
  }

  // Run some code with the local $i set to each number from 0 up to `end'.
  private forEach(a: Assembler, end: Code, body: Code): Code {
    return a`
      i32.const 0 local.set $i
      block void loop void
        local.get $i ${end} i32.ge_s br_if 1
        ${body}
        local.get $i i32.const 1 i32.add local.set $i
        br 0
      end end`
  }

  // Make a list from an array of strings of the host.
  private listFromArray(): Func {
    return this.func('list from array', {a: externref}, [this.listRef], {items: refNull(this.itemsType), i: i32}, (a) => a`
      local.get $a call ${this.arrayLength()} array.new_default ${this.itemsType} local.set $items
      ${this.forEach(a, a`local.get $items array.len`, a`
        local.get $items local.get $i
        local.get $a local.get $i call ${this.imported('array', 'get', [externref, i32], [externref])}
        any.convert_extern array.set ${this.itemsType}`)}
      local.get $items local.get $items array.len struct.new ${this.listType}`)
  }

  // Bytes.

  private bytesEqual(): Func {
    return this.func('Bytes.equals', {x: this.bytesRef, y: this.bytesRef}, [i32], {i: i32}, (a) => a`
      local.get $x array.len local.get $y array.len i32.ne
      if void i32.const 0 return end
      ${this.forEach(a, a`local.get $x array.len`, a`
        local.get $x local.get $i array.get_u ${this.bytesType}
        local.get $y local.get $i array.get_u ${this.bytesType} i32.ne
        if void i32.const 0 return end`)}
      i32.const 1`)
  }

  private bytesMethod(name: string): BuiltinMethod | undefined {
    const {bytesRef: bytes, bytesType: type} = this
    switch (name) {
      case 'equals':
        return binary('Bool', asm`call ${this.bytesEqual()}`, ['Bytes'])
      case 'len':
        return unary('Num', asm`array.len ref.i31`)
      case 'get':
        return binary('Num', asm`call ${this.func('Bytes.get', {b: bytes, n: anyref}, [anyref], {}, (a) => a`
          local.get $b local.get $n local.get $b array.len call ${this.checkIndex('get')}
          array.get_u ${type} ref.i31`)}`, ['Num'])
      case 'add':
        return binary('Bytes', asm`call ${this.func('Bytes.add', {x: bytes, y: bytes}, [bytes], {r: bytes}, (a) => a`
          local.get $x array.len local.get $y array.len i32.add array.new_default ${type} local.tee $r
          i32.const 0 local.get $x i32.const 0 local.get $x array.len array.copy ${type} ${type}
          local.get $r local.get $x array.len local.get $y i32.const 0 local.get $y array.len array.copy ${type} ${type}
          local.get $r`)}`, ['Bytes'])
      case 'slice':
        return binary('Bytes', asm`call ${this.func(
          'Bytes.slice',
          {b: bytes, from: anyref, to: anyref},
          [bytes],
          {start: i32, len: i32, r: bytes},
          (a) => a`
            ${this.sliceBounds(a, a`local.get $b array.len`)}
            local.get $len array.new_default ${type} local.tee $r
            i32.const 0 local.get $b local.get $start local.get $len array.copy ${type} ${type}
            local.get $r`,
        )}`, ['Any', 'Any'])
      case 'toStr':
        return unary(this.repOf(globalTypes.get('Option')!), asm`call ${this.func(
          'Bytes.toStr',
          {b: bytes},
          [this.objectRef],
          {a: externref, i: i32},
          (a) => a`
            call ${this.imported('array', 'new', [], [externref])} local.set $a
            ${this.forEach(a, a`local.get $b array.len`, a`
              local.get $a local.get $b local.get $i array.get_u ${type}
              call ${this.imported('array', 'pushInt', [externref, i32], [])}`)}
            local.get $a call ${this.imported('str', 'decode', [externref], [externref])} local.tee $a ref.is_null
            if ${this.objectRef} ${this.newBuiltin('Option', 'None')}
            else ${this.newBuiltin('Option', 'Some', a`local.get $a any.convert_extern`)}
            end`,
        )}`)
      case 'iter':
        return unary(this.repOf(ArkStepType), asm`call ${this.func(
          'Bytes.iter',
          {b: bytes},
          [this.listRef],
          {items: refNull(this.itemsType), i: i32},
          (a) => a`
            local.get $b array.len array.new_default ${this.itemsType} local.set $items
            ${this.forEach(a, a`local.get $b array.len`, a`
              local.get $items local.get $i
              local.get $b local.get $i array.get_u ${type} ref.i31 array.set ${this.itemsType}`)}
            local.get $items local.get $b array.len struct.new ${this.listType}`,
        )} ${this.listIter()}`)
      default:
        return undefined
    }
  }

  // Set $start and $len from $from and $to, the arguments of `slice'.
  private sliceBounds(a: Assembler, length: Code): Code {
    return a`
      local.get $from ${length} i32.const 0 call ${this.sliceIndex()} local.set $start
      local.get $to ${length} ${length} call ${this.sliceIndex()} local.get $start i32.sub local.tee $len
      i32.const 0 i32.lt_s
      if void i32.const 0 local.set $len end`
  }

  // Make Bytes from a list.
  bytesFromList(): Func {
    return this.func('bytes', {l: this.listRef}, [this.bytesRef], {
      b: this.bytesRef, i: i32, v: anyref, n: i32,
    }, (a) => a`
      local.get $l ${this.listLength()} array.new_default ${this.bytesType} local.set $b
      ${this.forEach(a, a`local.get $l ${this.listLength()}`, a`
        i32.const -1 local.set $n
        local.get $l local.get $i call ${this.listItem()} local.tee $v ref.test i31
        if void local.get $v ref.cast i31 i31.get_s local.set $n end
        local.get $n i32.const 255 i32.gt_u
        if void local.get $v call ${this.inspecting('byte', 'invalid', [anyref], [])} unreachable end
        local.get $b local.get $i local.get $n array.set ${this.bytesType}`)}
      local.get $b`)
  }

  // Lists.

  listLength(): Code {
    return asm`struct.get ${this.listType} 1`
  }

  // Get an item, boxed, given its index.
  listItem(): Func {
    return this.func('item of list', {l: this.listRef, i: i32}, [anyref], {}, (a) => a`
      ${this.isFloats(a)}
      if anyref ${this.floats(a)} local.get $i array.get ${this.floatsType} ${this.convert('Float', 'Any')}
      else ${this.items(a)} local.get $i array.get ${this.itemsType}
      end`)
  }

  // Whether the items of the list $l are stored as f64s.
  private isFloats(a: Assembler): Code {
    return a`local.get $l struct.get ${this.listType} 0 ref.test ${this.floatsType}`
  }

  private floats(a: Assembler): Code {
    return a`local.get $l struct.get ${this.listType} 0 ref.cast ${this.floatsType}`
  }

  private items(a: Assembler): Code {
    return a`local.get $l struct.get ${this.listType} 0 ref.cast ${this.itemsType}`
  }

  // Set an item, whose index is less than the length of the array, changing how
  // the items are stored if necessary.
  private setListItem(): Func {
    const type = refNull(this.itemsType)
    return this.func('set item of list', {l: this.listRef, n: i32, v: anyref}, [], {items: type, i: i32}, (a) => a`
      ${this.isFloats(a)}
      if void
        local.get $v ref.test ${this.boxedFloatType}
        if void
          ${this.floats(a)} local.get $n local.get $v ${this.convert('Any', 'Float')} array.set ${this.floatsType}
          return
        end
        ${this.floats(a)} array.len array.new_default ${this.itemsType} local.set $items
        ${this.forEach(a, a`local.get $l ${this.listLength()}`, a`
          local.get $items local.get $i
          ${this.floats(a)} local.get $i array.get ${this.floatsType} ${this.convert('Float', 'Any')}
          array.set ${this.itemsType}`)}
        local.get $l local.get $items struct.set ${this.listType} 0
      end
      ${this.items(a)} local.get $n local.get $v array.set ${this.itemsType}`)
  }

  // Add one to the length of a list, and return its old length.
  private extendList(): Func {
    const grow = (a: Assembler, array: Code, type: number, local: Code) => a`
      ${array} array.len local.get $len i32.eq
      if void
        local.get $len i32.const 2 i32.mul i32.const 4 i32.add array.new_default ${type} local.tee ${local}
        i32.const 0 ${array} i32.const 0 local.get $len array.copy ${type} ${type}
        local.get $l local.get ${local} struct.set ${this.listType} 0
      end`
    return this.func('extend list', {l: this.listRef}, [i32], {
      len: i32, floats: refNull(this.floatsType), items: refNull(this.itemsType),
    }, (a) => a`
      local.get $l ${this.listLength()} local.set $len
      ${this.isFloats(a)}
      if void ${grow(a, this.floats(a), this.floatsType, a`$floats`)}
      else ${grow(a, this.items(a), this.itemsType, a`$items`)}
      end
      local.get $l local.get $len i32.const 1 i32.add struct.set ${this.listType} 1
      local.get $len`)
  }

  // Replace the list on the stack by the Step of an iterator over it.
  private listIter(): Code {
    return asm`i32.const 0 call ${this.listStep()}`
  }

  // The Step of an iterator over a list, at an index.
  private listStep(): Func {
    const closureType = this.module.structType([...this.closureFields, {type: this.listRef}, {type: i32}], this.closureType)
    const next = (): Func => this.helper('next item of list', {
      name: 'next item of list', type: this.codeType(1), locals: [], code: [],
    }, (func) => {
      const field = (i: number) => asm`local.get 0 ref.cast ${closureType} struct.get ${closureType} ${this.firstCapture + i}`
      func.code = asm`${field(0)} ${field(1)} call ${this.listStep()}`
    })
    return this.func('step of list', {l: this.listRef, i: i32}, [this.objectRef], {}, (a) => a`
      local.get $i local.get $l ${this.listLength()} i32.ge_s
      if ${this.objectRef} ${this.newBuiltin('Step', 'Done')}
      else ${this.newBuiltin('Step', 'Yielded', a`
        local.get $l local.get $i call ${this.listItem()}
        ${this.newClosure(next(), undefined, a`local.get $l local.get $i i32.const 1 i32.add`, closureType)}`)}
      end`)
  }

  // Set the item $i of the list $l to $v, which is a Float if `ofFloats'.
  private setItem(a: Assembler, ofFloats: boolean): Code {
    const set = a`local.get $l local.get $i local.get $v ${this.convert(ofFloats ? 'Float' : 'Any', 'Any')} call ${this.setListItem()}`
    return ofFloats
      ? a`${this.isFloats(a)} if void ${this.floats(a)} local.get $i local.get $v array.set ${this.floatsType} else ${set} end`
      : set
  }

  // Add an item to the end of a list, and return the list.
  addListItem(ofFloats: boolean): Func {
    const {listRef: list} = this
    return this.func(`List.push${ofFloats ? ' of Floats' : ''}`, {l: list, v: ofFloats ? f64 : anyref}, [list], {i: i32}, (a) => a`
      local.get $l call ${this.extendList()} local.set $i
      ${this.setItem(a, ofFloats)}
      local.get $l`)
  }

  private listMethod(name: string, ofFloats: boolean): BuiltinMethod | undefined {
    const {listRef: list} = this
    const item: Rep = ofFloats ? 'Float' : 'Any'
    const itemType = ofFloats ? f64 : anyref
    const suffix = ofFloats ? ' of Floats' : ''
    const index = (a: Assembler, method: string, end: Code) => a`
      local.get $n ${end} call ${this.checkIndex(method)}`
    const push = asm`call ${this.addListItem(false)}`
    const newList = asm`i32.const 0 array.new_default ${this.itemsType} i32.const 0 struct.new ${this.listType}`
    switch (name) {
      case 'len':
        return unary('Num', asm`${this.listLength()} ref.i31`)
      case 'get':
        return binary(item, asm`call ${this.func(`List.get${suffix}`, {l: list, n: anyref}, [itemType], {i: i32}, (a) => a`
          ${index(a, 'get', a`local.get $l ${this.listLength()}`)} local.set $i
          ${ofFloats
            ? a`${this.isFloats(a)} if void ${this.floats(a)} local.get $i array.get ${this.floatsType} return end`
            : []}
          local.get $l local.get $i call ${this.listItem()} ${this.convert('Any', item)}`)}`, ['Num'])
      case 'set':
        // Setting the element after the last extends the list.
        return binary('Void', asm`call ${this.func(`List.set${suffix}`, {l: list, n: anyref, v: itemType}, [], {i: i32}, (a) => a`
          ${index(a, 'set', a`local.get $l ${this.listLength()} i32.const 1 i32.add`)}
          local.tee $i local.get $l ${this.listLength()} i32.eq
          if void local.get $l call ${this.extendList()} drop end
          ${this.setItem(a, ofFloats)}`)}`, ['Num', item])
      case 'push':
        return binary('Void', asm`call ${this.addListItem(ofFloats)} drop`, [item])
      case 'pop':
        return unary(this.repOf(globalTypes.get('Option')!), asm`call ${this.func('List.pop', {l: list}, [this.objectRef], {i: i32}, (a) => a`
          local.get $l ${this.listLength()} i32.const 1 i32.sub local.tee $i i32.const 0 i32.lt_s
          if ${this.objectRef} ${this.newBuiltin('Option', 'None')}
          else
            local.get $l local.get $i struct.set ${this.listType} 1
            ${this.newBuiltin('Option', 'Some', a`local.get $l local.get $i call ${this.listItem()}`)}
          end`)}`)
      case 'slice':
        return binary('List', asm`call ${this.listSlice()}`, ['Any', 'Any'])
      case 'iter':
        return unary(this.repOf(ArkStepType), this.listIter())
      case 'sorted':
        return unary('List', asm`call ${this.listInOrder('List.sorted', (a) => a`
          local.get $l call ${this.inspecting('list', 'order', [list], [externref])}`)}`)
      case 'shuffle':
        return unary('List', asm`call ${this.listInOrder('List.shuffle', (a) => a`
          local.get $l ${this.listLength()} call ${this.imported('random', 'order', [i32], [externref])}`)}`)
      case 'sortedBy':
        return binary('List', asm`call ${this.listSortedBy()}`, ['Fn'])
      case 'add':
      case 'concat':
        return binary('List', asm`call ${this.func('List.concat', {l: list, m: list}, [list], {r: list, i: i32}, (a) => a`
          local.get $l ${this.copyList()} local.set $r
          ${this.forEach(a, a`local.get $m ${this.listLength()}`, a`
            local.get $r local.get $m local.get $i call ${this.listItem()} ${push} drop`)}
          local.get $r`)}`, ['List'])
      case 'reverse':
        return unary('List', asm`call ${this.func('List.reverse', {l: list}, [list], {r: list, i: i32}, (a) => a`
          local.get $l ${this.copyList()} local.set $r
          ${this.forEach(a, a`local.get $l ${this.listLength()}`, a`
            local.get $r local.get $i
            local.get $l local.get $l ${this.listLength()} i32.const 1 i32.sub local.get $i i32.sub call ${this.listItem()}
            call ${this.setListItem()}`)}
          local.get $r`)}`)
      case 'map':
        return binary('List', asm`call ${this.func('List.map', {l: list, f: this.closureRef}, [list], {r: list, i: i32}, (a) => a`
          ${newList} local.set $r
          ${this.forEach(a, a`local.get $l ${this.listLength()}`, a`
            local.get $r
            local.get $f local.get $l local.get $i call ${this.listItem()} call ${this.callClosure(1)}
            ${push} drop`)}
          local.get $r`)}`, ['Fn'])
      case 'filter':
        return binary('List', asm`call ${this.func('List.filter', {l: list, f: this.closureRef}, [list], {r: list, i: i32, v: anyref}, (a) => a`
          ${newList} local.set $r
          ${this.forEach(a, a`local.get $l ${this.listLength()}`, a`
            local.get $f local.get $l local.get $i call ${this.listItem()} local.tee $v call ${this.callClosure(1)}
            ${this.convert('Any', 'Bool')}
            if void local.get $r local.get $v ${push} drop end`)}
          local.get $r`)}`, ['Fn'])
      case 'join':
        return binary('Str', asm`call ${this.inspecting('list', 'join', [list, externref], [externref])}`, ['Str'])
      default:
        return undefined
    }
  }

  private listSlice(): Func {
    const copy = (a: Assembler, array: Code, type: number, local: Code) => a`
      local.get $len array.new_default ${type} local.tee ${local}
      i32.const 0 ${array} local.get $start local.get $len array.copy ${type} ${type}
      local.get ${local} local.get $len struct.new ${this.listType}`
    return this.func('List.slice', {l: this.listRef, from: anyref, to: anyref}, [this.listRef], {
      start: i32, len: i32, floats: refNull(this.floatsType), items: refNull(this.itemsType),
    }, (a) => a`
      ${this.sliceBounds(a, a`local.get $l ${this.listLength()}`)}
      ${this.isFloats(a)}
      if ${this.listRef} ${copy(a, this.floats(a), this.floatsType, a`$floats`)}
      else ${copy(a, this.items(a), this.itemsType, a`$items`)}
      end`)
  }

  // Replace the list on the stack by a copy.
  private copyList(): Code {
    return asm`ref.null any ref.null any call ${this.listSlice()}`
  }

  // Call a closure in a built-in method. Its arguments, and its result, are boxed.
  callClosure(arity: number, isSuspendable = false): Func {
    const type = this.codeType(arity)
    const params = Array.from({length: arity}, (_, i) => `x${i}`)
    return this.func(`call closure ${arity}${isSuspendable ? ' (suspendable)' : ''}`, {
      c: this.closureRef, ...Object.fromEntries(params.map((name) => [name, anyref])),
    }, [anyref], {}, (a) => {
      const args = params.flatMap((_, i) => a`local.get ${i + 1}`)
      const code = a`local.get $c struct.get ${this.closureType} ${isSuspendable ? 1 : 0}`
      return a`
        ${code} ref.test ${type}
        if anyref local.get $c ${args} ${code} ref.cast ${type} call_ref ${type}
        else
          local.get $c ${args} array.new_fixed ${this.itemsType} ${arity} i32.const ${arity} struct.new ${this.listType}
          call ${this.apply(isSuspendable)}
        end`
    })
  }

  // Sort a list with a function that says whether one item is less than another.
  // This is a merge sort, so items keep their order if neither is less.
  private listSortedBy(): Func {
    const items = refNull(this.itemsType)
    return this.func('List.sortedBy', {l: this.listRef, isLess: this.closureRef}, [this.listRef], {
      n: i32, from: items, to: items, spare: items, width: i32, i: i32, j: i32, k: i32, middle: i32, end: i32,
    }, (a) => {
      const least = (x: Code) => a`${x} local.get $n ${x} local.get $n i32.lt_s select`
      const item = (index: Code) => a`local.get $from ${index} array.get ${this.itemsType}`
      return a`
        local.get $l ${this.listLength()} local.tee $n array.new_default ${this.itemsType} local.set $from
        ${this.forEach(a, a`local.get $n`, a`
          local.get $from local.get $i local.get $l local.get $i call ${this.listItem()} array.set ${this.itemsType}`)}
        local.get $n array.new_default ${this.itemsType} local.set $to
        i32.const 1 local.set $width
        block void loop void
          local.get $width local.get $n i32.ge_s br_if 1
          i32.const 0 local.set $k
          i32.const 0 local.set $end
          block void loop void
            local.get $k local.get $n i32.ge_s br_if 1
            local.get $k local.get $end i32.eq
            if void
              local.get $k local.set $i
              ${least(a`local.get $k local.get $width i32.add`)} local.tee $middle local.set $j
              ${least(a`local.get $middle local.get $width i32.add`)} local.set $end
            end
            local.get $to local.get $k
            local.get $j local.get $end i32.ge_s
            if i32 i32.const 0
            else
              local.get $i local.get $middle i32.ge_s
              if i32 i32.const 1
              else
                local.get $isLess ${item(a`local.get $j`)} ${item(a`local.get $i`)} call ${this.callClosure(2)}
                ${this.convert('Any', 'Bool')}
              end
            end
            if anyref ${item(a`local.get $j`)} local.get $j i32.const 1 i32.add local.set $j
            else ${item(a`local.get $i`)} local.get $i i32.const 1 i32.add local.set $i
            end
            array.set ${this.itemsType}
            local.get $k i32.const 1 i32.add local.set $k
            br 0
          end end
          local.get $from local.set $spare
          local.get $to local.set $from
          local.get $spare local.set $to
          local.get $width i32.const 2 i32.mul local.set $width
          br 0
        end end
        local.get $from local.get $n struct.new ${this.listType}`
    })
  }

  // Put the items of the list $l in a new order, given code for a list of the
  // host's of their indices.
  private listInOrder(name: string, makeOrder: (a: Assembler) => Code): Func {
    return this.func(name, {l: this.listRef}, [this.listRef], {
      r: this.listRef, order: externref, i: i32,
    }, (a) => a`
      ${makeOrder(a)} local.set $order
      local.get $l ${this.copyList()} local.set $r
      ${this.forEach(a, a`local.get $l ${this.listLength()}`, a`
        local.get $r local.get $i
        local.get $l local.get $order local.get $i call ${this.imported('array', 'getInt', [externref, i32], [i32])}
        call ${this.listItem()} call ${this.setListItem()}`)}
      local.get $r`)
  }

  // Maps.

  // Convert a boxed value to a key for a map of the host, which compares Nums,
  // Floats, Strs, Bools and `void' by value, and others by identity.
  private toKey(): Func {
    return this.func('to key', {v: anyref}, [externref], {}, (a) => a`
      local.get $v call ${this.numbers.isNum()}
      if void
        local.get $v call ${this.numbers.toHost()} call ${this.imported('key', 'fromNum', [externref], [externref])} return
      end
      local.get $v ref.test ${this.boxedFloatType}
      if void
        local.get $v ${this.convert('Any', 'Float')} call ${this.imported('key', 'fromFloat', [f64], [externref])} return
      end
      local.get $v ref.test ${this.boxedFloat32Type}
      if void
        local.get $v ${this.convert('Any', 'Float32')} call ${this.imported('key', 'fromFloat32', [f32], [externref])} return
      end
      local.get $v ref.test ${this.ints.boxType}
      if void
        local.get $v call ${this.ints.kind()} local.get $v call ${this.ints.value()}
        call ${this.imported('key', 'fromInt', [i32, i64], [externref])} return
      end
      local.get $v ref.test i31
      if void
        local.get $v ref.cast i31 i31.get_s call ${this.imported('key', 'fromSmall', [i32], [externref])} return
      end
      local.get $v extern.convert_any`)
  }

  private fromKey(): Func {
    const imported = (name: string, result: ValType) => this.imported('key', name, [externref], [result])
    return this.func('from key', {k: externref}, [anyref], {kind: i32}, (a) => a`
      local.get $k call ${imported('isNum', i32)}
      if void local.get $k call ${imported('toNum', externref)} call ${this.numbers.fromHost()} return end
      local.get $k call ${imported('isSmall', i32)}
      if void local.get $k call ${imported('toSmall', i32)} ref.i31 return end
      local.get $k call ${imported('isFloat', i32)}
      if void local.get $k call ${imported('toFloat', f64)} ${this.convert('Float', 'Any')} return end
      local.get $k call ${imported('sizedKind', i32)} local.tee $kind i32.const ${kinds.Float32} i32.eq
      if void local.get $k call ${imported('toFloat32', f32)} struct.new ${this.boxedFloat32Type} return end
      local.get $kind
      if void local.get $kind local.get $k call ${imported('toInt', i64)} struct.new ${this.ints.boxType} return end
      local.get $k any.convert_extern`)
  }

  newMap(): Code {
    return asm`call ${this.imported('map', 'new', [], [externref])}`
  }

  private mapGetValue(): Func {
    return this.imported('map', 'get', [externref, externref], [anyref])
  }

  // Replace the map on the stack by a Step over a list of something for each
  // entry, given code that uses its key, the local $k.
  private mapIter(name: string, item: (a: Assembler) => Code): Code {
    return asm`call ${this.func(`Map.${name}`, {m: externref}, [this.listRef], {
      a: externref, k: externref, items: refNull(this.itemsType), i: i32,
    }, (a) => a`
      local.get $m call ${this.imported('map', 'keys', [externref], [externref])} local.tee $a
      call ${this.arrayLength()} array.new_default ${this.itemsType} local.set $items
      ${this.forEach(a, a`local.get $items array.len`, a`
        local.get $a local.get $i call ${this.imported('array', 'get', [externref, i32], [externref])} local.set $k
        local.get $items local.get $i ${item(a)} array.set ${this.itemsType}`)}
      local.get $items local.get $items array.len struct.new ${this.listType}`)} ${this.listIter()}`
  }

  // Set an item of a map, and return the map.
  setMapItem(): Func {
    return this.func('Map.set', {m: externref, k: anyref, v: anyref}, [externref], {}, (a) => a`
      local.get $m local.get $k call ${this.toKey()}
      local.get $v call ${this.imported('map', 'set', [externref, externref, anyref], [])}
      local.get $m`)
  }

  private mapMethod(name: string): BuiltinMethod | undefined {
    const key = (a: Assembler) => a`local.get $m local.get $k call ${this.toKey()}`
    const value = (a: Assembler) => a`local.get $m local.get $k call ${this.mapGetValue()}`
    const step = this.repOf(ArkStepType)
    switch (name) {
      case 'get':
        return binary(this.repOf(globalTypes.get('Option')!), asm`call ${this.func(
          'Map.get',
          {m: externref, k: anyref},
          [this.objectRef],
          {v: anyref},
          (a) => a`
            ${key(a)} call ${this.mapGetValue()} local.tee $v ref.is_null
            if ${this.objectRef} ${this.newBuiltin('Option', 'None')}
            else ${this.newBuiltin('Option', 'Some', a`local.get $v`)}
            end`,
        )}`, ['Any'])
      case 'set':
        return binary('Void', asm`call ${this.setMapItem()} drop`, ['Any', 'Any'])
      case 'delete':
        return binary('Void', asm`call ${this.func('Map.delete', {m: externref, k: anyref}, [], {}, (a) => a`
          ${key(a)} call ${this.imported('map', 'delete', [externref, externref], [])}`)}`, ['Any'])
      case 'has':
        return binary('Bool', asm`call ${this.toKey()} call ${this.imported('map', 'has', [externref, externref], [i32])}`, ['Any'])
      case 'iter':
        return unary(step, this.mapIter(name, (a) => a`
          local.get $k call ${this.fromKey()} ${value(a)} array.new_fixed ${this.itemsType} 2
          i32.const 2 struct.new ${this.listType}`))
      case 'keys':
        return unary(step, this.mapIter(name, (a) => a`local.get $k call ${this.fromKey()}`))
      case 'values':
        return unary(step, this.mapIter(name, value))
      default:
        return undefined
    }
  }

  // Import a function that looks inside values.
  inspecting(module: string, name: string, params: ValType[], results: ValType[]): Func {
    this.isInspected = true
    return this.imported(module, name, params, results)
  }

  // Finish the module.

  // The functions with which JavaScript looks inside values.
  private inspectors(): Func[] {
    const v = {v: anyref}
    const is = (a: Assembler, type: number, kind: number) => a`
      local.get $v ref.test ${type} if void i32.const ${kind} return end`
    const list = asm`ref.cast ${this.listType}`
    return [
      this.func('kind', v, [i32], {}, (a) => a`
        local.get $v call ${this.numbers.isNum()} if void i32.const ${kinds.Num} return end
        ${is(a, this.boxedFloatType, kinds.Float)}
        ${is(a, this.boxedFloat32Type, kinds.Float32)}
        local.get $v ref.test ${this.ints.boxType} if void local.get $v call ${this.ints.kind()} return end
        ${is(a, this.bytesType, kinds.Bytes)}
        ${is(a, this.listType, kinds.List)} ${is(a, this.objectType, kinds.object)}
        ${is(a, this.closureType, kinds.closure)}
        ${this.continuations === undefined ? [] : is(a, this.continuations.promptType, kinds.prompt)}
        i32.const ${kinds.descriptor}`),
      this.func('toNum', v, [externref], {}, (a) => a`local.get $v call ${this.numbers.toHost()}`),
      this.func('toFloat', v, [f64], {}, (a) => a`local.get $v ${this.convert('Any', 'Float')}`),
      this.func('toFloat32', v, [f32], {}, (a) => a`local.get $v ref.cast ${this.boxedFloat32Type} struct.get ${this.boxedFloat32Type} 0`),
      this.func('toInt', v, [i64], {}, (a) => a`local.get $v call ${this.ints.value()}`),
      this.func('structId', v, [i32], {}, (a) => a`local.get $v ref.cast ${this.objectType} ${this.typeId()}`),
      this.func('length', v, [i32], {}, (a) => a`
        local.get $v ref.test ${this.bytesType}
        if void local.get $v ref.cast ${this.bytesType} array.len return end
        local.get $v ${list} ${this.listLength()}`),
      // Get an item of a List, a byte, or a member of an object or descriptor. A
      // descriptor may not have all the members, in which case get null.
      this.lateFunc('item', {...v, i: i32}, [anyref], {}, (a) => a`
        ${this.forEachLayout(a, (layout) => [...layout.fields].flatMap(([name, {rep}], i) => a`
          local.get $i i32.const ${i} i32.eq
          if void
            local.get $v ref.cast ${this.objectType} ${this.getField(layout, name)} ${this.convert(rep, 'Any')} return
          end`))}
        local.get $v ref.test ${this.bytesType}
        if void
          local.get $v ref.cast ${this.bytesType} local.get $i array.get_u ${this.bytesType}
          ref.i31 return
        end
        local.get $v ref.test ${this.descriptorType}
        if void
          local.get $v ref.cast ${this.descriptorType} struct.get ${this.descriptorType} 2
          local.get $i array.get ${this.membersType} return
        end
        local.get $v ${list} local.get $i call ${this.listItem()}`),
      ...this.shared.isSession
        ? [this.lateFunc('setItem', {...v, i: i32, x: anyref}, [], {}, (a) => a`
          ${this.forEachLayout(a, (layout) => [...layout.fields].flatMap(([name, {rep}], i) => a`
            local.get $i i32.const ${i} i32.eq
            if void
              ${this.setField(layout, name, a`local.get $v`, a`local.get $x ${this.convert('Any', rep)}`)} return
            end`))}`)]
        : [],
    ]
  }

  // Make the built-in methods that may be looked up when the program runs.
  private addDynamicMethods() {
    const types = [
      ArkNumberTraitType,
      ArkFloatTraitType,
      ArkBooleanTraitType,
      ArkVoidTraitType,
      ArkStringTraitType,
      ArkBytesTraitType,
      ArkListTraitType,
      ArkMapTraitType,
      globalTypes.get('Option')!,
      globalTypes.get('Result')!,
    ]
    const addMethods = (ty: ArkType) => {
      const rep = this.repOf(ty)
      for (const name of this.dynamicMethods) {
        const method = this.builtinMethod(rep, name)
        if (method !== undefined) {
          const {params, result, code} = method
          const func = this.helper(`${typeName(ty)}.${name} (boxed)`, {
            name, type: this.codeType(params.length + 1), locals: [], code: [],
          }, (func) => {
            func.code = asm`
              ${[rep, ...params].flatMap((p, i) => asm`local.get ${i + 1} ${this.convert('Any', p)}`)}
              ${code} ${this.convert(result, 'Any')}`
          })
          this.init.push(...this.setMethod(this.builtinDescriptor(ty), name, this.newClosure(func, this.suspendableMethod(name, ty))))
        }
      }
    }
    types.forEach(addMethods)
    // The methods of a type may use others, by converting values to them.
    const done = new Set<ArkType>()
    for (;;) {
      const ty = this.sizedTypes().find((ty) => !done.has(ty))
      if (ty === undefined) {
        break
      }
      done.add(ty)
      addMethods(ty)
    }
    if (this.continuations !== undefined && this.dynamicMethods.has('shift')) {
      this.init.push(...this.setMethod(this.builtinDescriptor(ArkPromptTraitType), 'shift', this.continuations.shift()))
    }
  }

  // The suspendable version of a built-in method that calls a function.
  private suspendableMethod(name: string, ty: ArkType): Func | undefined {
    return this.continuations !== undefined && ty === ArkListTraitType && (name === 'map' || name === 'filter')
      ? this.func(`List.${name} (boxed, suspendable)`, {c: this.closureRef, l: anyref, f: anyref}, [anyref], {}, (a) => a`
        local.get $l ${this.convert('Any', 'List')} local.get $f ${this.convert('Any', 'Fn')}
        ${this.continuations!.listMethod(name).code}`)
      : undefined
  }

  // Finish the code, and return the functions that JavaScript needs.
  finish(): {exported: Func[], structs: StructInfo[], memberNames: string[], run: Func | undefined} {
    if (this.usesHost) {
      // The host may make values of any built-in enum.
      this.builtinVariants().forEach((variant) => this.builtinVariant(variant))
      this.init.unshift(...asm`call ${this.host('current', [], [externref], 'task')} global.set ${this.currentTask}`)
    }
    if (this.shared.isSession) {
      // Know all the structs of earlier lines.
      for (const ty of this.shared.members.keys()) {
        this.layout(ty)
      }
    }
    this.addDynamicMethods()
    const exported = [
      ...this.isInspected ? this.inspectors() : [],
      ...this.usesHost ? this.makers() : [],
    ]
    while (this.unfinished.length > 0) {
      this.unfinished.shift()!()
    }
    const {isSession, methodIndices, memberIndices} = this.shared
    if (isSession && Math.max(methodIndices.size, memberIndices.size) > maxSharedNames) {
      // Forget the program's names.
      for (const [indices, count] of [[methodIndices, this.methodCountBefore], [memberIndices, this.memberCountBefore]] as const) {
        for (const name of [...indices.keys()].slice(count)) {
          indices.delete(name)
        }
      }
      throw new ArkCompilerError('Too many different names of members and methods for one session')
    }
    this.methodCount.init.push(...asm`i32.const ${isSession ? maxSharedNames : methodIndices.size}`)
    this.memberCount.init.push(...asm`i32.const ${isSession ? maxSharedNames : memberIndices.size}`)
    const builtins = new Set<ArkType | undefined>(builtinDescriptors.keys())
    const structs = [...this.layouts].map(([ty, {id, name, fields}]) => ({
      id, name, members: [...fields.keys()], isBuiltin: builtins.has(ty.enumType),
    }))
    return {
      exported, structs, memberNames: [...memberIndices.keys()], run: this.usesHost ? exported.at(-1) : undefined,
    }
  }
}

// The index of a name in a table, to which it is added if it is new.
function indexOf(table: Map<string, number>, name: string): number {
  let index = table.get(name)
  if (index === undefined) {
    index = table.size
    table.set(name, index)
  }
  return index
}
