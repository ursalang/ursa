// Serialize Ark code to JSON.
// © Reuben Thomas 2023-2026
// Released under the MIT license.

import {
  type ArkVal, ArkConcreteVal, ArkOperation, ArkList, ArkMap, ArkStruct,
  ArkVoid, NativeStruct, ArkDir, ArkBytes,
  ArkVoidTraitType, ArkBooleanTraitType, ArkNumberTraitType, ArkStringTraitType, ArkBytesTraitType,
  ArkListTraitType, ArkMapTraitType, ArkStructTraitType, ArkDirTraitType,
} from './data.js'
import {
  type ArkType, ArkFnType, ArkUnknownType, ArkAnyType, ArkStructType,
  ArkInstantiatedType, ArkTraitType, ArkTypeVar,
} from './type.js'
import {
  ArkExp, ArkSequence, ArkTyped,
  ArkAnd, ArkOr, ArkIf, ArkLoop, ArkBreak, ArkContinue, ArkInvoke,
  ArkSet, ArkLet, ArkCall, ArkFn, ArkGenerator, ArkReturn, ArkProperty,
  ArkLiteral, ArkListLiteral, ArkMapLiteral, ArkStructLiteral, ArkStructDecl, ArkEnumDecl, ArkIsVariant, ArkError, ArkMatch, ArkIs, ArkTypeFn, ArkInstantiate, ArkAssociatedFn, ArkBareVariant, ArkImpl, ArkYield,
  ArkLaunch, ArkAwait,
} from './code.js'
import {debug} from './util.js'

function typeToStr(ty: ArkType): string {
  // FIXME: Generics: the type arguments are lost.
  // Type variables of polymorphic functions are erased.
  if (ty instanceof ArkTypeVar) {
    return 'Any'
  }
  if (ty instanceof ArkInstantiatedType) {
    return typeToStr(ty.baseType)
  }
  switch (ty) {
    case ArkUnknownType:
      return 'Unknown'
    case ArkAnyType:
      return 'Any'
    case ArkVoidTraitType:
      return 'Void'
    case ArkBooleanTraitType:
      return 'Bool'
    case ArkNumberTraitType:
      return 'Num'
    case ArkStringTraitType:
      return 'Str'
    case ArkBytesTraitType:
      return 'Bytes'
    case ArkListTraitType: // TODO Generics
      return 'List'
    case ArkMapTraitType: // TODO Generics
      return 'Map'
    case ArkStructTraitType:
      return 'Struct'
    case ArkDirTraitType:
      return 'Dir'
    default:
  }
  if (ty instanceof ArkFnType) {
    return 'Fn'
  } else if (ty instanceof ArkStructType || ty instanceof ArkTraitType) {
    // The type of a struct or a user-defined trait is lost.
    return 'Struct'
  }
  /* c8 ignore next 3 */
  debug(ty)
  throw new Error('unknown type')
}

export function valToJs(val: ArkVal | ArkExp) {
  function doValToJs(val: ArkVal | ArkExp): unknown {
    if (val instanceof NativeStruct) {
      return val.obj
    }
    if (val instanceof ArkDir) {
      return val.dir
    }
    if (val instanceof ArkExp && val.debug !== undefined) {
      const name = val.debug.name
      if (name !== undefined) {
        return name
      }
    }
    if (val === ArkVoid()) {
      return null
    }
    if (val instanceof ArkBytes) {
      return ['byte-string', ...val.val]
    }
    if (val instanceof ArkConcreteVal) {
      const rawVal: unknown = val.val
      if (typeof rawVal === 'string') {
        return ['str', val.val]
      }
      return val.val
    } else if (val instanceof ArkLiteral) {
      return doValToJs(val.val)
    } else if (val instanceof ArkGenerator) {
      // A generator's types are those it yields and, if not Void, that it
      // is sent.
      const sendType = typeToStr(val.sendType)
      return [
        'gen',
        [
          ...val.params.map((l) => [l.name, typeToStr(l.type)]),
          ...val.hiddenParams.map((name) => [name, 'Any']),
        ],
        typeToStr(val.yieldType),
        doValToJs(val.body),
        ...(sendType === 'Void' ? [] : [sendType]),
      ]
    } else if (val instanceof ArkFn) {
      return [
        'fn',
        [
          ...val.params.map((l) => [l.name, typeToStr(l.type)]),
          ...val.hiddenParams.map((name) => [name, 'Any']),
        ],
        typeToStr(val.returnType),
        doValToJs(val.body),
      ]
    } else if (val instanceof ArkStructLiteral) {
      const obj = {}
      for (const [k, v] of val.members) {
        (obj as {[key: string]: unknown})[k] = doValToJs(v)
      }
      return val.descriptor === undefined ? obj : ['new', doValToJs(val.descriptor), obj]
    } else if (val instanceof ArkImpl) {
      const methods = {}
      for (const [k, v] of val.methods) {
        (methods as {[key: string]: unknown})[k] = doValToJs(v)
      }
      return ['impl', doValToJs(val.descriptor), methods]
    } else if (val instanceof ArkStructDecl) {
      const defaults = {}
      for (const [k, v] of val.defaults) {
        (defaults as {[key: string]: unknown})[k] = doValToJs(v)
      }
      return ['struct', val.structType.name, [...val.structType.members.keys()], defaults]
    } else if (val instanceof ArkEnumDecl) {
      const variants = {}
      for (const [name, variant] of val.enumType.variants) {
        const defaults = {}
        for (const [k, v] of val.defaults.get(name) ?? []) {
          (defaults as {[key: string]: unknown})[k] = doValToJs(v)
        }
        (variants as {[key: string]: unknown})[name] = val.enumType.unitVariants.has(name)
          ? null
          : [[...variant.members.keys()], defaults]
      }
      return ['enum', val.enumType.name, variants]
    } else if (val instanceof ArkIsVariant) {
      return ['isvariant', doValToJs(val.exp), val.variant]
    } else if (val instanceof ArkError) {
      return ['error', val.message]
    } else if (val instanceof ArkMatch || val instanceof ArkIs || val instanceof ArkTypeFn
      || val instanceof ArkInstantiate || val instanceof ArkAssociatedFn) {
      return doValToJs(val.desugar())
    } else if (val instanceof ArkBareVariant) {
      return doValToJs(val.resolved!)
    } else if (val instanceof ArkStruct) {
      const obj = {}
      for (const [k, v] of val.members) {
        (obj as {[key: string]: unknown})[k] = doValToJs(v)
      }
      return obj
    } else if (val instanceof ArkList || val instanceof ArkListLiteral) {
      return ['list', ...val.list.map(doValToJs)]
    } else if (val instanceof ArkMap || val instanceof ArkMapLiteral) {
      const obj: unknown[] = ['map']
      for (const [k, v] of val.map) {
        obj.push([doValToJs(k), doValToJs(v)])
      }
      return obj
    } else if (val instanceof ArkLet) {
      return ['let', [...val.boundVars.map(
        (bv) => [
          bv.location.isVar ? 'var' : 'const',
          bv.location.name,
          typeToStr(bv.location.type),
          doValToJs(bv.init),
        ],
      )], doValToJs(val.body)]
    } else if (val instanceof ArkCall) {
      return [doValToJs(val.fn), ...val.args.map(doValToJs)]
    } else if (val instanceof ArkInvoke) {
      return ['invoke', doValToJs(val.obj), val.prop, ...[...val.args, ...val.typeArgs?.args.flat() ?? []].map(doValToJs)]
    } else if (val instanceof ArkSet) {
      return ['set', doValToJs(val.lexp), doValToJs(val.exp)]
    } else if (val instanceof ArkProperty) {
      return ['prop', val.prop, doValToJs(val.obj)]
    } else if (val instanceof ArkTyped) {
      return doValToJs(val.exp)
    } else if (val instanceof ArkSequence) {
      return ['seq', ...val.exps.map(doValToJs)]
    } else if (val instanceof ArkIf) {
      const res = [
        'if',
        doValToJs(val.cond),
        doValToJs(val.thenExp),
      ]
      if (val.elseExp !== undefined) {
        res.push(doValToJs(val.elseExp))
      }
      return res
    } else if (val instanceof ArkAnd) {
      return ['and', doValToJs(val.left), doValToJs(val.right)]
    } else if (val instanceof ArkOr) {
      return ['or', doValToJs(val.left), doValToJs(val.right)]
    } else if (val instanceof ArkLoop) {
      return ['loop', doValToJs(val.body)]
    } else if (val instanceof ArkBreak) {
      return ['break', doValToJs(val.exp)]
    } else if (val instanceof ArkContinue) {
      return ['continue']
    } else if (val instanceof ArkLaunch) {
      return ['launch', doValToJs(val.exp)]
    } else if (val instanceof ArkAwait) {
      return ['await', doValToJs(val.exp)]
    } else if (val instanceof ArkYield) {
      return ['yield', doValToJs(val.exp)]
    } else if (val instanceof ArkReturn) {
      return ['return', doValToJs(val.exp)]
    } else if (val instanceof ArkOperation) {
      // FIXME: Can we properly serialize a promise?
      return ['promise']
    }
    return val.toString()
  }

  return doValToJs(val)
}

export function serializeVal(val: ArkVal | ArkExp) {
  return JSON.stringify(valToJs(val))
}
