// Compile Ark to WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {type Interval} from 'ohm-js'

import {
  ArkAnd, ArkAwait, ArkBreak, ArkCall, ArkContinue, ArkEnumDecl, ArkError, ArkExp, ArkFn, ArkGenerator, ArkGlobal, ArkIf,
  ArkImpl, ArkInvoke, ArkIsVariant, ArkLaunch, ArkLet, ArkListLiteral, ArkLiteral, ArkLoop, ArkMapLiteral, ArkNamedLoc, ArkOr,
  ArkProperty, ArkReturn, ArkSequence, ArkSet, ArkStructDecl, ArkStructLiteral, ArkYield, desugar,
} from '../code.js'
import {
  ArkBooleanVal, ArkBytes, ArkFloat32Val, ArkFloatTraitType, ArkFloatVal, ArkIntVal, ArkListTraitType, ArkNumberVal, ArkStringVal, ArkStructTraitType, type ArkVal,
  associatedFnName,
} from '../data.js'
import {type Exact, exactOps, exactToNumber} from '../exact.js'
import {isIntName} from '../sized.js'
import {
  ArkFnType, ArkInstantiatedType, type ArkStructType, type ArkType, prune, typeName,
} from '../type.js'
import {
  anyref, assembler, type Branch, type Code, emptyBlock, externref, f32, f64, type Func, funcref, type Global, i32, i64, Levels, type ModuleBuilder, refNull,
  type SourcePositions, type ValType,
} from './encoder.js'
import {
  locate, type Rep, Runtime, SharedState, type StructInfo, StructRep,
} from './runtime.js'
import {
  baseType, builtinDescriptorType, Declarations, type FnInfo, ProgramInfo, Variable,
} from './variables.js'

// How a value is passed to JavaScript, which can only look inside a value if it
// is an Any.
export type JsRep = 'Num' | 'Float' | 'Bool' | 'Str' | 'Void' | 'Never' | 'Any'

export type WasmProgram = {
  bytes: Uint8Array<ArrayBuffer>
  // The representation of the program's result.
  resultRep: JsRep
  // The names of the module's functions, by index, or null for those that are not
  // part of the program, but of its run-time library.
  functionNames: (string | null)[]
  // The index of the function that is the top level of the program.
  mainIndex: number
  // The index of the function that runs a closure in a new task: see
  // `Runtime.makers'.
  runIndex: number
  // The source locations of instructions that may raise errors, or are on the
  // stack when one is raised.
  positions: SourcePositions
  // The structs, and variants of enums, whose values JavaScript may be given.
  structs: StructInfo[]
  // The names of the members of descriptors, by index.
  memberNames: string[]
  // For a line of a session, its number: see `CompilerSession'.
  line?: number
}

// The state of the compiler between the lines of an interactive session. Each
// line is compiled to its own module. The variables that a line declares at
// its top level are WebAssembly globals, which it exports, and later ones
// import.
export class CompilerSession {
  declarations = new Declarations()

  readonly shared = new SharedState(true)

  lineCount = 0

  // Add what a line declares, and the globals that it exports.
  add(declarations: Declarations, globals: Map<string, Global>) {
    this.declarations = declarations
    for (const [name, {type, isMutable}] of globals) {
      this.shared.globals!.set(name, {type, isMutable})
    }
  }

  // Start a line. The function returned undoes what it declared.
  checkpoint(): () => void {
    const {declarations} = this
    return () => {
      this.declarations = declarations
    }
  }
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
  blocks: Block[]
  // For a function that can be suspended, how to do so.
  machine: Machine | undefined
  // The variables in scope that would be shared by copies of the function's state,
  // as closures may have captured them.
  shared: Variable[]
  // A call after which the function has nothing to do but return its value, and
  // whether the function should return before making it. If not, the call may still
  // resume a continuation: see `Continuations.resumeLater'.
  tailCall: {exp: ArkExp, returnsFirst: boolean} | undefined
}

type Block = {
  kind: ArkLoop | 'continue' | 'if' | 'yield' | 'suspend'
  // The number of levels around the block: see `Levels'.
  level: number
}

// The state of the code generator for a function that is compiled to a state
// machine: a generator, or the suspendable version of a function.
type Machine = {
  levels: Levels
  // The locals, other than those that hold variables, whose values are needed
  // after the function is resumed.
  saved: number[]
  // The local that holds the value with which the function is resumed.
  input: number
  // For a generator, the local that holds the value it yields.
  output: number | undefined
  // For a function that may be suspended by a call, the local that holds the name of a
  // variable because of which it can only be resumed once, or null.
  sharedVariable: number | undefined
}

const asm = assembler([])

// The greatest length of an array made by one instruction in V8.
const maxFixedLength = 10000

// Functions in Ark's globals that take any arguments, and return nothing.
const outputFns = new Set(['debug', 'print', 'write'])

function jsRep(rep: Rep): JsRep {
  return rep instanceof StructRep || isIntName(rep) || rep === 'Float32' || rep === 'Bytes' || rep === 'List' || rep === 'Map' || rep === 'Fn'
    ? 'Any'
    : rep
}

// Whether a representation is that of a type of number.
function isNumberRep(rep: Rep): boolean {
  return rep === 'Num' || rep === 'Float' || rep === 'Float32' || isIntName(rep)
}

// The type of an expression, without any annotation.
function typeOf(exp: ArkExp): ArkType {
  return desugar(exp).type
}

// The value of a variable that has not been set.
function defaultValue(type: ValType): Code {
  if (type === f64) {
    return asm`f64.const 0`
  }
  if (type === f32) {
    return asm`f32.const 0`
  }
  if (type === i64) {
    return asm`i64.const 0`
  }
  // The type of a reference to a value of a given type ends with that type.
  return type === i32 ? asm`i32.const 0` : asm`ref.null ${type.length > 1 ? type.slice(1) : type}`
}

function newState(info: FnInfo, func: Func, paramCount: number): FnState {
  return {
    info, func, paramCount, closureLocal: undefined, locals: new Map(), blocks: [], machine: undefined, shared: [], tailCall: undefined,
  }
}

// Whether a type is a List of Floats.
function isListOfFloats(ty_: ArkType): boolean {
  const ty = prune(ty_)
  return ty instanceof ArkInstantiatedType && ty.baseType === ArkListTraitType
    && prune([...ty.typeArguments.values()][0]) === ArkFloatTraitType
}

// The methods of numbers whose operands must have the same type.
const operators = new Set(['add', 'sub', 'mul', 'div', 'mod', 'exp', 'lt', 'leq', 'gt', 'geq'])

// The value of a literal number, which may have a sign.
function literalNumber(exp_: ArkExp): Exact | undefined {
  const exp = desugar(exp_)
  if (exp instanceof ArkInvoke && exp.prop === 'neg') {
    const val = literalNumber(exp.obj)
    return val && exactOps.sub(0n, val)
  }
  return exp instanceof ArkLiteral && exp.val instanceof ArkNumberVal ? exp.val.val : undefined
}

// Generates code. Methods that return Code return code that leaves a value,
// except where noted. Code for an expression leaves a value with the
// representation of the expression's type.
class Generator {
  private readonly runtime: Runtime

  private readonly module: ModuleBuilder

  private readonly info: ProgramInfo

  private readonly funcs = new Map<FnInfo, Func>()

  // The suspendable versions of functions: see `Continuations'.
  private readonly suspendableFuncs = new Map<FnInfo, Func>()

  // The functions in closures. These have the names of the functions they call.
  private readonly wrappers = new Map<Func, Func>()

  private readonly generators = new Map<FnInfo, (initial: Code) => Code>()

  // The globals that hold variables, and the closures of static functions.
  private readonly variableGlobals = new Map<Variable, Global>()

  private readonly closureGlobals = new Map<FnInfo, Global>()

  // The calls before which the function they are in returns: see `tailExp'.
  private readonly tailCalls = new Set<ArkExp>()

  // The functions that return values of type Any, whatever their return type.
  private readonly boxedResults = new Set<FnInfo>()

  private state!: FnState

  constructor(private readonly program: ArkExp, private readonly session?: CompilerSession) {
    this.info = new ProgramInfo(program, session !== undefined, session?.declarations.copy())
    this.runtime = new Runtime(session?.shared ?? new SharedState(false), this.info.usesContinuations)
    this.module = this.runtime.module
    this.findTailCalls()
  }

  compile(): WasmProgram {
    const {runtime} = this
    const resultRep = jsRep(this.repOf(this.program))
    // The result may be a function, which JavaScript can call.
    runtime.isInspected ||= resultRep === 'Any'
    runtime.usesHost ||= resultRep === 'Any'
    const main: Func = {
      name: 'main', type: this.module.funcType([], runtime.jsResults(resultRep)), locals: [], code: [],
    }
    this.module.addFunction(main)
    this.state = newState(this.info.topLevel, main, 0)
    const code = asm`${this.expAs(this.program, resultRep)} ${runtime.toJs(resultRep)}`
    const line = this.session && this.exportVariables(this.session)
    const {exported, structs, memberNames, run} = runtime.finish()
    main.code = asm`${runtime.init} ${code}`
    const {bytes, functions, functionNames, positions} = line === undefined
      ? this.module.build([main, ...exported])
      : this.module.build([main, ...exported], runtime.exportedGlobals, `${line}#`)
    this.session?.add(this.info.declarations, runtime.exportedGlobals)
    return {
      bytes,
      resultRep,
      functionNames,
      mainIndex: functions.indexOf(main),
      runIndex: functions.indexOf(run!),
      positions,
      structs,
      memberNames,
      line,
    }
  }

  // Export the variables that the program declares for later lines of its
  // session, and return its number.
  private exportVariables(session: CompilerSession): number {
    session.lineCount += 1
    const {runtime} = this
    const {declarations, keptVars} = this.info
    for (const [index, v] of keptVars) {
      const later = new Variable(v.name, v.type, v.owner, true)
      later.isShared = true
      later.earlier = {rep: this.repOfVariable(v), exportName: `${session.lineCount} ${index}`}
      if (!this.isEmpty(v)) {
        runtime.exportedGlobals.set(later.earlier.exportName, v.isStaticFn ? this.closureGlobal(v.fn!) : this.globalOf(v))
      }
      declarations.locals[index] = later
      const type = declarations.descriptorTypes.get(v)
      if (type !== undefined) {
        declarations.descriptorTypes.set(later, type)
      }
    }
    return session.lineCount
  }

  // Types.

  private repOf(exp: ArkExp): Rep {
    return this.runtime.repOf(typeOf(exp))
  }

  private blockType(rep: Rep): Code {
    return this.runtime.results(rep)[0] ?? emptyBlock
  }

  private cellType(v: Variable): number {
    return this.module.structType([{type: this.runtime.results(this.repOfVariable(v))[0], isMutable: true}])
  }

  private closureTypeOf(fn: FnInfo): number {
    return this.module.structType(
      [...this.runtime.closureFields, ...this.capturesOf(fn).map((v) => ({type: this.storageType(v)}))],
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
    return v.earlier?.rep ?? this.runtime.repOf(v.type)
  }

  // Whether a variable holds no information.
  private isEmpty(v: Variable): boolean {
    return this.runtime.results(this.repOfVariable(v)).length === 0
  }

  // Variables.

  // The type of a local variable or parameter.
  private typeOfLocal(local: number): ValType {
    const {func, paramCount} = this.state
    return local < paramCount ? this.module.paramTypes(func.type)[local] : func.locals[local - paramCount]
  }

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
      global = v.earlier === undefined
        ? this.module.addGlobal({type, isMutable: true, init: defaultValue(type)})
        : this.runtime.sessionGlobal(v.earlier.exportName)!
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
    const index = this.capturesOf(info).indexOf(v) + this.runtime.firstCapture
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
      this.state = newState(fn, func, closureParams.length + params.length)
      func.code = fn.exp instanceof ArkGenerator ? this.generatorBody(fn, func) : this.fnBody(fn)
      this.state = outerState
    }
    return func
  }

  private fnBody(fn: FnInfo): Code {
    return [...this.startFn(fn), ...this.runtime.tick(), ...this.tailExp(fn.body)]
  }

  // Use the current function's parameters for those of `fn'. Returns code that gets
  // the closure, if there is one.
  private startFn(fn: FnInfo): Code {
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
    return code
  }

  // The locals that hold the state of the function being compiled, when it has been.
  private savedLocals(): number[] {
    const {closureLocal, locals, machine} = this.state
    return [...new Set([...closureLocal === undefined ? [] : [closureLocal], ...machine!.saved, ...locals.values()])]
  }

  // The suspendable version of a function. For a generator, it has the same
  // parameters as the normal version. Otherwise, it has two more: the frame that is being
  // resumed, or null; and the value with which it is resumed.
  private suspendableFunc(fn: FnInfo): Func {
    let func = this.suspendableFuncs.get(fn)
    if (func === undefined) {
      const {module} = this
      const continuations = this.runtime.continuations!
      const {type} = this.fnFunc(fn)
      const params = module.paramTypes(type)
      const results = this.runtime.results(this.returnRep(fn))
      const isGenerator = fn.exp instanceof ArkGenerator
      func = {
        name: fn.name,
        type: isGenerator ? type : module.funcType([...params, continuations.frameRef, anyref], results),
        locals: [],
        code: [],
      }
      module.addFunction(func)
      this.suspendableFuncs.set(fn, func)
      const outerState = this.state
      this.state = newState(fn, func, params.length + (isGenerator ? 0 : 2))
      func.code = isGenerator ? this.generatorStart(fn) : this.suspendableBody(fn, func, params)
      this.state = outerState
    }
    return func
  }

  private suspendableBody(fn: FnInfo, func: Func, params: ValType[]): Code {
    const continuations = this.runtime.continuations!
    const [frame, input] = [params.length, params.length + 1]
    const target = this.newLocal(i32)
    const levels = new Levels(target)
    const sharedVariable = this.newLocal(externref)
    this.state.machine = {
      levels, saved: [], input, output: undefined, sharedVariable,
    }
    const start = this.startFn(fn)
    const body = this.inBlock('suspend', () => levels.level(() => this.tailExp(fn.body)))

    const saved = [target, ...this.savedLocals()]
    const frameType = continuations.frameSubtype(saved.map((local) => this.typeOfLocal(local)))
    const rep = this.returnRep(fn)
    const step = continuations.stepFunc(fn.name, frameType, () => asm`
      ${params.flatMap(defaultValue)} local.get 0 local.get 1 call ${func}
      ${rep === 'Never' ? asm`ref.null any` : this.runtime.convert(rep, 'Any')}`)
    return asm`
      local.get ${frame} ref.is_null
      if void ${start}
      else ${saved.flatMap((local, i) => asm`
        local.get ${frame} ref.cast ${frameType} struct.get ${frameType} ${continuations.firstStateField + i} local.set ${local}`)}
      end
      ${this.runtime.tick()}
      block void ${body} return end
      ${continuations.addFrame(frameType, step, asm`local.get ${sharedVariable}`, saved.flatMap((local) => asm`local.get ${local}`))}
      ${this.runtime.results(rep).flatMap(defaultValue)}`
  }

  // The body of the function that starts a generator. In the normal version, if the
  // generator may call `shift', there is no `reset' that it can go to.
  private generatorBody(fn: FnInfo, func: Func): Code {
    if (!fn.maySuspend) {
      return this.generatorStart(fn)
    }
    const params = this.module.paramTypes(func.type)
    const start = this.runtime.continuations!.isolate(fn.name, this.suspendableFunc(fn), params, this.runtime.objectRef)
    return asm`${params.flatMap((_, i) => asm`local.get ${i}`)} call ${start}`
  }

  // A generator is a state machine: see `Levels'. Its state is held in a
  // closure, which is also the `next' of the Step.Yielded that the generator
  // returns. Its fields, after its code, are the number of the resumption
  // point, and the values of the generator's local variables. The state is never
  // changed, so it can be resumed any number of times.
  private generatorStart(fn: FnInfo): Code {
    let start = this.generators.get(fn)
    if (start === undefined) {
      const outerState = this.state
      start = this.generator(fn)
      this.state = outerState
      this.generators.set(fn, start)
    }
    const closure = fn.isStatic ? [] : asm`local.get 0 ref.cast ${this.closureTypeOf(fn)}`
    return start(closure)
  }

  // Compile a generator. The function returned gives the code that makes its first
  // state and runs it, given the code for its closure, if it has one.
  private generator(fn: FnInfo): (closure: Code) => Code {
    const {module, runtime} = this
    const {closureType, continuations} = runtime
    const suspends = fn.maySuspend ? continuations : undefined
    // The function that runs the generator from a given state, until it next
    // yields or ends, and returns a Step.
    const stepRep = this.returnRep(fn)
    const step: Func = {
      name: fn.name, type: module.funcType([runtime.closureRef, anyref], runtime.results(stepRep)), locals: [], code: [],
    }
    module.addFunction(step)
    const resume: Func = {
      name: fn.name, type: runtime.codeType(1), locals: [], code: asm`local.get 0 local.get 1 call ${step}`,
    }
    module.addFunction(resume)
    const normalResume = suspends?.isolate(`resume ${fn.name}`, resume, [runtime.closureRef, anyref], anyref)

    this.state = newState(fn, step, 2)
    const target = this.newLocal(i32)
    const machine: Machine = {
      levels: new Levels(target),
      saved: [],
      input: 1,
      output: this.newLocal(anyref),
      sharedVariable: suspends && this.newLocal(externref),
    }
    this.state.machine = machine
    if (!fn.isStatic) {
      this.state.closureLocal = this.newLocal(refNull(this.closureTypeOf(fn)))
    }
    const {closureLocal} = this.state
    const params = fn.params.filter((p) => !this.isEmpty(p))
    const paramLocals = params.map((p) => this.localOf(p))
    const done = runtime.newBuiltin('Step', 'Done')
    const body = this.inBlock('yield', () => this.inBlock('suspend', () => machine.levels.level(() => this.expAs(fn.body, 'Void'))))

    const saved = this.savedLocals()
    const types = saved.map((local) => this.typeOfLocal(local))
    const stateType = module.structType([...runtime.closureFields, {type: i32}, ...types.map((type) => ({type}))], closureType)
    const stateLocal = this.newLocal(refNull(stateType))
    const newState_ = (values: Code) => (normalResume === undefined
      ? runtime.newClosure(resume, undefined, values, stateType)
      : runtime.newClosure(normalResume, resume, values, stateType))
    const currentState = newState_([target, ...saved].flatMap((local) => asm`local.get ${local}`))
    // When a call suspends the generator, the frame just has its state.
    const suspend = suspends && (() => {
      const frameType = suspends.frameSubtype([runtime.closureRef])
      return asm`
        ${suspends.addFrame(
        frameType,
        suspends.stepFunc('resume generator', frameType, (state) => asm`
            ${state(0)} local.get 1 ${state(0)} struct.get ${closureType} 1 ref.cast ${runtime.codeType(1)} call_ref ${runtime.codeType(1)}`),
        asm`local.get ${machine.sharedVariable!}`,
        currentState,
      )}
        ${runtime.results(stepRep).flatMap(defaultValue)} return`
    })()
    step.code = asm`
      local.get 0 ref.cast ${stateType} local.tee ${stateLocal} struct.get ${stateType} ${runtime.firstCapture} local.set ${target}
      ${saved.flatMap((local, i) => asm`
        local.get ${stateLocal} struct.get ${stateType} ${runtime.firstCapture + 1 + i} local.set ${local}`)}
      block void block void ${body} ${done} return end ${suspend ?? asm`unreachable`} end
      ${runtime.newBuiltin('Step', 'Yielded', asm`local.get ${machine.output!} ${currentState}`)}`

    const firstParam = fn.isStatic ? 0 : 1
    return (closure) => {
      const initialValues = saved.flatMap((local, i) => {
        if (local === closureLocal) {
          return closure
        }
        const param = paramLocals.indexOf(local)
        return param === -1 ? defaultValue(types[i]) : asm`local.get ${param + firstParam}`
      })
      return asm`
        ${newState_(asm`i32.const 0 ${initialValues}`)} ${runtime.convert('Void', 'Any')} call ${step}`
    }
  }

  private yield(exp: ArkYield, rep: Rep): Code {
    const {input, output, levels} = this.state.machine!
    return asm`
      ${this.expAs(exp.exp, 'Any')} local.set ${output!}
      ${levels.suspend(asm`br ${this.branchTo('yield')}`)}
      local.get ${input} ${this.runtime.convert('Any', rep, exp.sourceLoc)}`
  }

  // Code to go after a call that may suspend the function, whose result, with the given
  // representation, is on the stack. If the function called was suspended, so
  // is this one. When this one is resumed, it is with the result of the call.
  private afterCall(rep: Rep, loc: Interval | undefined): Code {
    const {machine, shared} = this.state
    const {input, levels} = machine!
    const {runtime} = this
    const [type] = runtime.results(rep) as (ValType | undefined)[]
    const result = type && this.newLocal(type)
    const suspend = this.inBlock('if', () => asm`
      ${shared.length === 0
        ? asm`ref.null externref`
        : runtime.stringConstant(shared.at(-1)!.name)} local.set ${machine!.sharedVariable!}
      br ${this.branchTo('suspend')}`)
    return asm`
      ${result === undefined ? [] : asm`local.set ${result}`}
      ${levels.suspendIf(runtime.continuations!.isSuspended(), suspend, result === undefined
        ? []
        : asm`local.get ${input} ${runtime.convert('Any', rep, loc)} local.set ${result}`)}
      ${result === undefined ? [] : asm`local.get ${result}`}`
  }

  // Whether the current version of a function may be suspended when it evaluates an
  // expression.
  private suspends(exp: ArkExp): boolean {
    const {machine} = this.state
    return machine !== undefined && this.info.suspends(exp, machine.sharedVariable !== undefined)
  }

  // Whether the current version of a function may be suspended by a call itself,
  // not counting its arguments.
  private callSuspends(exp: ArkCall | ArkInvoke): boolean {
    return this.state.machine?.sharedVariable !== undefined && this.info.callMaySuspend(exp)
  }

  // Code to evaluate an expression that contains one which suspends the
  // function. As the operand stack is lost when that happens, first evaluate
  // each operand, up to the last that suspends, and keep its value in a local.
  private expWithSuspension(exp: ArkExp): Code {
    const {operands, replace} = operandsOf(exp)
    const lastIndex = operands.findLastIndex((operand) => this.suspends(operand))
    const code: Code = []
    const newOperands = operands.map((operand, i) => {
      if (i > lastIndex || this.isStable(operand)) {
        return operand
      }
      const rep = this.repOf(operand)
      const [type] = this.runtime.results(rep) as (ValType | undefined)[]
      const local = type === undefined ? undefined : this.newSavedLocal(type)
      code.push(...this.exp(operand), ...local === undefined ? [] : asm`local.set ${local}`)
      return new Temporary(typeOf(operand), local, operand.sourceLoc)
    })
    const newExp = replace(newOperands)
    if (this.state.tailCall?.exp === exp) {
      this.state.tailCall.exp = newExp
    }
    return [...code, ...this.exp(newExp)]
  }

  // Whether an expression has no effects, and always has the same value, so that
  // it makes no difference when it is evaluated.
  private isStable(exp_: ArkExp): boolean {
    const exp = desugar(exp_)
    return exp instanceof ArkLiteral || exp instanceof ArkGlobal || exp instanceof ArkFn
      || (exp instanceof ArkNamedLoc && !this.info.ref(exp).isAssigned)
      // A member of a descriptor.
      || (exp instanceof ArkProperty && prune(typeOf(exp.obj)) === ArkStructTraitType && this.isStable(exp.obj))
  }

  // A local that keeps its value when the function is suspended.
  private newSavedLocal(type: ValType): number {
    const local = this.newLocal(type)
    this.state.machine!.saved.push(local)
    return local
  }

  // Find the calls before which a function can return, so that recursion does not need
  // any more stack. They are those whose value the function returns, and that may lead
  // to the function being called again. Other calls are not made that way, as then the
  // function would be missing from tracebacks.
  //
  // The value must not need to be converted after the call. As functions in
  // closures return boxed values, so must a function that returns the value of a call to one.
  // So then must the functions that it may call, and those that return its value.
  private findTailCalls() {
    const knownCalls: {caller: FnInfo, callee: FnInfo, exp: ArkExp}[] = []
    for (const caller of this.info.allFns) {
      const rep = this.runtime.repOf(caller.returnType)
      for (const exp of caller.tailCalls) {
        const callees = this.info.possibleCallees(exp).filter((callee) => this.info.mayCall(callee, caller))
        // If the value is not known to be of the right type, it must be checked.
        if (callees.length > 0 && (rep === 'Any' || rep === this.repOf(exp))) {
          if (this.info.calleeOfCall(exp) === undefined) {
            this.tailCalls.add(exp)
            for (const fn of [caller, ...callees]) {
              if (!(fn.exp instanceof ArkGenerator)) {
                this.boxedResults.add(fn)
              }
            }
          } else {
            knownCalls.push({caller, callee: callees[0], exp})
          }
        }
      }
    }
    let count: number
    do {
      count = this.boxedResults.size
      for (const {caller, callee} of knownCalls) {
        if (!(callee.exp instanceof ArkGenerator) && (this.boxedResults.has(caller) || this.boxedResults.has(callee))) {
          this.boxedResults.add(caller).add(callee)
        }
      }
    } while (this.boxedResults.size > count)
    for (const {caller, callee, exp} of knownCalls) {
      if (this.returnRep(caller) === this.returnRep(callee)) {
        this.tailCalls.add(exp)
      }
    }
  }

  // Code for an expression whose value the function returns.
  private tailExp(exp_: ArkExp): Code {
    const exp = desugar(exp_)
    const {info, machine} = this.state
    const rep = this.returnRep(info)
    if (machine?.output === undefined) {
      if (exp instanceof ArkSequence) {
        return exp.exps.flatMap((e, i) => (i < exp.exps.length - 1 ? this.expAs(e, 'Void') : this.tailExp(e)))
      }
      if (exp instanceof ArkLet) {
        return this.let(exp, () => this.tailExp(exp.body))
      }
      if (exp instanceof ArkIf && exp.elseExp !== undefined) {
        const {elseExp} = exp
        return this.ifElse(exp.cond, rep, () => this.tailExp(exp.thenExp), () => this.tailExp(elseExp))
      }
      if (exp instanceof ArkCall || exp instanceof ArkInvoke) {
        this.state.tailCall = {exp, returnsFirst: this.tailCalls.has(exp)}
      }
    }
    return this.expAs(exp, rep)
  }

  private returnRep(fn: FnInfo): Rep {
    return this.boxedResults.has(fn) ? 'Any' : this.runtime.repOf(fn.returnType)
  }

  // The functions in a function's closure: see `Runtime.closureType'.
  private wrappersOf(fn: FnInfo): [Func, Func | undefined] {
    return [
      this.wrapper(fn, this.fnFunc(fn), []),
      fn.maySuspend
        ? this.wrapper(fn, this.suspendableFunc(fn), this.notResumed(fn))
        : undefined,
    ]
  }

  // The extra arguments of a function's suspendable version when it is called.
  private notResumed(fn: FnInfo): Code {
    return fn.exp instanceof ArkGenerator ? [] : asm`ref.null ${this.runtime.continuations!.frameType} ref.null any`
  }

  // The function in a closure: see `Runtime.codeType'.
  private wrapper(fn: FnInfo, callee: Func, extraArgs: Code): Func {
    let func = this.wrappers.get(callee)
    if (func === undefined) {
      func = {
        name: fn.name, type: this.runtime.codeType(fn.params.length), locals: [], code: [],
      }
      this.module.addFunction(func)
      this.wrappers.set(callee, func)
      const params = fn.params.flatMap((p, i) => (
        asm`local.get ${i + 1} ${this.runtime.convert('Any', this.repOfVariable(p))}`
      ))
      const rep = this.returnRep(fn)
      const args = asm`${fn.isStatic ? [] : asm`local.get 0`} ${params} ${extraArgs}`
      func.code = rep === 'Any'
        ? asm`${args} return_call ${callee}`
        : asm`
          ${args} call ${callee}
          ${rep === 'Never' ? asm`ref.null any` : this.runtime.convert(rep, 'Any')}`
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
      global.init = this.runtime.newClosure(...this.wrappersOf(fn))
    }
    return global
  }

  private closure(fn: FnInfo): Code {
    if (fn.isStatic) {
      return asm`global.get ${this.closureGlobal(fn)}`
    }
    // A variable in a cell shares the cell.
    const captures = this.capturesOf(fn).flatMap((v) => (v.isInCell ? this.getStored(v) : this.getVariable(v)))
    return this.runtime.newClosure(...this.wrappersOf(fn), captures, this.closureTypeOf(fn))
  }

  private call(exp: ArkCall): Code {
    const {args, sourceLoc} = exp
    const fn = desugar(exp.fn)
    // Report errors at the location of the function.
    const loc = exp.fn.sourceLoc ?? sourceLoc
    const rep = this.repOf(exp)
    const callee = this.info.calleeOf(fn)
    const globalCall = fn instanceof ArkGlobal ? this.callGlobal(fn, args, loc, rep) : undefined
    if (globalCall !== undefined) {
      return globalCall
    }
    if (callee !== undefined) {
      return asm`
        ${callee.isStatic ? [] : this.expAs(fn, 'Fn')}
        ${args.flatMap((arg, i) => this.expAs(arg, this.repOfVariable(callee.params[i])))}
        ${this.missingArgs(callee, args.length, loc)} ${this.callFn(callee, rep, loc, exp)}`
    }
    const closure = this.newLocal(this.runtime.closureRef)
    const type = prune(fn.type)
    const isFn = type instanceof ArkFnType
    const boxedArgs = [
      ...args.map((arg) => this.expAs(arg, 'Any')),
      // Arguments that are not given are of type Void.
      ...(isFn ? type.params ?? [] : []).slice(args.length).map(() => this.runtime.convert('Void', 'Any')),
    ]
    const resumeLater: Code = []
    if (this.state.tailCall?.exp === exp && args.length === 1 && this.callSuspends(exp)) {
      const arg = this.newLocal(anyref)
      const returnValue = this.runtime.results(this.returnRep(this.state.info)).flatMap(defaultValue)
      resumeLater.push(...asm`
        ${boxedArgs[0]} local.set ${arg}
        local.get ${closure} local.get ${arg} call ${this.runtime.continuations!.resumeLater()}
        if void ${returnValue} return end`)
      boxedArgs[0] = asm`local.get ${arg}`
    }
    return asm`
      ${isFn ? this.expAs(fn, 'Fn') : asm`${this.expAs(fn, 'Any')} ${locate(asm`call ${this.runtime.toCallable()}`, loc)}`}
      local.set ${closure}
      ${resumeLater} ${this.callClosure(closure, boxedArgs, loc, exp)}
      ${this.runtime.convert('Any', rep, loc)}`
  }

  // The arguments that a call does not give, which must be of type Void.
  private missingArgs(fn: FnInfo, given: number, loc: Interval | undefined): Code {
    return fn.params.slice(given).flatMap((p) => this.runtime.convert('Void', this.repOfVariable(p), loc))
  }

  // Call a known function, when its closure, if it needs one, and its arguments
  // are on the stack.
  private callFn(fn: FnInfo, rep: Rep, loc: Interval | undefined, exp: ArkCall | ArkInvoke | undefined): Code {
    // The method `equals' is always called as one that can't be suspended.
    if (exp !== undefined && this.callSuspends(exp)) {
      const func = this.suspendableFunc(fn)
      const returnRep = this.returnRep(fn)
      return this.returnsFirst(exp)
        ? asm`${this.notResumed(fn)} ${locate(asm`return_call ${func}`, loc)}`
        : asm`
        ${this.notResumed(fn)} ${locate(asm`call ${func}`, loc)}
        ${this.afterCall(returnRep, loc)} ${this.runtime.convert(returnRep, rep, loc)}`
    }
    const func = this.fnFunc(fn)
    return exp !== undefined && this.returnsFirst(exp)
      ? locate(asm`return_call ${func}`, loc)
      : asm`
      ${locate(asm`call ${func}`, loc)}
      ${this.runtime.convert(this.returnRep(fn), rep, loc)}`
  }

  // Whether the function being compiled returns before making a call.
  private returnsFirst(exp: ArkCall | ArkInvoke): boolean {
    const {tailCall} = this.state
    return tailCall?.exp === exp && tailCall.returnsFirst
  }

  // Call a closure in a local variable, given the code for each of its
  // arguments, which are boxed, as is the result.
  private callClosure(closure: number, args: Code[], loc: Interval | undefined, exp: ArkCall | ArkInvoke): Code {
    const {runtime} = this
    const isSuspendable = this.callSuspends(exp)
    const codeOf = asm`local.get ${closure} struct.get ${runtime.closureType} ${isSuspendable ? 1 : 0}`
    const type = runtime.codeType(args.length)
    const locals = args.map(() => this.newLocal(anyref))
    const argsCode = locals.flatMap((local) => asm`local.get ${local}`)
    // The function may take a different number of arguments, if its type is not
    // known, or it may be one of the host's.
    return asm`
      ${args.flatMap((arg, i) => asm`${arg} local.set ${locals[i]}`)}
      ${codeOf} ref.test ${type}
      if anyref
        local.get ${closure} ${argsCode} ${codeOf} ref.cast ${type} ${loc === undefined ? [] : [loc]}
        ${this.returnsFirst(exp) ? asm`return_call_ref ${type}` : asm`call_ref ${type}`}
      else
        local.get ${closure}
        ${argsCode} array.new_fixed ${runtime.itemsType} ${args.length} i32.const ${args.length} struct.new ${runtime.listType}
        ${locate(asm`call ${runtime.apply(isSuspendable)}`, loc)}
      end
      ${isSuspendable ? this.afterCall('Any', loc) : []}`
  }

  // Call one of Ark's globals that is not called like any other function.
  private callGlobal(fn: ArkGlobal, args: ArkExp[], loc: Interval | undefined, rep: Rep): Code | undefined {
    const {runtime} = this
    if (fn.name === 'bytes') {
      return asm`
        ${this.expAs(args[0], 'List')} ${locate(asm`call ${runtime.bytesFromList()}`, loc)}
        ${runtime.convert('Bytes', rep)}`
    }
    const mathFn = runtime.mathFn(fn.name)
    if (mathFn !== undefined) {
      return asm`${this.expAs(args[0], 'Float')} ${mathFn} ${runtime.convert('Float', rep)}`
    }
    const directFn = runtime.directFn(fn.name)
    if (directFn !== undefined) {
      const {params, result, code} = directFn
      return asm`
        ${params.flatMap((p, i) => this.expAs(args[i], p))} ${locate(code, loc)} ${runtime.convert(result, rep)}`
    }
    if (!outputFns.has(fn.name)) {
      return undefined
    }
    // The representations of the arguments are part of the name under which the
    // function is imported.
    const reps = args.map((arg) => jsRep(this.repOf(arg)))
    runtime.isInspected ||= reps.includes('Any')
    const func = runtime.imported('global', `${fn.name}(${reps.join(',')})`, reps.flatMap((r) => runtime.jsResults(r)), [])
    return asm`
      ${args.flatMap((arg, i) => asm`${this.expAs(arg, reps[i])} ${runtime.toJs(reps[i])}`)}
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
    const callee = this.info.calleeOfCall(exp)
    if (prop === 'equals' && !(isNumberRep(rep) && this.repOf(args[0]) === rep && definitions.length === 0)) {
      return asm`${this.equals(exp, rep, callee, definitions)} ${runtime.convert('Bool', resultRep)}`
    }
    if (callee !== undefined) {
      const pushArgs = asm`
        ${args.flatMap((arg, i) => this.expAs(arg, this.repOfVariable(callee.params[i + 1])))}
        ${this.missingArgs(callee, args.length + 1, sourceLoc)}`
      const selfRep = this.repOfVariable(callee.params[0])
      if (callee.isStatic) {
        return asm`${this.expAs(obj, selfRep)} ${pushArgs} ${this.callFn(callee, resultRep, sourceLoc, exp)}`
      }
      const self = this.newLocal(anyref)
      return asm`
        ${this.expAs(obj, 'Any')} local.tee ${self} ${locate(asm`call ${runtime.findMethod(prop)}`, sourceLoc)}
        local.get ${self} ${runtime.convert('Any', selfRep, sourceLoc)}
        ${pushArgs} ${this.callFn(callee, resultRep, sourceLoc, exp)}`
    }
    const isLiteralWithAny = literalNumber(obj) !== undefined && operators.has(prop) && this.repOf(args[0]) === 'Any'
    const method = definitions.length === 0 && !isLiteralWithAny ? runtime.builtinMethod(rep, prop, isListOfFloats(typeOf(obj))) : undefined
    if (method !== undefined) {
      const isSuspendable = this.callSuspends(exp)
      const {params, result, code} = isSuspendable ? runtime.continuations!.listMethod(prop as 'map' | 'filter') : method
      return asm`
        ${this.expAs(obj, rep)}
        ${params.flatMap((p, i) => (
          // An argument that is left out is of type Any.
          i < args.length ? this.expAs(args[i], p) : runtime.convert('Void', p)
        ))}
        ${locate(code, sourceLoc)} ${isSuspendable ? this.afterCall(result, sourceLoc) : []}
        ${runtime.convert(result, resultRep, sourceLoc)}`
    }
    // Look up the method when the program runs.
    const self = this.newLocal(anyref)
    const argLocals = args.map(() => this.newLocal(anyref))
    const closure = this.newLocal(runtime.closureRef)
    return asm`
      ${this.withLiteral(obj, args[0], self, argLocals[0])}
      ${args.slice(1).flatMap((arg, i) => asm`${this.expAs(arg, 'Any')} local.set ${argLocals[i + 1]}`)}
      local.get ${self} ${locate(asm`call ${runtime.findMethod(prop)}`, sourceLoc)} local.set ${closure}
      ${this.callClosure(closure, [self, ...argLocals].map((local) => asm`local.get ${local}`), sourceLoc, exp)}
      ${runtime.convert('Any', resultRep, sourceLoc)}`
  }

  // Set two locals to the boxed operands of an operator. If one of them is a literal
  // number, and the other turns out to be another type of number, so is the literal.
  private withLiteral(left: ArkExp, right: ArkExp | undefined, leftLocal: number, rightLocal: number): Code {
    const operand = (exp: ArkExp, local: number, other: ArkExp | undefined, otherLocal: number) => {
      const number = literalNumber(exp)
      return number === undefined || other === undefined || this.repOf(other) !== 'Any'
        ? asm`${this.expAs(exp, 'Any')} local.set ${local}`
        : asm`
          local.get ${otherLocal} ref.test ${this.runtime.boxedFloatType}
          if anyref f64.const ${exactToNumber(number)} ${this.runtime.convert('Float', 'Any')}
          else ${this.runtime.numbers.literal(number)} local.get ${otherLocal} call ${this.runtime.literalLike()} end
          local.set ${local}`
    }
    if (right === undefined) {
      return operand(left, leftLocal, undefined, rightLocal)
    }
    const code = [operand(left, leftLocal, right, rightLocal), operand(right, rightLocal, left, leftLocal)]
    // Evaluate a literal last.
    return (literalNumber(left) === undefined ? code : code.reverse()).flat()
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
          ${this.callFn(callee, 'Bool', sourceLoc, undefined)}`
      }
      if (definitions.length === 0) {
        const method = rep instanceof StructRep ? {code: asm`ref.eq`} : this.runtime.builtinMethod(rep, 'equals')
        if (method !== undefined) {
          return asm`${this.exp(obj)} ${this.exp(args[0])} ${method.code}`
        }
      }
    }
    const [left, right] = [this.newLocal(anyref), this.newLocal(anyref)]
    return asm`
      ${this.withLiteral(obj, args[0], left, right)} local.get ${left} local.get ${right}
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
    const variant = exp.enumType.variants.get(exp.variant)!
    return rep instanceof StructRep && rep.variants.includes(variant)
      ? asm`${this.exp(exp.exp)} ${this.runtime.isVariant(variant)}`
      : asm`${this.expAs(exp.exp, 'Any')} call ${this.runtime.isAnyVariant(variant)}`
  }

  // Expressions.

  // Code for an expression, whose value is given the representation `rep'.
  private expAs(exp: ArkExp, rep: Rep): Code {
    return [...this.exp(exp), ...this.runtime.convert(this.repOf(exp), rep, exp.sourceLoc)]
  }

  private inBlock(kind: Block['kind'], makeCode: () => Code): Code {
    this.state.blocks.push({kind, level: this.state.machine?.levels.current ?? 0})
    const code = makeCode()
    this.state.blocks.pop()
    return code
  }

  // The operand of a branch to the innermost block of a kind.
  private branchTo(kind: Block['kind']): Branch {
    const {blocks, machine} = this.state
    const index = blocks.findLastIndex((block) => block.kind === kind)
    return {
      depth: blocks.length - 1 - index,
      levels: (machine?.levels.current ?? 0) - blocks[index].level,
    }
  }

  // The code directly inside a block.
  private level(makeCode: () => Code): Code {
    const {machine} = this.state
    return machine === undefined ? makeCode() : machine.levels.level(makeCode)
  }

  private ifElse(cond: ArkExp, rep: Rep, thenCode: () => Code, elseCode: () => Code): Code {
    const {machine} = this.state
    const condCode = this.expAs(cond, 'Bool')
    const count = machine?.levels.resumptionCount ?? 0
    const ifCode = asm`
      if ${this.blockType(rep)} ${this.inBlock('if', () => this.level(thenCode))}
      else ${this.inBlock('if', () => this.level(elseCode))} end
      ${rep === 'Never' ? asm`unreachable` : []}`
    const enter = machine?.levels.enterBlock(count) ?? []
    if (enter.length === 0) {
      return [...condCode, ...ifCode]
    }
    // Keep the condition, so that the same code is entered when the function is
    // resumed.
    const local = this.newSavedLocal(i32)
    return asm`${condCode} local.set ${local} ${enter} local.get ${local} ${ifCode}`
  }

  private literal(val: ArkVal): Code {
    if (val instanceof ArkNumberVal) {
      return this.runtime.numbers.literal(val.val)
    }
    if (val instanceof ArkFloatVal) {
      return asm`f64.const ${val.val}`
    }
    if (val instanceof ArkFloat32Val) {
      return asm`f32.const ${val.val}`
    }
    if (val instanceof ArkIntVal) {
      return asm`i64.const ${BigInt.asIntN(64, val.val)}`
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
    // The only other literal is `void'.
    return []
  }

  private global(exp: ArkGlobal, rep: Rep): Code {
    const type = builtinDescriptorType(exp)
    if (type !== undefined) {
      return this.runtime.builtinDescriptor(type)
    }
    const fn = this.info.calleeOf(exp)
    if (fn !== undefined) {
      return this.closure(fn)
    }
    const {name, val} = exp
    if (name === 'reset') {
      return this.runtime.continuations!.reset()
    }
    const mathFn = this.runtime.mathFnValue(name)
    if (mathFn !== undefined) {
      return asm`${mathFn} ${this.runtime.convert('Fn', rep)}`
    }
    return val instanceof ArkFloatVal || val instanceof ArkStringVal
      ? asm`${this.literal(val)} ${this.runtime.convert(this.runtime.repOf(val.type), rep)}`
      : asm`${this.runtime.hostValue(name)} ${this.runtime.convert('Any', rep)}`
  }

  // Code for a `let', given how to make the code for its body.
  private let(exp: ArkLet, makeBody: () => Code): Code {
    const {shared} = this.state
    // Until the variables are set, the functions that are given their values may
    // capture any of them.
    const variables = exp.boundVars.map((bv) => this.info.boundVar(bv)).filter((v) => v.isInCell && !this.isEmpty(v))
    this.state.shared = [...shared, ...variables]
    const code = this.letVariables(exp)
    this.state.shared = [...shared, ...variables.filter((v) => v.isAssigned)]
    const body = makeBody()
    this.state.shared = shared
    return [...code, ...body]
  }

  // Code to declare and set the variables of a `let'. Leaves nothing.
  private letVariables(exp: ArkLet): Code {
    const variables = exp.boundVars.map((bv) => this.info.boundVar(bv))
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
    return code
  }

  private list(exp: ArkListLiteral): Code {
    const {floatsType, itemsType, listType} = this.runtime
    const [type, rep]: [number, Rep] = isListOfFloats(exp.type) ? [floatsType, 'Float'] : [itemsType, 'Any']
    const items = exp.list.map((item) => this.expAs(item, rep))
    // An instruction can only make a list of limited length; add any more items
    // to it.
    const first = items.splice(0, maxFixedLength)
    const push = this.runtime.builtinMethod('List', 'push', rep === 'Float')!.code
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
    if (this.suspends(exp) && !evaluatesOnEmptyStack(exp) && operandsOf(exp).operands.some((e) => this.suspends(e))) {
      return this.expWithSuspension(exp)
    }
    const {sourceLoc} = exp
    const {runtime} = this
    const rep = this.repOf(exp)
    // The type of an expression may be a trait to which its value is converted.
    if (exp instanceof ArkLiteral) {
      return asm`${this.literal(exp.val)} ${runtime.convert(runtime.repOf(exp.val.type), rep)}`
    }
    if (exp instanceof ArkGlobal) {
      return this.global(exp, rep)
    }
    if (exp instanceof Temporary) {
      return exp.local === undefined ? [] : asm`local.get ${exp.local}`
    }
    if (exp instanceof ArkNamedLoc) {
      const v = this.info.ref(exp)
      return [...this.getVariable(v), ...runtime.convert(this.repOfVariable(v), rep, sourceLoc)]
    } else if (exp instanceof ArkSequence) {
      return exp.exps.flatMap((e, i) => (
        this.expAs(e, i < exp.exps.length - 1 ? 'Void' : rep)
      ))
    } else if (exp instanceof ArkLet) {
      return this.let(exp, () => this.expAs(exp.body, rep))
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
      const {machine} = this.state
      const count = machine?.levels.resumptionCount ?? 0
      const body = this.inBlock(exp, () => (
        this.inBlock('continue', () => this.level(() => this.expAs(exp.body, 'Void')))
      ))
      return asm`
        ${machine?.levels.enterBlock(count) ?? []}
        block ${this.blockType(rep)} loop void ${runtime.tick()} ${body} br 0 end unreachable end
        ${rep === 'Never' ? asm`unreachable` : []}`
    } else if (exp instanceof ArkBreak) {
      return asm`
        ${this.expAs(exp.exp, this.repOf(exp.loop))}
        br ${this.branchTo(exp.loop)}`
    } else if (exp instanceof ArkContinue) {
      return asm`br ${this.branchTo('continue')}`
    } else if (exp instanceof ArkYield) {
      return this.yield(exp, rep)
    } else if (exp instanceof ArkReturn) {
      if (this.state.info.exp instanceof ArkGenerator) {
        // Returning from a generator ends it.
        return asm`${this.expAs(exp.exp, 'Void')} ${runtime.newBuiltin('Step', 'Done')} return`
      }
      return asm`${this.tailExp(exp.exp)} return`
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
    } else if (exp instanceof ArkLaunch) {
      return asm`${this.closure(this.info.fn(exp))} ${locate(asm`call ${runtime.launch()}`, sourceLoc)}`
    } else if (exp instanceof ArkAwait) {
      return asm`
        ${this.expAs(exp.exp, 'Any')} ${locate(asm`call ${runtime.await()}`, sourceLoc)}
        ${runtime.convert('Any', rep, sourceLoc)}`
    }
    /* c8 ignore next 2 -- All kinds of expression are dealt with above. */
    throw new Error(`invalid expression ${exp.constructor.name}`)
  }
}

// Whether the parts of an expression are all evaluated when the operand stack is
// empty (if it is when the expression is evaluated), or in a block of their own.
function evaluatesOnEmptyStack(exp: ArkExp): boolean {
  return exp instanceof ArkSequence || exp instanceof ArkLet || exp instanceof ArkIf || exp instanceof ArkAnd
    || exp instanceof ArkOr || exp instanceof ArkLoop || exp instanceof ArkBreak || exp instanceof ArkReturn
    || (exp instanceof ArkSet && exp.lexp instanceof ArkNamedLoc)
}

// The value of an expression that has already been evaluated.
class Temporary extends ArkExp {
  // A value with no representation has no local.
  constructor(type: ArkType, readonly local: number | undefined, sourceLoc?: Interval) {
    super(sourceLoc)
    this.type = type
  }
}

// The operands of an expression, in the order in which they are evaluated, and
// a function to make a copy of the expression with others.
function operandsOf(exp: ArkExp): {operands: ArkExp[], replace: (operands: ArkExp[]) => ArkExp} {
  const copy = <T extends ArkExp>(original: T, changes: Partial<T>): T => (
    // An expression's type is not enumerable, so must be copied explicitly.
    Object.assign(Object.create(Object.getPrototypeOf(original) as object) as T, original, {type: original.type}, changes)
  )
  if (exp instanceof ArkCall) {
    return {operands: [exp.fn, ...exp.args], replace: ([fn, ...args]) => copy(exp, {fn, args})}
  }
  if (exp instanceof ArkInvoke) {
    return {operands: [exp.obj, ...exp.args], replace: ([obj, ...args]) => copy(exp, {obj, args})}
  }
  if (exp instanceof ArkProperty) {
    return {operands: [exp.obj], replace: ([obj]) => copy(exp, {obj})}
  }
  if (exp instanceof ArkIsVariant || exp instanceof ArkAwait) {
    return {operands: [exp.exp], replace: ([operand]) => copy(exp, {exp: operand})}
  }
  if (exp instanceof ArkSet) {
    const lexp = exp.lexp as ArkProperty
    return {operands: [lexp.obj, exp.exp], replace: ([obj, val]) => copy(exp, {lexp: copy(lexp, {obj}), exp: val})}
  }
  if (exp instanceof ArkListLiteral) {
    return {operands: exp.list, replace: (list) => copy(exp, {list})}
  }
  if (exp instanceof ArkMapLiteral) {
    return {
      operands: [...exp.map].flat(),
      replace: (operands) => copy(exp, {
        map: new Map([...exp.map].map((_, i) => [operands[2 * i], operands[(2 * i) + 1]])),
      }),
    }
  }
  const {members} = exp as ArkStructLiteral
  return {
    operands: [...members.values()],
    replace: (operands) => copy(exp as ArkStructLiteral, {
      members: new Map([...members.keys()].map((name, i) => [name, operands[i]])),
    }),
  }
}

// If the program is a line of a session, add its declarations to it.
export function arkToWasm(exp: ArkExp, session?: CompilerSession): WasmProgram {
  return new Generator(exp, session).compile()
}
