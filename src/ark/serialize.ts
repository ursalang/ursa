// Serialize Ark code to JSON. The format is specified in doc/ark-json.md.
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
export const arkVersion = 3

// Convert a Float, or a Float32 as a shorter number, to the text that stands for it in a program.
function floatToText(val: number): string {
  if (Number.isNaN(val)) {
    return 'nan'
  }
  if (!Number.isFinite(val)) {
    return val < 0 ? '-infinity' : 'infinity'
  }
  return Object.is(val, -0) ? '-0' : String(val)
}

// Convert a value, such as the result of a program, to JSON.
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

  function literalToJs(val: ArkVal): unknown {
    if (val instanceof ArkFloatVal) {
      return ['num', 'Float', floatToText(val.val)]
    }
    if (val instanceof ArkFloat32Val) {
      return ['num', 'Float32', floatToText(shortFloat32(val.val))]
    }
    if (val instanceof ArkIntVal) {
      return ['num', val.typeName, val.val.toString()]
    }
    const js = valToJs(val)
    // A Num that JSON may not hold exactly.
    return val instanceof ArkNumberVal && typeof js !== 'number' ? ['num', 'Num', val.val.toString()] : js
  }

  function namedExps(exps: Map<string, ArkExp>): [string, unknown][] {
    return [...exps].map(([name, exp]) => [name, expToJs(exp)])
  }

  function expToJs(sugar: ArkExp): unknown {
    const exp = desugar(sugar)
    exps.push(expInfo(typeRef(exp.type), exp.sourceLoc))
    if (exp.debug.name !== undefined) {
      return exp.debug.name
    } else if (exp instanceof ArkLiteral) {
      return literalToJs(exp.val)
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
        ? ['trait', namedExps(exp.members)]
        : ['new', expToJs(exp.descriptor), namedExps(exp.members)]
    } else if (exp instanceof ArkImpl) {
      return ['impl', expToJs(exp.descriptor), namedExps(exp.methods)]
    } else if (exp instanceof ArkStructDecl) {
      return ['struct', typeRef(exp.structType), namedExps(exp.defaults)]
    } else if (exp instanceof ArkEnumDecl) {
      return [
        'enum',
        typeRef(exp.enumType),
        [...exp.defaults].map(([name, defaults]) => [name, namedExps(defaults)]),
      ]
    } else if (exp instanceof ArkIsVariant) {
      return ['isvariant', expToJs(exp.exp), typeRef(exp.enumType), exp.variant]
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
      return ['call', expToJs(exp.fn), ...exp.args.map(expToJs)]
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
