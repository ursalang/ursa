// Ursa compiler.
// © Reuben Thomas 2023-2025
// Released under the GPL version 3, or (at your option) any later version.

import {type Interval, type MatchResult} from 'ohm-js'

import grammar, {
  type Node, type NonterminalNode, type IterationNode, type ThisNode,
} from '../grammar/ursa.ohm-bundle.js'
import {
  debug,
} from '../ark/util.js'
import {
  type ArkVal, ArkVoid, ArkBoolean, ArkNumber, ArkString, ArkBytes,
  builtinDescriptors, ArkStructTraitType, implementableTraits, ArkVoidTraitType, associatedFnName, ArkStepType, ArkTypedId, globalTypes, globalTypeNames, stepType,
} from '../ark/data.js'
import {
  type ArkType, ArkFnType, ArkUnknownType, ArkAnyType, ArkTypeVar,
  ArkInstantiatedType, ArkTraitType, ArkStructType, ArkEnumType, Impl, type BuiltinImpls, hasTraitFunction, implsFor, boundTrait, isReified, ArkMemberType, ArkMethodType,
  isGeneric, ArkTypeAlias,
} from '../ark/type.js'
import {
  ArkBoundVar, ArkExp, ArkLvalue, ArkLiteral, ArkSequence, ArkIf, ArkLoop, ArkAnd, ArkOr,
  ArkStructLiteral, ArkImaginary, ArkStructDecl, ArkStructDefault, ArkImpl, ArkListLiteral, ArkMapLiteral,
  ArkEnumDecl, ArkVariantRef, ArkMatch, ArkMatchArm, ArkPattern, ArkIs, ArkVariantMember, ArkBareVariant,
  ArkAssociatedFn, ArkTypeArgs, ArkTypeFn, ArkInstantiate, innerFn,
  type ArkTypeScope, emptyTypeScope,
  ArkCall, ArkInvoke, ArkLet, ArkTyped, ArkFn, ArkGenerator, ArkProperty, ArkSet, ArkReturn, ArkYield,
  ArkBreak, ArkContinue, ArkAwait, ArkLaunch, ArkNamedLoc, ArkLocal,
} from '../ark/code.js'
import {
  Frame, Environment, Location,
} from '../ark/compiler-utils.js'
import {ArkCompilerError, ArkCompilerErrors} from '../ark/error.js'
import {parseExact} from '../ark/exact.js'
import {symRef, checkParamList} from '../ark/reader.js'
import {type Session} from '../ark/session.js'
import {
  expandAlias, mentionsSelf, substitute, typecheck,
} from '../ark/type-check.js'
import {complexSource} from './complex.js'

type FailedMatchResult = MatchResult & {getRightmostFailurePosition(): number}

type ParserOperations = {
  toExp(a: ParserArgs): ArkExp
  toLval(a: ParserArgs): ArkLvalue
  toDefinition(a: ParserArgs): Definition
  toKeyValue(a: ParserArgs): KeyValue
  toType(a: ParserArgs): ArkType
  toParam(a: ParserArgs): Location
  toLet(a: ParserArgs): LetBinding
}

type ParserArgs = {
  env: Environment
  outerLoop?: ArkLoop
  outerFn?: ArkFn
  inGenerator?: boolean
  // Type variables bound by the type parameters of enclosing functions.
  typeVars?: Map<string, ArkTypeVar>
  // The types in scope, by name: the global types, and the structs, enums,
  // traits and aliases declared in enclosing blocks. Undefined means just the
  // global types.
  types?: Map<string, ArkType | ArkTypeAlias>
  // The impls and traits declared in enclosing blocks, by the start of
  // their source.
  decls?: Map<number, DeclInfo>
  // Whether the type being compiled is a bound, or the trait of an impl.
  inBound?: boolean
  // Where user-defined traits are used as the types of values, which is
  // checked once their methods are declared.
  traitUses: [ArkTraitType, Interval][]
  // The type arguments of the generic types and aliases written in the
  // program, whose bounds are checked by the type checker.
  typeUses: [Map<ArkTypeVar, ArkType>, Interval][]
  // The program's impls for built-in types.
  builtinImpls: BuiltinImpls
  // Whether this is the top level of the program.
  atTop?: boolean
  // In interactive mode, the scope at the end of the top level.
  topScope?: TopScope
  // In interactive mode, the structs and enums declared by earlier lines, which
  // may have impls at the top level.
  sessionStructs?: ArkStructType[]
  // The variables of enclosing blocks that are declared after the
  // block's types and methods are created, when compiling them.
  laterLets?: Set<string>
  // Whether Any is allowed.
  relaxed?: boolean
  errors: ArkCompilerError[]
}

// What is in scope at the end of the top level of a program.
type TopScope = {
  env: Environment
  types?: Map<string, ArkType | ArkTypeAlias>
}

// Options for `compile`.
type CompileOptions = {
  // Allow types to involve Any.
  relaxed?: boolean
  // In interactive mode, what was declared by earlier lines, to which this
  // one's declarations are added.
  session?: Session
}

type ParserNode = Node<ParserOperations>
type ParserNonterminalNode = NonterminalNode<ParserOperations>
type ParserIterationNode = IterationNode<ParserOperations>
type ParserThisNode = ThisNode<{a: ParserArgs}, ParserOperations>

const semantics = grammar.createSemantics<ParserNode, ParserNonterminalNode, ParserIterationNode, ParserThisNode, ParserOperations>()

// Base class for parsing the language, extended directly by classes used
// only during parsing.
class AST {}

class Definition extends AST {
  constructor(public ident: ParserNode, public exp: ArkExp) {
    super()
  }
}

class KeyValue extends AST {
  constructor(public key: ArkExp, public exp: ArkExp) {
    super()
  }
}

class Arguments extends AST {
  constructor(public args: ArkExp[]) {
    super()
  }
}

class LetBinding extends AST {
  constructor(public boundVars: ArkBoundVar[]) {
    super()
  }
}

function symRefWithSource(env: Environment, name: string, source: Interval): ArkLvalue {
  let lval
  try {
    lval = symRef(env, name)
  } catch (error) {
    // The symbol is undefined; give the error a location.
    throw new ArkCompilerError((error as Error).message, source, {cause: error})
  }
  lval.sourceLoc = source
  return lval
}

// The type given by an optional type annotation, or a fresh type variable
// for the type checker to infer.
function maybeType(a: ParserArgs, typeAnnotation: ParserIterationNode): ArkType {
  return typeAnnotation.children.length > 0
    ? typeAnnotation.children[0].children[1].toType(a)
    : new ArkTypeVar()
}

// The type given by the annotation of a variable or expression, which may not
// be generic: a function's own type parameters make it so.
function annotatedType(a: ParserArgs, typeAnnotation: ParserNode): ArkType {
  const typeNode = typeAnnotation.children[1]
  const ty = typeNode.toType(a)
  if (ty instanceof ArkFnType && ty.typeParameters.length > 0) {
    a.errors.push(new ArkCompilerError(
      'The type of a variable or expression cannot have type parameters: give them to the function itself, as in `fn<T>(x: T): T {…}\'',
      typeNode.source,
    ))
    return ArkUnknownType
  }
  return ty
}

// The type variables for the type parameters of a declaration, if any,
// without their bounds.
function newTypeVars(typeParams: ParserIterationNode): ArkTypeVar[] {
  return (typeParams.children.at(0)?.children[1].asIteration().children ?? []).map((p) => {
    const typeVar = new ArkTypeVar(undefined, p.children[0].sourceString)
    typeVar.isRigid = true
    return typeVar
  })
}

// Add the type parameters of a declaration, if any, to the type variables in
// scope, and find their bounds.
function withTypeParams(
  a: ParserArgs,
  typeParams: ParserIterationNode,
  newVars: ArkTypeVar[] = newTypeVars(typeParams),
): ParserArgs {
  if (typeParams.children.length === 0) {
    return a
  }
  const typeVars = new Map(a.typeVars)
  const innerA = {...a, typeVars}
  const paramList = typeParams.children[0].children[1].asIteration().children
  for (const [i, p] of paramList.entries()) {
    const name = p.children[0].sourceString
    const typeVar = newVars[i]
    // A bound may refer to earlier type parameters.
    if (p.children[1].children.length > 0) {
      const boundNode = p.children[1].children[0].children[1]
      const bound = boundNode.toType({...innerA, inBound: true})
      const base = bound instanceof ArkInstantiatedType ? bound.baseType : bound
      if (base instanceof ArkTraitType) {
        typeVar.bounds = [bound]
      } else if (base !== ArkUnknownType) {
        a.errors.push(new ArkCompilerError(
          `The bound of type parameter ${name} must be a trait`,
          boundNode.source,
        ))
      }
    }
    typeVars.set(name, typeVar)
  }
  checkParamList(paramList.map((p) => p.children[0].sourceString), typeParams.source)
  return innerA
}

// The compiled type of a function. For a generator, `gen` gives the types
// of the values it yields and of the values it is sent.
type CompiledFnType = {
  type: ArkFnType
  gen?: {yieldType: ArkType, sendType: ArkType}
}

// Compile the type of a function or generator. A generator's annotation is
// its full result type, Step<T, R>, or R, which is short for
// Step<Void, R>. Without an annotation, T and R are inferred.
function compileFnType(
  a: ParserArgs,
  fn: ParserNode,
  typeParams: ParserIterationNode,
  params: ParserNode,
  typeAnnotation: ParserIterationNode,
): CompiledFnType {
  const parsedParams = params.asIteration().children.map((p) => p.toParam(a))
  checkParamList(parsedParams.map((p) => p.name), params.source)
  const annotatedType = maybeType(a, typeAnnotation)
  const typeVars = typeParams.children.length === 0
    ? []
    : typeParams.children[0].children[1].asIteration().children.map(
      (p) => a.typeVars!.get(p.children[0].sourceString)!,
    )
  if (fn.ctorName !== 'gen') {
    return {type: new ArkFnType(parsedParams, annotatedType, typeVars)}
  }
  let sendType: ArkType
  let yieldType: ArkType
  if (typeAnnotation.children.length === 0) {
    sendType = new ArkTypeVar()
    yieldType = annotatedType
  } else if (annotatedType instanceof ArkInstantiatedType && annotatedType.baseType === ArkStepType) {
    [sendType, yieldType] = annotatedType.typeArguments.values()
  } else {
    sendType = ArkVoidTraitType
    yieldType = annotatedType
  }
  return {
    type: new ArkFnType(parsedParams, stepType(sendType, yieldType), typeVars),
    gen: {yieldType, sendType},
  }
}

// Make the code of a function or generator of the given type, with an
// empty body.
function makeFn(fnType: CompiledFnType, source: Interval): ArkFn {
  const params = fnType.type.params!
  return fnType.gen === undefined
    ? new ArkFn(params, fnType.type.returnType, [], new ArkExp(), source)
    : new ArkGenerator(params, fnType.gen.yieldType, fnType.gen.sendType, [], new ArkExp(), source)
}

function maybeVal(a: ParserArgs, exp: ParserIterationNode): ArkExp {
  return exp.children.length > 0
    ? exp.children[0].toExp(a)
    : new ArkLiteral(ArkVoid())
}

// The user-defined types in a type environment, cached so that the
// property accesses and method invocations in a scope share one object.
const typeScopes = new WeakMap<Map<string, ArkType | ArkTypeAlias>, ArkTypeScope>()

function typeScope(a: ParserArgs): ArkTypeScope {
  if (a.types === undefined) {
    return emptyTypeScope
  }
  const cached = typeScopes.get(a.types)
  if (cached !== undefined) {
    return cached
  }
  const types = [...new Set(a.types.values())]
  const scope: ArkTypeScope = {
    structs: types.filter((ty): ty is ArkStructType => ty instanceof ArkStructType),
    traits: types.filter(
      (ty): ty is ArkTraitType => ty instanceof ArkTraitType && !builtinTypes.has(ty),
    ),
  }
  typeScopes.set(a.types, scope)
  return scope
}

const builtinTypes = new Set(globalTypes.values())

function makeProperty(
  a: ParserArgs,
  exp: ParserNode,
  object: ParserNonterminalNode,
  property: ParserNode,
) {
  return new ArkProperty(object.toExp(a), property.sourceString, exp.source, typeScope(a))
}

// The name of the location that holds a struct's descriptor. It cannot
// clash with the name of a variable.
function descriptorName(structName: string): string {
  return `$${structName}`
}

// Give the type variables in a struct member's type, which have no level,
// level 0, so that they are never generalized: a struct's members are
// monomorphic.
function makeMonomorphic(ty: ArkType) {
  if (ty instanceof ArkTypeVar) {
    ty.level ??= 0
    ty.bounds.forEach(makeMonomorphic)
  } else if (ty instanceof ArkFnType) {
    ty.params?.forEach((p) => makeMonomorphic(p.type))
    makeMonomorphic(ty.returnType)
  } else if (ty instanceof ArkInstantiatedType) {
    ty.typeArguments.forEach(makeMonomorphic)
  }
}

// The name of the variable that holds a type argument.
function typeArgName(typeParam: string): string {
  return `$type_${typeParam}`
}

// The names of those type parameters that are passed as hidden arguments:
// see ArkTypeFn.
function reifiedParams(typeParams: ArkTypeVar[]): string[] {
  return typeParams.filter(isReified).map((p) => p.name!)
}

// The locations of the hidden arguments for type parameters.
function typeArgLocations(names: string[]): Location[] {
  return names.map((name) => new Location(typeArgName(name), ArkStructTraitType, false))
}

// Compile a function in the scope of the hidden arguments, if there are
// any, for its type parameters, or those of the impl or trait that it is in.
function withTypeArgs(
  env: Environment,
  names: string[],
  source: Interval | undefined,
  compileFn: (env: Environment) => ArkExp,
): ArkExp {
  if (names.length === 0) {
    return compileFn(env)
  }
  const innerEnv = env.pushFrame(new Frame(typeArgLocations(names), []))
  const fn = compileFn(innerEnv)
  const capturedVars = innerEnv.top().captures.map((c) => symRef(env, c.name) as ArkNamedLoc)
  return new ArkTypeFn(names.map(typeArgName), capturedVars, fn, source)
}

// The type arguments for a use of a generic function, which the type checker
// finds, given the types whose associated functions can be used here.
function makeTypeArgs(a: ParserArgs, source: Interval): ArkTypeArgs {
  const values = new Map<ArkType, ArkExp>()
  const addValue = (ty: ArkType, name: string) => {
    try {
      values.set(ty, symRefWithSource(a.env, name, source))
    } catch {
      // The type is declared later in its block, or, for a type parameter,
      // is not known when the program runs.
    }
  }
  for (const [name, ty] of [...a.types ?? [], ...a.typeVars ?? []]) {
    if (ty instanceof ArkTypeAlias) {
      continue
    }
    const base = ty instanceof ArkInstantiatedType ? ty.baseType : ty
    if (base instanceof ArkTypeVar) {
      if (isReified(base)) {
        addValue(base, typeArgName(name))
      }
    } else if (hasTraitFunction(base, a.builtinImpls)) {
      addValue(base, descriptorName((base as ArkStructType | ArkTraitType).name))
    }
  }
  return new ArkTypeArgs(values, source)
}

// Whether an expression is a function with type parameters that are passed
// as hidden arguments.
function isTypeFn(a: ParserArgs, exp: ParserNode): boolean {
  let node = exp
  while (node.ctorName !== 'Fn') {
    if (node.ctorName === 'PrimaryExp_paren') {
      node = node.children[1]
    } else if (node.children.length === 1) {
      node = node.children[0]
    } else {
      return false
    }
  }
  const typeParams = node.children[0].children[1]
  return typeParams.children.length > 0
    && typeParams.children[0].children[1].asIteration().children.some((p) => {
      const bound = /^\w+/.exec(p.children[1].children.at(0)?.children[1].sourceString ?? '')
      const boundType = bound === null ? undefined : lookupType(a, bound[0])
      const trait = boundType === undefined ? undefined : boundTrait(boundType)
      return trait !== undefined && trait.allFunctions().size > 0
    })
}

// The immutable variables bound to functions with type parameters that are
// passed as hidden arguments, and the functions' type parameters (which are
// added once the functions are compiled).
const typeFnLocations = new WeakMap<Location, ArkTypeVar[]>()

// A method of an impl or trait, whose type is known before its body is
// compiled.
type MethodInfo = {
  node: ParserNode
  name: string
  fn: ArkFn
  // Whether it has a `self` parameter; if not, it is an associated function.
  hasSelf: boolean
  // The type variables in scope in its body.
  typeVars?: Map<string, ArkTypeVar>
}

// An impl or trait, declared before the block containing it is compiled.
type DeclInfo = {
  // For an impl, the struct it is for; for a trait, the trait.
  type: ArkStructType | ArkTraitType
  // For an impl, the type of Self.
  selfType?: ArkType
  // For an impl, its type parameters, in the order of the struct's.
  typeParameters: ArkTypeVar[]
  // For an impl of a trait, the trait.
  trait?: ArkTraitType
  // The arguments with which to compile the methods' bodies, in which Self
  // is defined.
  a: ParserArgs
  methods: MethodInfo[]
}

// The kind of a struct type, for error messages.
function structKind(ty: ArkStructType | ArkTraitType): string {
  if (ty instanceof ArkTraitType) {
    return 'Type'
  }
  return ty instanceof ArkEnumType ? 'Enum' : 'Struct'
}

// Whether a type is a trait declared by the program.
function isUserTrait(ty: ArkType): ty is ArkTraitType {
  return ty instanceof ArkTraitType && !builtinTypes.has(ty)
}

// Whether a type is a trait that may be implemented by an impl.
function isImplementable(ty: ArkType): ty is ArkTraitType {
  return implementableTraits.has(ty) || isUserTrait(ty)
}

// Report a method that would override `==' or `!=' without implementing Eq.
function checkNotEquality(a: ParserArgs, ident: ParserNode, hint: string) {
  if (['equals', 'notEquals'].includes(ident.sourceString)) {
    a.errors.push(new ArkCompilerError(`Method \`${ident.sourceString}' is reserved for \`==' and \`!=': ${hint}`, ident.source))
  }
}

// Whether some type in scope has a method of the given name with type
// parameters that are passed as hidden arguments.
function mayPassTypeArgs(a: ParserArgs, name: string): boolean {
  const {structs, traits} = typeScope(a)
  return [...structs, ...traits].some(
    (ty) => ty.methods.get(name)?.type.typeParameters.some(isReified),
  )
}

// Compile an invocation of a method. `!=' is always the negation of `==',
// so that a type need only define the latter.
function makeInvoke(
  obj: ArkExp,
  prop: string,
  args: ArkExp[],
  sourceLoc: Interval,
  scope?: ArkTypeScope,
): ArkInvoke {
  return prop === 'notEquals'
    ? new ArkInvoke(new ArkInvoke(obj, 'equals', args, sourceLoc, scope), 'not', [], sourceLoc)
    : new ArkInvoke(obj, prop, args, sourceLoc, scope)
}

// Compile the signature of a method, given the type of `self`. The body
// is compiled later; the method's closure is returned with an empty body.
// Without a `self' parameter, it is an associated function.
function declareMethod(a: ParserArgs, method: ParserNode, selfType: ArkType): MethodInfo {
  const [_pub, ident, _colon, fnTypeNode] = method.children
  const [fnKeyword, typeParams, _open, params, _maybeComma, _close, typeAnnotation] = fnTypeNode.children
  const name = ident.sourceString
  const innerA = withTypeParams(a, typeParams)
  const fnType = compileFnType(innerA, fnKeyword, typeParams, params, typeAnnotation)
  const paramNodes = params.asIteration().children
  const hasSelf = paramNodes.length > 0 && paramNodes[0].children[0].sourceString === 'self'
  if (hasSelf && paramNodes[0].children[1].children.length === 0) {
    // An unannotated `self` has type Self.
    fnType.type.params![0].type = selfType
  }
  const fn = makeFn(fnType, method.source)
  fn.type.typeParameters = fnType.type.typeParameters
  makeMonomorphic(fn.type)
  return {
    node: method, name, fn, hasSelf, typeVars: innerA.typeVars,
  }
}

// Whether a method's declaration has a body.
function hasBody(method: ParserNode): boolean {
  const body = method.children[4]
  return body.ctorName === 'Block' || body.children.length > 0
}

// The body of a method's declaration.
function methodBody(method: ParserNode): ParserNode {
  const body = method.children[4]
  return body.ctorName === 'Block' ? body : body.children[0]
}

// Declare a trait's super-traits and methods. Self in the trait is a type
// variable bounded by the trait, which is replaced by the receiver's type
// when a method is used. Default methods' bodies are checked once, with
// Self standing for any type that implements the trait.
function declareTrait(a: ParserArgs, decl: ParserNode, trait: ArkTraitType) {
  const [_trait, _ident, _typeParams, superTraits, _open, methods] = decl.children
  if (superTraits.children.length > 0) {
    for (const node of superTraits.children[0].children[1].asIteration().children) {
      const superTrait = node.toType({...a, inBound: true})
      if (isImplementable(superTrait)) {
        trait.superTraits.add(superTrait)
      } else if (superTrait !== ArkUnknownType) {
        a.errors.push(new ArkCompilerError(`${node.sourceString} is not a user-defined trait`, node.source))
      }
    }
  }
  const selfVar = new ArkTypeVar(0, 'Self')
  selfVar.bounds = [isGeneric(trait) ? new ArkInstantiatedType(trait, trait.typeParameters) : trait]
  selfVar.isSelf = true
  selfVar.isRigid = true
  const types = new Map(a.types)
  types.set('Self', selfVar)
  const traitA = {...a, types, typeVars: declTypeVars.get(trait)}
  const infos: MethodInfo[] = []
  for (const method of methods.asIteration().children) {
    const info = declareMethod(traitA, method, selfVar)
    checkNotEquality(a, method.children[1], 'use the trait Eq')
    if (trait.methods.has(info.name) || trait.functions.has(info.name)) {
      a.errors.push(new ArkCompilerError(`Duplicate method \`${info.name}' in trait ${trait.name}`, method.children[1].source))
    }
    if (info.hasSelf) {
      trait.methods.set(info.name, new ArkMethodType(info.fn.type, method.children[0].children.length > 0))
    } else {
      trait.functions.set(info.name, info.fn.type)
    }
    if (hasBody(method)) {
      infos.push(info)
    }
  }
  a.decls!.set(decl.source.startIdx, {
    type: trait, typeParameters: [], a: traitA, methods: infos,
  })
}

// Report a method or associated function name that a type would get from
// two places.
function checkMethodClash(a: ParserArgs, structType: ArkStructType | ArkTraitType, name: string, source: Interval, trait?: ArkTraitType) {
  const traits = [...implsFor(structType, a.builtinImpls).keys()].filter(
    (t) => t !== trait && (t.methods.has(name) || t.functions.has(name)),
  )
  const isInherent = structType.methods.has(name)
    || (structType instanceof ArkStructType && structType.functions.has(name))
  if ((trait !== undefined && isInherent) || traits.length > 0) {
    a.errors.push(new ArkCompilerError(`${structKind(structType)} ${structType.name} already has a method \`${name}'`, source))
  }
}

// Report an associated function with the same name as a variant.
function checkVariantClash(a: ParserArgs, ty: ArkType, name: string, source: Interval) {
  if (ty instanceof ArkEnumType && ty.variants.has(name)) {
    a.errors.push(new ArkCompilerError(`Enum ${ty.name} already has a variant \`${name}'`, source))
  }
}

// Declare an impl: compile the signatures of its methods, and add them, or
// its trait, to its struct's type.
function declareImpl(
  a: ParserArgs,
  impl: ParserNode,
  blockStructs: Set<ArkStructType>,
  block: Interval,
) {
  const [_impl, typeParams, target, forClause, _open, methods] = impl.children
  const structNode = forClause.children.length > 0 ? forClause.children[0].children[1] : target
  const structType = (a.types ?? globalTypeNames).get(structNode.children[0].sourceString)
  if (structType === undefined) {
    structNode.toType(a) // Report the bad type.
    return
  }
  if (structType instanceof ArkTypeAlias) {
    a.errors.push(new ArkCompilerError(`An impl cannot be for a type alias: write it for the type that ${structType.name} stands for`, structNode.source))
    return
  }
  const isBuiltin = builtinDescriptors.has(structType)
  if (!(structType instanceof ArkStructType || (structType instanceof ArkTraitType && isBuiltin))) {
    a.errors.push(new ArkCompilerError(`Only structs, enums and some built-in types may have impls, not ${structNode.children[0].sourceString}`, structNode.source))
    return
  }
  // An impl runs where it is, so it must be in the struct's block, for the
  // struct's methods to exist wherever the struct is used after it.
  // An impl for a built-in type is for the whole program.
  if (isBuiltin) {
    if (forClause.children.length === 0) {
      a.errors.push(new ArkCompilerError(`An impl for the built-in type ${structType.name} must be of a trait`, structNode.source))
      return
    }
    if (!a.atTop) {
      a.errors.push(new ArkCompilerError(`An impl for the built-in type ${structType.name} must be at the top level of the program`, structNode.source))
      return
    }
  } else if (!blockStructs.has(structType as ArkStructType)) {
    a.errors.push(new ArkCompilerError(`An impl for ${structType.name} must be in the same block as its declaration`, structNode.source))
    return
  }
  // The impl's type parameters stand for the struct's: `impl<T> Box<T>`.
  const implParams = typeParams.children.length > 0
    ? typeParams.children[0].children[1].asIteration().children
    : []
  const structArgs = structNode.children[1].children.length > 0
    ? structNode.children[1].children[0].children[1].asIteration().children
    : []
  const argNames = structArgs.map((arg) => arg.sourceString)
  const paramNames = implParams.map((p) => p.children[0].sourceString)
  if (structArgs.length !== structType.typeParameters.length
    || argNames.some((name, i) => argNames.indexOf(name) !== i || !paramNames.includes(name))
    || paramNames.some((name) => !argNames.includes(name))) {
    const params = structType.typeParameters.map((p) => p.name!).join(', ')
    a.errors.push(new ArkCompilerError(
      structType.typeParameters.length === 0
        ? `${structKind(structType)} ${structType.name} is not generic`
        : `An impl for ${structType.name} must be for all its instances, as in impl<${params}> ${structType.name}<${params}>`,
      structNode.source,
    ))
    return
  }
  const paramA = withTypeParams(a, typeParams)
  const implTypeParams = argNames.map((name) => paramA.typeVars!.get(name)!)
  // The bounds of the struct's type parameters hold for any instance of it.
  const structEnv = new Map(structType.typeParameters.map((p, i) => [p, implTypeParams[i]]))
  structType.typeParameters.forEach((p, i) => {
    implTypeParams[i].bounds.push(...p.bounds.map((b) => substitute(b, structEnv)))
  })
  const selfType = isGeneric(structType)
    ? new ArkInstantiatedType(structType, implTypeParams)
    : structType
  const types = new Map(a.types)
  types.set('Self', selfType)
  const implA = {...paramA, types}
  let trait: ArkTraitType | undefined
  let traitArgs: ArkType[] | undefined
  if (forClause.children.length > 0) {
    const traitType = target.toType({...implA, inBound: true})
    const base = traitType instanceof ArkInstantiatedType ? traitType.baseType : traitType
    if (!isImplementable(base)) {
      if (traitType !== ArkUnknownType) {
        a.errors.push(new ArkCompilerError(`${target.sourceString} is not a user-defined trait`, target.source))
      }
      return
    }
    trait = base
    if (traitType instanceof ArkInstantiatedType) {
      traitArgs = [...traitType.typeArguments.values()]
    }
  }
  const implInfo = new Impl(impl.source, block, implTypeParams, traitArgs)
  const infos = methods.asIteration().children.map((m) => declareMethod(implA, m, selfType))
  const names = new Set<string>()
  for (const info of infos) {
    const source = info.node.children[1].source
    if (names.has(info.name)) {
      a.errors.push(new ArkCompilerError(`Duplicate method \`${info.name}' in impl`, source))
      continue
    }
    names.add(info.name)
    if (trait === undefined) {
      // An impl for a built-in type is of a trait, so this one is for a struct.
      const struct = structType as ArkStructType
      checkNotEquality(a, info.node.children[1], `implement Eq instead, as in impl Eq for ${struct.name}`)
      if (struct.methods.has(info.name) || struct.functions.has(info.name)) {
        a.errors.push(new ArkCompilerError(`Duplicate method \`${info.name}' for ${structKind(struct).toLowerCase()} ${struct.name}`, source))
      }
      if (!info.hasSelf) {
        checkVariantClash(a, struct, info.name, source)
        checkMethodClash(a, struct, info.name, source)
        struct.functions.set(info.name, {type: info.fn.type, impl: implInfo})
        continue
      }
      checkMethodClash(a, struct, info.name, source)
      struct.methods.set(info.name, new ArkMethodType(info.fn.type, info.node.children[0].children.length > 0))
      struct.methodImpls.set(info.name, implInfo)
    } else if (!trait.methods.has(info.name) && !trait.functions.has(info.name)) {
      a.errors.push(new ArkCompilerError(`Method \`${info.name}' is not in trait ${trait.name}`, source))
    } else if (info.hasSelf !== trait.methods.has(info.name)) {
      a.errors.push(new ArkCompilerError(info.hasSelf
        ? `\`${info.name}' must not have a \`self' parameter, as in trait ${trait.name}`
        : `The first parameter of method \`${info.name}' must be \`self', as in trait ${trait.name}`, source))
    }
  }
  if (trait !== undefined) {
    const impls = implsFor(structType, a.builtinImpls)
    if (impls.has(trait) || (structType instanceof ArkTraitType && structType.superTraits.has(trait))) {
      a.errors.push(new ArkCompilerError(`${structKind(structType)} ${structType.name} already implements ${trait.name}`, target.source))
      return
    }
    for (const name of [...trait.methods.keys(), ...trait.functions.keys()]) {
      checkMethodClash(a, structType, name, target.source, trait)
    }
    for (const name of trait.functions.keys()) {
      checkVariantClash(a, structType, name, target.source)
    }
    if (isBuiltin) {
      a.builtinImpls.set(structType, new Map([...impls, [trait, implInfo]]))
    } else {
      impls.set(trait, implInfo)
    }
  }
  a.decls!.set(impl.source.startIdx, {
    type: structType, selfType, typeParameters: implTypeParams, trait, a: implA, methods: infos,
  })
}

// Check that each trait impl in a block implements every method of the
// trait that has no default, and that its struct implements the trait's
// super-traits.
function checkTraitImpls(a: ParserArgs, impls: ParserNode[]) {
  for (const impl of impls) {
    const info = a.decls!.get(impl.source.startIdx)
    if (info?.trait === undefined) {
      continue
    }
    const {trait} = info
    const structType = info.type
    const given = new Set(info.methods.map((m) => m.name))
    const defaults = traitDefaults(trait)
    const missing = [...trait.methods.keys(), ...trait.functions.keys()].filter((m) => !given.has(m) && !defaults.has(m))
    if (missing.length > 0) {
      a.errors.push(new ArkCompilerError(`Missing method${missing.length > 1 ? 's' : ''} of trait ${trait.name}: ${missing.map((m) => `\`${m}'`).join(', ')}`, impl.source))
    }
    for (const superTrait of trait.superTraits) {
      if (isImplementable(superTrait) && !implsFor(structType, a.builtinImpls).has(superTrait)) {
        a.errors.push(new ArkCompilerError(`Implementing ${trait.name} for ${structType.name} requires an impl of ${superTrait.name}`, impl.source))
      }
    }
  }
}

// The type variables in scope in a struct or trait declaration: those of
// the enclosing functions, and the declaration's type parameters.
const declTypeVars = new WeakMap<ArkStructType | ArkTraitType, Map<string, ArkTypeVar> | undefined>()

// Why a trait cannot be the type of a value, if it cannot. The type that
// implements the trait is not known from the value's type, so methods may use
// Self only as the type of `self'; and a method with type parameters could
// not be given with its type.
function whyNotValueType(trait: ArkTraitType): string | undefined {
  if (trait.functions.size > 0) {
    return `its function \`${trait.functions.keys().next().value!}' has no \`self'`
  }
  for (const [name, {type}] of trait.methods) {
    if (type.typeParameters.length > 0) {
      return `its method \`${name}' has type parameters`
    }
    if ([...type.params!.slice(1).map((p) => p.type), type.returnType].some(mentionsSelf)) {
      return `its method \`${name}' uses Self`
    }
  }
  for (const superTrait of trait.superTraits) {
    const reason = whyNotValueType(superTrait)
    if (reason !== undefined) {
      return reason
    }
  }
  return undefined
}

// Check that the traits used as types of values may be.
function checkTraitUses(a: ParserArgs) {
  for (const [trait, source] of a.traitUses) {
    const reason = whyNotValueType(trait)
    if (reason !== undefined) {
      a.errors.push(new ArkCompilerError(
        `Trait ${trait.name} cannot be used as a type, as ${reason}; use a type parameter bounded by it, as in fn<T: ${trait.name}>(x: T)`,
        source,
      ))
    }
  }
}

// The names of the default methods of a trait.
const traitDefaultNames = new WeakMap<ArkTraitType, Set<string>>()

function traitDefaults(trait: ArkTraitType): Set<string> {
  return traitDefaultNames.get(trait) ?? new Set()
}

// Whether a trait's default methods are passed Self as a hidden argument, by
// the trait's impls.
function passesSelf(trait: ArkTraitType): boolean {
  return trait.allFunctions().size > 0
}

// The default methods of a trait that use the associated functions of Self.
const selfDefaults = new WeakMap<ArkTraitType, Set<string>>()

// Compile the bodies of the methods of an impl or trait. `typeArgs' gives the
// names of the type parameters that are passed as hidden arguments to its
// associated functions; for a trait, `Self' is passed to all its methods.
function compileMethods(a: ParserArgs, info: DeclInfo, typeArgs: string[]): Map<string, ArkExp> {
  const methods = new Map<string, ArkExp>()
  const isTrait = info.trait === undefined && isUserTrait(info.type)
  for (const {node, name, fn, hasSelf, typeVars} of info.methods) {
    const ownTypeArgs = reifiedParams(fn.type.typeParameters)
    const compileBody = (env: Environment) => {
      if (hasSelf) {
        fn.hiddenParams = ownTypeArgs.map(typeArgName)
      }
      const params = fn.params.map((p) => new Location(p.name, p.type, false))
      const innerEnv = env.pushFrame(
        new Frame([...params, ...(hasSelf ? typeArgLocations(ownTypeArgs) : [])], [], name),
      )
      fn.body = methodBody(node).toExp({
        ...info.a,
        atTop: false,
        topScope: undefined,
        typeVars,
        env: innerEnv,
        outerLoop: undefined,
        outerFn: fn,
        inGenerator: fn instanceof ArkGenerator,
        decls: a.decls,
        laterLets: a.laterLets,
      })
      fn.capturedVars = innerEnv.top().captures.map(
        (c) => symRef(env, c.name) as ArkNamedLoc,
      )
      return fn
    }
    methods.set(hasSelf ? name : associatedFnName(name), withTypeArgs(
      a.env,
      isTrait || !hasSelf ? typeArgs : [],
      node.source,
      (env) => withTypeArgs(env, hasSelf ? [] : ownTypeArgs, node.source, compileBody),
    ))
  }
  return methods
}

// Compile an impl, which has already been declared by `declareTypes`, to
// code that adds its methods to its struct's descriptor. A trait's default
// methods that the impl does not give are taken from the trait's
// descriptor.
function compileImpl(a: ParserArgs, impl: ParserNode): ArkExp {
  const info = a.decls?.get(impl.source.startIdx)
  if (info === undefined) {
    return new ArkLiteral(ArkVoid()) // An error has been reported.
  }
  const structType = info.type
  const {trait} = info
  const typeArgs = reifiedParams(info.typeParameters)
  const methods = compileMethods(a, info, typeArgs)
  const forClause = impl.children[3]
  const structNode = forClause.children.length > 0 ? forClause.children[0].children[1] : impl.children[2]
  const descriptor = descriptorRef(a, structType, structNode.source)
  const impls = implsFor(structType, a.builtinImpls)
  if (trait !== undefined) {
    const traitNode = impl.children[2]
    for (const name of traitDefaults(trait)) {
      const isFunction = trait.functions.has(name)
      const key = isFunction ? associatedFnName(name) : name
      if (methods.has(key)) {
        continue
      }
      // FIXME: pass a value for Self that has the type arguments.
      if (selfDefaults.get(trait)?.has(name)
        && [...impls.values()].flatMap((i) => reifiedParams(i.typeParameters)).length > 0) {
        a.errors.push(new ArkCompilerError(
          `This impl must give \`${name}', as its default uses functions of Self, which depend on the type parameters of ${structType.name}`,
          traitNode.source,
        ))
      }
      methods.set(key, withTypeArgs(a.env, isFunction ? typeArgs : [], undefined, (env) => {
        const innerA = {...a, env}
        const method = new ArkProperty(descriptorRef(innerA, trait, traitNode.source), key)
        return passesSelf(trait)
          ? new ArkCall(method, [descriptorRef(innerA, structType, structNode.source)])
          : method
      }))
    }
  }
  return new ArkImpl(descriptor, methods, impl.source, info.selfType, trait, trait && impls.get(trait)?.traitArgs)
}

// Compile a trait declaration to a let-binding of its descriptor: a struct
// whose members are its default methods' closures.
function compileTraitDecl(a: ParserArgs, decl: ParserNode): LetBinding {
  const info = a.decls?.get(decl.source.startIdx)
  const name = decl.children[1].sourceString
  const location = new Location(descriptorName(name), new ArkTypeVar(), false)
  const innerA = {...a, env: a.env.push([location])}
  let defaults = new Map<string, ArkExp>()
  if (info !== undefined) {
    const trait = info.type as ArkTraitType
    defaults = compileMethods(innerA, info, passesSelf(trait) ? ['Self'] : [])
    const usesSelf = (exp: ArkExp) => exp instanceof ArkTypeFn
      && (exp.fn as ArkFn | ArkTypeFn).capturedVars.some((v) => v.location.name === typeArgName('Self'))
    selfDefaults.set(trait, new Set(
      info.methods.map((m) => m.name).filter((m) => usesSelf(defaults.get(m) ?? defaults.get(associatedFnName(m))!)),
    ))
  }
  return new LetBinding([new ArkBoundVar(
    location,
    a.env.top().locals.length,
    new ArkStructLiteral(undefined, defaults, undefined, decl.source),
  )])
}

function typeKind(ty: ArkStructType | ArkTraitType): string {
  return ty instanceof ArkStructType ? structKind(ty) : 'Trait'
}

// A reference to the descriptor of a struct or trait.
function descriptorRef(a: ParserArgs, ty: ArkStructType | ArkTraitType, source: Interval): ArkExp {
  const {name} = ty
  // An alias may name a type that is hidden by another of the same name, whose
  // descriptor would be found instead.
  const named = (a.types ?? globalTypeNames).get(name)
  if (named !== ty && (named instanceof ArkStructType || named instanceof ArkTraitType)) {
    a.errors.push(new ArkCompilerError(`${typeKind(ty)} ${name} cannot be used here: it is hidden by another type named ${name}`, source))
    return new ArkLiteral(ArkVoid())
  }
  try {
    return symRefWithSource(a.env, descriptorName(name), source)
  } catch {
    a.errors.push(new ArkCompilerError(`${typeKind(ty)} ${name} used before its declaration`, source))
    return new ArkLiteral(ArkVoid())
  }
}

// The names declared by `let`s, `var`s and `use`s, which are not in scope
// in struct and trait declarations and impls that come before them.
function blockLetNames(statements: ParserNode[]): Set<string> {
  const names = new Set<string>()
  for (const s of statements) {
    const statement = s.children[0]
    if (statement.ctorName === 'Lets') {
      for (const letNode of statement.children[0].asIteration().children) {
        names.add(letNode.children[1].sourceString)
      }
    } else if (statement.ctorName === 'Use') {
      const path = statement.children[1].asIteration().children
      names.add(path.at(-1)!.sourceString)
    }
  }
  return names
}

// A reference to a variable, with a helpful error if it is a variable
// declared later in a block, used in a struct, trait or impl.
function varRef(a: ParserArgs, name: string, source: Interval): ArkLvalue {
  try {
    return symRefWithSource(a.env, name, source)
  } catch (error) {
    if (error instanceof ArkCompilerError && a.laterLets?.has(name)) {
      throw new ArkCompilerError(
        `\`${name}' is not available here: it is declared later in the block`,
        source,
      )
    }
    throw error
  }
}

// Declare the members of a struct or variant.
function declareMembers(a: ParserArgs, members: ParserNode, structType: ArkStructType, kind: string) {
  for (const member of members.asIteration().children) {
    const [isVar, ident, typeAnnotation, initializer] = member.children
    const name = ident.sourceString
    if (structType.members.has(name)) {
      a.errors.push(new ArkCompilerError(`Duplicate member \`${name}' in ${kind} ${structType.name}`, ident.source))
    }
    // Enums are immutable.
    if (kind === 'variant' && isVar.children.length > 0) {
      a.errors.push(new ArkCompilerError(`Member \`${name}' of variant ${structType.name} cannot be 'var'`, member.source))
    }
    // A member with neither a type annotation nor a default has a type
    // inferred from its uses.
    const ty = maybeType(a, typeAnnotation)
    makeMonomorphic(ty)
    structType.members.set(name, new ArkMemberType(
      ty,
      kind === 'struct' && isVar.children.length > 0,
      initializer.children.length > 0,
    ))
  }
}

// Make a type alias from its declaration.
function makeAlias(a: ParserArgs, decl: ParserNode): ArkTypeAlias {
  const [_typealias, ident, typeParams, _eq, typeNode] = decl.children
  const typeVars = newTypeVars(typeParams)
  return new ArkTypeAlias(ident.sourceString, typeVars, () => typeNode.toType({
    ...withTypeParams(a, typeParams, typeVars),
    // If the alias is of a trait, what matters is where the alias is used.
    inBound: typeNode.children[0].ctorName === 'NamedType',
  }))
}

// Declare the structs, enums, traits, type aliases and impls declared in a
// block, so that they are in scope in the whole block, whatever the order of
// the declarations; this allows recursive and mutually recursive structs.
function declareTypes(a: ParserArgs, exps: ParserNode[], block: Interval): ParserArgs {
  const statements = exps.map((e) => e.children[0])
  const structDecls = statements.filter((e) => e.ctorName === 'StructDecl')
  const enumDecls = statements.filter((e) => e.ctorName === 'EnumDecl')
  const traitDecls = statements.filter((e) => e.ctorName === 'TraitDecl')
  const aliasDecls = statements.filter((e) => e.ctorName === 'TypeAlias')
  const implDecls = statements.filter((e) => e.ctorName === 'Implementation')
  if (structDecls.length === 0 && enumDecls.length === 0 && traitDecls.length === 0
    && aliasDecls.length === 0 && implDecls.length === 0) {
    return a
  }
  const types = new Map(a.types ?? globalTypeNames)
  const innerA = {...a, types, decls: new Map(a.decls)}
  const names = new Set<string>()
  const declare = <T extends ArkStructType | ArkTraitType | ArkTypeAlias>(decl: ParserNode, kind: string, ty: T): T => {
    const ident = decl.children[1]
    const name = ident.sourceString
    if (names.has(name)) {
      a.errors.push(new ArkCompilerError(`Duplicate ${kind} ${name} in block`, ident.source))
    }
    names.add(name)
    types.set(name, ty)
    return ty
  }
  const structs: [ParserNode, ArkStructType][] = structDecls.map(
    (decl) => [decl, declare(decl, 'struct', new ArkStructType(decl.children[1].sourceString, new Map()))],
  )
  const enums: [ParserNode, ArkEnumType][] = enumDecls.map(
    (decl) => [decl, declare(decl, 'enum', new ArkEnumType(decl.children[1].sourceString))],
  )
  const traits: [ParserNode, ArkTraitType][] = traitDecls.map(
    (decl) => [decl, declare(decl, 'trait', new ArkTraitType(decl.children[1].sourceString))],
  )
  const aliases = aliasDecls.map((decl) => declare(decl, 'type alias', makeAlias(innerA, decl)))
  // Now that all the names are declared, declare the type parameters,
  // whose bounds may refer to the names, and may give them type arguments.
  const generics = [...structs, ...enums, ...traits]
  for (const [decl, ty] of generics) {
    ty.typeParameters = newTypeVars(decl.children[2])
  }
  for (const [decl, ty] of generics) {
    declTypeVars.set(ty, withTypeParams(innerA, decl.children[2], ty.typeParameters).typeVars)
  }
  // Report errors in aliases even if they are not used.
  for (const alias of aliases) {
    alias.getType()
  }
  for (const [decl, structType] of structs) {
    declareMembers({...innerA, typeVars: declTypeVars.get(structType)}, decl.children[4], structType, 'struct')
  }
  for (const [decl, enumType] of enums) {
    const memberA = {...innerA, typeVars: declTypeVars.get(enumType)}
    for (const variant of decl.children[4].asIteration().children) {
      const [ident, membersNode] = variant.children
      const name = ident.sourceString
      if (enumType.variants.has(name)) {
        a.errors.push(new ArkCompilerError(`Duplicate variant \`${name}' in enum ${enumType.name}`, ident.source))
      }
      const variantType = enumType.addVariant(name, membersNode.children.length === 0)
      if (membersNode.children.length > 0) {
        declareMembers(memberA, membersNode.children[0].children[1], variantType, 'variant')
      }
    }
  }
  for (const [decl, trait] of traits) {
    declareTrait(innerA, decl, trait)
    traitDefaultNames.set(trait, new Set(innerA.decls.get(decl.source.startIdx)!.methods.map((m) => m.name)))
  }
  // In interactive mode, the lines entered are treated as one block.
  const blockStructs = new Set([
    ...[...structs, ...enums].map(([_decl, structType]) => structType),
    ...(a.atTop && a.sessionStructs) || [],
  ])
  for (const impl of implDecls) {
    declareImpl(innerA, impl, blockStructs, block)
  }
  checkTraitImpls(innerA, implDecls)
  return innerA
}

// Compile a struct declaration, which has already been declared by
// `declareTypes`, to a let-binding of its descriptor.
function compileStructDecl(a: ParserArgs, decl: ParserNode): LetBinding {
  const name = decl.children[1].sourceString
  const structType = a.types!.get(name) as ArkStructType
  const location = new Location(descriptorName(name), ArkStructTraitType, false)
  const innerEnv = a.env.push([location])
  const defaults = compileDefaults(a, innerEnv, decl.children[4], structType)
  return new LetBinding([new ArkBoundVar(
    location,
    a.env.top().locals.length,
    new ArkStructDecl(structType, defaults, decl.source),
  )])
}

// Compile an enum declaration, which has already been declared by
// `declareTypes`, to a let-binding of its descriptor.
function compileEnumDecl(a: ParserArgs, decl: ParserNode): LetBinding {
  const name = decl.children[1].sourceString
  const enumType = a.types!.get(name) as ArkEnumType
  const location = new Location(descriptorName(name), ArkStructTraitType, false)
  const innerEnv = a.env.push([location])
  const defaults = new Map<string, Map<string, ArkFn>>()
  for (const variant of decl.children[4].asIteration().children) {
    const [ident, membersNode] = variant.children
    if (membersNode.children.length > 0 && !defaults.has(ident.sourceString)) {
      defaults.set(ident.sourceString, compileDefaults(
        a,
        innerEnv,
        membersNode.children[0].children[1],
        enumType,
      ))
    }
  }
  return new LetBinding([new ArkBoundVar(
    location,
    a.env.top().locals.length,
    new ArkEnumDecl(enumType, defaults, decl.source),
  )])
}

// Compile the defaults of the members of a struct or variant. Each default
// is computed by a closure, so that it is evaluated afresh for each literal
// that does not give the member. `declType` is the struct or enum.
function compileDefaults(
  a: ParserArgs,
  innerEnv: Environment,
  members: ParserNode,
  declType: ArkStructType,
): Map<string, ArkFn> {
  const defaults = new Map<string, ArkFn>()
  for (const member of members.asIteration().children) {
    const [_isVar, ident, _typeAnnotation, initializer] = member.children
    if (initializer.children.length > 0 && !defaults.has(ident.sourceString)) {
      const init = initializer.children[0].children[1]
      const fnEnv = innerEnv.pushFrame(new Frame([], []))
      const fn = new ArkFn([], new ArkTypeVar(), [], new ArkExp(), init.source)
      fn.body = init.toExp({
        env: fnEnv,
        outerLoop: undefined,
        outerFn: fn,
        inGenerator: false,
        typeVars: declTypeVars.get(declType) ?? a.typeVars,
        types: a.types,
        builtinImpls: a.builtinImpls,
        traitUses: a.traitUses,
        typeUses: a.typeUses,
        relaxed: a.relaxed,
        decls: a.decls,
        laterLets: a.laterLets,
        errors: a.errors,
      })
      fn.capturedVars = fnEnv.top().captures.map(
        (c) => symRef(innerEnv, c.name) as ArkNamedLoc,
      )
      defaults.set(ident.sourceString, fn)
    }
  }
  return defaults
}

// The type that a name stands for, if any.
function lookupType(a: ParserArgs, name: string): ArkType | undefined {
  const ty = a.typeVars?.get(name) ?? (a.types ?? globalTypeNames).get(name)
  if (!(ty instanceof ArkTypeAlias)) {
    return ty
  }
  const aliasType = ty.getType()
  return aliasType && expandAlias(ty, aliasType)
}

// The enum named by an identifier, if any, and, if the identifier is an alias
// of an instance of a generic enum, the instance.
function enumNamed(a: ParserArgs, name: string): {enumType?: ArkEnumType, instance?: ArkInstantiatedType} {
  const ty = lookupType(a, name)
  const instance = ty instanceof ArkInstantiatedType ? ty : undefined
  const base = instance?.baseType ?? ty
  return base instanceof ArkEnumType ? {enumType: base, instance} : {}
}

// Compile a literal of a variant of an enum, such as `Shape.Circle {…}`.
function compileVariantLiteral(
  a: ParserArgs,
  literalNode: ParserNode,
  nameNode: ParserNode,
  inits: Map<string, ArkExp>,
): ArkExp {
  const [enumIdent, typeArgs, _dot, variantIdent] = nameNode.children
  const {enumType, instance} = enumNamed(a, enumIdent.sourceString)
  const variantName = variantIdent.sourceString
  const fail = (message: string, source: Interval) => {
    a.errors.push(new ArkCompilerError(message, source))
    return new ArkStructLiteral(undefined, inits, undefined, literalNode.source)
  }
  if (enumType === undefined) {
    return fail(`${enumIdent.sourceString} is not an enum`, enumIdent.source)
  }
  const variantType = enumType.variants.get(variantName)
  if (variantType === undefined) {
    return fail(`Enum ${enumType.name} has no variant \`${variantName}'`, variantIdent.source)
  }
  if (enumType.unitVariants.has(variantName)) {
    return fail(`Variant ${variantType.name} has no members: write ${variantType.name}`, literalNode.source)
  }
  const descriptor = () => new ArkVariantRef(
    descriptorRef(a, enumType, nameNode.source),
    variantName,
    enumType,
    nameNode.source,
  )
  // Members that are not given take their defaults.
  for (const [member, memberType] of variantType.members) {
    if (memberType.hasDefault && !inits.has(member)) {
      inits.set(member, new ArkCall(new ArkStructDefault(descriptor(), member, variantType), []))
    }
  }
  const literal = new ArkStructLiteral(variantType, inits, descriptor(), literalNode.source)
  literal.type = typeArgs.children.length > 0
    ? namedType(a, enumIdent, typeArgs.children[0])
    : instance ?? enumType
  return literal
}

// A variant named without its enum, if some enums in scope have a variant
// of that name. It is an error if they are all declared later.
function bareVariant(
  a: ParserArgs,
  nameNode: ParserNode,
  inits: Map<string, ArkExp> | undefined,
  source: Interval,
): ArkExp | undefined {
  const name = nameNode.sourceString
  const candidates = new Map<ArkEnumType, ArkExp>()
  let laterEnum: ArkEnumType | undefined
  for (const ty of new Set((a.types ?? globalTypeNames).values())) {
    if (ty instanceof ArkEnumType && ty.variants.has(name)) {
      try {
        candidates.set(ty, symRefWithSource(a.env, descriptorName(ty.name), source))
      } catch {
        // The enum is declared later in its block.
        laterEnum ??= ty
      }
    }
  }
  if (candidates.size === 0) {
    return laterEnum && descriptorRef(a, laterEnum, nameNode.source)
  }
  return new ArkBareVariant(name, candidates, inits, source)
}

// Compile a `match`. The value matched is bound to a hidden variable, and
// each arm's body is compiled in the scope of the members its pattern binds.
function compileMatch(a: ParserArgs, node: ParserNode, subject: ParserNode, armsNode: ParserNode): ArkExp {
  const subjectExp = subject.toExp(a)
  const subjectLocation = new Location('$match', new ArkTypeVar(), false)
  const subjectIndex = a.env.top().locals.length
  const innerEnv = a.env.push([subjectLocation])
  const innerA = {...a, env: innerEnv}
  const subjectRef = () => symRef(innerEnv, '$match')
  const arms: ArkMatchArm[] = []
  for (const armNode of armsNode.asIteration().children) {
    const [pattern, _arrow, body] = armNode.children
    const patternNode = pattern.children[0]
    const isElse = patternNode.ctorName === 'Pattern_else'
    const qualified = patternNode.ctorName === 'Pattern_qualified'
    const membersNode = isElse ? undefined : patternNode.children.at(-1)!
    const variant = isElse ? undefined : (qualified ? patternNode.children[2] : patternNode.children[0]).sourceString
    let enumType: ArkEnumType | undefined
    if (qualified) {
      const enumIdent = patternNode.children[0]
      enumType = enumNamed(a, enumIdent.sourceString).enumType
      if (enumType === undefined) {
        a.errors.push(new ArkCompilerError(`${enumIdent.sourceString} is not an enum`, enumIdent.source))
      }
    }
    // The bindings: each is `name` (bound to the member of that name) or
    // `name = member`.
    const bindings: [ParserNode, string][] = membersNode === undefined || membersNode.children.length === 0
      ? []
      : membersNode.children[0].children[1].asIteration().children.map((m) => {
        const [ident, _eq, member] = m.children
        return [ident, (member.children.length > 0 ? member.children[0] : ident).sourceString]
      })
    const names = new Set<string>()
    for (const [ident] of bindings) {
      if (names.has(ident.sourceString)) {
        a.errors.push(new ArkCompilerError(`Duplicate identifier in pattern: ${ident.sourceString}`, ident.source))
      }
      names.add(ident.sourceString)
    }
    const arm = new ArkMatchArm(
      enumType,
      variant,
      new Set(bindings.map(([_ident, member]) => member)),
      new ArkExp(),
      pattern.source,
    )
    if (bindings.length === 0) {
      arm.body = body.toExp(innerA)
    } else {
      const locations = bindings.map(([ident]) => new Location(ident.sourceString, new ArkTypeVar(), false))
      const bodyEnv = innerEnv.push(locations)
      const indexBase = innerEnv.top().locals.length
      arm.body = new ArkLet(
        bindings.map(([ident, member], i) => new ArkBoundVar(
          locations[i],
          indexBase + i,
          new ArkVariantMember(subjectRef(), member, arm, ident.source),
        )),
        body.toExp({...innerA, env: bodyEnv}),
        armNode.source,
      )
    }
    arms.push(arm)
  }
  return new ArkLet(
    [new ArkBoundVar(subjectLocation, subjectIndex, subjectExp)],
    new ArkMatch(subjectRef(), subjectExp, arms, node.source),
    node.source,
  )
}

// Compile a reference to an associated function of a type, if it has one of
// the given name.
function typeFunction(
  a: ParserArgs,
  ty: ArkType,
  name: string,
  typeNode: ParserNode,
  source: Interval,
): ArkExp | undefined {
  const base = ty instanceof ArkInstantiatedType ? ty.baseType : ty
  if (base instanceof ArkTypeVar) {
    if (base.bounds.every((b) => !boundTrait(b)!.allFunctions().has(name))) {
      return undefined
    }
    const typeArg = typeArgName(base.name!)
    if (!isVariable(a, typeArg)) {
      a.errors.push(new ArkCompilerError(
        `The functions of ${typeNode.sourceString} cannot be used here: the type it stands for is known only in a function with that type parameter, or a function without \`self' in an impl with it`,
        source,
      ))
      return new ArkLiteral(ArkVoid())
    }
    return new ArkAssociatedFn(symRefWithSource(a.env, typeArg, typeNode.source), name, base, makeTypeArgs(a, source), source)
  }
  if (!(base instanceof ArkStructType || base instanceof ArkTraitType)) {
    return undefined
  }
  const hasFunction = (base instanceof ArkStructType && base.functions.has(name))
    || hasTraitFunction(base, a.builtinImpls, name)
  if (hasFunction) {
    return new ArkAssociatedFn(
      descriptorRef(a, base, typeNode.source),
      name,
      base,
      makeTypeArgs(a, source),
      source,
      ty instanceof ArkInstantiatedType ? ty : undefined,
    )
  }
  // A function of a built-in type.
  const globalName = `${base.name}.${name}`
  return a.env.externalSyms.has(globalName) ? symRefWithSource(a.env, globalName, source) : undefined
}

// If `object.property` names an associated function of a type, compile a
// reference to it.
function associatedFnRef(
  a: ParserArgs,
  source: Interval,
  object: ParserNode,
  property: ParserNode,
): ArkExp | undefined {
  const typeName = object.sourceString
  const ty = lookupType(a, typeName)
  if (ty === undefined) {
    return undefined
  }
  const name = property.sourceString
  const fn = typeFunction(a, ty, name, object, source)
  if (fn !== undefined) {
    return fn
  }
  if (ty instanceof ArkTypeVar) {
    if (!isVariable(a, typeName)) {
      a.errors.push(new ArkCompilerError(`Type ${typeName} has no function \`${name}': no trait that bounds it has one`, property.source))
      return new ArkLiteral(ArkVoid())
    }
    return undefined
  }
  const structType = ty instanceof ArkInstantiatedType ? ty.baseType : ty
  if (!(structType instanceof ArkStructType)) {
    return undefined
  }
  // The name of an enum may be used for one of its variants, and a variable
  // may have the same name as a type.
  if (structType instanceof ArkEnumType || isVariable(a, typeName)) {
    return undefined
  }
  a.errors.push(new ArkCompilerError(`Struct ${structType.name} has no function \`${name}'`, property.source))
  return new ArkLiteral(ArkVoid())
}

// Compile a reference to an associated function or unit variant of a type
// whose type arguments are given, such as `Stack<Num>.new' or
// `Option<Num>.None'.
function compileTypeMember(
  a: ParserArgs,
  exp: ParserNode,
  ident: ParserNode,
  typeArgs: ParserNode,
  property: ParserNode,
): ArkExp {
  const errors = a.errors.length
  const ty = namedType(a, ident, typeArgs)
  if (a.errors.length > errors) {
    return new ArkLiteral(ArkVoid())
  }
  const name = property.sourceString
  const fn = typeFunction(a, ty, name, ident, exp.source)
  if (fn !== undefined) {
    return fn
  }
  if (!(ty instanceof ArkInstantiatedType && ty.baseType instanceof ArkStructType)) {
    a.errors.push(new ArkCompilerError(`${ident.sourceString} is not a struct or enum`, ident.source))
    return new ArkLiteral(ArkVoid())
  }
  const structType = ty.baseType
  if (structType instanceof ArkEnumType) {
    return enumVariantRef(a, exp, structType, property, ty)
  }
  a.errors.push(new ArkCompilerError(`Struct ${structType.name} has no function \`${name}'`, property.source))
  return new ArkLiteral(ArkVoid())
}

// Whether a name is that of a variable in scope.
function isVariable(a: ParserArgs, name: string): boolean {
  try {
    symRef(a.env, name)
    return true
  } catch {
    return false
  }
}

// If `object.property` names a variant of an enum, compile a reference to
// it: the value of a unit variant. A variant with members must be given
// them.
function unitVariantRef(
  a: ParserArgs,
  exp: ParserNode,
  object: ParserNode,
  property: ParserNode,
): ArkExp | undefined {
  if (!/^[a-z_]\w*$/i.test(object.sourceString)) {
    return undefined
  }
  const {enumType, instance} = enumNamed(a, object.sourceString)
  if (enumType === undefined) {
    return undefined
  }
  // A variable may have the same name as the enum.
  if (!enumType.variants.has(property.sourceString) && isVariable(a, object.sourceString)) {
    return undefined
  }
  return enumVariantRef(a, exp, enumType, property, instance)
}

// Compile a reference to the value of a unit variant of `enumType', whose
// type is `instance' if its type arguments are given.
function enumVariantRef(
  a: ParserArgs,
  exp: ParserNode,
  enumType: ArkEnumType,
  property: ParserNode,
  instance?: ArkInstantiatedType,
): ArkExp {
  const variantName = property.sourceString
  const variantType = enumType.variants.get(variantName)
  if (variantType === undefined) {
    a.errors.push(new ArkCompilerError(`Enum ${enumType.name} has no variant \`${variantName}'`, property.source))
    return new ArkLiteral(ArkVoid())
  }
  if (!enumType.unitVariants.has(variantName)) {
    a.errors.push(new ArkCompilerError(`Variant ${variantType.name} has members: write ${variantType.name} {…}`, exp.source))
    return new ArkLiteral(ArkVoid())
  }
  return new ArkVariantRef(descriptorRef(a, enumType, exp.source), variantName, enumType, exp.source, instance)
}

function makeIfChain(ifs: ArkIf[]): ArkIf {
  if (ifs.length > 1) {
    ifs[0].elseExp = makeIfChain(ifs.slice(1))
  }
  return ifs[0]
}

semantics.addOperation<Definition>('toDefinition(a)', {
  Definition(ident, initializer) {
    return new Definition(ident, initializer.children[1].toExp(this.args.a))
  },
})

semantics.addOperation<KeyValue>('toKeyValue(a)', {
  KeyValue(key, _colon, value) {
    return new KeyValue(
      key.toExp(this.args.a),
      value.toExp(this.args.a),
    )
  },
})

semantics.addOperation<Location>('toParam(a)', {
  Param(ident, typeAnnotation) {
    return new Location(ident.sourceString, maybeType(this.args.a, typeAnnotation), false)
  },
})

semantics.addOperation<LetBinding>('toLet(a)', {
  Lets(lets) {
    const letIds: string[] = []
    const letVars: boolean[] = []
    const annotations: ParserIterationNode[] = []
    for (const l of (lets.asIteration().children)) {
      const [keyword, identNode, typeAnnotation] = l.children
      const ident = identNode.sourceString
      const isVar = keyword.ctorName === 'var'
      annotations.push(typeAnnotation)
      letVars.push(isVar)
      if (letIds.includes(ident)) {
        this.args.a.errors.push(new ArkCompilerError(`Duplicate identifier in let: ${ident}`, this.source))
      }
      letIds.push(ident)
    }
    // The types of let-bound variables without annotations are inferred by
    // the type checker.
    const isAnnotated = annotations.map((annotation) => annotation.children.length > 0)
    const locations = letIds.map(
      (id, n) => new Location(
        id,
        isAnnotated[n] ? annotatedType(this.args.a, annotations[n].children[0]) : new ArkTypeVar(),
        letVars[n],
      ),
    )
    for (const [n, l] of lets.asIteration().children.entries()) {
      if (!letVars[n] && !isAnnotated[n] && isTypeFn(this.args.a, l.children[3].children[1])) {
        typeFnLocations.set(locations[n], [])
      }
    }
    const innerEnv = this.args.a.env.push(locations)
    const inits = lets.asIteration().children.map(
      (l) => l.children[3].children[1].toExp({...this.args.a, env: innerEnv}),
    )
    for (const [n, init] of inits.entries()) {
      typeFnLocations.get(locations[n])?.push(...innerFn(init)!.type.typeParameters)
    }
    const indexBase = this.args.a.env.top().locals.length
    return new LetBinding(
      inits.map(
        (init, n) => new ArkBoundVar(locations[n], indexBase + n, init, isAnnotated[n]),
      ),
    )
  },

  Use(_use, pathList) {
    const path = pathList.asIteration().children
    const ident = path[path.length - 1]
    // For path x.y.z, compile `let z = x.use("y", "z")`
    const innerEnv = this.args.a.env.push([
      new Location(ident.sourceString, ArkAnyType, false),
    ])
    const libValue = path[0].toExp({...this.args.a, env: innerEnv})
    const useProperty = new ArkProperty(libValue, 'use', this.source)
    const useCallArgs = path.slice(1).map((id) => new ArkLiteral(ArkString(id.sourceString)))
    const useCall = new ArkCall(useProperty, useCallArgs, this.source)
    const index = this.args.a.env.top().locals.length
    // FIXME: Type
    return new LetBinding([
      new ArkBoundVar(new Location(ident.sourceString, ArkAnyType, false), index, useCall),
    ])
  },
})

// The functions that compile declarations to let-bindings.
const declCompilers = new Map<string, (a: ParserArgs, decl: ParserNode) => LetBinding>([
  ['StructDecl', compileStructDecl],
  ['EnumDecl', compileEnumDecl],
  ['TraitDecl', compileTraitDecl],
])

// Compile the statements of a block. If `topScope' is given, they are those of
// the top level in interactive mode, whose variables are kept.
function makeSequence(a: ParserArgs, seq: ParserNode, exps: ParserNode[], topScope?: TopScope): ArkExp {
  const res = []
  for (const [i, exp] of exps.entries()) {
    const ctorName = exp.children[0].ctorName
    // An alias has no code, but a block that ends with one has a value.
    if (ctorName === 'TypeAlias') {
      if (i === exps.length - 1) {
        res.push(new ArkLiteral(ArkVoid(), exp.source))
      }
      continue
    }
    // A struct, trait or impl cannot use the variables declared after it.
    const declA = {
      ...a,
      laterLets: new Set([...a.laterLets ?? [], ...blockLetNames(exps.slice(i + 1))]),
    }
    if (['Lets', 'Use', 'StructDecl', 'EnumDecl', 'TraitDecl'].includes(ctorName)) {
      const compileDecl = declCompilers.get(ctorName)
      const compiledLet = compileDecl === undefined
        ? exp.toLet(a)
        : compileDecl(declA, exp.children[0])
      const innerEnv = a.env.push(compiledLet.boundVars.map((bv) => bv.location))
      if (topScope !== undefined) {
        topScope.env = innerEnv
      }
      let letBody: ArkExp
      if (i < exps.length - 1) {
        letBody = makeSequence({...a, env: innerEnv}, seq, exps.slice(i + 1), topScope)
      } else {
        letBody = new ArkLiteral(ArkVoid())
      }
      const letExp = new ArkLet(compiledLet.boundVars, letBody, exp.source)
      letExp.keepVars = topScope !== undefined
      res.push(letExp)
      break
    } else {
      res.push(exp.toExp(ctorName === 'Implementation' ? declA : a))
    }
  }
  if (res.length === 1) {
    return res[0]
  }
  return new ArkSequence(res, seq.source)
}

// The type Complex, if it is in scope.
function libraryComplex(a: ParserArgs): ArkStructType | undefined {
  const ty = a.types?.get('Complex')
  return ty instanceof ArkStructType && ty.isComplex ? ty : undefined
}

function numberLiteral(a: ParserArgs, node: ParserNode): ArkLiteral {
  const literal = new ArkLiteral(ArkNumber(parseExact(node.sourceString)), node.source)
  const complexType = libraryComplex(a)
  if (complexType !== undefined) {
    literal.complexDescriptor = descriptorRef(a, complexType, node.source)
  }
  return literal
}

function makeArguments(a: ParserArgs, args: ParserNode): Arguments {
  return new Arguments(
    args.asIteration().children.map((x) => x.toExp(a)),
  )
}

semantics.addOperation<ArkExp>('toExp(a)', {
  Sequence(exps, _sc) {
    const statements = exps.asIteration().children
    const a = declareTypes(this.args.a, statements, this.source)
    if (a.topScope !== undefined) {
      a.topScope.types = a.types
    }
    return makeSequence({...a, atTop: false, topScope: undefined}, this, statements, a.topScope)
  },

  Implementation(_impl, _typeParams, _target, _forClause, _open, _methods, _sc, _close) {
    return compileImpl(this.args.a, this)
  },

  PrimaryExp_typed(_open, exp, typeAnnotation, _close) {
    const a = this.args.a
    return new ArkTyped(exp.toExp(a), annotatedType(a, typeAnnotation), this.source)
  },

  PrimaryExp_paren(_open, exp, _close) {
    return exp.toExp(this.args.a)
  },

  List(_open, elems, _maybeComma, _close) {
    return new ArkListLiteral((elems.asIteration().children).map(
      (x) => x.toExp(this.args.a),
    ), this.source)
  },

  Map(_open, elems, _maybeComma, _close) {
    const inits = new Map<ArkExp, ArkExp>()
    elems.asIteration().children.forEach((value) => {
      const elem = value.toKeyValue(this.args.a)
      inits.set(elem.key, elem.exp)
    })
    return new ArkMapLiteral(inits, this.source)
  },

  Struct(structName, _open, elems, _maybeComma, _close) {
    const a = this.args.a
    const inits = new Map<string, ArkExp>()
    elems.asIteration().children.forEach((value) => {
      const elem = value.toDefinition(a)
      const name = elem.ident.sourceString
      if (inits.has(name)) {
        a.errors.push(new ArkCompilerError(`Duplicate member \`${name}' in struct literal`, elem.ident.source))
      }
      inits.set(name, elem.exp)
    })
    if (structName.children[0].ctorName === 'StructName_variant') {
      return compileVariantLiteral(a, this, structName.children[0], inits)
    }
    const type = structName.children[0]
    // A variant named without its enum.
    if (type.children[1].children.length === 0 && !a.typeVars?.has(type.sourceString)
      && !(a.types ?? globalTypeNames).has(type.sourceString)) {
      const variant = bareVariant(a, type, inits, this.source)
      if (variant !== undefined) {
        return variant
      }
    }
    const compiledType = type.toType(a)
    const structType = compiledType instanceof ArkInstantiatedType
      ? compiledType.baseType
      : compiledType
    if (!(structType instanceof ArkStructType)) {
      if (compiledType !== ArkUnknownType) {
        a.errors.push(new ArkCompilerError(`${type.sourceString} is not a struct`, type.source))
      }
      return new ArkStructLiteral(undefined, inits, undefined, this.source)
    }
    if (structType instanceof ArkEnumType) {
      a.errors.push(new ArkCompilerError(`${type.sourceString} is an enum: use one of its variants, as in ${type.sourceString}.${structType.variants.keys().next().value ?? 'V'} {…}`, type.source))
      return new ArkStructLiteral(undefined, inits, undefined, this.source)
    }
    const descriptor = () => descriptorRef(a, structType, type.source)
    // Members that are not given take their defaults.
    for (const [member, memberType] of structType.members) {
      if (memberType.hasDefault && !inits.has(member)) {
        inits.set(member, new ArkCall(new ArkStructDefault(descriptor(), member, structType), []))
      }
    }
    const literal = new ArkStructLiteral(structType, inits, descriptor(), this.source)
    // The type of a literal of a generic struct is an instance of it.
    literal.type = compiledType
    return literal
  },

  TypeMember(ident, typeArgs, _dot, property) {
    return compileTypeMember(this.args.a, this, ident, typeArgs, property)
  },

  Match(_match, subject, _open, arms, _sc, _close) {
    return compileMatch(this.args.a, this, subject, arms)
  },

  PostfixExp_property(exp, _dot, property) {
    const variant = associatedFnRef(this.args.a, this.source, exp, property)
      ?? unitVariantRef(this.args.a, this, exp, property)
    if (variant !== undefined) {
      return variant
    }
    return makeProperty(this.args.a, this, exp, property)
  },
  PostfixExp_invoke(exp, _dot, property, _spaces, _open, args, _maybeComma, _close) {
    const fn = associatedFnRef(this.args.a, exp.source.coverageWith(property.source), exp, property)
    if (fn !== undefined) {
      return new ArkCall(fn, makeArguments(this.args.a, args).args, this.source)
    }
    const invoke = makeInvoke(
      exp.toExp(this.args.a),
      property.sourceString,
      makeArguments(this.args.a, args).args,
      this.source,
      typeScope(this.args.a),
    )
    if (mayPassTypeArgs(this.args.a, property.sourceString)) {
      invoke.typeArgs = makeTypeArgs(this.args.a, this.source)
    }
    return invoke
  },
  PostfixExp_call(exp, _spaces, _open, args, _maybeComma, _close) {
    return new ArkCall(exp.toExp(this.args.a), makeArguments(this.args.a, args).args, this.source)
  },

  Ifs(ifs, _else, elseBlock) {
    const compiledIfs: ArkIf[] = (ifs.asIteration().children).map(
      (x) => x.toExp(this.args.a) as ArkIf,
    )
    if (elseBlock.children.length > 0) {
      compiledIfs.push(elseBlock.children[0].toExp(this.args.a) as ArkIf)
    }
    return makeIfChain(compiledIfs)
  },
  If(_if, cond, thenBlock) {
    return new ArkIf(cond.toExp(this.args.a), thenBlock.toExp(this.args.a), undefined, this.source)
  },

  Fn(ty, body) {
    const [fnKeyword, typeParams, _open, params, _maybeComma, _close, typeAnnotation] = ty.children
    const a = withTypeParams(this.args.a, typeParams)
    const fnType = compileFnType(a, fnKeyword, typeParams, params, typeAnnotation)
    // TODO: ArkFn should be an ArkStruct which contains one method.
    const fn = makeFn(fnType, this.source)
    fn.type.typeParameters = fnType.type.typeParameters
    const res = withTypeArgs(this.args.a.env, reifiedParams(fn.type.typeParameters), this.source, (env) => {
      const innerEnv = env.pushFrame(
        new Frame(fn.params.map((p) => new Location(p.name, p.type, false)), []),
      )
      fn.body = body.toExp({
        env: innerEnv,
        outerLoop: undefined,
        outerFn: fn,
        inGenerator: fn instanceof ArkGenerator,
        typeVars: a.typeVars,
        types: this.args.a.types,
        builtinImpls: this.args.a.builtinImpls,
        traitUses: this.args.a.traitUses,
        typeUses: this.args.a.typeUses,
        decls: this.args.a.decls,
        relaxed: this.args.a.relaxed,
        errors: this.args.a.errors,
      })
      fn.capturedVars = innerEnv.top().captures.map(
        (c) => symRef(env, c.name) as ArkNamedLoc,
      )
      return fn
    }) as ArkFn | ArkTypeFn
    if (res instanceof ArkTypeFn) {
      res.typeArgs = makeTypeArgs(this.args.a, this.source)
    }
    // Resuming a generator copies its variables, so a closure that captured
    // one would not see later assignments to it.
    if (this.args.a.outerFn instanceof ArkGenerator && !this.args.a.relaxed) {
      for (const v of res.capturedVars) {
        if (v instanceof ArkLocal && v.location.isVar) {
          this.args.a.errors.push(new ArkCompilerError(
            `A function in a generator cannot capture the generator's variable \`${v.location.name}'`,
            this.source,
          ))
        }
      }
    }
    return res
  },

  Loop(_loop, body) {
    const loop = new ArkLoop(new ArkExp(), this.args.a.env.top().locals.length, this.source)
    loop.body = body.toExp({...this.args.a, outerLoop: loop})
    return loop
  },

  For(_for, ident, _in, iterator, body) {
    // `for x in e`, where `e` is a Step<Void, R>, runs the body for each
    // value yielded. The generator is resumed only when the next value is
    // wanted, so it is compiled as:
    //
    //   let $iter = e
    //   var $next = fn($x: Void) { $iter }
    //   loop {
    //     match $next(void) {
    //       Step.Done => break
    //       Step.Yielded {x = value; $gen = next} => { $next := $gen; body; void }
    //     }
    //   }
    const a = this.args.a
    const localsDepth = a.env.top().locals.length
    const compiledIterator = iterator.toExp(a)
    const iterLocation = new Location('$iter', new ArkTypeVar(), false)
    const iterEnv = a.env.push([iterLocation])
    const fnEnv = iterEnv.pushFrame(new Frame([new Location('$x', ArkVoidTraitType, false)], []))
    const first = new ArkFn([new ArkTypedId('$x', ArkVoidTraitType)], new ArkTypeVar(), [], symRef(fnEnv, '$iter'), iterator.source)
    first.capturedVars = fnEnv.top().captures.map((c) => symRef(iterEnv, c.name) as ArkNamedLoc)
    const nextLocation = new Location('$next', new ArkTypeVar(), true)
    const nextEnv = iterEnv.push([nextLocation])
    const loop = new ArkLoop(new ArkExp(), localsDepth + 2, this.source)
    const matchLocation = new Location('$match', new ArkTypeVar(), false)
    const matchEnv = nextEnv.push([matchLocation])
    const subjectRef = () => symRef(matchEnv, '$match')
    const doneArm = new ArkMatchArm(ArkStepType, 'Done', new Set(), new ArkBreak(loop), iterator.source)
    const yieldedArm = new ArkMatchArm(ArkStepType, 'Yielded', new Set(['value', 'next']), new ArkExp(), iterator.source)
    const varLocation = new Location(ident.sourceString, new ArkTypeVar(), false)
    const genLocation = new Location('$gen', new ArkTypeVar(), false)
    const bodyEnv = matchEnv.push([varLocation, genLocation])
    yieldedArm.body = new ArkLet(
      [
        new ArkBoundVar(varLocation, localsDepth + 3, new ArkVariantMember(subjectRef(), 'value', yieldedArm)),
        new ArkBoundVar(genLocation, localsDepth + 4, new ArkVariantMember(subjectRef(), 'next', yieldedArm, iterator.source)),
      ],
      new ArkSequence([
        new ArkSet(symRef(bodyEnv, '$next'), symRef(bodyEnv, '$gen')),
        body.toExp({...a, env: bodyEnv, outerLoop: loop}),
        new ArkLiteral(ArkVoid()),
      ]),
      this.source,
    )
    loop.body = new ArkLet(
      [new ArkBoundVar(
        matchLocation,
        localsDepth + 2,
        new ArkCall(symRefWithSource(nextEnv, '$next', iterator.source), [new ArkLiteral(ArkVoid())], iterator.source),
      )],
      new ArkMatch(subjectRef(), subjectRef(), [doneArm, yieldedArm], this.source),
      this.source,
    )
    return new ArkLet(
      [new ArkBoundVar(iterLocation, localsDepth, compiledIterator)],
      new ArkLet([new ArkBoundVar(nextLocation, localsDepth + 1, first)], loop, this.source),
      this.source,
    )
  },

  UnaryExp_bitwise_not(_not, exp) {
    return new ArkInvoke(exp.toExp(this.args.a), 'bitwiseNot', [], this.source)
  },
  UnaryExp_pos(_plus, exp) {
    return new ArkInvoke(exp.toExp(this.args.a), 'pos', [], this.source)
  },
  UnaryExp_neg(_minus, exp) {
    return new ArkInvoke(exp.toExp(this.args.a), 'neg', [], this.source)
  },

  ExponentExp_power(left, _power, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'exp', [right.toExp(this.args.a)], this.source)
  },

  ProductExp_times(left, _times, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'mul', [right.toExp(this.args.a)], this.source)
  },
  ProductExp_divide(left, _divide, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'div', [right.toExp(this.args.a)], this.source)
  },
  ProductExp_mod(left, _mod, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'mod', [right.toExp(this.args.a)], this.source)
  },

  SumExp_plus(left, _plus, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'add', [right.toExp(this.args.a)], this.source)
  },
  SumExp_minus(left, _minus, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'sub', [right.toExp(this.args.a)], this.source)
  },

  CompareExp_is(exp, _is, pattern) {
    const patternNode = pattern.children[0]
    const qualified = patternNode.ctorName === 'IsPattern_qualified'
    let enumType: ArkEnumType | undefined
    if (qualified) {
      const enumIdent = patternNode.children[0]
      enumType = enumNamed(this.args.a, enumIdent.sourceString).enumType
      if (enumType === undefined) {
        this.args.a.errors.push(new ArkCompilerError(`${enumIdent.sourceString} is not an enum`, enumIdent.source))
      }
    }
    const variant = patternNode.children.at(-1)!.sourceString
    return new ArkIs(exp.toExp(this.args.a), new ArkPattern(enumType, variant, pattern.source), this.source)
  },
  CompareExp_eq(left, _eq, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'equals', [right.toExp(this.args.a)], this.source)
  },
  CompareExp_neq(left, _neq, right) {
    return makeInvoke(left.toExp(this.args.a), 'notEquals', [right.toExp(this.args.a)], this.source)
  },
  CompareExp_lt(left, _lt, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'lt', [right.toExp(this.args.a)], this.source)
  },
  CompareExp_leq(left, _leq, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'leq', [right.toExp(this.args.a)], this.source)
  },
  CompareExp_gt(left, _gt, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'gt', [right.toExp(this.args.a)], this.source)
  },
  CompareExp_geq(left, _geq, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'geq', [right.toExp(this.args.a)], this.source)
  },

  BitwiseExp_and(left, _and, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'bitwiseAnd', [right.toExp(this.args.a)], this.source)
  },
  BitwiseExp_or(left, _or, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'bitwiseOr', [right.toExp(this.args.a)], this.source)
  },
  BitwiseExp_xor(left, _xor, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'bitwiseXor', [right.toExp(this.args.a)], this.source)
  },
  BitwiseExp_lshift(left, _lshift, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'shiftLeft', [right.toExp(this.args.a)], this.source)
  },
  BitwiseExp_arshift(left, _arshift, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'shiftRight', [right.toExp(this.args.a)], this.source)
  },
  BitwiseExp_lrshift(left, _lrshift, right) {
    return new ArkInvoke(left.toExp(this.args.a), 'shiftRightLogical', [right.toExp(this.args.a)], this.source)
  },

  LogicNotExp_not(_not, exp) {
    return new ArkInvoke(exp.toExp(this.args.a), 'not', [], this.source)
  },

  LogicExp(node) {
    return node.toExp({...this.args.a})
  },
  LogicExp_and(left, _and, right) {
    return new ArkAnd(left.toExp(this.args.a), right.toExp(this.args.a), this.source)
  },
  LogicExp_or(left, _or, right) {
    return new ArkOr(left.toExp(this.args.a), right.toExp(this.args.a), this.source)
  },

  Assignment_ass(lvalue, _ass, exp) {
    const compiledLvalue = lvalue.toLval(this.args.a)
    const compiledValue = exp.toExp(this.args.a)
    if (compiledLvalue instanceof ArkNamedLoc && !compiledLvalue.location.isVar) {
      this.args.a.errors.push(new ArkCompilerError("Cannot assign to non-'var'", lvalue.source))
    }
    return new ArkSet(compiledLvalue, compiledValue, this.source)
  },

  Assignment_eq(lvalue, eq, exp) {
    this.args.a.errors.push(new ArkCompilerError("Assignment uses `:=', not `='", eq.source))
    return new ArkSet(lvalue.toLval(this.args.a), exp.toExp(this.args.a), this.source)
  },

  Exp_await(_await, exp) {
    return new ArkAwait(exp.toExp(this.args.a), this.source)
  },

  Exp_yield(yield_, exp) {
    if (!this.args.a.inGenerator) {
      this.args.a.errors.push(new ArkCompilerError('yield may only be used in a generator', yield_.source))
    }
    return new ArkYield(this.args.a.outerFn!, maybeVal(this.args.a, exp), this.source)
  },

  Exp_launch(_launch, exp) {
    // The task is not part of the function or loop that launches it.
    return new ArkLaunch(exp.toExp({
      ...this.args.a, outerFn: undefined, outerLoop: undefined, inGenerator: false,
    }), this.source)
  },

  Statement_break(_break, exp) {
    if (this.args.a.outerLoop === undefined) {
      this.args.a.errors.push(new ArkCompilerError('break used outside a loop', _break.source))
    }
    return new ArkBreak(this.args.a.outerLoop
      ?? new ArkLoop(new ArkExp(), 0), maybeVal(this.args.a, exp), this.source)
  },
  Statement_continue(_continue) {
    if (this.args.a.outerLoop === undefined) {
      this.args.a.errors.push(new ArkCompilerError('continue used outside a loop', _continue.source))
    }
    return new ArkContinue(this.source)
  },
  Statement_return(return_, exp) {
    if (this.args.a.outerFn === undefined) {
      this.args.a.errors.push(new ArkCompilerError('return used outside a function', return_.source))
    }
    return new ArkReturn(
      this.args.a.outerFn ?? new ArkFn([], ArkUnknownType, [], new ArkExp()),
      maybeVal(this.args.a, exp),
      this.source,
    )
  },

  Block(_open, seq, _close) {
    return seq.toExp(this.args.a)
  },

  ident(ident) {
    try {
      const ref = varRef(this.args.a, ident.sourceString, this.source)
      const typeParams = ref instanceof ArkNamedLoc ? typeFnLocations.get(ref.location) : undefined
      return typeParams === undefined
        ? ref
        : new ArkInstantiate(ref as ArkNamedLoc, typeParams, makeTypeArgs(this.args.a, this.source), this.source)
    } catch (error) {
      const variant = bareVariant(this.args.a, this, undefined, this.source)
      if (variant === undefined) {
        throw error
      }
      return variant
    }
  },

  void(_void) {
    return new ArkLiteral(ArkVoid(), this.source)
  },

  bool(flag) {
    return new ArkLiteral(ArkBoolean(flag.sourceString === 'true'), this.source)
  },

  imaginary(decimal, _i) {
    const {a} = this.args
    const complexType = libraryComplex(a)
    if (complexType === undefined) {
      a.errors.push(new ArkCompilerError('An imaginary number cannot be used here: Complex is hidden by another type of that name', this.source))
      return new ArkLiteral(ArkVoid())
    }
    return new ArkImaginary(
      complexType,
      new Map([['re', new ArkLiteral(ArkNumber(0n), this.source)], ['im', decimal.toExp(a)]]),
      descriptorRef(a, complexType, this.source),
      this.source,
    )
  },

  number(number) {
    return number.ctorName === 'imaginary' ? number.toExp(this.args.a) : numberLiteral(this.args.a, this)
  },

  decimal(_) {
    return numberLiteral(this.args.a, this)
  },

  string(_open, _str, _close) {
    // FIXME: Parse string properly
    // eslint-disable-next-line no-eval
    return new ArkLiteral(ArkString(eval(this.sourceString) as string), this.source)
  },

  byteString(_b, string) {
    // Match escapes whole, so that the `u' of `\\u' is not taken for one.
    for (const [match] of string.sourceString.matchAll(/\\?./gsu)) {
      if (match === '\\u' || match.codePointAt(match.length - 1)! > 0x7F) {
        this.args.a.errors.push(new ArkCompilerError(
          'A byte string may contain only ASCII characters and escapes other than `\\u\'; use `\\xHH\' for other bytes',
          this.source,
        ))
        break
      }
    }
    // eslint-disable-next-line no-eval
    const str = eval(string.sourceString) as string
    return new ArkLiteral(new ArkBytes(Uint8Array.from(str, (c) => c.codePointAt(0)!)), this.source)
  },

  literalString(_open, str, _close) {
    return new ArkLiteral(ArkString(str.sourceString), this.source)
  },
})

// The type named by `ident', with the type arguments, if any.
function namedType(a: ParserArgs, ident: ParserNode, typeArgs?: ParserNode): ArkType {
  const typeVar = a.typeVars?.get(ident.sourceString)
  if (typeVar !== undefined) {
    return typeVar
  }
  const basicTy = (a.types ?? globalTypeNames).get(ident.sourceString)
  if (basicTy === undefined) {
    a.errors.push(new ArkCompilerError(
      ident.sourceString === 'Self'
        ? 'Self may only be used in a trait or impl'
        : `Bad type \`${ident.sourceString}'`,
      ident.source,
    ))
    return ArkUnknownType
  }
  if (basicTy === ArkAnyType && !a.relaxed) {
    a.errors.push(new ArkCompilerError('Any is only allowed in relaxed mode', ident.source))
  }
  const args = typeArgs?.children[1].asIteration().children.map(
    (child) => child.toType({...a, inBound: false}),
  )
  const typeParams = basicTy instanceof ArkTypeAlias || isGeneric(basicTy) ? basicTy.typeParameters : []
  if (args !== undefined && args.length !== typeParams.length) {
    a.errors.push(new ArkCompilerError(
      typeParams.length === 0
        ? `${ident.sourceString} does not take type arguments`
        : `${ident.sourceString} takes ${typeParams.length} type argument${typeParams.length === 1 ? '' : 's'}, but was given ${args.length}`,
      typeArgs!.source,
    ))
    return ArkUnknownType
  }
  if (args !== undefined) {
    a.typeUses.push([
      new Map(typeParams.map((param, i) => [param, args[i]])),
      ident.source.coverageWith(typeArgs!.source),
    ])
  }
  if (basicTy instanceof ArkTypeAlias) {
    const aliasType = basicTy.getType()
    if (aliasType === undefined) {
      a.errors.push(new ArkCompilerError(`Type alias ${basicTy.name} refers to itself`, ident.source))
      return ArkUnknownType
    }
    const ty = expandAlias(basicTy, aliasType, args)
    checkTraitUse(a, ty, ident.source)
    return ty
  }
  checkTraitUse(a, basicTy, ident.source)
  // The type arguments of a generic type that has none are inferred.
  return isGeneric(basicTy)
    ? new ArkInstantiatedType(basicTy, args ?? typeParams.map((param) => new ArkTypeVar(undefined, param.name)))
    : basicTy
}

// If a type is a user-defined trait, used as the type of a value, record that,
// to be checked later.
function checkTraitUse(a: ParserArgs, ty: ArkType, source: Interval) {
  const base = ty instanceof ArkInstantiatedType ? ty.baseType : ty
  if (isImplementable(base) && !a.inBound) {
    a.traitUses.push([base, source])
  }
}

semantics.addOperation<ArkType>('toType(a)', {
  NamedType(ident, typeArgs) {
    return namedType(this.args.a, ident, typeArgs.children.at(0))
  },

  FnType(fn, typeParams, _open, params, _maybeComma, _close, typeAnnotation) {
    // A lone name would be a parameter without a type, not a type.
    const untyped = params.asIteration().children.filter((p) => p.children[1].children.length === 0)
    if (untyped.length > 0) {
      this.args.a.errors.push(...untyped.map((p) => new ArkCompilerError(
        'A parameter in a function type must have a name and a type, as in `x: Num\'',
        p.source,
      )))
      return ArkUnknownType
    }
    return compileFnType(withTypeParams(this.args.a, typeParams), fn, typeParams, params, typeAnnotation).type
  },
})

function badLvalue(node: ParserNode): ArkCompilerError {
  return new ArkCompilerError('Bad lvalue', node.source)
}

// The node passed to toLval is always a PostfixExp or PrimaryExp.
semantics.addOperation<ArkLvalue>('toLval(a)', {
  _nonterminal() {
    this.args.a.errors.push(badLvalue(this))
    return new ArkLvalue()
  },

  PrimaryExp(exp) {
    return exp.toLval(this.args.a)
  },
  PrimaryExp_ident(sym) {
    return varRef(this.args.a, sym.sourceString, this.source)
  },

  PostfixExp(exp) {
    return exp.toLval(this.args.a)
  },
  PostfixExp_property(exp, _dot, property) {
    return makeProperty(this.args.a, this, exp, property)
  },
  PostfixExp_primary(exp) {
    return exp.toLval(this.args.a)
  },
})

// A copy of the grammar whose rules have no descriptions, because a rule that
// has one reports any failure inside it as being at its start.
const undescribedGrammar = Object.create(grammar) as typeof grammar
undescribedGrammar.rules = Object.create(grammar.rules) as typeof grammar.rules
for (const [name, rule] of Object.entries(grammar.rules)) {
  undescribedGrammar.rules[name] = {...rule, description: undefined as unknown as string}
}

// Whether the given source is not valid, but could be if more lines were added:
// that is, whether the parser gets to the end of its last line. A failure in a
// comment between tokens is not reported, so also try ending a comment.
export function isIncomplete(source: string): boolean {
  return grammar.match(source).failed() && [`${source}\n`, `${source}*/\n`].some((input) => {
    const matchResult = undescribedGrammar.match(input)
    return matchResult.failed() && (matchResult as FailedMatchResult).getRightmostFailurePosition() === input.length
  })
}

// Whether a program may use complex numbers. If it does not, all that is lost by
// thinking that it does is time.
function mayUseComplex(source: string): boolean {
  return /\bComplex\b|\di\b/.test(source)
}

// Compile the declaration of Complex, giving the scope of what follows it, and a
// function to add that.
function compileComplex(a: ParserArgs, isSession: boolean): {scope: TopScope, addBody: (body: ArkExp) => ArkLet} {
  const scope: TopScope = {env: a.env, types: a.types}
  const letExp = semantics(grammar.match(complexSource)).toExp({...a, topScope: scope}) as ArkLet
  letExp.keepVars = isSession
  removeLocations(letExp);
  (scope.types!.get('Complex') as ArkStructType).isComplex = true
  return {
    scope,
    addBody(body) {
      (letExp.body as ArkSequence).exps.push(body)
      return letExp
    },
  }
}

// Remove the source locations from code that is not in the user's program, so
// that an error in it is reported where the program calls it.
function removeLocations(part: unknown, done = new Set<unknown>()) {
  if (done.has(part)) {
    return
  }
  done.add(part)
  if (part instanceof Array) {
    part.forEach((p) => removeLocations(p, done))
  } else if (part instanceof Map) {
    removeLocations([...part.values()], done)
  } else if (part instanceof ArkExp || part instanceof ArkBoundVar) {
    if (part instanceof ArkExp) {
      part.sourceLoc = undefined
    }
    removeLocations(Object.values(part), done)
  }
}

export function compile(
  expr: string,
  env: Environment = new Environment(),
  startRule?: string,
  options: CompileOptions = {},
): ArkExp {
  const matchResult = grammar.match(expr, startRule)
  if (matchResult.failed()) {
    throw new Error(matchResult.message)
  }
  const ast = semantics(matchResult)
  const {session} = options
  const args: ParserArgs = {
    env: session?.env ?? env,
    outerLoop: undefined,
    outerFn: undefined,
    atTop: true,
    types: session?.types,
    traitUses: [] as [ArkTraitType, Interval][],
    typeUses: [] as [Map<ArkTypeVar, ArkType>, Interval][],
    builtinImpls: new Map(session?.builtinImpls),
    sessionStructs: session?.structs(),
    relaxed: options.relaxed,
    errors: [] as ArkCompilerError[],
  }
  // A program may hide Complex with a type of its own.
  const complex = mayUseComplex(expr) && !args.types?.has('Complex')
    ? compileComplex(args, session !== undefined)
    : undefined
  if (complex !== undefined) {
    Object.assign(args, complex.scope)
    args.sessionStructs = [...args.sessionStructs ?? [], args.types!.get('Complex') as ArkStructType]
  }
  const topScope: TopScope | undefined = session && {env: args.env, types: args.types}
  const program = ast.toExp({...args, topScope})
  const exp = complex?.addBody(program) ?? program
  checkTraitUses(args)
  if (args.errors.length > 0) {
    throw new ArkCompilerErrors(args.errors.map((e) => e.message))
  }
  if (args.errors.length === 0) {
    const typeErrors = typecheck(exp, options.relaxed, args.builtinImpls, session, args.typeUses)
    if (typeErrors.length > 0) {
      throw new ArkCompilerErrors(typeErrors.map((e) => e.message))
    }
  }
  if (session !== undefined) {
    session.env = topScope!.env
    session.types = topScope!.types
    session.builtinImpls = args.builtinImpls
  }
  return exp
}
