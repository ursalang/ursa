// What one line entered in interactive mode passes on to the next.
// © Reuben Thomas 2026
// Released under the MIT license.

import {ArkLet, ArkSequence, type ArkExp} from './code.js'
import {Environment, type Location} from './compiler-utils.js'
import {type ArkType, type ArkTypeVar} from './type.js'

export class Session {
  // The variables declared so far at the top level. They stay on the
  // interpreter's stack, in the same order.
  env = new Environment()

  // The types in scope, by name; undefined means just the global types.
  types: Map<string, ArkType> | undefined

  // What the type checker knows about the types of those variables: the type
  // variables of polymorphic functions, to be instantiated at each use.
  schemes = new Map<Location, Set<ArkTypeVar>>()
  polymorphic = new Set<ArkTypeVar>()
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
