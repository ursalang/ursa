// What one line entered in interactive mode passes on to the next.
// © Reuben Thomas 2026
// Released under the MIT license.

import {ArkLet, ArkSequence, type ArkExp} from './code.js'
import {Environment, type Location} from './compiler-utils.js'
import {globalTypes, ProgramImpls} from './data.js'
import {
  ArkStructType, type ArkType, type ArkTypeAlias, type ArkTypeVar, type BuiltinImpls, type SavedTypeVar, undoTypeVars,
} from './type.js'

export class Session {
  // The variables declared so far at the top level. They stay on the
  // interpreter's stack, in the same order.
  env = new Environment()

  // The types in scope, by name; undefined means just the global types.
  types: Map<string, ArkType | ArkTypeAlias> | undefined

  // What the type checker knows about the types of those variables: the type
  // variables of polymorphic functions, to be instantiated at each use.
  schemes = new Map<Location, Set<ArkTypeVar>>()
  polymorphic = new Set<ArkTypeVar>()

  // The impls for built-in types, for the compiler, and for the interpreter.
  builtinImpls: BuiltinImpls = new Map()
  programImpls = new ProgramImpls()

  // The changes made to type variables since the last checkpoint. (The types of
  // some struct members are inferred from their first use.)
  trail: SavedTypeVar[] = []

  // Start a line. The function returned undoes what it declared, for use if it
  // fails or is interrupted. It does not undo the line's other effects, such as
  // assignments.
  checkpoint(): () => void {
    const {env, types, builtinImpls} = this
    const structs = this.structs().map((ty) => ({
      ty,
      methods: new Map(ty.methods),
      methodImpls: new Map(ty.methodImpls),
      functions: new Map(ty.functions),
      traits: new Map(ty.traits),
    }))
    const undoImpls = this.programImpls.checkpoint()
    this.trail = []
    return () => {
      Object.assign(this, {env, types, builtinImpls})
      for (const {ty, ...saved} of structs) {
        Object.assign(ty, saved)
      }
      undoTypeVars(this.trail)
      undoImpls()
    }
  }

  // The structs and enums that are in scope from earlier lines.
  structs(): ArkStructType[] {
    const builtinTypes = new Set(globalTypes.values())
    return [...this.types?.values() ?? []].filter(
      (ty) => ty instanceof ArkStructType && !builtinTypes.has(ty),
    ) as ArkStructType[]
  }
}

// Make the `let's at the top level of a program compiled from Ark JSON keep
// their variables, and return the environment at its end.
export function keepTopLevelVars(exp: ArkExp, env: Environment): Environment {
  if (exp instanceof ArkLet) {
    exp.keepVars = true
    return keepTopLevelVars(exp.body, env.push(exp.boundVars.map((bv) => bv.location)))
  }
  if (exp instanceof ArkSequence && exp.exps.length > 0) {
    return keepTopLevelVars(exp.exps.at(-1)!, env)
  }
  return env
}
