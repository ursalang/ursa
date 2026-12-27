// Compile JSON into Ark code.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {type Interval} from 'ohm-js'

import preludeJson from './prelude.json' with {type: 'json'}
import {
  debug,
} from './util.js'
import {
  globals, ArkVoid, ArkBoolean, ArkNumber, ArkString, ArkBytes, isByte, type ArkStruct, ArkUndefined,
  globalTypes, ArkStructTraitType,
} from './data.js'
import {ArkCompilerError} from './error.js'
import {
  type ArkType, ArkAnyType, ArkStructType, ArkEnumType, ArkMemberType,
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
import {expToInst} from './flatten.js'
import {ArkState} from './interpreter.js'
import {type Session, keepTopLevelVars} from './session.js'
import {typecheck} from './type-check.js'

export function checkParamList(params: string[], source?: Interval): string[] {
  if (new Set(params).size !== params.length) {
    throw new ArkCompilerError('Duplicate parameters in list', source)
  }
  return params
}

function getType(name: string): ArkType {
  // The type of values whose static type is not recorded in Ark code.
  if (name === 'Struct') {
    return ArkStructTraitType
  }
  const ty = globalTypes.get(name)
  if (ty === undefined) {
    throw new ArkCompilerError(`Unknown type ${name}`)
  }
  return ty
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

function doCompile(env: Environment, value: unknown, outerFn?: ArkFn, outerLoop?: ArkLoop): ArkExp {
  function bindingList(
    env: Environment,
    params: [string, string, string, unknown][],
  ): ArkBoundVar[] {
    const bindings: ArkBoundVar[] = []
    for (const p of params) {
      if (!(p instanceof Array) || p.length !== 4
        || !['const', 'var'].includes(p[0]) || typeof p[1] !== 'string' || typeof p[2] !== 'string') {
        throw new ArkCompilerError(`Invalid let variable binding ${p}`)
      }
    }
    const boundLocations = params.map((p) => new Location(p[1], getType(p[2]), p[0] === 'var'))
    checkParamList(boundLocations.map((l) => l.name))
    const indexBase = env.top().locals.length
    for (const [i, l] of boundLocations.entries()) {
      bindings.push(new ArkBoundVar(
        l,
        indexBase + i,
        doCompile(env.push(boundLocations), params[i][3], outerFn, outerLoop),
      ))
    }
    return bindings
  }

  function structInits(obj: {[key: string]: unknown}): Map<string, ArkExp> {
    const inits = new Map<string, ArkExp>()
    for (const [k, v] of Object.entries(obj)) {
      inits.set(k, doCompile(env, v, outerFn, outerLoop))
    }
    return inits
  }

  function listToVals(env: Environment, l: unknown[]): ArkExp[] {
    return l.map((elem) => doCompile(env, elem, outerFn, outerLoop))
  }

  if (value === null) {
    return new ArkLiteral(ArkVoid())
  }
  if (typeof value === 'boolean') {
    return new ArkLiteral(ArkBoolean(value))
  }
  if (typeof value === 'number') {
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
          const compiled = doCompile(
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
          if (!(value.length === 4 || (value[0] === 'gen' && value.length === 5 && typeof value[4] === 'string'))
            || !(value[1] instanceof Array) || typeof value[2] !== 'string') {
            throw new ArkCompilerError(`Invalid '${value[0]}'`)
          }
          const params = value[1].map(
            (p) => {
              if (!(p instanceof Array) || p.length !== 2 || typeof p[0] !== 'string' || typeof p[1] !== 'string') {
                throw new ArkCompilerError('Invalid function parameter')
              }
              return new Location(p[0], getType(p[1]), false)
            },
          )
          checkParamList(params.map((p) => p.name))
          const innerEnv = env.pushFrame(new Frame(params, []))
          // A generator's type is that of the values it yields.
          const fn = value[0] === 'fn'
            ? new ArkFn(params, getType(value[2]), [], new ArkExp())
            : new ArkGenerator(params, getType(value[2]), getType((value[4] as string | undefined) ?? 'Void'), [], new ArkExp())
          fn.body = doCompile(innerEnv, value[3], fn, outerLoop)
          fn.capturedVars = innerEnv.top().captures.map((c) => symRef(env, c.name) as ArkNamedLoc)
          return fn
        }
        case 'prop': {
          if (value.length !== 3 || typeof value[1] !== 'string') {
            throw new ArkCompilerError("Invalid 'prop'")
          }
          const compiled = doCompile(env, value[2], outerFn, outerLoop)
          return new ArkProperty(compiled, value[1])
        }
        case 'set': {
          if (value.length !== 3) {
            throw new ArkCompilerError("Invalid 'set'")
          }
          const compiledRef = doCompile(env, value[1], outerFn, outerLoop)
          if (!(compiledRef instanceof ArkLvalue)) {
            throw new ArkCompilerError('Invalid lvalue')
          }
          if (compiledRef instanceof ArkNamedLoc && !compiledRef.location.isVar) {
            throw new ArkCompilerError("Cannot assign to non-'var'")
          }
          const compiledVal = doCompile(env, value[2], outerFn, outerLoop)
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
            const compiledKey = doCompile(env, pair[0], outerFn, outerLoop)
            const compiledVal = doCompile(env, pair[1], outerFn, outerLoop)
            inits.set(compiledKey, compiledVal)
          }
          return new ArkMapLiteral(inits)
        }
        case 'seq': {
          if (value.length === 2) {
            return doCompile(env, value[1], outerFn, outerLoop)
          }
          const elems = listToVals(env, value.slice(1))
          return new ArkSequence(elems)
        }
        case 'if': {
          if (value.length < 3 || value.length > 4) {
            throw new ArkCompilerError("Invalid 'if'")
          }
          const compiledCond = doCompile(env, value[1], outerFn, outerLoop)
          const compiledThen = doCompile(env, value[2], outerFn, outerLoop)
          let compiledElse
          if (value.length === 4) {
            compiledElse = doCompile(env, value[3], outerFn, outerLoop)
          }
          return new ArkIf(compiledCond, compiledThen, compiledElse)
        }
        case 'and': {
          if (value.length !== 3) {
            throw new ArkCompilerError("Invalid 'and'")
          }
          const compiledLeft = doCompile(env, value[1], outerFn, outerLoop)
          const compiledRight = doCompile(env, value[2], outerFn, outerLoop)
          return new ArkAnd(compiledLeft, compiledRight)
        }
        case 'or': {
          if (value.length !== 3) {
            throw new ArkCompilerError("Invalid 'or'")
          }
          const compiledLeft = doCompile(env, value[1], outerFn, outerLoop)
          const compiledRight = doCompile(env, value[2], outerFn, outerLoop)
          return new ArkOr(compiledLeft, compiledRight)
        }
        case 'loop': {
          if (value.length !== 2) {
            throw new ArkCompilerError("Invalid 'loop'")
          }
          const loop = new ArkLoop(new ArkExp(), env.top().locals.length)
          loop.body = doCompile(env, value[1], outerFn, loop)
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
            const compiledBody = doCompile(env, value[1], outerFn, outerLoop)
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
          return new Constructor(doCompile(env, value[1], outerFn, outerLoop))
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
            const compiledBody = doCompile(env, value[1], outerFn, outerLoop)
            return new Constructor(outerFn, compiledBody)
          }
          return new Constructor(outerFn)
        }
        case 'struct': {
          if (value.length !== 4 || typeof value[1] !== 'string' || !(value[2] instanceof Array)
            || value[2].some((m) => typeof m !== 'string')
            || typeof value[3] !== 'object' || value[3] === null || value[3] instanceof Array) {
            throw new ArkCompilerError("Invalid 'struct'")
          }
          const memberNames = checkParamList(value[2].map(String))
          // Static types are not encoded, so the members' types are Any.
          const structType = new ArkStructType(
            value[1],
            new Map(memberNames.map((m) => [m, new ArkMemberType(ArkAnyType, true)])),
          )
          const defaults = new Map<string, ArkFn>()
          for (const [k, v] of Object.entries(value[3] as {[key: string]: unknown})) {
            const fn = doCompile(env, v, outerFn, outerLoop)
            if (!memberNames.includes(k) || !(fn instanceof ArkFn)) {
              throw new ArkCompilerError(`Invalid default for member ${k} in 'struct'`)
            }
            structType.members.get(k)!.hasDefault = true
            defaults.set(k, fn)
          }
          return new ArkStructDecl(structType, defaults)
        }
        case 'enum': {
          if (value.length !== 3 || typeof value[1] !== 'string'
            || typeof value[2] !== 'object' || value[2] === null || value[2] instanceof Array) {
            throw new ArkCompilerError("Invalid 'enum'")
          }
          const enumType = new ArkEnumType(value[1])
          const enumDefaults = new Map<string, Map<string, ArkFn>>()
          for (const [name, v] of Object.entries(value[2] as {[key: string]: unknown})) {
            if (v === null) {
              enumType.addVariant(name, true)
              continue
            }
            if (!(v instanceof Array) || v.length !== 2 || !(v[0] instanceof Array)
              || (v[0] as unknown[]).some((m) => typeof m !== 'string')
              || typeof v[1] !== 'object' || v[1] === null || v[1] instanceof Array) {
              throw new ArkCompilerError(`Invalid variant ${name} in 'enum'`)
            }
            const memberNames = checkParamList((v[0] as unknown[]).map(String))
            const variant = enumType.addVariant(name, false)
            // Static types are not encoded, so the members' types are Any.
            for (const m of memberNames) {
              variant.members.set(m, new ArkMemberType(ArkAnyType))
            }
            const defaults = new Map<string, ArkFn>()
            for (const [k, d] of Object.entries(v[1] as {[key: string]: unknown})) {
              const fn = doCompile(env, d, outerFn, outerLoop)
              if (!memberNames.includes(k) || !(fn instanceof ArkFn)) {
                throw new ArkCompilerError(`Invalid default for member ${k} of variant ${name} in 'enum'`)
              }
              variant.members.get(k)!.hasDefault = true
              defaults.set(k, fn)
            }
            enumDefaults.set(name, defaults)
          }
          return new ArkEnumDecl(enumType, enumDefaults)
        }
        case 'isvariant': {
          if (value.length !== 3 || typeof value[2] !== 'string') {
            throw new ArkCompilerError("Invalid 'isvariant'")
          }
          return new ArkIsVariant(doCompile(env, value[1], outerFn, outerLoop), value[2])
        }
        case 'error': {
          if (value.length !== 2 || typeof value[1] !== 'string') {
            throw new ArkCompilerError("Invalid 'error'")
          }
          return new ArkError(value[1])
        }
        case 'impl': {
          if (value.length !== 3 || typeof value[2] !== 'object' || value[2] === null
            || value[2] instanceof Array) {
            throw new ArkCompilerError("Invalid 'impl'")
          }
          const descriptor = doCompile(env, value[1], outerFn, outerLoop)
          return new ArkImpl(descriptor, structInits(value[2] as {[key: string]: unknown}))
        }
        case 'new': {
          if (value.length !== 3 || typeof value[2] !== 'object' || value[2] === null
            || value[2] instanceof Array) {
            throw new ArkCompilerError("Invalid 'new'")
          }
          const descriptor = doCompile(env, value[1], outerFn, outerLoop)
          return new ArkStructLiteral(
            undefined,
            structInits(value[2] as {[key: string]: unknown}),
            descriptor,
          )
        }
        case 'invoke': {
          if (value.length < 3 || typeof value[2] !== 'string') {
            throw new ArkCompilerError("Invalid 'invoke'")
          }
          const compiledObj = doCompile(env, value[1], outerFn, outerLoop)
          const args = listToVals(env, value.slice(3))
          return new ArkInvoke(compiledObj, value[2], args)
        }
        default: {
          const compiledFn = doCompile(env, value[0], outerFn, outerLoop)
          const args = listToVals(env, value.slice(1))
          return new ArkCall(compiledFn, args)
        }
      }
    }
  }
  if (typeof value === 'object') {
    return new ArkStructLiteral(undefined, structInits(value as {[key: string]: unknown}))
  }
  throw new ArkCompilerError(`Invalid value ${value}`)
}

export function compile(expr: unknown, session?: Session): ArkExp {
  const env = session?.env ?? new Environment()
  const exp = doCompile(env, expr)
  // Ark code is already type-checked, so allow Any.
  typecheck(exp, true, undefined, session)
  if (session !== undefined) {
    session.env = keepTopLevelVars(exp, env)
  }
  return exp
}

// Compile the prelude and add its values to the globals
const prelude = expToInst(compile(preludeJson))
const preludeObj = await new ArkState(prelude).run() as ArkStruct
preludeObj.members.forEach((val, sym) => globals.set(sym, val))
