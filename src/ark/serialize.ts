// Serialize Ark code to JSON.
// © Reuben Thomas 2023-2026
// Released under the MIT license.

import {type Interval} from 'ohm-js'

import {
  type ArkVal, ArkConcreteVal, ArkOperation, ArkList, ArkMap, ArkStruct,
  ArkVoid, NativeStruct, ArkDir, ArkBytes, ArkFloatVal, ArkFloat32Val, ArkIntVal, ArkNumberVal, ArkVoidTraitType,
} from './data.js'
import {
  type ArkExp, ArkSequence,
  ArkAnd, ArkOr, ArkIf, ArkLoop, ArkBreak, ArkContinue, ArkInvoke,
  ArkSet, ArkLet, ArkCall, ArkFn, ArkGenerator, ArkReturn, ArkProperty,
  ArkLiteral, ArkListLiteral, ArkMapLiteral, ArkStructLiteral, ArkStructDecl, ArkEnumDecl, ArkIsVariant, ArkError, ArkImpl, ArkYield,
  ArkLaunch, ArkAwait, desugar,
} from './code.js'
import {shortFloat32} from './sized.js'
import {prune} from './type.js'
import {type TypeRef, TypeWriter} from './type-table.js'

// The version of the format of Ark JSON programs. Change it when a program
// written by an older version can no longer be read.
export const arkVersion = 2

// The words that start the expressions, other than calls, that are arrays.
const keywords = new Set([
  'str',
  'byte-string',
  'num',
  'float',
  'let',
  'fn',
  'gen',
  'prop',
  'set',
  'list',
  'map',
  'seq',
  'if',
  'and',
  'or',
  'loop',
  'break',
  'continue',
  'launch',
  'await',
  'return',
  'yield',
  'struct',
  'enum',
  'isvariant',
  'error',
  'impl',
  'new',
  'invoke',
  'call',
])

// Convert a value to JSON.
function valToJs(val: ArkVal): unknown {
  if (val instanceof NativeStruct) {
    return val.obj
  }
  if (val instanceof ArkDir) {
    return val.dir
  }
  if (val === ArkVoid()) {
    return null
  }
  if (val instanceof ArkBytes) {
    return ['byte-string', ...val.val]
  }
  if (val instanceof ArkNumberVal || val instanceof ArkIntVal) {
    // JSON's numbers may not be exact.
    const n = Number(val.val)
    return Number.isSafeInteger(n) && typeof val.val === 'bigint' ? n : ['num', val.val.toString()]
  }
  if (val instanceof ArkConcreteVal) {
    const rawVal: unknown = val.val
    return typeof rawVal === 'string' ? ['str', rawVal] : rawVal
  } else if (val instanceof ArkStruct) {
    return mapToObject(val.members, valToJs)
  } else if (val instanceof ArkList) {
    return ['list', ...val.list.map(valToJs)]
  } else if (val instanceof ArkMap) {
    return ['map', ...[...val.map].map(([k, v]) => [valToJs(k), valToJs(v)])]
  } else if (val instanceof ArkOperation) {
    // FIXME: Can we properly serialize a promise?
    return ['promise']
  }
  return val.toString()
}

function mapToObject<T>(map: Map<string, T>, f: (val: T) => unknown): Record<string, unknown> {
  return Object.fromEntries([...map].map(([k, v]) => [k, f(v)]))
}

export function serializeVal(val: ArkVal): string {
  return JSON.stringify(valToJs(val))
}

// The type of an expression, and, if it is known, where it starts and ends in
// the source.
type ExpInfo = [TypeRef] | [TypeRef, number, number]

export type ArkProgram = {
  ark: number
  source?: string
  types: TypeWriter['entries']
  // In the order in which the expressions start in `code'.
  exps: ExpInfo[]
  code: unknown
}

// Convert a type-checked program to JSON.
export function programToJs(program: ArkExp): ArkProgram {
  const types = new TypeWriter()
  const exps: ExpInfo[] = []
  let source: string | undefined

  const typeRef = (ty: ArkExp['type']) => types.ref(ty)

  const expInfo = (type: TypeRef, sourceLoc: Interval | undefined): ExpInfo => {
    if (sourceLoc === undefined) {
      return [type]
    }
    source ??= sourceLoc.sourceString
    return [type, sourceLoc.startIdx, sourceLoc.endIdx]
  }

  function fnParams(fn: ArkFn) {
    return [
      ...fn.params.map((p) => [p.name, typeRef(p.type)]),
      ...fn.hiddenParams.map((name) => [name, 'Any']),
    ]
  }

  function expToJs(sugar: ArkExp): unknown {
    const exp = desugar(sugar)
    exps.push(expInfo(typeRef(exp.type), exp.sourceLoc))
    if (exp.debug.name !== undefined) {
      return exp.debug.name
    } else if (exp instanceof ArkLiteral) {
      if (exp.val instanceof ArkFloatVal) {
        return ['float', exp.val.val]
      }
      if (exp.val instanceof ArkFloat32Val) {
        return ['float32', shortFloat32(exp.val.val)]
      }
      return exp.val instanceof ArkIntVal ? ['int', exp.val.typeName, exp.val.val.toString()] : valToJs(exp.val)
    } else if (exp instanceof ArkGenerator) {
      // A generator's types are those it yields and, if not Void, that it
      // is sent.
      return [
        'gen',
        fnParams(exp),
        typeRef(exp.yieldType),
        expToJs(exp.body),
        ...(prune(exp.sendType) === ArkVoidTraitType ? [] : [typeRef(exp.sendType)]),
      ]
    } else if (exp instanceof ArkFn) {
      return ['fn', fnParams(exp), typeRef(exp.returnType), expToJs(exp.body)]
    } else if (exp instanceof ArkStructLiteral) {
      return exp.descriptor === undefined
        ? mapToObject(exp.members, expToJs)
        : ['new', expToJs(exp.descriptor), mapToObject(exp.members, expToJs)]
    } else if (exp instanceof ArkImpl) {
      return ['impl', expToJs(exp.descriptor), mapToObject(exp.methods, expToJs)]
    } else if (exp instanceof ArkStructDecl) {
      return ['struct', typeRef(exp.structType), mapToObject(exp.defaults, expToJs)]
    } else if (exp instanceof ArkEnumDecl) {
      return [
        'enum',
        typeRef(exp.enumType),
        mapToObject(exp.defaults, (defaults) => mapToObject(defaults, expToJs)),
      ]
    } else if (exp instanceof ArkIsVariant) {
      return ['isvariant', expToJs(exp.exp), exp.variant]
    } else if (exp instanceof ArkError) {
      return ['error', exp.message]
    } else if (exp instanceof ArkListLiteral) {
      return ['list', ...exp.list.map(expToJs)]
    } else if (exp instanceof ArkMapLiteral) {
      return ['map', ...[...exp.map].map(([k, v]) => [expToJs(k), expToJs(v)])]
    } else if (exp instanceof ArkLet) {
      return ['let', [...exp.boundVars.map(
        (bv) => [
          bv.location.isVar ? 'var' : 'const',
          bv.location.name,
          typeRef(bv.location.type),
          expToJs(bv.init),
        ],
      )], expToJs(exp.body)]
    } else if (exp instanceof ArkCall) {
      const fn = expToJs(exp.fn)
      const call = [fn, ...exp.args.map(expToJs)]
      // A function may have the same name as a keyword.
      return keywords.has(fn as string) ? ['call', ...call] : call
    } else if (exp instanceof ArkInvoke) {
      return ['invoke', expToJs(exp.obj), exp.prop, ...[...exp.args, ...exp.typeArgs?.args.flat() ?? []].map(expToJs)]
    } else if (exp instanceof ArkSet) {
      return ['set', expToJs(exp.lexp), expToJs(exp.exp)]
    } else if (exp instanceof ArkProperty) {
      return ['prop', exp.prop, expToJs(exp.obj)]
    } else if (exp instanceof ArkSequence) {
      return ['seq', ...exp.exps.map(expToJs)]
    } else if (exp instanceof ArkIf) {
      const res = [
        'if',
        expToJs(exp.cond),
        expToJs(exp.thenExp),
      ]
      if (exp.elseExp !== undefined) {
        res.push(expToJs(exp.elseExp))
      }
      return res
    } else if (exp instanceof ArkAnd) {
      return ['and', expToJs(exp.left), expToJs(exp.right)]
    } else if (exp instanceof ArkOr) {
      return ['or', expToJs(exp.left), expToJs(exp.right)]
    } else if (exp instanceof ArkLoop) {
      return ['loop', expToJs(exp.body)]
    } else if (exp instanceof ArkBreak) {
      return ['break', expToJs(exp.exp)]
    } else if (exp instanceof ArkContinue) {
      return ['continue']
    } else if (exp instanceof ArkLaunch) {
      return ['launch', expToJs(exp.exp)]
    } else if (exp instanceof ArkAwait) {
      return ['await', expToJs(exp.exp)]
    } else if (exp instanceof ArkYield) {
      return ['yield', expToJs(exp.exp)]
    } else if (exp instanceof ArkReturn) {
      return ['return', expToJs(exp.exp)]
    }
    /* c8 ignore next 2 -- All kinds of expression are dealt with above. */
    throw new Error('unknown kind of expression')
  }

  const code = expToJs(program)
  return {
    ark: arkVersion, ...!(source === undefined) && {source}, types: types.entries, exps, code,
  }
}

export function serializeProgram(program: ArkExp): string {
  return JSON.stringify(programToJs(program))
}
