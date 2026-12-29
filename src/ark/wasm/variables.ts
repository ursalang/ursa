// Find how each function and variable of an Ark program is used, to decide how
// to represent it in WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {
  ArkAnd, ArkBreak, ArkCall, type ArkExp, ArkFn, ArkIf, ArkInvoke, ArkLet, ArkLocal,
  ArkLoop, type ArkNamedLoc, ArkNamedLoc as NamedLoc, ArkOr, ArkReturn, ArkSequence, ArkSet, ArkTyped,
  type ArkBoundVar,
} from '../code.js'
import {type ArkType} from '../type.js'

// A function, or the top level of a program.
export class FnInfo {
  // The variables of other functions that the function uses. (Its own
  // variables may also be included.)
  uses = new Set<Variable>()

  // The functions directly inside this one.
  children: FnInfo[] = []

  // The variables that the function's closure must hold.
  captures = new Set<Variable>()

  // The variable that is bound to the function, if there is one.
  variable: Variable | undefined

  params: Variable[]

  constructor(
    public readonly name: string,
    // Undefined for the top level.
    public readonly exp?: ArkFn,
  ) {
    this.params = exp?.params.map((p) => new Variable(p.name, p.type, this, false)) ?? []
  }

  // Whether the function has no captures, so that it can be called without a
  // closure.
  get isStatic(): boolean {
    return this.captures.size === 0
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
}

export class ProgramInfo {
  readonly topLevel = new FnInfo('main')

  private readonly fns = new Map<ArkFn, FnInfo>()

  private readonly boundVars = new Map<ArkBoundVar, Variable>()

  private readonly refs = new Map<ArkNamedLoc, Variable>()

  // For each variable declared by a `let', the functions that are made before
  // it is set.
  private readonly earlierFns = new Map<Variable, FnInfo[]>()

  constructor(program: ArkExp) {
    this.visit(program, {fn: this.topLevel, locals: [], captures: []}, false)
    this.findCaptures()
  }

  fn(exp: ArkFn): FnInfo {
    return this.fns.get(exp)!
  }

  boundVar(bv: ArkBoundVar): Variable {
    return this.boundVars.get(bv)!
  }

  ref(exp: ArkNamedLoc): Variable {
    return this.refs.get(exp)!
  }

  private visit(exp: ArkExp, frame: Frame, inLoop: boolean) {
    const visit = (e: ArkExp) => this.visit(e, frame, inLoop)
    if (exp instanceof NamedLoc) {
      const variable = lookUp(exp, frame)
      this.refs.set(exp, variable)
      frame.fn.uses.add(variable)
      variable.isShared ||= variable.owner !== frame.fn
    } else if (exp instanceof ArkFn) {
      this.visitFn(exp, new FnInfo('(anonymous function)', exp), frame)
    } else if (exp instanceof ArkLet) {
      this.visitLet(exp, frame, inLoop)
    } else if (exp instanceof ArkSet) {
      visit(exp.lexp)
      if (exp.lexp instanceof NamedLoc) {
        this.ref(exp.lexp).isAssigned = true
      }
      visit(exp.exp)
    } else if (exp instanceof ArkLoop) {
      this.visit(exp.body, frame, true)
    } else if (exp instanceof ArkCall) {
      visit(exp.fn)
      exp.args.forEach(visit)
    } else if (exp instanceof ArkInvoke) {
      visit(exp.obj)
      exp.args.forEach(visit)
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
    } else if (exp instanceof ArkBreak || exp instanceof ArkReturn || exp instanceof ArkTyped) {
      visit(exp.exp)
    }
    // Other expressions either have no parts, or are not yet supported, which
    // is reported when code is generated for them.
  }

  private visitFn(exp: ArkFn, fn: FnInfo, frame: Frame) {
    this.fns.set(exp, fn)
    frame.fn.children.push(fn)
    this.visit(exp.body, {
      fn,
      locals: [...fn.params],
      captures: exp.capturedVars.map((v) => lookUp(v, frame)),
    }, false)
  }

  private visitLet(exp: ArkLet, frame: Frame, inLoop: boolean) {
    for (const bv of exp.boundVars) {
      const {name, type, isVar} = bv.location
      const variable = new Variable(name, type, frame.fn, frame.fn === this.topLevel && !inLoop)
      if (bv.init.constructor === ArkFn) {
        const fn = new FnInfo(name, bv.init)
        if (!isVar) {
          variable.fn = fn
          fn.variable = variable
        }
        this.fns.set(bv.init, fn)
      }
      this.boundVars.set(bv, variable)
      frame.locals[bv.index] = variable
    }
    const firstChild = frame.fn.children.length
    for (const bv of exp.boundVars) {
      const fn = this.fns.get(bv.init as ArkFn)
      if (fn === undefined) {
        this.visit(bv.init, frame, inLoop)
      } else {
        this.visitFn(bv.init as ArkFn, fn, frame)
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
}

function lookUp(ref: ArkNamedLoc, frame: Frame): Variable {
  return (ref instanceof ArkLocal ? frame.locals : frame.captures)[ref.index]
}
