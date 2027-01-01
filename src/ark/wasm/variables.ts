// Find how each function and variable of an Ark program is used, to decide how
// to represent it in WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {
  ArkAnd, ArkAwait, ArkBreak, ArkCall, ArkEnumDecl, type ArkExp, ArkFn, ArkGlobal, ArkIf, ArkImpl, ArkInvoke, ArkIsVariant,
  ArkLaunch, ArkLet, ArkListLiteral, ArkLocal, ArkLoop, ArkMapLiteral, ArkNamedLoc, ArkOr, ArkProperty, ArkReturn, ArkSequence,
  ArkSet, ArkStructDecl, ArkStructLiteral, ArkYield, type ArkBoundVar, desugar,
} from '../code.js'
import {ArkListTraitType, ArkPromptTraitType, builtinDescriptors} from '../data.js'
import {preludeFns} from '../reader.js'
import {topLevelName} from './constants.js'
import {type Rep} from './runtime.js'
import {
  ArkAnyType, ArkEnumType, ArkInstantiatedType, ArkStructType, type ArkType, prune,
} from '../type.js'

const builtinDescriptorTypes = new Map([...builtinDescriptors].map(([ty, {name}]) => [`$${name}`, ty]))

// The built-in type whose descriptor a global variable is, if it is one.
export function builtinDescriptorType(exp: ArkGlobal): ArkType | undefined {
  return builtinDescriptorTypes.get(exp.name)
}

// The type of a generic type's instance, or the enum of a variant.
export function baseType(ty_: ArkType): ArkType {
  const ty = prune(ty_)
  const base = ty instanceof ArkInstantiatedType ? ty.baseType : ty
  return base instanceof ArkStructType ? base.enumType ?? base : base
}

// A function, or the top level of a program.
export class FnInfo {
  // The variables of other functions that the function uses. (Its own
  // variables may also be included.)
  uses = new Set<Variable>()

  // The functions directly inside this one.
  children: FnInfo[] = []

  // The calls in the function.
  calls: (ArkCall | ArkInvoke)[] = []

  // Whether the function, or one that it calls, may call `shift' to go to a `reset'
  // outside it. If so, the function has a suspendable version: see `Continuations'.
  maySuspend = false

  // The variables that the function's closure must hold.
  captures = new Set<Variable>()

  // The variable that is bound to the function, if there is one.
  variable: Variable | undefined

  params: Variable[]

  constructor(
    public readonly name: string,
    // Undefined for the top level.
    public readonly exp?: ArkFn | ArkLaunch,
  ) {
    const params = exp instanceof ArkFn
      ? [
        ...exp.params.map((p): [string, ArkType] => [p.name, p.type]),
        ...exp.hiddenParams.map((name): [string, ArkType] => [name, ArkAnyType]),
      ]
      : []
    this.params = params.map(([paramName, type]) => new Variable(paramName, type, this, false))
  }

  // Whether the function has no captures, so that it can be called without a
  // closure.
  get isStatic(): boolean {
    return this.captures.size === 0
  }

  // The function's body, and the type of its value.
  get body(): ArkExp {
    return this.exp instanceof ArkFn ? this.exp.body : this.exp!.exp
  }

  get returnType(): ArkType {
    return this.exp instanceof ArkFn ? this.exp.returnType : desugar(this.exp!.exp).type
  }
}

export class Variable {
  // For a variable that is always the same function, the function.
  fn: FnInfo | undefined

  isAssigned = false

  // Whether the variable is used by a function other than its owner.
  isShared = false

  // Whether the variable is held in a cell, which is shared by its owner and
  // the closures that capture it. This is needed if its value may change
  // after it is captured.
  isInCell = false

  // For a variable declared by an earlier line of a session, its representation,
  // and the name under which the line's module exports it, unless it holds no
  // information.
  earlier: {rep: Rep, exportName: string} | undefined

  constructor(
    public readonly name: string,
    public readonly type: ArkType,
    public readonly owner: FnInfo,
    // Whether the variable is declared at the top level, and only once, so
    // that it can be a WebAssembly global.
    public readonly isTopLevel: boolean,
  ) {}

  get isGlobal(): boolean {
    return this.isTopLevel && this.isShared
  }

  // Whether the variable is always the same function, which needs no closure.
  // Such a variable is not stored.
  get isStaticFn(): boolean {
    return this.fn?.isStatic ?? false
  }
}

// The variables of the function being analysed: those of Ark's stack frame.
type Frame = {
  fn: FnInfo
  locals: Variable[]
  captures: Variable[]
  suspensions: Suspensions
}

// The expressions in a function that may suspend it, in the order in which they
// are evaluated.
class Suspensions {
  exps: (ArkYield | ArkCall | ArkInvoke)[] = []

  // For each index, how many of the expressions before it do suspend the function,
  // in a function that only `yield' suspends, and in the suspendable version of one.
  private readonly counts = new Map<boolean, number[]>()

  countBefore(index: number, inCalls: boolean, maySuspend: (exp: ArkCall | ArkInvoke) => boolean): number {
    let counts = this.counts.get(inCalls)
    if (counts === undefined) {
      counts = [0]
      for (const exp of this.exps) {
        counts.push(counts.at(-1)! + (exp instanceof ArkYield || (inCalls && maySuspend(exp)) ? 1 : 0))
      }
      this.counts.set(inCalls, counts)
    }
    return counts[index]
  }
}

// What the lines of an interactive session need to know about earlier ones.
export class Declarations {
  // The variables on the top level's stack frame.
  locals: Variable[] = []

  // The types whose descriptors those variables hold.
  descriptorTypes = new Map<Variable, ArkType>()

  // The methods and associated functions given to each type by impls.
  impls = new Map<ArkType, Map<string, ArkExp[]>>()

  copy(): Declarations {
    const res = new Declarations()
    res.locals = [...this.locals]
    res.descriptorTypes = new Map(this.descriptorTypes)
    res.impls = new Map([...this.impls].map(([ty, methods]) => [ty, new Map(methods)]))
    return res
  }
}

export class ProgramInfo {
  readonly topLevel = new FnInfo(topLevelName)

  // The variables that the program declares for later lines, by their indices.
  readonly keptVars = new Map<number, Variable>()

  private readonly fns = new Map<ArkFn | ArkLaunch, FnInfo>()

  // For the expressions that may suspend the function they are in, or contain others
  // that may, the range of the latter.
  private readonly suspending = new Map<ArkExp, {suspensions: Suspensions, start: number, end: number}>()

  // Calls that give a method of an impl. They only make closures.
  private readonly methodMakers = new Set<ArkExp>()

  // Whether the program may use continuations. If so, some functions have two
  // versions.
  usesContinuations: boolean

  private readonly boundVars = new Map<ArkBoundVar, Variable>()

  private readonly refs = new Map<ArkNamedLoc, Variable>()

  // For each variable declared by a `let', the functions that are made before
  // it is set.
  private readonly earlierFns = new Map<Variable, FnInfo[]>()

  // For a variable that holds the descriptor of a trait, the trait's default
  // methods.
  private readonly traitMembers = new Map<Variable, Map<string, ArkExp>>()

  // The functions that may be called as a result of calling each function.
  private readonly reached = new Map<FnInfo, Set<FnInfo>>()

  // `declarations' has those of earlier lines, to which the program's are added.
  constructor(program: ArkExp, isSession = false, readonly declarations = new Declarations()) {
    // A later line of a session may use them.
    this.usesContinuations = isSession
    this.visit(program, {
      fn: this.topLevel, locals: [...declarations.locals], captures: [], suspensions: new Suspensions(),
    }, false)
    this.findCaptures()
    this.findSuspendable()
  }

  fn(exp: ArkFn | ArkLaunch): FnInfo {
    return this.fns.get(exp)!
  }

  // A function in the prelude, if an expression refers to one.
  private preludeFn(exp: ArkGlobal): FnInfo | undefined {
    const fnExp = preludeFns.get(exp.name)
    return fnExp && this.fn(fnExp)
  }

  // Whether evaluating an expression may suspend the function that it is in. A
  // `yield' does; in the suspendable version of a function, so may calls.
  suspends(exp: ArkExp, inCalls: boolean): boolean {
    const range = this.suspending.get(desugar(exp))
    if (range === undefined) {
      return false
    }
    const count = (index: number) => range.suspensions.countBefore(index, inCalls, (call) => this.callMaySuspend(call))
    return count(range.end) > count(range.start)
  }

  // Whether a call may suspend the function it is in, if that is suspendable.
  callMaySuspend(exp: ArkCall | ArkInvoke): boolean {
    if (!this.usesContinuations || this.methodMakers.has(exp)) {
      return false
    }
    const callee = this.calleeOfCall(exp)
    if (exp instanceof ArkCall) {
      const fn = desugar(exp.fn)
      return callee?.maySuspend ?? (!(fn instanceof ArkGlobal) || fn.name === 'reset')
    }
    if (exp.prop === 'equals') {
      return false
    }
    const type = baseType(desugar(exp.obj).type)
    if (callee !== undefined || type === ArkPromptTraitType || !builtinDescriptors.has(type) || this.methods(type, exp.prop).length > 0) {
      return callee?.maySuspend ?? true
    }
    return type === ArkListTraitType && (exp.prop === 'map' || exp.prop === 'filter')
  }

  boundVar(bv: ArkBoundVar): Variable {
    return this.boundVars.get(bv)!
  }

  ref(exp: ArkNamedLoc): Variable {
    return this.refs.get(exp)!
  }

  // The definitions of a method, or associated function, that the program gives
  // to a type.
  methods(ty: ArkType, name: string): ArkExp[] {
    return this.declarations.impls.get(ty)?.get(name) ?? []
  }

  // Whether a type has only one descriptor.
  isDeclaredOnce(ty: ArkType): boolean {
    const variable = [...this.declarations.descriptorTypes].find(([, t]) => t === ty)?.[0]
    return variable === undefined || variable.isTopLevel
  }

  // The function that an expression gives, if it is always the same one, and is
  // part of the program.
  calleeOf(exp_: ArkExp): FnInfo | undefined {
    const exp = desugar(exp_)
    if (exp instanceof ArkNamedLoc) {
      // The expression may be part of an earlier line.
      return this.refs.get(exp)?.fn
    }
    if (exp instanceof ArkFn) {
      return this.fns.get(exp)
    }
    if (exp instanceof ArkGlobal) {
      return this.preludeFn(exp)
    }
    if (exp instanceof ArkProperty) {
      const obj = desugar(exp.obj)
      const type = this.describedType(obj)
      const definitions = type === undefined ? [] : this.methods(type, exp.prop)
      const member = obj instanceof ArkNamedLoc ? this.traitMembers.get(this.ref(obj))?.get(exp.prop) : undefined
      const definition = definitions.length === 1 ? definitions[0] : member
      return definition === undefined ? undefined : this.calleeOf(definition)
    }
    return undefined
  }

  // The function that a call calls, if it is always the same one.
  calleeOfCall(exp: ArkCall | ArkInvoke): FnInfo | undefined {
    if (exp instanceof ArkCall) {
      return this.calleeOf(exp.fn)
    }
    const definitions = this.methods(baseType(desugar(exp.obj).type), exp.prop)
    return definitions.length === 1 ? this.calleeOf(definitions[0]) : undefined
  }

  // Whether calling one function may lead to a call of another.
  mayCall(caller: FnInfo, callee: FnInfo): boolean {
    let reached = this.reached.get(caller)
    if (reached === undefined) {
      reached = new Set()
      const pending = [caller]
      while (pending.length > 0) {
        const fn = pending.pop()!
        if (!reached.has(fn)) {
          reached.add(fn)
          pending.push(...fn.calls.map((call) => this.calleeOfCall(call)).filter((next) => next !== undefined))
        }
      }
      this.reached.set(caller, reached)
    }
    return reached.has(callee)
  }

  // The type, which may be a variant of an enum, whose descriptor an expression
  // gives, if it is known.
  describedType(exp: ArkExp): ArkType | undefined {
    if (exp instanceof ArkGlobal) {
      return builtinDescriptorType(exp)
    }
    if (exp instanceof ArkProperty) {
      const type = this.describedType(desugar(exp.obj))
      return type instanceof ArkEnumType ? type.variants.get(exp.prop) : undefined
    }
    return exp instanceof ArkNamedLoc ? this.declarations.descriptorTypes.get(this.ref(exp)) : undefined
  }

  private visit(exp_: ArkExp, frame: Frame, inLoop: boolean) {
    const exp = desugar(exp_)
    const {suspensions} = frame
    const start = suspensions.exps.length
    this.visitParts(exp, frame, inLoop)
    if (exp instanceof ArkYield || exp instanceof ArkCall || exp instanceof ArkInvoke) {
      suspensions.exps.push(exp)
    }
    const end = suspensions.exps.length
    if (end > start) {
      this.suspending.set(exp, {suspensions, start, end})
    }
  }

  private visitParts(exp: ArkExp, frame: Frame, inLoop: boolean) {
    const visit = (e: ArkExp) => this.visit(e, frame, inLoop)
    if (exp instanceof ArkNamedLoc) {
      const variable = lookUp(exp, frame)
      this.refs.set(exp, variable)
      frame.fn.uses.add(variable)
      variable.isShared ||= variable.owner !== frame.fn
    } else if (exp instanceof ArkGlobal) {
      this.usesContinuations ||= exp.name === 'reset'
      const fnExp = preludeFns.get(exp.name)
      if (fnExp !== undefined && !this.fns.has(fnExp)) {
        this.visitFn(fnExp, new FnInfo(exp.name, fnExp), {
          fn: this.topLevel, locals: [], captures: [], suspensions: new Suspensions(),
        })
      }
    } else if (exp instanceof ArkFn) {
      this.visitFn(exp, new FnInfo('(anonymous function)', exp), frame)
    } else if (exp instanceof ArkLet) {
      this.visitLet(exp, frame, inLoop)
    } else if (exp instanceof ArkSet) {
      visit(exp.lexp)
      if (exp.lexp instanceof ArkNamedLoc) {
        this.ref(exp.lexp).isAssigned = true
      }
      visit(exp.exp)
    } else if (exp instanceof ArkLoop) {
      this.visit(exp.body, frame, true)
    } else if (exp instanceof ArkCall) {
      frame.fn.calls.push(exp)
      visit(exp.fn)
      exp.args.forEach(visit)
    } else if (exp instanceof ArkInvoke) {
      frame.fn.calls.push(exp)
      visit(exp.obj)
      exp.args.forEach(visit)
      exp.typeArgs?.args.flat().forEach(visit)
    } else if (exp instanceof ArkProperty || exp instanceof ArkIsVariant) {
      visit(exp instanceof ArkProperty ? exp.obj : exp.exp)
    } else if (exp instanceof ArkStructDecl) {
      this.visitFns(exp.structType.name, exp.defaults, frame)
    } else if (exp instanceof ArkEnumDecl) {
      for (const [name, defaults] of exp.defaults) {
        this.visitFns(`${exp.enumType.name}.${name}`, defaults, frame)
      }
    } else if (exp instanceof ArkImpl) {
      this.visitImpl(exp, frame, inLoop)
    } else if (exp instanceof ArkStructLiteral) {
      if (exp.descriptor !== undefined) {
        visit(exp.descriptor)
      }
      exp.members.forEach(visit)
    } else if (exp instanceof ArkListLiteral) {
      exp.list.forEach(visit)
    } else if (exp instanceof ArkMapLiteral) {
      for (const [key, value] of exp.map) {
        visit(key)
        visit(value)
      }
    } else if (exp instanceof ArkSequence) {
      exp.exps.forEach(visit)
    } else if (exp instanceof ArkIf) {
      visit(exp.cond)
      visit(exp.thenExp)
      if (exp.elseExp !== undefined) {
        visit(exp.elseExp)
      }
    } else if (exp instanceof ArkAnd || exp instanceof ArkOr) {
      visit(exp.left)
      visit(exp.right)
    } else if (exp instanceof ArkBreak || exp instanceof ArkReturn || exp instanceof ArkAwait) {
      visit(exp.exp)
    } else if (exp instanceof ArkLaunch) {
      // The task can use all the variables of the function that launches it.
      const fn = new FnInfo(frame.fn.name, exp)
      this.fns.set(exp, fn)
      frame.fn.children.push(fn)
      this.visit(exp.exp, {
        fn, locals: [...frame.locals], captures: frame.captures, suspensions: new Suspensions(),
      }, false)
    }
    // Other expressions have no parts.
  }

  private visitFns(typeName: string, fns: Map<string, ArkFn>, frame: Frame) {
    for (const [name, fn] of fns) {
      this.visitFn(fn, new FnInfo(`${typeName}.${name}`, fn), frame)
    }
  }

  private visitImpl(exp: ArkImpl, frame: Frame, inLoop: boolean) {
    this.visit(exp.descriptor, frame, inLoop)
    const type = this.describedType(desugar(exp.descriptor))!
    const {impls} = this.declarations
    const methods = impls.get(type) ?? new Map<string, ArkExp[]>()
    impls.set(type, methods)
    for (const [name, method_] of exp.methods) {
      const method = desugar(method_)
      if (method instanceof ArkFn) {
        this.visitFn(method, new FnInfo(name, method), frame)
      } else {
        const {exps} = frame.suspensions
        const start = exps.length
        this.visit(method, frame, inLoop)
        exps.slice(start).forEach((call) => this.methodMakers.add(call))
      }
      methods.set(name, [...methods.get(name) ?? [], method])
    }
  }

  private visitFn(exp: ArkFn, fn: FnInfo, frame: Frame) {
    this.fns.set(exp, fn)
    frame.fn.children.push(fn)
    this.visit(exp.body, {
      fn,
      locals: [...fn.params],
      captures: exp.capturedVars.map((v) => lookUp(v, frame)),
      suspensions: new Suspensions(),
    }, false)
  }

  private visitLet(exp: ArkLet, frame: Frame, inLoop: boolean) {
    for (const bv of exp.boundVars) {
      const {name, type, isVar} = bv.location
      const variable = new Variable(name, type, frame.fn, frame.fn === this.topLevel && !inLoop)
      const init = desugar(bv.init)
      if (init instanceof ArkFn) {
        const fn = new FnInfo(name, init)
        if (!isVar) {
          variable.fn = fn
          fn.variable = variable
        }
        this.fns.set(init, fn)
      }
      if (init instanceof ArkStructDecl) {
        this.declarations.descriptorTypes.set(variable, init.structType)
      } else if (init instanceof ArkEnumDecl) {
        this.declarations.descriptorTypes.set(variable, init.enumType)
      } else if (init instanceof ArkStructLiteral && init.descriptor === undefined) {
        this.traitMembers.set(variable, init.members)
      }
      this.boundVars.set(bv, variable)
      frame.locals[bv.index] = variable
      if (exp.keepVars) {
        variable.isShared = true
        this.keptVars.set(bv.index, variable)
      }
    }
    const firstChild = frame.fn.children.length
    for (const bv of exp.boundVars) {
      const init = desugar(bv.init) as ArkFn
      const fn = this.fns.get(init)
      if (fn === undefined) {
        this.visit(init, frame, inLoop)
      } else {
        this.visitFn(init, fn, frame)
      }
      this.earlierFns.set(this.boundVar(bv), frame.fn.children.slice(firstChild))
    }
    this.visit(exp.body, frame, inLoop)
  }

  // Find the variables that each function captures. A static function need
  // not be captured, so repeat until no more functions are found not to be
  // static.
  private findCaptures() {
    let isChanged: boolean
    const visit = (fn: FnInfo) => {
      fn.children.forEach(visit)
      for (const v of [...fn.uses, ...fn.children.flatMap((child) => [...child.captures])]) {
        // A function can refer to itself without capturing the variable that
        // is bound to it.
        if (v.owner !== fn && v.fn !== fn && !v.isGlobal && !v.isStaticFn && !fn.captures.has(v)) {
          fn.captures.add(v)
          isChanged = true
        }
      }
    }
    do {
      isChanged = false
      visit(this.topLevel)
    } while (isChanged)

    const captured = new Set([...this.fns.values()].flatMap((fn) => [...fn.captures]))
    for (const v of captured) {
      v.isInCell = v.isAssigned
        || (this.earlierFns.get(v) ?? []).some((fn) => fn.captures.has(v))
    }
  }

  // Find which functions may be suspended. Assume that each is not until it is found
  // to have a call that may be.
  private findSuspendable() {
    let isChanged: boolean
    do {
      isChanged = false
      for (const fn of this.fns.values()) {
        if (!fn.maySuspend && fn.exp instanceof ArkFn && fn.calls.some((call) => this.callMaySuspend(call))) {
          fn.maySuspend = true
          isChanged = true
        }
      }
    } while (isChanged)
  }
}

function lookUp(ref: ArkNamedLoc, frame: Frame): Variable {
  return (ref instanceof ArkLocal ? frame.locals : frame.captures)[ref.index]
}
