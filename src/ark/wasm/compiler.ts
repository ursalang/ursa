// Compile Ark to WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {type Interval} from 'ohm-js'

import {
  ArkAnd, ArkBreak, ArkCall, ArkContinue, ArkEnumDecl, ArkError, type ArkExp, ArkFn, ArkGlobal, ArkIf,
  ArkImpl, ArkInvoke, ArkIsVariant, ArkLet, ArkListLiteral, ArkLiteral, ArkLoop, ArkMapLiteral, ArkNamedLoc, ArkOr,
  ArkProperty, ArkReturn, ArkSequence, ArkSet, ArkStructDecl, ArkStructLiteral, ArkYield, desugar,
} from '../code.js'
import {
  ArkBooleanVal, ArkBytes, ArkConcreteVal, ArkListTraitType, ArkNumberTraitType, ArkNumberVal, ArkStringVal, ArkStructTraitType, type ArkVal,
  ArkVoid, associatedFnName,
} from '../data.js'
import {
  ArkFnType, ArkInstantiatedType, type ArkStructType, type ArkType, prune, typeName,
} from '../type.js'
import {
  anyref, assembler, type Code, emptyBlock, f64, type Func, funcref, type Global, i32, refNull,
  type SourcePositions, type ValType,
} from './encoder.js'
import {
  baseType, locate, type Rep, Runtime, type StructInfo, StructRep, WasmUnsupportedError,
} from './runtime.js'
import {
  builtinDescriptorType, type FnInfo, ProgramInfo, type Variable,
} from './variables.js'

export {WasmUnsupportedError} from './runtime.js'

// How a value is passed to JavaScript, which can only look inside a value if it
// is an Any.
export type JsRep = 'Num' | 'Bool' | 'Str' | 'Void' | 'Never' | 'Any'

export type WasmProgram = {
  bytes: Uint8Array<ArrayBuffer>
  // The representation of the program's result.
  resultRep: JsRep
  // The names of the module's functions, by index.
  functionNames: string[]
  // The index of the function that is the top level of the program.
  mainIndex: number
  // The source locations of instructions that may raise errors, or are on the
  // stack when one is raised.
  positions: SourcePositions
  // The structs, and variants of enums, whose values JavaScript may be given.
  structs: StructInfo[]
}

// The state of the code generator for one function.
type FnState = {
  info: FnInfo
  func: Func
  paramCount: number
  // For a function with captures, the local that holds its closure.
  closureLocal: number | undefined
  // The locals that hold variables, or their cells.
  locals: Map<Variable, number>
  // The blocks that the code is inside. A loop is in two blocks: to leave the
  // first is to break from the loop, and to branch to the second is to
  // continue it.
  blocks: (ArkLoop | 'continue' | 'if')[]
}

const asm = assembler([])

// The greatest length of an array made by one instruction in V8.
const maxFixedLength = 10000

// Functions in Ark's globals that take any arguments, and return nothing.
const outputFns = new Set(['debug', 'print', 'write'])

function jsRep(rep: Rep): JsRep {
  return rep instanceof StructRep || rep === 'Bytes' || rep === 'List' || rep === 'Map' || rep === 'Fn' ? 'Any' : rep
}

// The type of an expression, without any annotation.
function typeOf(exp: ArkExp): ArkType {
  return desugar(exp).type
}

// Whether a type is a List of Nums.
function isListOfNums(ty_: ArkType): boolean {
  const ty = prune(ty_)
  return ty instanceof ArkInstantiatedType && ty.baseType === ArkListTraitType
    && prune([...ty.typeArguments.values()][0]) === ArkNumberTraitType
}

// Generates code. Methods that return Code return code that leaves a value,
// except where noted. Code for an expression leaves a value with the
// representation of the expression's type.
class Generator {
  private readonly runtime = new Runtime()

  private readonly module = this.runtime.module

  private readonly info: ProgramInfo

  private readonly funcs = new Map<FnInfo, Func>()

  private readonly wrappers = new Map<FnInfo, Func>()

  // The globals that hold variables, and the closures of static functions.
  private readonly variableGlobals = new Map<Variable, Global>()

  private readonly closureGlobals = new Map<FnInfo, Global>()

  private state!: FnState

  constructor(private readonly program: ArkExp) {
    this.info = new ProgramInfo(program)
  }

  compile(): WasmProgram {
    const {runtime} = this
    if (prune(typeOf(this.program)) === ArkStructTraitType) {
      throw new WasmUnsupportedError('a struct with no declaration as the result of a program', this.program.sourceLoc)
    }
    const resultRep = jsRep(this.repOf(this.program))
    runtime.isInspected ||= resultRep === 'Any'
    const main: Func = {
      name: 'main', type: this.module.funcType([], runtime.results(resultRep)), locals: [], code: [],
    }
    this.module.addFunction(main)
    this.state = {
      info: this.info.topLevel, func: main, paramCount: 0, closureLocal: undefined, locals: new Map(), blocks: [],
    }
    const code = this.expAs(this.program, resultRep)
    const {inspectors, structs} = runtime.finish()
    main.code = asm`${runtime.init} ${code}`
    const {bytes, functions, positions} = this.module.build([main, ...inspectors])
    return {
      bytes,
      resultRep,
      functionNames: functions.map((f) => f.name),
      mainIndex: functions.indexOf(main),
      positions,
      structs,
    }
  }

  // Types.

  private repOf(exp: ArkExp): Rep {
    return this.runtime.repOf(typeOf(exp), exp.sourceLoc)
  }

  private blockType(rep: Rep): Code {
    return this.runtime.results(rep)[0] ?? emptyBlock
  }

  private cellType(v: Variable): number {
    return this.module.structType([{type: this.runtime.results(this.repOfVariable(v))[0], isMutable: true}])
  }

  private closureTypeOf(fn: FnInfo): number {
    return this.module.structType(
      [{type: funcref}, ...this.capturesOf(fn).map((v) => ({type: this.storageType(v)}))],
      this.runtime.closureType,
    )
  }

  // The captures of a function that are stored in its closure.
  private capturesOf(fn: FnInfo): Variable[] {
    return [...fn.captures].filter((v) => !this.isEmpty(v))
  }

  private storageType(v: Variable): ValType {
    return v.isInCell ? refNull(this.cellType(v)) : this.runtime.results(this.repOfVariable(v))[0]
  }

  private repOfVariable(v: Variable): Rep {
    return this.runtime.repOf(v.type, v.owner.exp?.sourceLoc)
  }

  // Whether a variable holds no information.
  private isEmpty(v: Variable): boolean {
    return this.runtime.results(this.repOfVariable(v)).length === 0
  }

  // Variables.

  private newLocal(type: ValType): number {
    const {func, paramCount} = this.state
    func.locals.push(type)
    return paramCount + func.locals.length - 1
  }

  private localOf(v: Variable): number {
    let local = this.state.locals.get(v)
    if (local === undefined) {
      local = this.newLocal(this.storageType(v))
      this.state.locals.set(v, local)
    }
    return local
  }

  private globalOf(v: Variable): Global {
    let global = this.variableGlobals.get(v)
    if (global === undefined) {
      const type = this.storageType(v)
      let init: Code
      if (type === f64) {
        init = asm`f64.const 0`
      } else if (type === i32) {
        init = asm`i32.const 0`
      } else {
        // The type of a reference to a value of a given type ends with that
        // type.
        init = asm`ref.null ${type.length > 1 ? type.slice(1) : type}`
      }
      global = this.module.addGlobal({type, isMutable: true, init})
      this.variableGlobals.set(v, global)
    }
    return global
  }

  // Get what is stored for a variable, which may be a cell.
  private getStored(v: Variable): Code {
    const {info, closureLocal} = this.state
    if (v.isGlobal) {
      return asm`global.get ${this.globalOf(v)}`
    }
    if (v.owner === info) {
      return asm`local.get ${this.localOf(v)}`
    }
    const index = this.capturesOf(info).indexOf(v) + 1
    return asm`local.get ${closureLocal!} struct.get ${this.closureTypeOf(info)} ${index}`
  }

  private getVariable(v: Variable): Code {
    if (v.isStaticFn) {
      return asm`global.get ${this.closureGlobal(v.fn!)}`
    }
    if (v.fn !== undefined && v.fn === this.state.info) {
      return asm`local.get ${this.state.closureLocal!}`
    }
    if (this.isEmpty(v)) {
      return []
    }
    const stored = this.getStored(v)
    return v.isInCell ? asm`${stored} struct.get ${this.cellType(v)} 0` : stored
  }

  // Set a variable to the value on the stack. Leaves nothing.
  private setVariable(v: Variable): Code {
    if (this.isEmpty(v)) {
      return []
    }
    if (v.isInCell) {
      const temp = this.newLocal(this.runtime.results(this.repOfVariable(v))[0])
      return asm`local.set ${temp} ${this.getStored(v)} local.get ${temp} struct.set ${this.cellType(v)} 0`
    }
    return v.isGlobal ? asm`global.set ${this.globalOf(v)}` : asm`local.set ${this.localOf(v)}`
  }

  // Functions.

  // The function that is called when it is known which function is called. Its
  // parameters and result have the representations of their types. If the
  // function has captures, its closure is an extra first parameter.
  private fnFunc(fn: FnInfo): Func {
    let func = this.funcs.get(fn)
    if (func === undefined) {
      const exp = fn.exp!
      if (exp.constructor !== ArkFn) {
        throw new WasmUnsupportedError('generators', exp.sourceLoc)
      }
      const closureParams = fn.isStatic ? [] : [this.runtime.closureRef]
      const params = fn.params.flatMap((p) => this.runtime.results(this.repOfVariable(p)))
      func = {
        name: fn.name,
        type: this.module.funcType([...closureParams, ...params], this.runtime.results(this.returnRep(fn))),
        locals: [],
        code: [],
      }
      this.module.addFunction(func)
      this.funcs.set(fn, func)
      const outerState = this.state
      this.state = {
        info: fn,
        func,
        paramCount: closureParams.length + params.length,
        closureLocal: undefined,
        locals: new Map(),
        blocks: [],
      }
      func.code = this.fnBody(fn)
      this.state = outerState
    }
    return func
  }

  private fnBody(fn: FnInfo): Code {
    const code: Code = []
    let index = 0
    if (!fn.isStatic) {
      const type = this.closureTypeOf(fn)
      this.state.closureLocal = this.newLocal(refNull(type))
      code.push(...asm`local.get 0 ref.cast ${type} local.set ${this.state.closureLocal}`)
      index += 1
    }
    for (const p of fn.params) {
      if (!this.isEmpty(p)) {
        this.state.locals.set(p, index)
        index += 1
      }
    }
    return [...code, ...this.expAs(fn.exp!.body, this.returnRep(fn))]
  }

  private returnRep(fn: FnInfo): Rep {
    return this.runtime.repOf(fn.exp!.returnType, fn.exp!.sourceLoc)
  }

  // The function in a function's closure: see `Runtime.codeType'.
  private wrapper(fn: FnInfo): Func {
    let func = this.wrappers.get(fn)
    if (func === undefined) {
      func = {
        name: fn.name, type: this.runtime.codeType(fn.params.length), locals: [], code: [],
      }
      this.module.addFunction(func)
      this.wrappers.set(fn, func)
      const params = fn.params.flatMap((p, i) => (
        asm`local.get ${i + 1} ${this.runtime.convert('Any', this.repOfVariable(p))}`
      ))
      func.code = asm`
        ${fn.isStatic ? [] : asm`local.get 0`} ${params} call ${this.fnFunc(fn)}
        ${this.runtime.convert(this.returnRep(fn), 'Any')}`
    }
    return func
  }

  // The global that holds the closure of a static function.
  private closureGlobal(fn: FnInfo): Global {
    let global = this.closureGlobals.get(fn)
    if (global === undefined) {
      // Set the code later, as the function may refer to its own closure.
      global = this.module.addGlobal({type: this.runtime.closureRef, isMutable: false, init: []})
      this.closureGlobals.set(fn, global)
      global.init = asm`ref.func ${this.wrapper(fn)} struct.new ${this.runtime.closureType}`
    }
    return global
  }

  private closure(fn: FnInfo): Code {
    if (fn.isStatic) {
      return asm`global.get ${this.closureGlobal(fn)}`
    }
    // A variable in a cell shares the cell.
    const captures = this.capturesOf(fn).flatMap((v) => (v.isInCell ? this.getStored(v) : this.getVariable(v)))
    return asm`ref.func ${this.wrapper(fn)} ${captures} struct.new ${this.closureTypeOf(fn)}`
  }

  private call(exp: ArkCall): Code {
    const {args, sourceLoc} = exp
    const fn = desugar(exp.fn)
    // Like the interpreter, report errors at the location of the function.
    const loc = exp.fn.sourceLoc ?? sourceLoc
    const rep = this.repOf(exp)
    if (fn instanceof ArkGlobal) {
      return this.callGlobal(fn, args, loc, rep)
    }
    const callee = this.info.calleeOf(fn)
    if (callee !== undefined) {
      return asm`
        ${callee.isStatic ? [] : this.expAs(fn, 'Fn')}
        ${args.flatMap((arg, i) => this.expAs(arg, this.repOfVariable(callee.params[i])))}
        ${this.missingArgs(callee, args.length, loc)} ${this.callFn(callee, rep, loc)}`
    }
    const closure = this.newLocal(this.runtime.closureRef)
    const type = prune(fn.type)
    const isFn = type instanceof ArkFnType
    const params = isFn ? type.params : undefined
    const boxedArgs = [
      ...args.map((arg) => this.expAs(arg, 'Any')),
      // Arguments that are not given are of type Void.
      ...(params ?? []).slice(args.length).map(() => this.runtime.convert('Void', 'Any')),
    ]
    return asm`
      ${isFn ? this.expAs(fn, 'Fn') : asm`${this.expAs(fn, 'Any')} ${this.checkCallable(loc)}`}
      local.set ${closure}
      ${this.callClosure(closure, boxedArgs, params !== undefined, loc)}
      ${this.runtime.convert('Any', rep, loc)}`
  }

  // The arguments that a call does not give, which must be of type Void.
  private missingArgs(fn: FnInfo, given: number, loc: Interval | undefined): Code {
    return fn.params.slice(given).flatMap((p) => this.runtime.convert('Void', this.repOfVariable(p), loc))
  }

  // Call a known function, when its closure, if it needs one, and its arguments
  // are on the stack.
  private callFn(fn: FnInfo, rep: Rep, loc: Interval | undefined): Code {
    return asm`
      ${locate(asm`call ${this.fnFunc(fn)}`, loc)}
      ${this.runtime.convert(this.returnRep(fn), rep, loc)}`
  }

  // Call a closure in a local variable, given the code for each of its
  // arguments, which are boxed, as is the result. If the number of its
  // parameters is not known to be the same, then, like the interpreter, ignore
  // extra arguments.
  private callClosure(closure: number, args: Code[], isArityKnown: boolean, loc: Interval | undefined): Code {
    const {closureType} = this.runtime
    const locs = loc === undefined ? [] : [loc]
    const codeOf = asm`local.get ${closure} struct.get ${closureType} 0`
    const callWith = (arity: number, pushArgs: Code) => {
      const type = this.runtime.codeType(arity)
      return asm`
        local.get ${closure} ${pushArgs} ${codeOf} ${locs} ref.cast ${type} ${locs} call_ref ${type}`
    }
    if (isArityKnown) {
      return callWith(args.length, args.flat())
    }
    const locals = args.map(() => this.newLocal(anyref))
    let call: Code = asm`${locs} unreachable`
    for (let arity = 0; arity <= args.length; arity += 1) {
      const pushArgs = locals.slice(0, arity).flatMap((local) => asm`local.get ${local}`)
      call = asm`
        ${codeOf} ref.test ${this.runtime.codeType(arity)}
        if anyref ${callWith(arity, pushArgs)} else ${call} end`
    }
    return asm`${args.flatMap((arg, i) => asm`${arg} local.set ${locals[i]}`)} ${call}`
  }

  // Check that the boxed value on the stack is a closure.
  private checkCallable(loc: Interval | undefined): Code {
    const {closureType, closureRef} = this.runtime
    const value = this.newLocal(anyref)
    return asm`
      local.tee ${value} ref.test ${closureType}
      if ${closureRef} local.get ${value} ref.cast ${closureType}
      else ${locate(this.runtime.error('Invalid call'), loc)}
      end`
  }

  // Call a function in Ark's globals.
  private callGlobal(fn: ArkGlobal, args: ArkExp[], loc: Interval | undefined, rep: Rep): Code {
    const {runtime} = this
    if (fn.name === 'bytes') {
      return asm`
        ${this.expAs(args[0], 'List')} ${locate(asm`call ${runtime.bytesFromList()}`, loc)}
        ${runtime.convert('Bytes', rep)}`
    }
    if (!outputFns.has(fn.name)) {
      throw new WasmUnsupportedError(`\`${fn.name}'`, fn.sourceLoc)
    }
    // The representations of the arguments are part of the name under which the
    // function is imported.
    const reps = args.map((arg) => jsRep(this.repOf(arg)))
    runtime.isInspected ||= reps.includes('Any')
    const func = runtime.imported('global', `${fn.name}(${reps.join(',')})`, reps.flatMap((r) => runtime.results(r)), [])
    return asm`
      ${args.flatMap((arg, i) => this.expAs(arg, reps[i]))}
      ${locate(asm`call ${func}`, loc)}
      ${runtime.convert('Void', rep)}`
  }

  // Methods.

  private invoke(exp: ArkInvoke): Code {
    const {runtime} = this
    const {obj, prop, sourceLoc} = exp
    const args = [...exp.args, ...exp.typeArgs?.args.flat() ?? []]
    const rep = this.repOf(obj)
    const resultRep = this.repOf(exp)
    const definitions = this.info.methods(baseType(typeOf(obj)), prop)
    const callee = definitions.length === 1 ? this.info.calleeOf(definitions[0]) : undefined
    if (prop === 'equals' && !(rep === 'Num' && definitions.length === 0)) {
      return asm`${this.equals(exp, rep, callee, definitions)} ${runtime.convert('Bool', resultRep)}`
    }
    if (callee !== undefined) {
      const pushArgs = asm`
        ${args.flatMap((arg, i) => this.expAs(arg, this.repOfVariable(callee.params[i + 1])))}
        ${this.missingArgs(callee, args.length + 1, sourceLoc)}`
      const selfRep = this.repOfVariable(callee.params[0])
      if (callee.isStatic) {
        return asm`${this.expAs(obj, selfRep)} ${pushArgs} ${this.callFn(callee, resultRep, sourceLoc)}`
      }
      const self = this.newLocal(anyref)
      return asm`
        ${this.expAs(obj, 'Any')} local.tee ${self} ${locate(asm`call ${runtime.findMethod(prop)}`, sourceLoc)}
        local.get ${self} ${runtime.convert('Any', selfRep, sourceLoc)}
        ${pushArgs} ${this.callFn(callee, resultRep, sourceLoc)}`
    }
    const method = definitions.length === 0 ? runtime.builtinMethod(rep, prop, isListOfNums(typeOf(obj))) : undefined
    if (method !== undefined) {
      const {params, result, code, operandCode = []} = method
      return asm`
        ${this.expAs(obj, rep)} ${operandCode}
        ${params.flatMap((p, i) => asm`${this.expAs(args[i], p)} ${operandCode}`)}
        ${locate(code, sourceLoc)} ${runtime.convert(result, resultRep, sourceLoc)}`
    }
    /* c8 ignore next 3 -- Every method of the built-in types that are supported is implemented. */
    if (rep !== 'Any' && definitions.length === 0) {
      throw new WasmUnsupportedError(`the method \`${prop}' of ${typeName(typeOf(obj))}`, sourceLoc)
    }
    // Look up the method when the program runs.
    const self = this.newLocal(anyref)
    const argLocals = args.map(() => this.newLocal(anyref))
    const closure = this.newLocal(runtime.closureRef)
    return asm`
      ${this.expAs(obj, 'Any')} local.set ${self}
      ${args.flatMap((arg, i) => asm`${this.expAs(arg, 'Any')} local.set ${argLocals[i]}`)}
      local.get ${self} ${locate(asm`call ${runtime.findMethod(prop)}`, sourceLoc)} local.set ${closure}
      ${this.callClosure(closure, [self, ...argLocals].map((local) => asm`local.get ${local}`), false, sourceLoc)}
      ${runtime.convert('Any', resultRep, sourceLoc)}`
  }

  private equals(exp: ArkInvoke, rep: Rep, callee: FnInfo | undefined, definitions: ArkExp[]): Code {
    const {obj, args, sourceLoc} = exp
    const otherRep = this.repOf(args[0])
    if (rep === otherRep) {
      // A struct declared in a function has an `equals' for each time that the
      // function is called.
      if (callee?.isStatic && this.info.isDeclaredOnce(baseType(typeOf(obj)))) {
        return asm`
          ${this.expAs(obj, this.repOfVariable(callee.params[0]))}
          ${this.expAs(args[0], this.repOfVariable(callee.params[1]))}
          ${this.callFn(callee, 'Bool', sourceLoc)}`
      }
      if (definitions.length === 0) {
        const method = rep instanceof StructRep ? {code: asm`ref.eq`} : this.runtime.builtinMethod(rep, 'equals')
        if (method !== undefined) {
          return asm`${this.exp(obj)} ${this.exp(args[0])} ${method.code}`
        }
      }
    }
    return asm`
      ${this.expAs(obj, 'Any')} ${this.expAs(args[0], 'Any')}
      ${locate(asm`call ${this.runtime.equals()}`, sourceLoc)}`
  }

  // Structs, enums and traits.

  // Get a closure for each member of a struct or trait's descriptor, and set
  // it. Leaves nothing.
  private setMembers(descriptor: Code, members: Map<string, ArkExp>): Code {
    return [...members].flatMap(([name, exp]) => (
      this.runtime.setMember(descriptor, name, this.expAs(exp, 'Any'))
    ))
  }

  private structDecl(exp: ArkStructDecl): Code {
    const {runtime} = this
    const descriptor = this.newLocal(runtime.descriptorRef)
    return asm`
      ${runtime.newDescriptor(runtime.layout(exp.structType).id)} local.set ${descriptor}
      ${this.setMembers(asm`local.get ${descriptor}`, exp.defaults)}
      local.get ${descriptor}`
  }

  private enumDecl({enumType, defaults}: ArkEnumDecl): Code {
    const {runtime} = this
    const descriptor = this.newLocal(runtime.descriptorRef)
    const variantDescriptor = this.newLocal(runtime.descriptorRef)
    const theDescriptor = asm`local.get ${descriptor}`
    const theVariant = asm`local.get ${variantDescriptor}`
    const variants = [...enumType.variants].flatMap(([name, variant]) => asm`
      ${runtime.newDescriptor(
        runtime.layout(variant).id,
        asm`${theDescriptor} struct.get ${runtime.descriptorType} 1`,
      )}
      local.set ${variantDescriptor}
      ${this.setMembers(theVariant, defaults.get(name) ?? new Map<string, ArkExp>())}
      ${runtime.setMember(theDescriptor, name, enumType.unitVariants.has(name) ? runtime.newObject(variant, theVariant) : theVariant)}`)
    return asm`${runtime.newDescriptor(0)} local.set ${descriptor} ${variants} ${theDescriptor}`
  }

  private impl(exp: ArkImpl): Code {
    const {runtime} = this
    const descriptor = this.newLocal(runtime.descriptorRef)
    const theDescriptor = asm`local.get ${descriptor}`
    const locals = [...exp.methods].map(([name, method]): [string, Code, number] => (
      [name, this.expAs(method, 'Any'), this.newLocal(anyref)]
    ))
    return asm`
      ${this.descriptor(exp.descriptor)} local.set ${descriptor}
      ${locals.flatMap(([, code, local]) => asm`${code} local.set ${local}`)}
      ${locals.flatMap(([name, , local]) => (name.startsWith(associatedFnName(''))
        ? runtime.setMember(theDescriptor, name, asm`local.get ${local}`)
        : runtime.setMethod(theDescriptor, name, asm`local.get ${local} ${runtime.convert('Any', 'Fn')}`)))}`
  }

  // Code for an expression that gives a descriptor.
  private descriptor(exp: ArkExp): Code {
    return asm`${this.expAs(exp, 'Any')} ref.cast ${this.runtime.descriptorType}`
  }

  private structLiteral(exp: ArkStructLiteral): Code {
    const {runtime} = this
    if (exp.descriptor === undefined) {
      // Only the program's own code can get at such a struct, so represent it
      // by a descriptor.
      const descriptor = this.newLocal(runtime.descriptorRef)
      return asm`
        ${runtime.newDescriptor(0)} local.set ${descriptor}
        ${this.setMembers(asm`local.get ${descriptor}`, exp.members)}
        local.get ${descriptor}`
    }
    const structType = this.info.describedType(desugar(exp.descriptor)) as ArkStructType
    const {fields} = runtime.layout(structType)
    // Evaluate the members in the order they are given.
    const locals = new Map<string, number>()
    const code = [...exp.members].flatMap(([name, member]) => {
      const {index, rep} = fields.get(name)!
      const value = this.expAs(member, rep)
      if (index === undefined) {
        return value
      }
      const local = this.newLocal(runtime.results(rep)[0])
      locals.set(name, local)
      return asm`${value} local.set ${local}`
    })
    const members = [...fields].flatMap(([name, {index}]) => (
      index === undefined ? [] : asm`local.get ${locals.get(name)!}`
    ))
    const descriptor = this.newLocal(runtime.descriptorRef)
    return asm`
      ${this.descriptor(exp.descriptor)} local.set ${descriptor}
      ${code} ${runtime.newObject(structType, asm`local.get ${descriptor}`, members)}`
  }

  private property(exp: ArkProperty): Code {
    const {runtime} = this
    const {obj, prop, sourceLoc} = exp
    const rep = this.repOf(obj)
    const resultRep = this.repOf(exp)
    if (rep instanceof StructRep) {
      const layouts = rep.variants.filter((v) => v.members.has(prop)).map((v) => runtime.layout(v))
      const last = layouts.pop()
      if (last !== undefined) {
        const object = this.newLocal(runtime.objectRef)
        const get = (layout: typeof last) => asm`
          local.get ${object} ${sourceLoc === undefined ? [] : [sourceLoc]} ${runtime.getField(layout, prop)}
          ${runtime.convert(layout.fields.get(prop)!.rep, resultRep, sourceLoc)}`
        let code = get(last)
        for (const layout of layouts) {
          code = asm`
            local.get ${object} ${runtime.typeId()} i32.const ${layout.id} i32.eq
            if ${this.blockType(resultRep)} ${get(layout)} else ${code} end`
        }
        return asm`${this.exp(obj)} local.set ${object} ${code}`
      }
    }
    if (prune(typeOf(obj)) === ArkStructTraitType) {
      return asm`
        ${this.descriptor(obj)} ${runtime.getMember(prop)}
        ${runtime.convert('Any', resultRep, sourceLoc)}`
    }
    return asm`
      ${this.expAs(obj, 'Any')} ${locate(asm`call ${runtime.getProperty(prop)}`, sourceLoc)}
      ${runtime.convert('Any', resultRep, sourceLoc)}`
  }

  private setProperty(lexp: ArkProperty, exp: ArkExp, rep: Rep): Code {
    const {runtime} = this
    const {obj, prop, sourceLoc} = lexp
    const objRep = this.repOf(obj)
    const layout = objRep instanceof StructRep && objRep.variants.length === 1
      ? runtime.layout(objRep.variants[0])
      : undefined
    const field = layout?.fields.get(prop)
    const valueRep = field === undefined ? 'Any' : field.rep
    const [type] = runtime.results(valueRep) as (ValType | undefined)[]
    if (type === undefined) {
      return asm`${this.exp(obj)} drop ${this.expAs(exp, valueRep)} ${runtime.convert(valueRep, rep)}`
    }
    const object = this.newLocal(anyref)
    const value = this.newLocal(type)
    const theObject = asm`local.get ${object}`
    const theValue = asm`local.get ${value}`
    return asm`
      ${this.expAs(obj, 'Any')} local.set ${object}
      ${this.expAs(exp, valueRep)} local.set ${value}
      ${field === undefined
        ? asm`${theObject} ${theValue} ${locate(asm`call ${runtime.setProperty(prop)}`, sourceLoc)}`
        : runtime.setField(layout!, prop, theObject, theValue)}
      ${theValue} ${runtime.convert(valueRep, rep, sourceLoc)}`
  }

  private isVariant(exp: ArkIsVariant): Code {
    const rep = this.repOf(exp.exp)
    const variant = rep instanceof StructRep ? rep.variants.find((v) => v.name === exp.variant) : undefined
    return variant === undefined
      ? asm`${this.expAs(exp.exp, 'Any')} call ${this.runtime.isVariantNamed(exp.variant)}`
      : asm`${this.exp(exp.exp)} ${this.runtime.isVariant(variant)}`
  }

  // Expressions.

  // Code for an expression, whose value is given the representation `rep'.
  private expAs(exp: ArkExp, rep: Rep): Code {
    return [...this.exp(exp), ...this.runtime.convert(this.repOf(exp), rep, exp.sourceLoc)]
  }

  private inBlock(block: FnState['blocks'][number], makeCode: () => Code): Code {
    this.state.blocks.push(block)
    const code = makeCode()
    this.state.blocks.pop()
    return code
  }

  // The depth of the innermost block that satisfies a condition.
  private depthOf(predicate: (block: FnState['blocks'][number]) => boolean): number {
    const {blocks} = this.state
    return blocks.length - 1 - blocks.findLastIndex(predicate)
  }

  private ifElse(cond: ArkExp, rep: Rep, thenCode: () => Code, elseCode: () => Code): Code {
    return asm`
      ${this.expAs(cond, 'Bool')}
      if ${this.blockType(rep)} ${this.inBlock('if', thenCode)} else ${this.inBlock('if', elseCode)} end
      ${rep === 'Never' ? asm`unreachable` : []}`
  }

  private literal(val: ArkVal, sourceLoc?: Interval): Code {
    if (val instanceof ArkNumberVal) {
      return asm`f64.const ${val.val}`
    }
    if (val instanceof ArkBooleanVal) {
      return asm`i32.const ${val.val ? 1 : 0}`
    }
    if (val instanceof ArkStringVal) {
      return this.runtime.stringConstant(val.val)
    }
    if (val instanceof ArkBytes) {
      return this.runtime.bytesConstant(val.val)
    }
    if (val === ArkVoid()) {
      return []
    }
    /* c8 ignore next 2 -- All literals, and all concrete values of globals, are dealt with above. */
    throw new WasmUnsupportedError(`the type ${typeName(val.type)}`, sourceLoc)
  }

  private global(exp: ArkGlobal, rep: Rep): Code {
    const type = builtinDescriptorType(exp)
    if (type !== undefined) {
      this.runtime.repOf(type, exp.sourceLoc)
      return this.runtime.builtinDescriptor(type)
    }
    if (!(exp.val instanceof ArkConcreteVal)) {
      throw new WasmUnsupportedError(`\`${exp.name}'`, exp.sourceLoc)
    }
    const {val, sourceLoc} = exp
    return asm`${this.literal(val, sourceLoc)} ${this.runtime.convert(this.runtime.repOf(val.type), rep)}`
  }

  private let(exp: ArkLet): Code {
    const variables = exp.boundVars.map((bv) => this.info.boundVar(bv))
    for (const bv of exp.boundVars) {
      // Report an unsupported type here, where its location is known.
      this.runtime.repOf(bv.location.type, bv.init.sourceLoc ?? exp.sourceLoc)
    }
    let code: Code = variables.filter((v) => v.isInCell && !this.isEmpty(v)).flatMap((v) => (
      asm`struct.new_default ${this.cellType(v)} local.set ${this.localOf(v)}`
    ))
    for (const [i, bv] of exp.boundVars.entries()) {
      const v = variables[i]
      if (v.isStaticFn) {
        // Compile the function even if it is not used, to report anything
        // that is not supported.
        this.fnFunc(v.fn!)
      } else {
        code = asm`${code} ${this.expAs(bv.init, this.repOfVariable(v))} ${this.setVariable(v)}`
      }
    }
    return [...code, ...this.expAs(exp.body, this.repOf(exp))]
  }

  private list(exp: ArkListLiteral): Code {
    const {numsType, itemsType, listType} = this.runtime
    const [type, rep]: [number, Rep] = isListOfNums(exp.type) ? [numsType, 'Num'] : [itemsType, 'Any']
    const items = exp.list.map((item) => this.expAs(item, rep))
    // An instruction can only make a list of limited length; add any more items
    // to it.
    const first = items.splice(0, maxFixedLength)
    const push = this.runtime.builtinMethod('List', 'push', rep === 'Num')!.code
    return asm`
      ${first.flat()} array.new_fixed ${type} ${first.length} i32.const ${first.length} struct.new ${listType}
      ${items.flatMap((item) => asm`${item} ${push}`)}`
  }

  private map(exp: ArkMapLiteral): Code {
    const {runtime} = this
    const set = runtime.mapMethod('set')!.code
    const entries = [...exp.map].flatMap(([key, value]) => (
      asm`${this.expAs(key, 'Any')} ${this.expAs(value, 'Any')} ${set}`
    ))
    return asm`${runtime.newMap()} ${entries}`
  }

  private exp(exp_: ArkExp): Code {
    const exp = desugar(exp_)
    const {sourceLoc} = exp
    const {runtime} = this
    const rep = this.repOf(exp)
    // The type of an expression may be a trait to which its value is converted.
    if (exp instanceof ArkLiteral) {
      return asm`${this.literal(exp.val, sourceLoc)} ${runtime.convert(runtime.repOf(exp.val.type), rep)}`
    }
    if (exp instanceof ArkGlobal) {
      return this.global(exp, rep)
    }
    if (exp instanceof ArkNamedLoc) {
      const v = this.info.ref(exp)
      return [...this.getVariable(v), ...runtime.convert(this.repOfVariable(v), rep, sourceLoc)]
    } else if (exp instanceof ArkSequence) {
      return exp.exps.flatMap((e, i) => (
        this.expAs(e, i < exp.exps.length - 1 ? 'Void' : rep)
      ))
    } else if (exp instanceof ArkLet) {
      return this.let(exp)
    } else if (exp instanceof ArkSet) {
      if (exp.lexp instanceof ArkProperty) {
        return this.setProperty(exp.lexp, exp.exp, rep)
      }
      const v = this.info.ref(exp.lexp as ArkNamedLoc)
      const varRep = this.repOfVariable(v)
      return asm`
        ${this.expAs(exp.exp, varRep)} ${this.setVariable(v)}
        ${this.getVariable(v)} ${runtime.convert(varRep, rep, sourceLoc)}`
    } else if (exp instanceof ArkIf) {
      const {elseExp} = exp
      return elseExp === undefined
        // The value of an `if' without an `else' is always `void'.
        ? [
          ...this.ifElse(exp.cond, 'Void', () => this.expAs(exp.thenExp, 'Void'), () => []),
          ...runtime.convert('Void', rep),
        ]
        : this.ifElse(exp.cond, rep, () => this.expAs(exp.thenExp, rep), () => this.expAs(elseExp, rep))
    } else if (exp instanceof ArkAnd) {
      return asm`
        ${this.ifElse(exp.left, 'Bool', () => this.expAs(exp.right, 'Bool'), () => asm`i32.const 0`)}
        ${runtime.convert('Bool', rep)}`
    } else if (exp instanceof ArkOr) {
      return asm`
        ${this.ifElse(exp.left, 'Bool', () => asm`i32.const 1`, () => this.expAs(exp.right, 'Bool'))}
        ${runtime.convert('Bool', rep)}`
    } else if (exp instanceof ArkLoop) {
      const body = this.inBlock(exp, () => (
        this.inBlock('continue', () => this.expAs(exp.body, 'Void'))
      ))
      return asm`
        block ${this.blockType(rep)} loop void ${body} br 0 end unreachable end
        ${rep === 'Never' ? asm`unreachable` : []}`
    } else if (exp instanceof ArkBreak) {
      return asm`
        ${this.expAs(exp.exp, this.repOf(exp.loop))}
        br ${this.depthOf((block) => block === exp.loop)}`
    } else if (exp instanceof ArkContinue) {
      return asm`br ${this.depthOf((block) => block === 'continue')}`
    } else if (exp instanceof ArkReturn && !(exp instanceof ArkYield)) {
      return asm`${this.expAs(exp.exp, this.returnRep(this.state.info))} return`
    } else if (exp instanceof ArkFn) {
      return this.closure(this.info.fn(exp))
    } else if (exp instanceof ArkCall) {
      return this.call(exp)
    } else if (exp instanceof ArkInvoke) {
      return this.invoke(exp)
    } else if (exp instanceof ArkStructDecl) {
      return this.structDecl(exp)
    } else if (exp instanceof ArkEnumDecl) {
      return this.enumDecl(exp)
    } else if (exp instanceof ArkImpl) {
      return this.impl(exp)
    } else if (exp instanceof ArkStructLiteral) {
      return this.structLiteral(exp)
    } else if (exp instanceof ArkProperty) {
      return this.property(exp)
    } else if (exp instanceof ArkIsVariant) {
      return asm`${this.isVariant(exp)} ${runtime.convert('Bool', rep)}`
    } else if (exp instanceof ArkError) {
      return locate(runtime.error(exp.message), sourceLoc)
    } else if (exp instanceof ArkListLiteral) {
      return this.list(exp)
    } else if (exp instanceof ArkMapLiteral) {
      return asm`${this.map(exp)} ${runtime.convert('Map', rep)}`
    }
    throw new WasmUnsupportedError(describe(exp), sourceLoc)
  }
}

// Describe an unsupported expression.
function describe(exp: ArkExp): string {
  return `this kind of expression (${exp.constructor.name.replace(/^Ark/, '')})`
}

export function arkToWasm(exp: ArkExp): WasmProgram {
  return new Generator(exp).compile()
}
