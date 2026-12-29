// Interpreter for flattened Ark.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {
  type Instruction, type Operation, type Task, run, sleep, spawn,
} from 'effection'
import {type Interval} from 'ohm-js'

import {
  ArkAwaitInst, ArkBlockCloseInst, type ArkBlockOpenInst, ArkBreakInst, ArkCallableBlockOpenInst,
  ArkCallInst, ArkCaptureInst, ArkContinueInst, ArkElseBlockCloseInst, ArkElseBlockInst,
  ArkFnBlockOpenInst, ArkGeneratorBlockOpenInst, ArkIfBlockOpenInst, type ArkInst, ArkInvokeInst,
  ArkLaunchBlockCloseInst, ArkLaunchBlockOpenInst, ArkLetBlockCloseInst, ArkLetBlockOpenInst,
  ArkLetCopyInst, ArkListLiteralInst, ArkLiteralInst, ArkLocalInst, ArkLoopBlockCloseInst,
  ArkLoopBlockOpenInst, ArkMapLiteralInst, ArkStructLiteralInst, ArkStructDeclInst, ArkEnumDeclInst, ArkIsVariantInst, ArkErrorInst, ArkImplInst, ArkPropertyInst, ArkReturnInst,
  ArkSetCaptureInst, ArkSetLocalInst, ArkSetNamedLocInst, ArkSetPropertyInst, ArkYieldInst,
} from './flatten.js'
import {ArkError, ArkNativeError} from './error.js'
import {
  ArkBoolean, ArkList, ArkMap, ArkVoid,
  ArkStruct, ArkStructDescriptor, ArkEnumDescriptor, ArkAnonymousStruct, ArkOperation, type ArkVal, NativeAsyncFn, NativeFn,
  NativeOperation, ArkRef, ArkClosure, type ArkCallable,
  ArkContinuation, ArkTypedId, ArkUndefined, ArkDone, ArkYielded,
} from './data.js'
import {type ArkType, ArkFnType} from './type.js'
import {
  ArkCapture, ArkLocal, type ArkNamedLoc,
} from './code.js'
import {
  debug,
} from './util.js'

// Each stack frame consists of local variabless, captures, temporaries
// (`memory`), and debug info.
class ArkFrame {
  constructor(
    public locals: ArkRef[] = [],
    public captures: ArkRef[] = [],
    public memory: Map<symbol, ArkVal> = new Map(),
    public debug = new ArkFrameDebugInfo(),
  ) {}
}

class ArkFrameDebugInfo {
  constructor(
    public callerName?: string,

    public sourceLoc?: Interval,
  ) {}
}

export class ArkState {
  // Whether the state is that of a generator's body.
  public inGenerator = false

  public loopStack: ArkBlockOpenInst[] = []

  constructor(
    public inst?: ArkInst,
    public readonly frame = new ArkFrame(),
    public outerState?: ArkState,
  ) {}

  push(items: ArkRef[]) {
    this.frame.locals.push(...items)
    return this
  }

  // A copy of a generator's state, to resume it: the generator's own
  // locals, temporaries and loops are copied, and its captures are shared.
  resumeFrom(outerState?: ArkState): ArkState {
    const frame = this.frame
    const state = new ArkState(
      this.inst,
      new ArkFrame(
        frame.locals.map((ref) => new ArkRef(ref.get())),
        frame.captures,
        new Map(frame.memory),
        frame.debug,
      ),
      outerState,
    )
    state.inGenerator = true
    state.loopStack = [...this.loopStack]
    return state
  }

  pop(nItems: number) {
    for (let i = 0; i < nItems; i += 1) {
      this.frame.locals.pop()
    }
  }

  // If `signal' is given, aborting it stops the program, including any
  // operation it is waiting for, and `run' throws an error.
  async run(signal?: AbortSignal): Promise<ArkVal> {
    const task = evalFlat(this)
    const halt = async () => {
      // Effection does not halt the task until the result is awaited.
      await task.halt()
    }
    signal?.addEventListener('abort', halt, {once: true})
    try {
      return await task
    } finally {
      signal?.removeEventListener('abort', halt)
    }
  }
}

export class ArkRuntimeError extends ArkError {
  constructor(
    public ark: ArkState,
    message: string,
    sourceLoc?: Interval,
    options: ErrorOptions = {},
  ) {
    super(message, sourceLoc, options)
  }
}

class ArkFlatClosure extends ArkClosure {
  constructor(params: ArkTypedId[], returnType: ArkType, captures: ArkRef[], public body: ArkInst) {
    super(params, returnType, captures)
  }

  async call(locals: ArkRef[]) {
    return evalFlat(new ArkState(this.body, new ArkFrame(locals, this.captures)))
  }
}
// Calling a generator function runs its body until it yields or ends, and
// gives a Step: see ArkGenerator.
class ArkFlatGeneratorClosure extends ArkFlatClosure {
  async call(locals: ArkRef[]) {
    const state = new ArkState(this.body, new ArkFrame(locals, this.captures))
    state.inGenerator = true
    return evalFlat(state)
  }
}

function evalRef(frame: ArkFrame, lexp: ArkNamedLoc): ArkRef {
  if (lexp instanceof ArkLocal) {
    return frame.locals[lexp.index]
  } else if (lexp instanceof ArkCapture) {
    return frame.captures[lexp.index]
  }
  /* c8 ignore next 2 */
  throw new Error('invalid ArkNamedLoc')
}

function makeLocals(typedIds: ArkTypedId[], vals: ArkVal[]): ArkRef[] {
  const locals: ArkRef[] = typedIds.map(
    (_val, index) => new ArkRef(vals[index] ?? ArkUndefined()),
  )
  if (vals.length > typedIds.length) {
    locals.push(...vals.slice(typedIds.length).map((val) => new ArkRef(val)))
  }
  return locals
}

function evalFlat(outerArk: ArkState): Task<ArkVal> {
  return run(() => doEvalFlat(outerArk))
}

// If an error comes from native code, report it at the given instruction.
function locateError(ark: ArkState, inst: ArkInst, error: unknown): unknown {
  return error instanceof ArkNativeError
    ? new ArkRuntimeError(ark, error.message, inst.sourceLoc, {cause: error})
    : error
}

function atInst<T>(ark: ArkState, inst: ArkInst, f: () => T): T {
  try {
    return f()
  } catch (error) {
    throw locateError(ark, inst, error)
  }
}

function* call(
  ark: ArkState,
  inst: ArkCallInst | ArkInvokeInst,
  callable: ArkCallable,
  args: ArkVal[],
): Generator<Instruction, [ArkState, ArkInst | undefined]> {
  if (callable instanceof ArkFlatClosure) {
    ark.inst = inst
    ark = new ArkState(
      callable.body,
      new ArkFrame(
        makeLocals(callable.params ?? [], args),
        callable.captures,
        new Map(),
        new ArkFrameDebugInfo(inst.name, inst.sourceLoc),
      ),
      ark,
    )
    ark.inGenerator = callable instanceof ArkFlatGeneratorClosure
    return [ark, ark.inst]
  } else if (callable instanceof ArkContinuation) {
    // Resume a copy of the generator's state at its `yield', which gets
    // the value passed (`void' if none is).
    ark.inst = inst
    const yieldInst = callable.state.inst!
    ark = callable.state.resumeFrom(ark)
    ark.frame.memory.set(yieldInst.id, args[0] ?? ArkVoid())
    return [ark, yieldInst.next]
  } else if (callable instanceof NativeFn
    || callable instanceof NativeAsyncFn
    || callable instanceof NativeOperation) {
    let result: ArkVal
    try {
      result = yield* callable.body(...args)
    } catch (error) {
      throw locateError(ark, inst, error)
    }
    ark.frame.memory.set(inst.id, result)
    return [ark, inst.next]
  } else {
    throw new ArkRuntimeError(ark, 'Invalid call', inst.sourceLoc)
  }
}

function* doEvalFlat(outerArk: ArkState): Operation<ArkVal> {
  let ark: ArkState | undefined = outerArk
  let inst = ark.inst
  let prevInst
  let counter = 0
  while (inst !== undefined) {
    prevInst = inst
    counter += 1
    if (counter % 100000 === 0) {
      yield* sleep(0)
    }
    const mem: Map<symbol, ArkVal> = ark.frame.memory
    if (inst instanceof ArkLiteralInst) {
      mem.set(inst.id, inst.val)
      inst = inst.next
    } else if (inst instanceof ArkLetCopyInst) {
      mem.set(inst.id, mem.get(inst.argId)!)
      inst = inst.next
    } else if (inst instanceof ArkLaunchBlockCloseInst) {
      const result = mem.get(inst.blockId)!
      mem.set(inst.id, result)
      return result
    } else if (inst instanceof ArkElseBlockInst) {
      mem.set(inst.id, mem.get(inst.ifBlockId)!)
      inst = inst.matchingClose.next
    } else if (inst instanceof ArkLoopBlockCloseInst) {
      inst = inst.matchingOpen.next
    } else if (inst instanceof ArkElseBlockCloseInst) {
      const result = mem.get(inst.blockId)!
      mem.set(inst.matchingOpen.id, result)
      mem.set(inst.id, result)
      inst = inst.next
    } else if (inst instanceof ArkLetBlockCloseInst) {
      mem.set(inst.id, mem.get(inst.blockId)!)
      // Pop locals introduced in this block.
      const letInst = inst.matchingOpen as ArkLetBlockOpenInst
      if (!letInst.keepVars) {
        ark.pop(letInst.vars.length)
      }
      inst = inst.next
    } else if (inst instanceof ArkBlockCloseInst) {
      mem.set(inst.id, mem.get(inst.blockId)!)
      inst = inst.next
    } else if (inst instanceof ArkIfBlockOpenInst) {
      mem.set(inst.matchingClose.id, ArkVoid())
      const result = mem.get(inst.condId)!
      mem.set(inst.id, result)
      if (result !== ArkBoolean(false)) {
        inst = inst.next
      } else {
        inst = inst.matchingClose.next
      }
    } else if (inst instanceof ArkLoopBlockOpenInst) {
      ark.loopStack.unshift(inst)
      inst = inst.next
    } else if (inst instanceof ArkLaunchBlockOpenInst) {
      const innerArk = new ArkState(
        inst.next,
        new ArkFrame(
          [...ark.frame.locals],
          [...ark.frame.captures],
          new Map(ark.frame.memory.entries()),
          ark.frame.debug,
        ),
        ark.outerState,
      )
      const operation = yield* spawn(() => doEvalFlat(innerArk))
      const result = new ArkOperation(operation)
      mem.set(inst.id, result)
      // The ArkOperation becomes the result of the entire block.
      mem.set(inst.matchingClose.id, result)
      inst = inst.matchingClose.next
    } else if (inst instanceof ArkCallableBlockOpenInst) {
      const captures = []
      for (const v of inst.capturedVars) {
        captures.push(evalRef(ark.frame, v))
      }
      let Constructor
      if (inst instanceof ArkFnBlockOpenInst) {
        Constructor = ArkFlatClosure
      } else if (inst instanceof ArkGeneratorBlockOpenInst) {
        Constructor = ArkFlatGeneratorClosure
      } else {
        /* c8 ignore next 2 */
        throw new Error('invalid ArkCallableBlockOpenInst')
      }
      const result = new Constructor(inst.params, inst.returnType, captures, inst.next!)
      mem.set(inst.matchingClose.id, result)
      inst = inst.matchingClose.next
    } else if (inst instanceof ArkLetBlockOpenInst) {
      ark.push(makeLocals(inst.vars.map((v) => new ArkTypedId(v.name, v.type)), []))
      inst = inst.next
    } else if (inst instanceof ArkAwaitInst) {
      const operation = (mem.get(inst.argId)! as ArkOperation).operation as Operation<ArkVal>
      const result = yield* operation
      mem.set(inst.id, result)
      inst = inst.next
    } else if (inst instanceof ArkBreakInst) {
      const result = mem.get(inst.argId)!
      mem.set(inst.id, result)
      mem.set(inst.loopInst.matchingClose.id, result)
      const nPops = ark.frame.locals.length - inst.loopInst.localsDepth
      ark.pop(nPops)
      inst = ark.loopStack.shift()!.matchingClose.next
    } else if (inst instanceof ArkContinueInst) {
      mem.set(inst.id, ArkVoid())
      const nPops = ark.frame.locals.length - inst.loopInst.localsDepth
      ark.pop(nPops)
      inst = ark.loopStack[0]
    } else if (inst instanceof ArkYieldInst) {
      // Return a Step.Yielded whose `next' resumes the generator from here.
      // The generator's state is not used again, except to copy it.
      if (!ark.inGenerator) {
        /* c8 ignore next 2 */
        throw new ArkRuntimeError(ark, 'yield outside a generator', inst.sourceLoc)
      }
      ark.inst = inst
      const result = ArkYielded(mem.get(inst.argId)!, new ArkContinuation(ark))
      const genState = ark
      ark = ark.outerState
      genState.outerState = undefined
      if (ark === undefined) {
        return result
      }
      const caller = ark.inst!
      inst = caller.next
      prevInst = caller
      ark.frame.memory.set(caller.id, result)
    } else if (inst instanceof ArkReturnInst) {
      // Returning from a generator ends it.
      const result = ark.inGenerator ? ArkDone() : mem.get(inst.argId)!
      ark = ark.outerState
      if (ark === undefined) {
        return result
      }
      const caller = ark.inst!
      inst = caller.next
      prevInst = caller
      ark.frame.memory.set(caller.id, result)
    } else if (inst instanceof ArkCallInst) {
      const callable = mem.get(inst.fnId)! as ArkCallable
      const args = inst.argIds.map((id) => mem.get(id)!);
      [ark, inst] = yield* call(ark, inst, callable, args)
    } else if (inst instanceof ArkInvokeInst) {
      const obj = mem.get(inst.objId)!
      const {impls, prop} = inst
      const method: ArkCallable = atInst(ark, inst, () => impls.getMethod(obj, prop))
      const args = inst.argIds.map((id) => mem.get(id)!)
      if (inst.prop === 'equals' && !inst.impls.mayEqual(obj, args[0])) {
        mem.set(inst.id, ArkBoolean(false))
        inst = inst.next
      } else {
        [ark, inst] = yield* call(ark, inst, method, [obj, ...args])
      }
    } else if (inst instanceof ArkSetNamedLocInst) {
      const result = mem.get(inst.valId)!
      let ref: ArkRef
      if (inst instanceof ArkSetCaptureInst) {
        ref = ark.frame.captures[inst.lexpIndex]
      } else if (inst instanceof ArkSetLocalInst) {
        ref = ark.frame.locals[inst.lexpIndex]
      } else {
        /* c8 ignore next 2 */
        throw new Error('invalid ArkSetNamedLocInst')
      }
      mem.set(inst.id, result)
      ref.set(result)
      inst = inst.next
    } else if (inst instanceof ArkSetPropertyInst) {
      const result = mem.get(inst.valId)!
      const obj = mem.get(inst.lexpId)!
      const {impls, prop} = inst
      atInst(ark, inst, () => impls.setProperty(obj, prop, result))
      mem.set(inst.id, result)
      inst = inst.next
    } else if (inst instanceof ArkStructLiteralInst) {
      const members = new Map<string, ArkVal>()
      for (const [k, v] of inst.members) {
        members.set(k, mem.get(v)!)
      }
      const descriptor = inst.descriptorId === undefined
        ? ArkAnonymousStruct
        : mem.get(inst.descriptorId) as ArkStructDescriptor
      mem.set(inst.id, new ArkStruct(descriptor, members))
      inst = inst.next
    } else if (inst instanceof ArkImplInst) {
      const methods = new Map<string, ArkVal>()
      for (const [k, v] of inst.methods) {
        methods.set(k, mem.get(v)!)
      }
      inst.impls.addMethods(mem.get(inst.descriptorId) as ArkStructDescriptor, methods)
      mem.set(inst.id, ArkVoid())
      inst = inst.next
    } else if (inst instanceof ArkStructDeclInst) {
      const defaults = new Map<string, ArkVal>()
      for (const [k, v] of inst.defaults) {
        defaults.set(k, mem.get(v)!)
      }
      mem.set(inst.id, new ArkStructDescriptor(inst.name, inst.memberNames, defaults))
      inst = inst.next
    } else if (inst instanceof ArkEnumDeclInst) {
      mem.set(inst.id, new ArkEnumDescriptor(inst.name, inst.variants.map(
        ([name, memberNames, defaultIds]) => [
          name,
          memberNames,
          new Map([...defaultIds].map(([k, v]) => [k, mem.get(v)!])),
        ],
      )))
      inst = inst.next
    } else if (inst instanceof ArkIsVariantInst) {
      mem.set(inst.id, ArkBoolean(ArkEnumDescriptor.isVariant(mem.get(inst.valId)!, inst.variant)))
      inst = inst.next
    } else if (inst instanceof ArkErrorInst) {
      throw new ArkRuntimeError(ark, inst.message, inst.sourceLoc)
    } else if (inst instanceof ArkListLiteralInst) {
      mem.set(inst.id, new ArkList(inst.valIds.map((id) => mem.get(id)!)))
      inst = inst.next
    } else if (inst instanceof ArkMapLiteralInst) {
      const map = new Map<ArkVal, ArkVal>()
      for (const [k, v] of inst.map) {
        map.set(mem.get(k)!, mem.get(v)!)
      }
      mem.set(inst.id, new ArkMap(map))
      inst = inst.next
    } else if (inst instanceof ArkPropertyInst) {
      const obj = mem.get(inst.objId)!
      const {impls, prop} = inst
      const result: ArkVal = atInst(ark, inst, () => impls.getProperty(obj, prop))
      mem.set(inst.id, result)
      inst = inst.next
    } else if (inst instanceof ArkCaptureInst) {
      const capture = ark.frame.captures[inst.index].get()
      if (capture === undefined) {
        /* c8 ignore next 2 */
        throw new Error('undefined capture')
      }
      mem.set(inst.id, capture)
      inst = inst.next
    } else if (inst instanceof ArkLocalInst) {
      const local = ark.frame.locals[inst.index].get()
      if (local === undefined) {
        /* c8 ignore next 2 */
        throw new Error('undefined local')
      }
      mem.set(inst.id, local)
      inst = inst.next
    } else {
      /* c8 ignore next 2 */
      throw new Error('invalid ArkInst')
    }
  }
  return prevInst ? ark.frame.memory.get(prevInst.id)! : ArkUndefined()
}
