// Compile Ark to WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

/* eslint-disable @stylistic/array-element-newline -- code is easier to read with one instruction on each line. */

import {type Interval} from 'ohm-js'

import {
  ArkAnd, ArkBreak, ArkCall, ArkContinue, type ArkExp, ArkFn, ArkGlobal, ArkIf, ArkInvoke, ArkLet,
  ArkLiteral, ArkLoop, ArkNamedLoc, ArkOr, ArkReturn, ArkSequence, ArkSet, ArkTyped, ArkYield,
} from '../code.js'
import {
  ArkBooleanTraitType, ArkBooleanVal, ArkNumberTraitType, ArkNumberVal, ArkVoidTraitType, type ArkVal, ArkVoid,
} from '../data.js'
import {ArkCompilerError} from '../error.js'
import {
  ArkAnyType, ArkFnType, ArkNonterminatingType, type ArkType, ArkTypeVar, ArkUnknownType, prune, typeName,
} from '../type.js'
import {
  anyref, type Code, emptyBlock, f64, float64, type Func, funcref, i31Heap, i32, ModuleBuilder, op, refNull,
  signed, type SourcePositions, unsigned, type ValType,
} from './encoder.js'
import {type FnInfo, ProgramInfo, type Variable} from './variables.js'

// An error for a program that uses something that is not yet implemented for
// this target.
export class WasmUnsupportedError extends ArkCompilerError {
  constructor(what: string, sourceLoc?: Interval) {
    super(`The WASM target does not support ${what} yet`, sourceLoc)
  }
}

// How a value is represented. The static type of a value gives its
// representation:
// - Num is an f64, and Bool an i32;
// - Void has no representation, as it has only one value;
// - Never is for expressions that do not return a value;
// - Fn is a reference to a closure: see `Generator.closureType';
// - Any, which is also used for type parameters, is an anyref to a boxed
//   value: a Num is in a struct, a Bool is the i31 0 or 1, `void' is the i31
//   `boxedVoid', and a function is the same as for Fn.
export type Rep = 'Num' | 'Bool' | 'Void' | 'Never' | 'Fn' | 'Any'

export const boxedVoid = 2

function repOf(ty_: ArkType, sourceLoc?: Interval): Rep {
  const ty = prune(ty_)
  switch (ty) {
    case ArkNumberTraitType:
      return 'Num'
    case ArkBooleanTraitType:
      return 'Bool'
    case ArkVoidTraitType:
      return 'Void'
    case ArkNonterminatingType:
      return 'Never'
    case ArkAnyType:
    case ArkUnknownType:
      return 'Any'
    default:
  }
  if (ty instanceof ArkFnType) {
    return 'Fn'
  }
  if (ty instanceof ArkTypeVar) {
    return 'Any'
  }
  throw new WasmUnsupportedError(`the type ${typeName(ty)}`, sourceLoc)
}

// The methods of Num whose results have the given representation, and the
// instructions for them, which follow the operands.
const numMethods = new Map<string, [Rep, Code]>([
  ['equals', ['Bool', op.f64Eq]],
  ['notEquals', ['Bool', op.f64Ne]],
  ['lt', ['Bool', op.f64Lt]],
  ['leq', ['Bool', op.f64Le]],
  ['gt', ['Bool', op.f64Gt]],
  ['geq', ['Bool', op.f64Ge]],
  ['pos', ['Num', []]],
  ['neg', ['Num', op.f64Neg]],
  ['add', ['Num', op.f64Add]],
  ['sub', ['Num', op.f64Sub]],
  ['mul', ['Num', op.f64Mul]],
  ['div', ['Num', op.f64Div]],
])

// The methods of Num that work on 32-bit integers, and the instructions for
// them, which follow the operands, and leave a Num.
const intMethods = new Map<string, Code>([
  ['bitwiseNot', [...op.i32Const, ...signed(-1), ...op.i32Xor, ...op.f64ConvertI32S]],
  ['bitwiseAnd', [...op.i32And, ...op.f64ConvertI32S]],
  ['bitwiseOr', [...op.i32Or, ...op.f64ConvertI32S]],
  ['bitwiseXor', [...op.i32Xor, ...op.f64ConvertI32S]],
  ['shiftLeft', [...op.i32Shl, ...op.f64ConvertI32S]],
  ['shiftRight', [...op.i32ShrS, ...op.f64ConvertI32S]],
  ['shiftRightArith', [...op.i32ShrU, ...op.f64ConvertI32U]],
])

const boolMethods = new Map<string, Code>([
  ['equals', op.i32Eq],
  ['notEquals', op.i32Ne],
  ['not', op.i32Eqz],
])

const voidMethods = new Map<string, Code>([
  ['equals', [...op.i32Const, 1]],
  ['notEquals', [...op.i32Const, 0]],
])

export type WasmProgram = {
  bytes: Uint8Array<ArrayBuffer>
  // The representation of the program's result.
  resultRep: Rep
  // The names of the module's functions, by index.
  functionNames: string[]
  // The index of the function that is the top level of the program.
  mainIndex: number
  // The source locations of instructions that may raise errors, or are on the
  // stack when one is raised.
  positions: SourcePositions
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

// Generates code. Methods that return Code return code that leaves a value,
// except where noted. Code for an expression leaves a value with the
// representation of the expression's type.
class Generator {
  private readonly module = new ModuleBuilder()

  private readonly info: ProgramInfo

  // The types of a boxed Num, and of a closure: a struct whose first field is a
  // function with the type given by `codeType'. The closure of a function with
  // captures has a subtype, with a field for each capture.
  private readonly boxedNumType = this.module.structType([{type: f64}])

  private readonly closureType = this.module.structType([{type: funcref}])

  private readonly closureRef = refNull(this.closureType)

  private readonly funcs = new Map<FnInfo, Func>()

  private readonly wrappers = new Map<FnInfo, Func>()

  // The globals that hold variables, and the closures of static functions.
  private readonly variableGlobals = new Map<Variable, number>()

  private readonly closureGlobals = new Map<FnInfo, number>()

  private readonly helpers = new Map<string, Func>()

  private state!: FnState

  constructor(private readonly program: ArkExp) {
    this.info = new ProgramInfo(program)
  }

  compile(): WasmProgram {
    const resultRep = repOf(this.program.type, this.program.sourceLoc)
    const main: Func = {
      name: 'main', type: this.module.funcType([], this.results(resultRep)), locals: [], code: [],
    }
    this.module.addFunction(main)
    this.state = {
      info: this.info.topLevel, func: main, paramCount: 0, closureLocal: undefined, locals: new Map(), blocks: [],
    }
    main.code = this.exp(this.program)
    const exported = [main]
    if (resultRep === 'Any') {
      // JavaScript cannot look inside a boxed Num.
      exported.push(this.module.addFunction({
        name: 'unboxNum',
        type: this.module.funcType([anyref], [f64]),
        locals: [],
        code: [...op.localGet, 0, ...this.convert('Any', 'Num')],
      }))
    }
    const {bytes, functions, positions} = this.module.build(exported)
    return {
      bytes, resultRep, functionNames: functions.map((f) => f.name), mainIndex: functions.indexOf(main), positions,
    }
  }

  // Types.

  // The value types that hold a representation: none or one.
  private results(rep: Rep): ValType[] {
    switch (rep) {
      case 'Num':
        return [f64]
      case 'Bool':
        return [i32]
      case 'Fn':
        return [this.closureRef]
      case 'Any':
        return [anyref]
      case 'Void':
      case 'Never':
        return []
    }
  }

  private blockType(rep: Rep): Code {
    return this.results(rep)[0] ?? emptyBlock
  }

  // The type of the function in a closure: it takes the closure and boxed
  // arguments, and returns a boxed result.
  private codeType(arity: number): number {
    return this.module.funcType([this.closureRef, ...Array.from({length: arity}, () => anyref)], [anyref])
  }

  private cellType(v: Variable): number {
    return this.module.structType([{type: this.results(this.repOfVariable(v))[0], isMutable: true}])
  }

  private closureTypeOf(fn: FnInfo): number {
    return this.module.structType(
      [{type: funcref}, ...this.capturesOf(fn).map((v) => ({type: this.storageType(v)}))],
      this.closureType,
    )
  }

  // The captures of a function that are stored in its closure.
  private capturesOf(fn: FnInfo): Variable[] {
    return [...fn.captures].filter((v) => !this.isEmpty(v))
  }

  private storageType(v: Variable): ValType {
    return v.isInCell ? refNull(this.cellType(v)) : this.results(this.repOfVariable(v))[0]
  }

  private repOfVariable(v: Variable): Rep {
    return repOf(v.type, v.owner.exp?.sourceLoc)
  }

  // Whether a variable holds no information.
  private isEmpty(v: Variable): boolean {
    return this.results(this.repOfVariable(v)).length === 0
  }

  // Convert the value on the stack from one representation to another.
  private convert(from: Rep, to: Rep, sourceLoc?: Interval): Code {
    if (from === to) {
      return []
    }
    if (from === 'Never') {
      return op.unreachable
    }
    const loc = sourceLoc === undefined ? [] : [sourceLoc]
    if (from === 'Any') {
      switch (to) {
        case 'Num':
          return [
            ...loc, ...op.refCast, ...signed(this.boxedNumType),
            ...op.structGet, ...unsigned(this.boxedNumType), 0,
          ]
        case 'Bool':
          return [...loc, ...op.refCast, ...i31Heap, ...op.i31GetS]
        case 'Fn':
          return [...loc, ...op.refCast, ...signed(this.closureType)]
        case 'Any':
        case 'Void':
        case 'Never':
          return op.drop
      }
    }
    if (to === 'Any') {
      switch (from) {
        case 'Num':
          return [...op.structNew, ...unsigned(this.boxedNumType)]
        case 'Bool':
          return op.refI31
        case 'Void':
          return [...op.i32Const, boxedVoid, ...op.refI31]
        case 'Fn':
          return []
      }
    }
    if (to !== 'Void') {
      /* c8 ignore next 2 */
      throw new Error(`cannot convert ${from} to ${to}`)
    }
    return op.drop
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

  private globalOf(v: Variable): number {
    let global = this.variableGlobals.get(v)
    if (global === undefined) {
      const rep = this.repOfVariable(v)
      const init = {
        Num: [...op.f64Const, ...float64(0)],
        Bool: [...op.i32Const, 0],
        Fn: [...op.refNull, ...signed(this.closureType)],
        Any: [...op.refNull, ...anyref],
        Void: [],
        Never: [],
      }[rep]
      global = this.module.addGlobal({type: this.storageType(v), isMutable: true, init})
      this.variableGlobals.set(v, global)
    }
    return global
  }

  // Get what is stored for a variable, which may be a cell.
  private getStored(v: Variable): Code {
    const {info, closureLocal} = this.state
    if (v.isGlobal) {
      return [...op.globalGet, ...unsigned(this.globalOf(v))]
    }
    if (v.owner === info) {
      return [...op.localGet, ...unsigned(this.localOf(v))]
    }
    const index = this.capturesOf(info).indexOf(v) + 1
    return [
      ...op.localGet, ...unsigned(closureLocal!),
      ...op.structGet, ...unsigned(this.closureTypeOf(info)), ...unsigned(index),
    ]
  }

  private getVariable(v: Variable): Code {
    if (v.isStaticFn) {
      return [...op.globalGet, ...unsigned(this.closureGlobal(v.fn!))]
    }
    if (v.fn !== undefined && v.fn === this.state.info) {
      return [...op.localGet, ...unsigned(this.state.closureLocal!)]
    }
    if (this.isEmpty(v)) {
      return []
    }
    return [
      ...this.getStored(v),
      ...v.isInCell ? [...op.structGet, ...unsigned(this.cellType(v)), 0] : [],
    ]
  }

  // Set a variable to the value on the stack. Leaves nothing.
  private setVariable(v: Variable): Code {
    if (this.isEmpty(v)) {
      return []
    }
    if (v.isInCell) {
      const temp = this.newLocal(this.results(this.repOfVariable(v))[0])
      return [
        ...op.localSet, ...unsigned(temp),
        ...this.getStored(v),
        ...op.localGet, ...unsigned(temp),
        ...op.structSet, ...unsigned(this.cellType(v)), 0,
      ]
    }
    return v.isGlobal
      ? [...op.globalSet, ...unsigned(this.globalOf(v))]
      : [...op.localSet, ...unsigned(this.localOf(v))]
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
      const closureParams = fn.isStatic ? [] : [this.closureRef]
      const params = fn.params.flatMap((p) => this.results(this.repOfVariable(p)))
      func = {
        name: fn.name,
        type: this.module.funcType([...closureParams, ...params], this.results(this.returnRep(fn))),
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
      code.push(
        ...op.localGet, 0, ...op.refCast, ...signed(type), ...op.localSet, ...unsigned(this.state.closureLocal),
      )
      index += 1
    }
    for (const p of fn.params) {
      if (!this.isEmpty(p)) {
        this.state.locals.set(p, index)
        index += 1
      }
    }
    const {body} = fn.exp!
    return [...code, ...this.expAs(body, this.returnRep(fn))]
  }

  private returnRep(fn: FnInfo): Rep {
    return repOf(fn.exp!.returnType, fn.exp!.sourceLoc)
  }

  // The function in a function's closure: see `codeType'.
  private wrapper(fn: FnInfo): Func {
    let func = this.wrappers.get(fn)
    if (func === undefined) {
      func = {
        name: fn.name, type: this.codeType(fn.params.length), locals: [], code: [],
      }
      this.module.addFunction(func)
      this.wrappers.set(fn, func)
      func.code = [
        ...fn.isStatic ? [] : [...op.localGet, 0],
        ...fn.params.flatMap((p, i) => [
          ...op.localGet, ...unsigned(i + 1), ...this.convert('Any', this.repOfVariable(p)),
        ]),
        ...op.call, this.fnFunc(fn),
        ...this.convert(this.returnRep(fn), 'Any'),
      ]
    }
    return func
  }

  // The global that holds the closure of a static function.
  private closureGlobal(fn: FnInfo): number {
    let global = this.closureGlobals.get(fn)
    if (global === undefined) {
      // Set the code later, as the function may refer to its own closure.
      const init: Code = []
      global = this.module.addGlobal({type: this.closureRef, isMutable: false, init})
      this.closureGlobals.set(fn, global)
      init.push(...op.refFunc, this.wrapper(fn), ...op.structNew, ...unsigned(this.closureType))
    }
    return global
  }

  private closure(fn: FnInfo): Code {
    if (fn.isStatic) {
      return [...op.globalGet, ...unsigned(this.closureGlobal(fn))]
    }
    return [
      ...op.refFunc, this.wrapper(fn),
      // A variable in a cell shares the cell.
      ...this.capturesOf(fn).flatMap((v) => (v.isInCell ? this.getStored(v) : this.getVariable(v))),
      ...op.structNew, ...unsigned(this.closureTypeOf(fn)),
    ]
  }

  private call(exp: ArkCall): Code {
    const {fn, args, sourceLoc} = exp
    // Like the interpreter, report errors at the location of the function.
    const loc = fn.sourceLoc ?? sourceLoc
    const locs = loc === undefined ? [] : [loc]
    if (fn instanceof ArkGlobal) {
      return this.callGlobal(fn, args, locs, repOf(exp.type, sourceLoc))
    }
    const callee = fn instanceof ArkNamedLoc ? this.info.ref(fn).fn : undefined
    if (callee !== undefined) {
      return [
        ...callee.isStatic ? [] : this.exp(fn),
        ...args.flatMap((arg, i) => this.expAs(arg, this.repOfVariable(callee.params[i]))),
        ...locs, ...op.call, this.fnFunc(callee),
        ...this.convert(this.returnRep(callee), repOf(exp.type, sourceLoc), loc),
      ]
    }
    const closure = this.newLocal(this.closureRef)
    const closureCode = [
      ...op.localGet, ...unsigned(closure),
      ...op.structGet, ...unsigned(this.closureType), 0,
    ]
    const callClosure = (arity: number, pushArgs: Code) => [
      ...op.localGet, ...unsigned(closure),
      ...pushArgs,
      ...closureCode,
      ...locs, ...op.refCast, ...signed(this.codeType(arity)),
      ...locs, ...op.callRef, ...unsigned(this.codeType(arity)),
    ]
    const fnRep = repOf(fn.type, fn.sourceLoc)
    const result = this.convert('Any', repOf(exp.type, sourceLoc), loc)
    if (fnRep === 'Fn') {
      return [
        ...this.exp(fn),
        ...op.localSet, ...unsigned(closure),
        ...callClosure(args.length, args.flatMap((arg) => this.expAs(arg, 'Any'))),
        ...result,
      ]
    }
    // The number of parameters is not known. Like the interpreter, ignore
    // extra arguments.
    const argLocals = args.map(() => this.newLocal(anyref))
    let call: Code = [...locs, ...op.unreachable]
    for (let arity = 0; arity <= args.length; arity += 1) {
      call = [
        ...closureCode, ...op.refTest, ...signed(this.codeType(arity)),
        ...op.if, ...anyref,
        ...callClosure(arity, argLocals.slice(0, arity).flatMap((local) => [...op.localGet, ...unsigned(local)])),
        ...op.else,
        ...call,
        ...op.end,
      ]
    }
    return [
      ...this.exp(fn),
      ...this.checkCallable(fnRep, locs),
      ...op.localSet, ...unsigned(closure),
      ...args.flatMap((arg, i) => [...this.expAs(arg, 'Any'), ...op.localSet, ...unsigned(argLocals[i])]),
      ...call,
      ...result,
    ]
  }

  // Check that the value on the stack is a closure.
  private checkCallable(rep: Rep, locs: Interval[]): Code {
    const value = this.newLocal(anyref)
    return [
      ...this.convert(rep, 'Any'),
      ...op.localTee, ...unsigned(value),
      ...op.refTest, ...signed(this.closureType),
      ...op.if, ...this.closureRef,
      ...op.localGet, ...unsigned(value), ...op.refCast, ...signed(this.closureType),
      ...op.else,
      ...locs, ...op.call, this.imported('error', 'Invalid call', [], []),
      ...op.unreachable,
      ...op.end,
    ]
  }

  // Call a function in Ark's globals. The representations of the arguments
  // are part of the name under which it is imported.
  private callGlobal(fn: ArkGlobal, args: ArkExp[], locs: Interval[], rep: Rep): Code {
    if (fn.name !== 'print') {
      throw new WasmUnsupportedError(`\`${fn.name}'`, fn.sourceLoc)
    }
    const reps = args.map((arg) => repOf(arg.type, arg.sourceLoc))
    if (reps.some((r) => r === 'Fn' || r === 'Any')) {
      throw new WasmUnsupportedError('printing a value that is not a Num, Bool or Void', fn.sourceLoc)
    }
    return [
      ...args.flatMap((arg) => this.exp(arg)),
      ...locs, ...op.call,
      this.imported('global', `${fn.name}(${reps.join(',')})`, reps.flatMap((r) => this.results(r)), []),
      ...this.convert('Void', rep),
    ]
  }

  private helper(name: string, makeFunc: () => Func): Func {
    let func = this.helpers.get(name)
    if (func === undefined) {
      func = this.module.addFunction(makeFunc())
      this.helpers.set(name, func)
    }
    return func
  }

  private imported(module: string, name: string, params: ValType[], results: ValType[]): Func {
    return this.helper(`${module}.${name}`, () => ({
      name, type: this.module.funcType(params, results), locals: [], code: [], importFrom: [module, name],
    }))
  }

  // Methods.

  private invoke(exp: ArkInvoke): Code {
    const {obj, prop, args, sourceLoc} = exp
    const rep = repOf(obj.type, obj.sourceLoc)
    const [resultRep, code, operandCode] = this.method(rep, prop) ?? []
    if (code === undefined) {
      throw new WasmUnsupportedError(`the method \`${prop}' of ${typeName(obj.type)}`, sourceLoc)
    }
    return [
      ...[obj, ...args].flatMap((arg) => [...this.expAs(arg, rep), ...operandCode ?? []]),
      ...code,
      ...this.convert(resultRep!, repOf(exp.type, sourceLoc)),
    ]
  }

  // For a method of a type with the given representation, the representation
  // of its result, the instructions for it, which follow its operands, and any
  // that follow each operand.
  private method(rep: Rep, prop: string): [Rep, Code, Code?] | undefined {
    if (rep === 'Num') {
      if (prop === 'mod') {
        return ['Num', [...op.call, this.mod()]]
      }
      if (prop === 'exp') {
        return ['Num', [...op.call, this.imported('num', 'exp', [f64, f64], [f64])]]
      }
      const intCode = intMethods.get(prop)
      return intCode === undefined
        ? numMethods.get(prop)
        : ['Num', intCode, [...op.call, this.toInt32()]]
    }
    const code = {Bool: boolMethods, Void: voidMethods}[rep as string]?.get(prop)
    return code === undefined ? undefined : ['Bool', code]
  }

  // Convert a Num to a 32-bit integer, as JavaScript's bitwise operators do:
  // discard the fraction, then take the remainder modulo 2^32. NaN and the
  // infinities give 0.
  private toInt32(): Func {
    return this.helper('toInt32', () => {
      const x = [...op.localGet, 0]
      const twoTo32 = [...op.f64Const, ...float64(2 ** 32)]
      const convert = [...op.i64TruncSatF64S, ...op.i32WrapI64]
      return {
        name: 'toInt32',
        type: this.module.funcType([f64], [i32]),
        locals: [],
        code: [
          ...x, ...op.f64Abs, ...op.f64Const, ...float64(2 ** 63), ...op.f64Lt,
          ...op.if, ...i32,
          ...x, ...convert,
          ...op.else,
          // These operations are exact for a finite number. An infinity gives
          // NaN, which is converted to 0.
          ...x, ...x, ...twoTo32, ...op.f64Div, ...op.f64Trunc, ...twoTo32, ...op.f64Mul, ...op.f64Sub, ...convert,
          ...op.end,
        ],
      }
    })
  }

  // The remainder of a division, which has the sign of the dividend. If both
  // operands are integers that an i64 can hold, use integer division;
  // otherwise, call the host.
  private mod(): Func {
    return this.helper('mod', () => {
      const x = [...op.localGet, 0]
      const y = [...op.localGet, 1]
      const isInteger = (n: Code) => [
        ...n, ...n, ...op.f64Trunc, ...op.f64Eq,
        ...n, ...op.f64Abs, ...op.f64Const, ...float64(2 ** 63), ...op.f64Lt, ...op.i32And,
      ]
      return {
        name: 'mod',
        type: this.module.funcType([f64, f64], [f64]),
        locals: [],
        code: [
          ...isInteger(x), ...isInteger(y), ...op.i32And,
          ...y, ...op.f64Const, ...float64(0), ...op.f64Ne, ...op.i32And,
          ...op.if, ...f64,
          ...x, ...op.i64TruncSatF64S, ...y, ...op.i64TruncSatF64S, ...op.i64RemS, ...op.f64ConvertI64S,
          ...x, ...op.f64Copysign,
          ...op.else,
          ...x, ...y, ...op.call, this.imported('num', 'mod', [f64, f64], [f64]),
          ...op.end,
        ],
      }
    })
  }

  // Expressions.

  // Code for an expression, whose value is given the representation `rep'.
  private expAs(exp: ArkExp, rep: Rep): Code {
    return [...this.exp(exp), ...this.convert(repOf(exp.type, exp.sourceLoc), rep, exp.sourceLoc)]
  }

  private inBlock(block: FnState['blocks'][number], makeCode: () => Code): Code {
    this.state.blocks.push(block)
    const code = makeCode()
    this.state.blocks.pop()
    return code
  }

  // The depth of the innermost block that satisfies a condition.
  private depthOf(predicate: (block: FnState['blocks'][number]) => boolean): Code {
    const {blocks} = this.state
    return unsigned(blocks.length - 1 - blocks.findLastIndex(predicate))
  }

  private ifElse(cond: ArkExp, rep: Rep, thenCode: () => Code, elseCode: () => Code): Code {
    return [
      ...this.expAs(cond, 'Bool'),
      ...op.if, ...this.blockType(rep),
      ...this.inBlock('if', thenCode),
      ...op.else,
      ...this.inBlock('if', elseCode),
      ...op.end,
      ...rep === 'Never' ? op.unreachable : [],
    ]
  }

  private literal(val: ArkVal, sourceLoc?: Interval): Code {
    if (val instanceof ArkNumberVal) {
      return [...op.f64Const, ...float64(val.val)]
    }
    if (val instanceof ArkBooleanVal) {
      return [...op.i32Const, val.val ? 1 : 0]
    }
    if (val === ArkVoid()) {
      return []
    }
    throw new WasmUnsupportedError(`the type ${typeName(val.type)}`, sourceLoc)
  }

  private let(exp: ArkLet): Code {
    const variables = exp.boundVars.map((bv) => this.info.boundVar(bv))
    for (const bv of exp.boundVars) {
      // Report an unsupported type here, where its location is known.
      repOf(bv.location.type, bv.init.sourceLoc ?? exp.sourceLoc)
    }
    const code: Code = variables.filter((v) => v.isInCell && !this.isEmpty(v)).flatMap((v) => [
      ...op.structNewDefault, ...unsigned(this.cellType(v)),
      ...op.localSet, ...unsigned(this.localOf(v)),
    ])
    for (const [i, bv] of exp.boundVars.entries()) {
      const v = variables[i]
      if (v.isStaticFn) {
        // Compile the function even if it is not used, to report anything
        // that is not supported.
        this.fnFunc(v.fn!)
      } else {
        code.push(...this.expAs(bv.init, this.repOfVariable(v)), ...this.setVariable(v))
      }
    }
    return [...code, ...this.expAs(exp.body, repOf(exp.type, exp.sourceLoc))]
  }

  private exp(exp: ArkExp): Code {
    const {sourceLoc} = exp
    if (exp instanceof ArkLiteral || exp instanceof ArkGlobal) {
      return this.literal(exp.val, sourceLoc)
    }
    const rep = repOf(exp.type, sourceLoc)
    if (exp instanceof ArkNamedLoc) {
      const v = this.info.ref(exp)
      return [...this.getVariable(v), ...this.convert(this.repOfVariable(v), rep, sourceLoc)]
    } else if (exp instanceof ArkSequence) {
      return exp.exps.flatMap((e, i) => (
        this.expAs(e, i < exp.exps.length - 1 ? 'Void' : rep)
      ))
    } else if (exp instanceof ArkLet) {
      return this.let(exp)
    } else if (exp instanceof ArkSet && exp.lexp instanceof ArkNamedLoc) {
      const v = this.info.ref(exp.lexp)
      const varRep = this.repOfVariable(v)
      return [
        ...this.expAs(exp.exp, varRep),
        ...this.setVariable(v),
        ...this.getVariable(v), ...this.convert(varRep, rep, sourceLoc),
      ]
    } else if (exp instanceof ArkIf) {
      const {elseExp} = exp
      return elseExp === undefined
        // The value of an `if' without an `else' is always `void'.
        ? [
          ...this.ifElse(exp.cond, 'Void', () => this.expAs(exp.thenExp, 'Void'), () => []),
          ...this.convert('Void', rep),
        ]
        : this.ifElse(exp.cond, rep, () => this.expAs(exp.thenExp, rep), () => this.expAs(elseExp, rep))
    } else if (exp instanceof ArkAnd) {
      return this.ifElse(exp.left, 'Bool', () => this.expAs(exp.right, 'Bool'), () => [...op.i32Const, 0])
    } else if (exp instanceof ArkOr) {
      return this.ifElse(exp.left, 'Bool', () => [...op.i32Const, 1], () => this.expAs(exp.right, 'Bool'))
    } else if (exp instanceof ArkLoop) {
      return [
        ...op.block, ...this.blockType(rep),
        ...this.inBlock(exp, () => [
          ...op.loop, ...emptyBlock,
          ...this.inBlock('continue', () => this.expAs(exp.body, 'Void')),
          ...op.br, 0,
          ...op.end,
        ]),
        ...op.unreachable,
        ...op.end,
        ...rep === 'Never' ? op.unreachable : [],
      ]
    } else if (exp instanceof ArkBreak) {
      return [
        ...this.expAs(exp.exp, repOf(exp.loop.type, exp.loop.sourceLoc)),
        ...op.br, ...this.depthOf((block) => block === exp.loop),
      ]
    } else if (exp instanceof ArkContinue) {
      return [...op.br, ...this.depthOf((block) => block === 'continue')]
    } else if (exp instanceof ArkReturn && !(exp instanceof ArkYield)) {
      return [...this.expAs(exp.exp, this.returnRep(this.state.info)), ...op.return]
    } else if (exp instanceof ArkFn) {
      return this.closure(this.info.fn(exp))
    } else if (exp instanceof ArkCall) {
      return this.call(exp)
    } else if (exp instanceof ArkInvoke) {
      return this.invoke(exp)
    } else if (exp instanceof ArkTyped) {
      return this.expAs(exp.exp, rep)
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
