// Delimited continuations in WebAssembly.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {
  anyref, type Assembler, assembler, type Code, externref, type Func, funcref, type Global, i32, refNull, type ValType,
} from './encoder.js'
import {type BuiltinMethod, type Runtime} from './runtime.js'

const asm = assembler([])

// A function that may reach a `shift' has two versions. The normal one is used
// where there is no `reset' that the `shift' could go to, so that calling `shift'
// is an error. The suspendable one is a state machine: see `Levels'. A closure
// holds both.
//
// `shift' does not itself suspend anything, but sets the global `target', and
// returns. Whenever a suspendable function returns to another, the caller checks
// `target'. If it is set, the value returned is meaningless; the caller adds a
// frame, which says how to resume it, to a list, and returns too. This goes on
// until it reaches the `reset', which is in `run'. The frames are then those of
// the continuation, from the innermost outwards.
//
// To resume the continuation, `run' resumes the first frame, passes the value that
// it returns to the second, and so on. A frame is not changed when it is resumed, so
// this can be done any number of times. Frames may be in several continuations.
export class Continuations {
  // A prompt has nothing in it, but is different from all others.
  readonly promptType: number

  readonly promptRef: ValType

  // A frame: its first field is a function, of type `stepType', that resumes it
  // with a given value. The others are the next frame; whether the frame has been
  // resumed; and the name of a variable because of which it can only be resumed
  // once, or null. Subtypes have further fields for the function's state.
  readonly frameType: number

  readonly frameRef: ValType

  readonly stepType: number

  // The prompts of the `reset's that the running code is inside, innermost first.
  private readonly contextType: number

  private readonly contextRef: ValType

  // The closure of a continuation, which has its prompt and its first frame.
  private readonly continuationType: number

  constructor(private readonly runtime: Runtime) {
    const {module} = runtime
    this.promptType = module.structType([])
    this.promptRef = refNull(this.promptType)
    // The next frame, and the outer context, are of the same type as what holds them, but
    // `ModuleBuilder' does not support recursive types.
    this.frameType = module.structType(this.frameFields([]))
    this.frameRef = refNull(this.frameType)
    this.stepType = module.funcType([this.frameRef, anyref], [anyref])
    this.contextType = module.structType([{type: this.promptRef}, {type: anyref}])
    this.contextRef = refNull(this.contextType)
    this.continuationType = module.structType(
      [...runtime.closureFields, {type: this.promptRef}, {type: this.frameRef}],
      runtime.closureType,
    )
  }

  private frameFields(types: ValType[]): {type: ValType, isMutable?: boolean}[] {
    return [
      {type: funcref},
      {type: anyref, isMutable: true},
      {type: i32, isMutable: true},
      {type: externref},
      ...types.map((type) => ({type})),
    ]
  }

  // A type of frame with fields for a function's state, the first of which has
  // the index `firstStateField'.
  frameSubtype(types: ValType[]): number {
    return this.runtime.module.structType(this.frameFields(types), this.frameType)
  }

  get firstStateField(): number {
    return 4
  }

  // Globals. As the lines of a session share them, they have names.

  private global(name: string, type: ValType): Global {
    return this.runtime.sharedVariable(`continuation ${name}`, type)
  }

  get context(): Global {
    return this.global('context', this.contextRef)
  }

  // The prompt to whose `reset' the running function is being suspended, or null.
  private get target(): Global {
    return this.global('target', this.promptRef)
  }

  // The function that was given to `shift'.
  private get handler(): Global {
    return this.global('handler', this.runtime.closureRef)
  }

  // For `resumeLater', the frames of the continuation to resume, and the value to give
  // it.
  private get resumed(): Global {
    return this.global('resumed', refNull(this.continuationType))
  }

  private get value(): Global {
    return this.global('value', anyref)
  }

  // The first and last frames added since `shift' was called.
  private get first(): Global {
    return this.global('first', this.frameRef)
  }

  private get last(): Global {
    return this.global('last', this.frameRef)
  }

  noContext(): Code {
    return asm`ref.null ${this.contextType}`
  }

  // Whether the function just called was suspended.
  isSuspended(): Code {
    return asm`global.get ${this.target} ref.is_null i32.eqz`
  }

  // Add a new frame, given the function that resumes it, code for the name of the
  // variable that is shared, and its state.
  addFrame(type: number, step: Func, variable: Code, state: Code): Code {
    return asm`
      ref.func ${step} ref.null any i32.const 0 ${variable} ${state} struct.new ${type}
      call ${this.runtime.func('add frame', {f: this.frameRef}, [], {}, (a) => a`
        global.get ${this.first} ref.is_null
        if void local.get $f global.set ${this.first}
        else global.get ${this.last} local.get $f struct.set ${this.frameType} 1
        end
        local.get $f global.set ${this.last}`)}`
  }

  // Run code that is called by a normal function, and gives a value of the given
  // type. It can't be suspended by a `shift' from inside it to outside it.
  isolate(name: string, func: Func, params: ValType[], result: ValType): Func {
    const {module} = this.runtime
    const context = params.length
    return module.addFunction({
      name,
      type: module.funcType(params, [result]),
      locals: [this.contextRef],
      code: asm`
        global.get ${this.context} local.set ${context}
        ${this.noContext()} global.set ${this.context}
        ${params.flatMap((_, i) => asm`local.get ${i}`)} call ${func}
        local.get ${context} global.set ${this.context}`,
    })
  }

  // Run either a function that is given one argument, or some frames, up to a new
  // `reset' with the given prompt. If it is itself suspended, return as any suspendable
  // function does.
  private run(): Func {
    const {closureRef, closureType} = this.runtime
    const {continuationType} = this
    const runFrameType = this.frameSubtype([this.promptRef, this.frameRef])
    const field = (a: Assembler, i: number) => a`local.get $f struct.get ${this.frameType} ${i}`
    return this.runtime.func('run to reset', {
      prompt: this.promptRef, body: closureRef, v: anyref, rest: this.frameRef,
    }, [anyref], {
      outer: this.contextRef, f: this.frameRef, k: refNull(continuationType),
    }, (a) => {
      const resumeReset = this.stepFunc('resume reset', runFrameType, (state) => asm`
        ${state(0)} ref.null ${closureType} local.get 1 ${state(1)} call ${this.run()}`)
      return a`
      global.get ${this.context} local.set $outer
      local.get $prompt local.get $outer struct.new ${this.contextType} global.set ${this.context}
      loop void
        local.get $body ref.is_null
        if void
          local.get $rest ref.is_null
          if void
            local.get $outer global.set ${this.context}
            local.get $v return
          end
          local.get $rest local.set $f
          ${field(a, 3)} ref.is_null i32.eqz
          if void
            ${field(a, 2)}
            if void ${field(a, 3)} call ${this.runtime.imported('continuation', 'resumedTwice', [externref], [])} end
            local.get $f i32.const 1 struct.set ${this.frameType} 2
          end
          ${field(a, 1)} ref.cast_null ${this.frameType} local.set $rest
          local.get $f local.get $v ${field(a, 0)} ref.cast ${this.stepType} call_ref ${this.stepType} local.set $v
        else
          local.get $body local.get $v ref.null ${closureType} local.set $body
          call ${this.runtime.callClosure(1, true)} local.set $v
        end
        ${this.isSuspended()}
        if void
          global.get ${this.first} ref.is_null
          if void local.get $rest global.set ${this.first}
          else global.get ${this.last} local.get $rest struct.set ${this.frameType} 1
          end
          global.get ${this.first} local.set $f
          ref.null ${this.frameType} global.set ${this.first} ref.null ${this.frameType} global.set ${this.last}
          global.get ${this.target} local.get $prompt ref.eq i32.eqz
          if void
            ${this.addFrame(runFrameType, resumeReset, a`ref.null externref`, a`local.get $prompt local.get $f`)}
            local.get $outer global.set ${this.context}
            ref.null any return
          end
          ref.null ${this.promptType} global.set ${this.target}
          global.get ${this.resumed} local.tee $k ref.is_null i32.eqz
          if void
            ref.null ${continuationType} global.set ${this.resumed}
            global.get ${this.value} local.set $v ref.null any global.set ${this.value}
            local.get $k struct.get ${continuationType} ${this.runtime.firstCapture + 1} local.set $rest
            local.get $f ref.is_null i32.eqz
            if void
              ref.func ${resumeReset} local.get $f i32.const 0 ref.null externref local.get $prompt local.get $rest
              struct.new ${runFrameType} local.set $rest
            end
            br 2
          end
          global.get ${this.handler} local.set $body
          ref.null ${closureType} global.set ${this.handler}
          local.get $prompt local.get $f call ${this.newContinuation()} local.set $v
          ref.null ${this.frameType} local.set $rest
        end
        br 0
      end
      unreachable`
    })
  }

  // A function that resumes a frame of the given type. `makeCode' is given code for
  // each part of the state; the value is in local 1.
  stepFunc(name: string, type: number, makeCode: (state: (index: number) => Code) => Code): Func {
    return this.runtime.module.addFunction({
      name,
      type: this.stepType,
      locals: [],
      code: makeCode((index) => asm`local.get 0 ref.cast ${type} struct.get ${type} ${this.firstStateField + index}`),
    })
  }

  // Make the closure of a continuation. Calling it runs the frames in a new
  // `reset', with the same prompt.
  private newContinuation(): Func {
    const {closureRef, closureType} = this.runtime
    const type = this.continuationType
    const field = (i: number) => asm`
      local.get 0 ref.cast ${type} struct.get ${type} ${this.runtime.firstCapture + i}`
    const resume = this.codeFunc('continuation', 1, () => asm`
      ${field(0)} ref.null ${closureType} local.get 1 ${field(1)} call ${this.run()}`)
    return this.runtime.func('new continuation', {p: this.promptRef, f: this.frameRef}, [closureRef], {}, (a) => (
      this.runtime.newClosure(this.isolated(resume, 1), resume, a`local.get $p local.get $f`, type)
    ))
  }

  // Called when a suspendable function is about to call the closure $c, and return its
  // value. If $c is a continuation for the innermost `reset', and the function is called by
  // `run', the function can return first, so that a `shift' whose function ends by
  // resuming its continuation does not need any more stack. To allow for other
  // callers, this is done like a `shift'. The function should return if the result is
  // true.
  resumeLater(): Func {
    const {closureRef} = this.runtime
    const type = this.continuationType
    return this.runtime.func('resume later', {c: closureRef, v: anyref}, [i32], {}, (a) => a`
      local.get $c ref.test ${type} i32.eqz
      if void i32.const 0 return end
      local.get $c ref.cast ${type} struct.get ${type} ${this.runtime.firstCapture}
      global.get ${this.context} struct.get ${this.contextType} 0 ref.eq i32.eqz
      if void i32.const 0 return end
      local.get $c ref.cast ${type} global.set ${this.resumed}
      local.get $v global.set ${this.value}
      global.get ${this.context} struct.get ${this.contextType} 0 global.set ${this.target}
      i32.const 1`)
  }

  // Helper functions with the type of those in closures.
  private codeFunc(name: string, arity: number, makeCode: () => Code): Func {
    return this.runtime.func(name, this.codeParams(arity), [anyref], {}, makeCode)
  }

  private codeParams(arity: number): Record<string, ValType> {
    // Tell the runtime that there are functions with this arity.
    this.runtime.codeType(arity)
    return Object.fromEntries([this.runtime.closureRef, ...Array.from({length: arity}, () => anyref)].map((type, i) => [`p${i}`, type]))
  }

  private isolated(func: Func, arity: number): Func {
    return this.isolate(`${func.name} (isolated)`, func, Object.values(this.codeParams(arity)), anyref)
  }

  // The closure of the global function `reset'.
  reset(): Code {
    return asm`global.get ${this.runtime.constant('closure of reset', this.runtime.closureRef, () => {
      const func = this.codeFunc('reset', 1, () => asm`
        struct.new ${this.promptType} local.get 1 ${this.runtime.convert('Any', 'Fn')}
        call ${this.runtime.func('reset with prompt', {p: this.promptRef, body: this.runtime.closureRef}, [anyref], {}, (a) => a`
          local.get $p local.get $body local.get $p ref.null ${this.frameType} call ${this.run()}`)}`)
      return this.runtime.newClosure(this.isolated(func, 1), func)
    })}`
  }

  // The closure of the method `shift' of prompts.
  shift(): Code {
    const error = this.runtime.error('This prompt\'s `reset\' has finished, or cannot be reached from here')
    const normal = this.codeFunc('shift (isolated)', 2, () => error)
    const {closureRef} = this.runtime
    const func = this.runtime.func('shift', {c: closureRef, self: anyref, f: anyref}, [anyref], {
      context: this.contextRef, prompt: this.promptRef,
    }, (a) => a`
      local.get $self ref.cast ${this.promptType} local.set $prompt
      global.get ${this.context} local.set $context
      loop void
        local.get $context ref.is_null
        if void ${error} end
        local.get $context struct.get ${this.contextType} 0 local.get $prompt ref.eq i32.eqz
        if void
          local.get $context struct.get ${this.contextType} 1 ref.cast_null ${this.contextType} local.set $context
          br 1
        end
      end
      local.get $f ${this.runtime.convert('Any', 'Fn')} global.set ${this.handler}
      local.get $prompt global.set ${this.target}
      ref.null any`)
    return this.runtime.newClosure(normal, func)
  }

  // The suspendable versions of the methods of List that call a function, except for
  // `sortedBy'. So that the frames need not be changed or copied, the result is
  // first made as a linked list, in reverse.
  listMethod(name: 'map' | 'filter'): BuiltinMethod {
    const {runtime} = this
    const {closureRef, itemsType, listRef, listType, module} = runtime
    const resultType = module.structType([{type: anyref}, {type: anyref}, {type: i32}])
    const resultRef = refNull(resultType)
    const frameType = this.frameSubtype([listRef, closureRef, i32, resultRef])
    const item = asm`call ${runtime.listItem()}`
    const func = (): Func => runtime.func(`List.${name} (suspendable)`, {
      l: listRef, f: closureRef, i: i32, r: resultRef, v: anyref, resumed: i32,
    }, [listRef], {n: i32, items: refNull(itemsType)}, (a) => a`
      block void loop void
        local.get $resumed
        if void i32.const 0 local.set $resumed
        else
          local.get $i local.get $l ${runtime.listLength()} i32.ge_s br_if 2
          local.get $f local.get $l local.get $i ${item} call ${runtime.callClosure(1, true)} local.set $v
          ${this.isSuspended()}
          if void
            ${this.addFrame(frameType, step(), a`ref.null externref`, a`local.get $l local.get $f local.get $i local.get $r`)}
            ref.null ${listType} return
          end
        end
        ${name === 'map' ? a`i32.const 1` : a`local.get $v ${runtime.convert('Any', 'Bool')}`}
        if void
          ${name === 'map' ? a`local.get $v` : a`local.get $l local.get $i ${item}`}
          local.get $r
          local.get $r ref.is_null if i32 i32.const 0 else local.get $r struct.get ${resultType} 2 end i32.const 1 i32.add
          struct.new ${resultType} local.set $r
        end
        local.get $i i32.const 1 i32.add local.set $i
        br 0
      end end
      local.get $r ref.is_null i32.eqz
      if void local.get $r struct.get ${resultType} 2 local.set $n end
      local.get $n array.new_default ${itemsType} local.set $items
      block void loop void
        local.get $r ref.is_null br_if 1
        local.get $items local.get $r struct.get ${resultType} 2 i32.const 1 i32.sub
        local.get $r struct.get ${resultType} 0 array.set ${itemsType}
        local.get $r struct.get ${resultType} 1 ref.cast_null ${resultType} local.set $r
        br 0
      end end
      local.get $items local.get $n struct.new ${listType}`)
    const step = (): Func => this.stepFunc(`resume List.${name}`, frameType, (state) => asm`
      ${state(0)} ${state(1)} ${state(2)} ${state(3)} local.get 1 i32.const 1 call ${func()}`)
    return {
      params: ['Fn'],
      result: 'List',
      code: asm`i32.const 0 ref.null ${resultType} ref.null any i32.const 0 call ${func()}`,
    }
  }
}
