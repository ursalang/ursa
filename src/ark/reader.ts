// Compile JSON into Ark code. The format is specified in doc/ark-json.md.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {type Interval} from 'ohm-js'

import preludeJson from './prelude.json' with {type: 'json'}
import {
  globals, ArkVoid, ArkBoolean, ArkNumber, ArkFloat, ArkFloat32Val, ArkIntVal, ArkString, ArkBytes, isByte, ArkUndefined, ArkVal,
  ArkStructTraitType, globalTypes,
} from './data.js'
import {ArkCompilerError} from './error.js'
import {parseExact} from './exact.js'
import {
  type ArkType, ArkStructType, ArkEnumType, ArkTraitType, prune, ArkInstantiatedType,
} from './type.js'
import {
  ArkExp, ArkLvalue, ArkIf, ArkAnd, ArkOr, ArkSequence, ArkLoop, ArkBreak, ArkContinue,
  ArkSet, ArkLocal, ArkCapture, ArkListLiteral, ArkStructLiteral, ArkStructDecl, ArkEnumDecl, ArkIsVariant, ArkError, ArkImpl, ArkMapLiteral,
  ArkFn, ArkGenerator, ArkReturn, ArkYield,
  ArkProperty, ArkLet, ArkCall, ArkInvoke, ArkLiteral, ArkBoundVar, ArkNamedLoc,
  ArkGlobal, ArkLaunch, ArkAwait,
} from './code.js'
import {
  Environment, Frame, Location,
} from './compiler-utils.js'
import {IntervalClass} from './interval.js'
import {type Session, keepTopLevelVars} from './session.js'
import {type ArkProgram, arkVersion} from './serialize.js'
import {intRanges, isIntName} from './sized.js'
import {typecheck} from './type-check.js'
import {TypeReader, isTypeRef} from './type-table.js'

export function checkParamList(params: string[], source?: Interval): string[] {
  if (new Set(params).size !== params.length) {
    throw new ArkCompilerError('Duplicate parameters in list', source)
  }
  return params
}

export function symRef(env: Environment, name: string): ArkExp {
  let exp
  // Check whether the symbol is a local.
  const locals = env.top().locals
  const j = locals.map((l) => l?.name).lastIndexOf(name)
  if (j !== -1) {
    exp = new ArkLocal(j, locals[j]!)
  } else {
    // Otherwise, check if it's a capture.
    // Check whether we already have this capture.
    const captures = env.top().captures
    const k = captures.map((c) => c.name).lastIndexOf(name)
    if (k !== -1) {
      exp = new ArkCapture(k, captures[k])
    } else {
      // If not, see if it's on the stack to be captured.
      for (let i = 0; i < env.stack.length; i += 1) {
        const locals = env.stack[i].locals
        const j = locals.map((l) => l?.name).lastIndexOf(name)
        if (j !== -1) {
          const k = env.top().captures.length
          exp = new ArkCapture(k, locals[j]!)
          env.top().captures.push(locals[j]!)
          break
        }
      }
    }
  }
  // Finally, see if it's a global, and if not, error.
  if (exp === undefined) {
    const extern = env.externalSyms.get(name)
    if (extern === undefined || extern === ArkUndefined()) {
      throw new ArkCompilerError(`Undefined symbol ${name}`)
    }
    exp = new ArkGlobal(name, extern, extern.type)
  }
  exp.debug.name = name
  exp.debug.env = JSON.stringify(env.stack.map(({locals, captures}) => ({
    locals: locals.map((l) => l?.name), captures: captures.map((c) => c.name),
  })))
  return exp
}

function isObject(value: unknown): value is {[key: string]: unknown} {
  return typeof value === 'object' && value !== null && !(value instanceof Array)
}

// The value of the text that stands for a Float or Float32 in a program, or
// undefined if it is not valid.
function textToFloat(text: string): number | undefined {
  if (/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/.test(text)) {
    return Number(text)
  }
  return new Map([['infinity', Infinity], ['-infinity', -Infinity], ['nan', NaN]]).get(text)
}

function readNumber([_num, type, text, ...rest]: unknown[]): ArkVal | undefined {
  if (typeof text !== 'string' || rest.length > 0) {
    return undefined
  }
  if (type === 'Num') {
    return /^-?\d+(?:\.\d+|\/[1-9]\d*)?$/.test(text) ? ArkNumber(parseExact(text)) : undefined
  }
  if (isIntName(type)) {
    const {min, max} = intRanges[type]
    const int = /^-?\d+$/.test(text) ? BigInt(text) : undefined
    return int === undefined || int < min || int > max ? undefined : new ArkIntVal(type, int)
  }
  const float = type === 'Float' || type === 'Float32' ? textToFloat(text) : undefined
  if (float === undefined) {
    return undefined
  }
  return type === 'Float' ? ArkFloat(float) : new ArkFloat32Val(Math.fround(float))
}

const programFields = new Set(['ark', 'source', 'types', 'exps', 'code'])

// Check the form of a program, apart from its types and code.
function checkProgram(program: ArkProgram) {
  if (program.ark !== arkVersion) {
    throw new ArkCompilerError(`This program is in version ${program.ark} of Ark JSON, but only version ${arkVersion} is supported`)
  }
  const unknownField = Object.keys(program).find((name) => !programFields.has(name))
  if (unknownField !== undefined) {
    throw new ArkCompilerError(`Unknown field '${unknownField}' in program`)
  }
  const {source, types, exps} = program as Record<string, unknown>
  if (!(types instanceof Array)) {
    throw new ArkCompilerError("Invalid 'types' in program")
  }
  if (!['undefined', 'string'].includes(typeof source)) {
    throw new ArkCompilerError("Invalid 'source' in program")
  }
  const isPosition = (pos: unknown) => Number.isSafeInteger(pos) && (pos as number) >= 0
    && (pos as number) <= ((source ?? '') as string).length
  const isExpInfo = (info: unknown) => info instanceof Array && isTypeRef(info[0])
    && (info.length === 1 || (info.length === 3 && isPosition(info[1]) && isPosition(info[2]) && info[1] <= info[2]))
  if (!(exps instanceof Array) || exps.some((info) => !isExpInfo(info))) {
    throw new ArkCompilerError("Invalid 'exps' in program")
  }
}

const builtinTypes = new Set(globalTypes.values())

// What is known about the expressions of a program that is being read.
class ProgramReader {
  // The names of the methods that the program defines, and its uses of methods.
  readonly methods = new Set<string>()

  readonly invocations: ArkInvoke[] = []

  // The number of expressions read so far.
  private count = 0

  private readonly types: TypeReader

  constructor(private readonly program?: ArkProgram) {
    this.types = new TypeReader(program?.types)
  }

  getType(ref: unknown): ArkType {
    return this.types.get(ref)
  }

  // Start reading an expression. The function returned sets its type and
  // source location.
  startExp(): (exp: ArkExp) => void {
    if (this.program === undefined) {
      return () => {}
    }
    const {exps, source} = this.program
    const info = exps[this.count]
    this.count += 1
    if (info === undefined) {
      throw new ArkCompilerError('An expression has no type')
    }
    const [type, start, end] = info
    return (exp) => {
      exp.type = this.getType(type)
      if (start !== undefined) {
        exp.sourceLoc = new IntervalClass(source ?? '', start, end!)
      }
    }
  }

  checkFinished() {
    if (this.program !== undefined && this.count < this.program.exps.length) {
      throw new ArkCompilerError('There are more types than expressions')
    }
  }

  // Check that the built-in types have the methods that the program uses.
  checkMethods() {
    for (const {obj, prop, sourceLoc} of this.invocations) {
      const type = prune(obj.type)
      const base = type instanceof ArkInstantiatedType ? type.baseType : type
      if (builtinTypes.has(base) && (base instanceof ArkTraitType || base instanceof ArkStructType)
        && !this.methods.has(prop) && !hasMethod(base, prop)) {
        throw new ArkCompilerError(`Invalid method \`${prop}'`, sourceLoc)
      }
    }
  }
}

function hasMethod(type: ArkTraitType | ArkStructType, name: string): boolean {
  return ArkStructTraitType.getMethod(name) !== undefined
    || (type instanceof ArkTraitType ? type.getMethod(name) !== undefined : type.methods.has(name))
}

function doCompile(program: ProgramReader, env: Environment, value: unknown, outerFn?: ArkFn, outerLoop?: ArkLoop): ArkExp {
  const finish = program.startExp()
  const exp = compileExp(program, env, value, outerFn, outerLoop)
  finish(exp)
  return exp
}

function compileExp(program: ProgramReader, env: Environment, value: unknown, outerFn?: ArkFn, outerLoop?: ArkLoop): ArkExp {
  function bindingList(
    env: Environment,
    params: [string, string, string, unknown][],
  ): ArkBoundVar[] {
    const bindings: ArkBoundVar[] = []
    for (const p of params) {
      if (!(p instanceof Array) || p.length !== 4
        || !['const', 'var'].includes(p[0]) || typeof p[1] !== 'string' || !isTypeRef(p[2])) {
        throw new ArkCompilerError(`Invalid let variable binding ${p}`)
      }
    }
    const boundLocations = params.map((p) => new Location(p[1], program.getType(p[2]), p[0] === 'var'))
    checkParamList(boundLocations.map((l) => l.name))
    const indexBase = env.top().locals.length
    for (const [i, l] of boundLocations.entries()) {
      bindings.push(new ArkBoundVar(
        l,
        indexBase + i,
        doCompile(program, env.push(boundLocations), params[i][3], outerFn, outerLoop),
      ))
    }
    return bindings
  }

  // Read a list of pairs of a name and something else.
  function namedItems<T>(form: string, list: unknown, readItem: (item: unknown, name: string) => T): Map<string, T> {
    if (!(list instanceof Array)) {
      throw new ArkCompilerError(`Invalid '${form}'`)
    }
    const items = new Map<string, T>()
    for (const pair of list as unknown[]) {
      if (!(pair instanceof Array && pair.length === 2 && typeof pair[0] === 'string')) {
        throw new ArkCompilerError(`Invalid '${form}'`)
      }
      const [name, item] = pair as [string, unknown]
      if (items.has(name)) {
        throw new ArkCompilerError(`Duplicate name ${name} in '${form}'`)
      }
      items.set(name, readItem(item, name))
    }
    return items
  }

  function namedExps(form: string, list: unknown): Map<string, ArkExp> {
    return namedItems(form, list, (exp) => doCompile(program, env, exp, outerFn, outerLoop))
  }

  function memberDefaults(form: string, ty: ArkStructType, list: unknown): Map<string, ArkFn> {
    const defaults = namedExps(form, list)
    for (const [name, fn] of defaults) {
      const member = ty.members.get(name)
      if (member === undefined || !(fn instanceof ArkFn)) {
        throw new ArkCompilerError(`Invalid default for member ${name} of ${ty.name}`)
      }
      member.hasDefault = true
    }
    return defaults as Map<string, ArkFn>
  }

  function listToVals(env: Environment, l: unknown[]): ArkExp[] {
    return l.map((elem) => doCompile(program, env, elem, outerFn, outerLoop))
  }

  if (value === null) {
    return new ArkLiteral(ArkVoid())
  }
  if (typeof value === 'boolean') {
    return new ArkLiteral(ArkBoolean(value))
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new ArkCompilerError(`Invalid number ${value}: use 'num'`)
    }
    return new ArkLiteral(ArkNumber(value))
  }
  if (typeof value === 'string') {
    return symRef(env, value)
  }
  if (value instanceof Array) {
    if (value.length > 0) {
      switch (value[0]) {
        case 'str':
          if (value.length !== 2 || typeof value[1] !== 'string') {
            throw new ArkCompilerError(`Invalid 'str' ${value}`)
          }
          return new ArkLiteral(ArkString(value[1]))
        case 'num': {
          const number = readNumber(value)
          if (number === undefined) {
            throw new ArkCompilerError(`Invalid 'num' ${value}`)
          }
          return new ArkLiteral(number)
        }
        case 'byte-string': {
          const bytes = value.slice(1)
          if (bytes.some((b) => !isByte(b))) {
            throw new ArkCompilerError(`Invalid 'byte-string' ${value}`)
          }
          return new ArkLiteral(new ArkBytes(Uint8Array.from(bytes as number[])))
        }
        case 'let': {
          if (value.length !== 3 || !(value[1] instanceof Array)) {
            throw new ArkCompilerError("Invalid 'let'")
          }
          const params = bindingList(env, value[1] as [string, string, string, unknown][])
          const compiled = doCompile(program,
            env.push(params.map((p) => p.location)),
            value[2],
            outerFn,
            outerLoop,
          )
          return new ArkLet(params, compiled)
        }
        case 'fn':
        case 'gen': {
          // A generator may also give the type it is sent, which is
          // otherwise Void.
          if (!(value.length === 4 || (value[0] === 'gen' && value.length === 5 && isTypeRef(value[4])))
            || !(value[1] instanceof Array) || !isTypeRef(value[2])) {
            throw new ArkCompilerError(`Invalid '${value[0]}'`)
          }
          const params = value[1].map(
            (p) => {
              if (!(p instanceof Array) || p.length !== 2 || typeof p[0] !== 'string' || !isTypeRef(p[1])) {
                throw new ArkCompilerError('Invalid function parameter')
              }
              return new Location(p[0], program.getType(p[1]), false)
            },
          )
          checkParamList(params.map((p) => p.name))
          const innerEnv = env.pushFrame(new Frame(params, []))
          // A generator's type is that of the values it yields.
          const fn = value[0] === 'fn'
            ? new ArkFn(params, program.getType(value[2]), [], new ArkExp())
            : new ArkGenerator(params, program.getType(value[2]), program.getType(value[4] ?? 'Void'), [], new ArkExp())
          fn.body = doCompile(program, innerEnv, value[3], fn, outerLoop)
          fn.capturedVars = innerEnv.top().captures.map((c) => symRef(env, c.name) as ArkNamedLoc)
          return fn
        }
        case 'prop': {
          if (value.length !== 3 || typeof value[1] !== 'string') {
            throw new ArkCompilerError("Invalid 'prop'")
          }
          const compiled = doCompile(program, env, value[2], outerFn, outerLoop)
          return new ArkProperty(compiled, value[1])
        }
        case 'set': {
          if (value.length !== 3) {
            throw new ArkCompilerError("Invalid 'set'")
          }
          const compiledRef = doCompile(program, env, value[1], outerFn, outerLoop)
          if (!(compiledRef instanceof ArkLvalue)) {
            throw new ArkCompilerError('Invalid lvalue')
          }
          if (compiledRef instanceof ArkNamedLoc && !compiledRef.location.isVar) {
            throw new ArkCompilerError("Cannot assign to non-'var'")
          }
          const compiledVal = doCompile(program, env, value[2], outerFn, outerLoop)
          return new ArkSet(compiledRef, compiledVal)
        }
        case 'list': {
          const elems = listToVals(env, value.slice(1))
          return new ArkListLiteral(elems)
        }
        case 'map': {
          const inits = new Map<ArkExp, ArkExp>()
          for (const pair of value.slice(1)) {
            if (!(pair instanceof Array && pair.length === 2)) {
              throw new ArkCompilerError('Invalid map element')
            }
            const compiledKey = doCompile(program, env, pair[0], outerFn, outerLoop)
            const compiledVal = doCompile(program, env, pair[1], outerFn, outerLoop)
            inits.set(compiledKey, compiledVal)
          }
          return new ArkMapLiteral(inits)
        }
        case 'seq': {
          const elems = listToVals(env, value.slice(1))
          return new ArkSequence(elems)
        }
        case 'if': {
          if (value.length < 3 || value.length > 4) {
            throw new ArkCompilerError("Invalid 'if'")
          }
          const compiledCond = doCompile(program, env, value[1], outerFn, outerLoop)
          const compiledThen = doCompile(program, env, value[2], outerFn, outerLoop)
          let compiledElse
          if (value.length === 4) {
            compiledElse = doCompile(program, env, value[3], outerFn, outerLoop)
          }
          return new ArkIf(compiledCond, compiledThen, compiledElse)
        }
        case 'and': {
          if (value.length !== 3) {
            throw new ArkCompilerError("Invalid 'and'")
          }
          const compiledLeft = doCompile(program, env, value[1], outerFn, outerLoop)
          const compiledRight = doCompile(program, env, value[2], outerFn, outerLoop)
          return new ArkAnd(compiledLeft, compiledRight)
        }
        case 'or': {
          if (value.length !== 3) {
            throw new ArkCompilerError("Invalid 'or'")
          }
          const compiledLeft = doCompile(program, env, value[1], outerFn, outerLoop)
          const compiledRight = doCompile(program, env, value[2], outerFn, outerLoop)
          return new ArkOr(compiledLeft, compiledRight)
        }
        case 'loop': {
          if (value.length !== 2) {
            throw new ArkCompilerError("Invalid 'loop'")
          }
          const loop = new ArkLoop(new ArkExp(), env.top().locals.length)
          loop.body = doCompile(program, env, value[1], outerFn, loop)
          return loop
        }
        case 'break': {
          if (value.length < 1 || value.length > 2) {
            throw new ArkCompilerError("Invalid 'break'")
          }
          if (outerLoop === undefined) {
            throw new ArkCompilerError('break used outside a loop')
          }
          if (value.length === 2) {
            const compiledBody = doCompile(program, env, value[1], outerFn, outerLoop)
            return new ArkBreak(outerLoop, compiledBody)
          }
          return new ArkBreak(outerLoop)
        }
        case 'continue': {
          if (value.length !== 1) {
            throw new ArkCompilerError("Invalid 'continue'")
          }
          if (outerLoop === undefined) {
            throw new ArkCompilerError('continue used outside a loop')
          }
          return new ArkContinue()
        }
        case 'launch':
        case 'await': {
          if (value.length !== 2) {
            throw new ArkCompilerError(`Invalid '${value[0]}'`)
          }
          const Constructor = value[0] === 'launch' ? ArkLaunch : ArkAwait
          // A task is not part of the function or loop that launches it.
          return new Constructor(value[0] === 'launch'
            ? doCompile(program, env, value[1])
            : doCompile(program, env, value[1], outerFn, outerLoop))
        }
        case 'return':
        case 'yield': {
          if (value.length < 1 || value.length > 2) {
            throw new ArkCompilerError(`Invalid '${value[0]}'`)
          }
          if (outerFn === undefined) {
            throw new ArkCompilerError(`${value[0]} used outside a function`)
          }
          if (value[0] === 'yield' && !(outerFn instanceof ArkGenerator)) {
            throw new ArkCompilerError('yield may only be used in a generator')
          }
          const Constructor = value[0] === 'return' ? ArkReturn : ArkYield
          if (value.length === 2) {
            const compiledBody = doCompile(program, env, value[1], outerFn, outerLoop)
            return new Constructor(outerFn, compiledBody)
          }
          return new Constructor(outerFn)
        }
        case 'struct': {
          const structType = value.length === 3 ? program.getType(value[1]) : undefined
          if (!(structType instanceof ArkStructType) || structType instanceof ArkEnumType) {
            throw new ArkCompilerError("Invalid 'struct'")
          }
          return new ArkStructDecl(structType, memberDefaults('struct', structType, value[2]))
        }
        case 'enum': {
          const enumType = value.length === 3 ? program.getType(value[1]) : undefined
          if (!(enumType instanceof ArkEnumType)) {
            throw new ArkCompilerError("Invalid 'enum'")
          }
          return new ArkEnumDecl(enumType, namedItems('enum', value[2], (defaults, name) => {
            const variant = enumType.variants.get(name)
            if (variant === undefined) {
              throw new ArkCompilerError(`Invalid variant ${name} in 'enum'`)
            }
            return memberDefaults('enum', variant, defaults)
          }))
        }
        case 'isvariant': {
          const enumType = value.length === 4 ? program.getType(value[2]) : undefined
          if (!(enumType instanceof ArkEnumType) || typeof value[3] !== 'string' || !enumType.variants.has(value[3])) {
            throw new ArkCompilerError("Invalid 'isvariant'")
          }
          return new ArkIsVariant(doCompile(program, env, value[1], outerFn, outerLoop), enumType, value[3])
        }
        case 'error': {
          if (value.length !== 2 || typeof value[1] !== 'string') {
            throw new ArkCompilerError("Invalid 'error'")
          }
          return new ArkError(value[1])
        }
        case 'impl': {
          if (value.length !== 3) {
            throw new ArkCompilerError("Invalid 'impl'")
          }
          const descriptor = doCompile(program, env, value[1], outerFn, outerLoop)
          const methods = namedExps('impl', value[2])
          methods.forEach((_method, name) => program.methods.add(name))
          return new ArkImpl(descriptor, methods)
        }
        case 'new': {
          if (value.length !== 3) {
            throw new ArkCompilerError("Invalid 'new'")
          }
          const descriptor = doCompile(program, env, value[1], outerFn, outerLoop)
          return new ArkStructLiteral(undefined, namedExps('new', value[2]), descriptor)
        }
        case 'trait':
          if (value.length !== 2) {
            throw new ArkCompilerError("Invalid 'trait'")
          }
          return new ArkStructLiteral(undefined, namedExps('trait', value[1]))
        case 'invoke': {
          if (value.length < 3 || typeof value[2] !== 'string') {
            throw new ArkCompilerError("Invalid 'invoke'")
          }
          const compiledObj = doCompile(program, env, value[1], outerFn, outerLoop)
          const args = listToVals(env, value.slice(3))
          const invocation = new ArkInvoke(compiledObj, value[2], args)
          program.invocations.push(invocation)
          return invocation
        }
        case 'call': {
          if (value.length === 1) {
            throw new ArkCompilerError("Invalid 'call'")
          }
          const fn = doCompile(program, env, value[1], outerFn, outerLoop)
          return new ArkCall(fn, listToVals(env, value.slice(2)))
        }
        default:
          throw new ArkCompilerError(`Unknown keyword ${JSON.stringify(value[0])}`)
      }
    }
  }
  throw new ArkCompilerError(`Invalid value ${JSON.stringify(value)}`)
}

// Compile a program. A bare expression, which is convenient to write by hand,
// is allowed instead; its types are then inferred.
export function compile(json: unknown, session?: Session): ArkExp {
  const program = isObject(json) && 'ark' in json ? json as ArkProgram : undefined
  if (program !== undefined) {
    checkProgram(program)
  }
  const env = session?.env ?? new Environment()
  const reader = new ProgramReader(program)
  const exp = doCompile(reader, env, program === undefined ? json : program.code)
  reader.checkFinished()
  if (program === undefined) {
    // Allow Any, as in relaxed mode.
    typecheck(exp, true, undefined, session)
  } else if (session === undefined) {
    // An earlier line of a session may have defined methods.
    reader.checkMethods()
  }
  if (session !== undefined) {
    session.env = keepTopLevelVars(exp, env)
  }
  return exp
}

// The functions in the prelude, by name. They are compiled into the programs that
// use them; in `globals' there is a placeholder for each, which gives its type.
export const preludeFns = new Map<string, ArkFn>()
let preludeBody = compile(preludeJson)
while (preludeBody instanceof ArkLet) {
  for (const {init} of preludeBody.boundVars) {
    if (init instanceof ArkStructDecl) {
      // The value of each member is computed by a function.
      for (const [name, {body}] of init.defaults) {
        const fn = body as ArkFn
        preludeFns.set(name, fn)
        const placeholder = new ArkVal()
        placeholder.type = fn.type
        globals.set(name, placeholder)
      }
    }
  }
  preludeBody = preludeBody.body
}
