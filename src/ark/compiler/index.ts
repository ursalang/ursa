// Generate JavaScript from Ark.
// © Reuben Thomas 2025
// Released under the GPL version 3, or (at your option) any later version.

import assert from 'assert'
import fs from 'fs'
import path from 'path'
import {fileURLToPath} from 'url'
import util from 'util'

import {type Operation, run, spawn} from 'effection'
import getSource from 'get-source'
import {
  type CodeWithSourceMap, type Position, SourceMapConsumer,
  SourceNode,
} from 'source-map'
import StackTracey, {type Entry} from '@sc3d/stacktracey'
import {type Interval} from 'ohm-js'
import prettier from '@prettier/sync'

import {
  expToInsts, type ArkInsts, type ArkInst, ArkAwaitInst,
  ArkBlockCloseInst, ArkBlockOpenInst, ArkIfBlockOpenInst, ArkLoopBlockOpenInst, ArkLoopBlockCloseInst,
  ArkBreakInst, ArkCallInst, ArkInvokeInst, ArkContinueInst,
  ArkElseBlockInst, ArkElseBlockCloseInst, ArkFnBlockOpenInst, ArkFnBlockCloseInst,
  ArkGeneratorBlockOpenInst, ArkLetCopyInst,
  ArkLaunchBlockOpenInst, ArkLaunchBlockCloseInst, ArkLetBlockOpenInst,
  ArkLocalInst, ArkCaptureInst, ArkListLiteralInst, ArkLiteralInst, ArkMapLiteralInst,
  ArkStructLiteralInst, ArkStructDeclInst, ArkEnumDeclInst, ArkIsVariantInst, ArkErrorInst, ArkImplInst, ArkPropertyInst, ArkReturnInst, ArkYieldInst,
  ArkSetNamedLocInst, ArkSetLocalInst, ArkSetCaptureInst, ArkSetPropertyInst, ArkGlobalInst,
} from '../flatten.js'
import {
  jsGlobals, ArkBoolean, ArkBooleanVal, ArkList, ArkMap, ArkVoid,
  ArkNumber, ArkVoidVal, ArkNumberVal, ArkStruct, ArkString,
  ArkStringVal, ArkBytes, ArkVal, NativeFn, ArkOperation, ArkTypedId,
  ArkVoidTraitType, ArkBooleanTraitType, ArkNumberTraitType, ArkStringTraitType, ArkBytesTraitType,
  ArkListTraitType, ArkMapTraitType, ArkStructTraitType, ArkDirTraitType,
  ArkUndefined, ArkCallable, ArkStructDescriptor, ArkEnumDescriptor, ArkAnonymousStruct,
  checkCallable, genRun, ProgramImpls, ArkJsRef, type ArkRef,
} from '../data.js'
import {
  ArkAnyType, ArkFnType, ArkUnknownType, type ArkType, ArkInstantiatedType, ArkTypeVar,
  ArkStructType, ArkTraitType,
} from '../type.js'
import {type ArkExp, ArkLocal, ArkCapture} from '../code.js'
import {ArkNativeError} from '../error.js'
import {debug} from '../util.js'
import {
  Environment, Frame, Location,
} from '../compiler-utils.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

class JsRuntimeError extends Error {}

function typeToJs(ty: ArkType): string {
  // FIXME: Generics: the type arguments are lost.
  // Type variables of polymorphic functions are erased.
  if (ty instanceof ArkTypeVar) {
    return 'ArkAnyType'
  }
  if (ty instanceof ArkInstantiatedType) {
    return typeToJs(ty.baseType)
  }
  switch (ty) {
    case ArkUnknownType:
      return 'ArkUnknownType'
    case ArkAnyType:
      return 'ArkAnyType'
    case ArkVoidTraitType:
      return 'ArkVoidTraitType'
    case ArkBooleanTraitType:
      return 'ArkBooleanTraitType'
    case ArkNumberTraitType:
      return 'ArkNumberTraitType'
    case ArkStringTraitType:
      return 'ArkStringTraitType'
    case ArkBytesTraitType:
      return 'ArkBytesTraitType'
    case ArkListTraitType:
      return 'ArkListTraitType'
    case ArkMapTraitType:
      return 'ArkMapTraitType'
    case ArkStructTraitType:
      return 'ArkStructTraitType'
    case ArkDirTraitType:
      return 'ArkDirTraitType'
    default:
  }
  if (ty instanceof ArkFnType) {
    return 'ArkCallable'
  } else if (ty instanceof ArkStructType) {
    // FIXME: the struct type is lost.
    return 'ArkStructTraitType'
  }
  if (ty instanceof ArkTraitType) {
    return 'ArkStructTraitType' // A user-defined trait.
  }
  /* c8 ignore next 2 */
  throw new Error('unknown type (typeToJs)')
}

class UrsaStackTracey extends StackTracey {
  isThirdParty(path: string) {
    return super.isThirdParty(path)
      || path.includes('ark/') || path.includes('ursa/')
      || path.includes('effection/') || path.includes('deno.land/x/continuation@')
      || path.includes('node:')
  }

  isClean(entry: Entry, index: number) {
    return super.isClean(entry, index)
      && !entry.file.includes('node:') && !(entry.callee === 'Generator.next')
  }
}

// Compile prelude and add it to globals
export const preludeJs = fs.readFileSync(path.join(__dirname, 'prelude.js'), {encoding: 'utf-8'})
const prelude = await evalArkJs(preludeJs) as ArkStruct
prelude.members.forEach((val, sym) => jsGlobals.set(sym, val))

// Record internal values that are needed by JavaScript at runtime, and
// prevent the TypeScript compiler throwing away their imports.
export const runtimeContext: Record<string, unknown> = {
  ArkUnknownType,
  ArkUndefined,
  ArkAnyType,
  ArkVoid,
  ArkVoidTraitType,
  ArkBoolean,
  ArkBooleanTraitType,
  ArkNumber,
  ArkNumberTraitType,
  ArkString,
  ArkStringTraitType,
  ArkBytes,
  ArkBytesTraitType,
  ArkStruct,
  ArkStructTraitType,
  ArkStructDescriptor,
  ArkEnumDescriptor,
  ArkAnonymousStruct,
  ArkCallable,
  ArkList,
  ArkListTraitType,
  ArkMap,
  ArkMapTraitType,
  ArkDirTraitType,
  ArkOperation,
  ArkTypedId,
  ArkVal,
  NativeFn,
  checkCallable,
  genRun,
  ProgramImpls,
  ArkJsRef,
  jsGlobals,
}

// Record internal values that are needed by JavaScript at runtime, and
// prevent the TypeScript compiler throwing away their imports.
const externalRuntimeContext: Record<string, unknown> = {
  spawn,
}

function jsMangle(name: string) {
  return `$${name}`
}

function assign(src: string, dest: string) {
  return `${dest} = ${src}`
}

function letAssign(instId: symbol, valueJs: string) {
  assert(valueJs !== undefined, 'valueJs is undefined')
  return `let ${assign(valueJs, instId.description!)}\n`
}

function sourceLocToLineAndCol(sourceLoc?: Interval): [number | null, number | null] {
  const loc = sourceLoc?.getLineAndColumn()
  const line = loc ? loc.lineNum : null
  const col = loc ? loc.colNum - 1 : null // Convert 1-based to 0-based column
  return [line, col]
}

// The context in which code is generated: the top level, the body of a
// function or generator, or a `launch' block, which runs in the frame of
// the code around it.
type CodeContext = {
  kind: 'top' | 'fn' | 'gen' | 'launch'
  // The JavaScript that ends the function's code.
  close?: string
  // The JavaScript for the function's captures that are locals of a
  // generator, by index.
  captures?: Map<number, string>
}

// Generators are compiled to state machines, so that their state can be
// copied, and each `Step.Yielded`'s `next' can be resumed any number of
// times. A generator's state, `$s', holds its program counter (`pc'), its
// temporaries (`m'), and its locals (`l'). The body is a function that runs
// the generator from `$s.pc' with the value `$x' of the `yield' it resumes,
// until it yields, returning `[value]', or ends, returning undefined.
// Control flow in the body is compiled to jumps between the cases of a
// `switch' on `$s.pc'. See genRun.

export function flatToJs(insts: ArkInsts, file: string | null = null): CodeWithSourceMap {
  function instsToJs(insts: ArkInsts): SourceNode {
    let env = new Environment()
    const contexts: CodeContext[] = [{kind: 'top'}]
    // The context whose frame holds the temporaries and locals.
    function frameContext(): CodeContext {
      return contexts.findLast((c) => c.kind !== 'launch')!
    }

    // Whether temporaries and locals are those of a generator.
    function inGen(): boolean {
      return frameContext().kind === 'gen'
    }

    function capture(index: number, name: string): string {
      return frameContext().captures?.get(index) ?? jsMangle(name)
    }

    // Whether control flow is compiled to jumps.
    function lowered(): boolean {
      return contexts.at(-1)!.kind === 'gen'
    }

    // Program counters: 0 is the start of a generator; `label(inst)' is
    // the point just after `inst'.
    let nextLabel = 1
    const labels = new Map<ArkInst, number>()
    function label(inst: ArkInst): number {
      let l = labels.get(inst)
      if (l === undefined) {
        l = nextLabel
        nextLabel += 1
        labels.set(inst, l)
      }
      return l
    }

    function jump(inst: ArkInst): string {
      return `$s.pc = ${label(inst)}; continue\n`
    }

    function here(inst: ArkInst): string {
      return `case ${label(inst)}:\n`
    }

    function ref(id: symbol): string {
      return inGen() ? `$m.${id.description}` : id.description!
    }

    function def(id: symbol, valueJs: string): string {
      assert(valueJs !== undefined, 'valueJs is undefined')
      return inGen() ? `${ref(id)} = ${valueJs}\n` : letAssign(id, valueJs)
    }

    function set(id: symbol, valueJs: string): string {
      return `${ref(id)} = ${valueJs}\n`
    }

    // Open the code of a function or generator, whose value is assigned to
    // `inst.matchingClose.id'. A function made in a generator captures the
    // generator's locals in the array that holds them while the generator
    // runs (until it yields).
    let nextLocalsName = 0
    function openFn(inst: ArkFnBlockOpenInst, kind: 'fn' | 'gen', head: string): string {
      let start = ''
      let end = ''
      const parent = frameContext()
      const captures = new Map<number, string>()
      const localsName = `$gl${nextLocalsName}`
      nextLocalsName += 1
      for (const [i, v] of inst.capturedVars.entries()) {
        if (v instanceof ArkLocal && parent.kind === 'gen') {
          captures.set(i, `${localsName}[${v.index}]`)
        } else if (v instanceof ArkCapture && parent.captures?.has(v.index)) {
          captures.set(i, parent.captures.get(v.index)!)
        }
      }
      if (parent.kind === 'gen' && inst.capturedVars.some((v) => v instanceof ArkLocal)) {
        start = `((${localsName}) => `
        end = ')($l)'
      }
      const paramList = inst.params.map((p) => jsMangle(p.name)).join(', ')
      const fn = `new NativeFn([${inst.params.map((p) => `new ArkTypedId('${p.name}', ${typeToJs(p.type)})`).join(', ')}], ${typeToJs(inst.returnType)}, function* (${paramList}) {\n`
      const code = def(inst.matchingClose.id, `${start}${fn}${head}`)
      const close = kind === 'gen'
        ? `default:\nthrow new Error('invalid generator state')\n}\n}, {pc: 0, m: {}, l: [${paramList}]}, ArkVoid())\n})${end}\n`
        : `})${end}\n`
      contexts.push({kind, close, captures})
      env = env.pushFrame(
        new Frame(
          inst.params.map((p) => new Location(p.name, p.type, false)),
          [],
          inst.name,
        ),
      )
      return code
    }

    function valToJs(val: ArkVal): string {
      if (val instanceof ArkVoidVal) {
        return 'ArkVoid()'
      } else if (val instanceof ArkBooleanVal) {
        return `ArkBoolean(${val.val})`
      } else if (val instanceof ArkNumberVal) {
        return `ArkNumber(${val.val})`
      } else if (val instanceof ArkStringVal) {
        return `ArkString(${util.inspect(val.val)})`
      } else if (val instanceof ArkBytes) {
        return `new ArkBytes(Uint8Array.of(${val.val.join(', ')}))`
      } else {
        /* c8 ignore next 3 */
        debug(val)
        throw new Error('flat-to-js.valToJs: unknown ArkVal')
      }
    }
    function instToJs(inst: ArkInst): SourceNode {
      const [line, col] = sourceLocToLineAndCol(inst.sourceLoc)
      function sourceNode(stmt: string | SourceNode | (string | SourceNode)[]) {
        return new SourceNode(line, col, file, stmt, env.top().fnName)
      }
      if (inst instanceof ArkGlobalInst) {
        return sourceNode(def(inst.id, `jsGlobals.get('${inst.name}')`))
      } else if (inst instanceof ArkLiteralInst) {
        return sourceNode(def(inst.id, valToJs(inst.val)))
      } else if (inst instanceof ArkLaunchBlockCloseInst) {
        const code = `return ${ref(inst.blockId)}\n})\n`
        contexts.pop()
        return sourceNode(code)
      } else if (inst instanceof ArkFnBlockCloseInst) {
        env = env.popFrame()
        return sourceNode(contexts.pop()!.close!)
      } else if (inst instanceof ArkIfBlockOpenInst) {
        if (lowered()) {
          return sourceNode([set(inst.matchingClose.id, 'ArkVoid()'), `if (${ref(inst.condId)} === ArkBoolean(false)) {\n`, jump(inst.matchingClose), '}\n'])
        }
        return sourceNode([def(inst.matchingClose.id, 'ArkVoid()'), `if (${ref(inst.condId)} !== ArkBoolean(false)) {\n`])
      } else if (inst instanceof ArkElseBlockInst) {
        if (lowered()) {
          return sourceNode([set(inst.id, ref(inst.ifBlockId)), jump(inst.matchingClose), here(inst)])
        }
        return sourceNode([set(inst.id, ref(inst.ifBlockId)), '} else {\n'])
      } else if (inst instanceof ArkElseBlockCloseInst) {
        if (lowered()) {
          return sourceNode([set(inst.matchingOpen.id, ref(inst.blockId)), here(inst)])
        }
        return sourceNode([set(inst.matchingOpen.id, ref(inst.blockId)), '}\n'])
      } else if (inst instanceof ArkLoopBlockCloseInst && lowered()) {
        return sourceNode([jump(inst.matchingOpen), here(inst)])
      } else if (inst instanceof ArkBlockCloseInst) {
        // Also covers ArkLoopBlockCloseInst.
        if (lowered()) {
          return sourceNode([set(inst.id, ref(inst.blockId)), here(inst)])
        }
        return sourceNode([set(inst.id, ref(inst.blockId)), '}\n'])
      } else if (inst instanceof ArkLoopBlockOpenInst) {
        if (lowered()) {
          return sourceNode([set(inst.matchingClose.id, 'ArkVoid()'), here(inst)])
        }
        return sourceNode([def(inst.matchingClose.id, 'ArkVoid()'), 'for (;;) {\n'])
      } else if (inst instanceof ArkLaunchBlockOpenInst) {
        const code = def(inst.matchingClose.id, 'yield* spawn(function* () {')
        contexts.push({kind: 'launch'})
        return sourceNode(code)
      } else if (inst instanceof ArkGeneratorBlockOpenInst) {
        return sourceNode(openFn(inst, 'gen', 'return yield* genRun(function* ($s, $x) {\nconst $m = $s.m, $l = $s.l\nfor (;;) switch ($s.pc) {\ncase 0:\n'))
      } else if (inst instanceof ArkFnBlockOpenInst) {
        return sourceNode(openFn(inst, 'fn', ''))
      } else if (inst instanceof ArkLetBlockOpenInst) {
        if (inGen()) {
          return sourceNode(lowered() ? '' : '{\n')
        }
        return sourceNode([
          `let ${inst.matchingClose.id.description!}\n`,
          '{\n',
          ...inst.vars.map((v) => `let ${jsMangle(v.name)} = ArkUndefined()\n`),
          ...(inst.keepVars ? inst.vars : []).map(({name}) => {
            const v = jsMangle(name)
            return `$refs.push(new ArkJsRef(() => ${v}, (val) => { ${v} = val }))\n`
          }),
        ])
      } else if (inst instanceof ArkAwaitInst) {
        return sourceNode(def(inst.id, `yield* ${ref(inst.argId)}`))
      } else if (inst instanceof ArkBreakInst) {
        if (lowered()) {
          return sourceNode([set(inst.loopInst.matchingClose.id, ref(inst.argId)), jump(inst.loopInst.matchingClose)])
        }
        return sourceNode([set(inst.loopInst.matchingClose.id, ref(inst.argId)), 'break\n'])
      } else if (inst instanceof ArkContinueInst) {
        return sourceNode(lowered() ? jump(inst.loopInst) : 'continue\n')
      } else if (inst instanceof ArkYieldInst) {
        return sourceNode([`$s.pc = ${label(inst)}\n`, `return [${ref(inst.argId)}]\n`, here(inst), set(inst.id, '$x')])
      } else if (inst instanceof ArkReturnInst) {
        return sourceNode(inGen() ? 'return undefined\n' : `return ${ref(inst.argId)}\n`)
      } else if (inst instanceof ArkLetCopyInst) {
        return sourceNode(def(inst.id, ref(inst.argId)))
      } else if (inst instanceof ArkCallInst) {
        return sourceNode(def(inst.id, `yield* checkCallable(${ref(inst.fnId)}).body(${inst.argIds.map(ref).join(', ')})`))
      } else if (inst instanceof ArkInvokeInst) {
        const call = `yield* programImpls.getMethod(${ref(inst.objId)}, '${inst.prop}').body(${[inst.objId, ...inst.argIds].map(ref).join(', ')})`
        return sourceNode(def(inst.id, inst.prop === 'equals'
          ? `programImpls.mayEqual(${ref(inst.objId)}, ${inst.argIds.map(ref).join(', ')}) ? ${call} : ArkBoolean(false)`
          : call))
      } else if (inst instanceof ArkSetLocalInst && inGen()) {
        return sourceNode([`$l[${inst.lexpIndex}] = ${ref(inst.valId)}\n`, def(inst.id, ref(inst.valId))])
      } else if (inst instanceof ArkSetCaptureInst) {
        return sourceNode(def(inst.id, `${capture(inst.lexpIndex, inst.lexpId.description!)} = ${ref(inst.valId)}`))
      } else if (inst instanceof ArkSetNamedLocInst) {
        return sourceNode(def(inst.id, `${jsMangle(inst.lexpId.description!)} = ${ref(inst.valId)}`))
      } else if (inst instanceof ArkSetPropertyInst) {
        return sourceNode(def(inst.id, `programImpls.setProperty(${ref(inst.lexpId)}, '${inst.prop}', ${ref(inst.valId)})`))
      } else if (inst instanceof ArkStructLiteralInst) {
        const objInits: string[] = []
        for (const [k, v] of inst.members.entries()) {
          objInits.push(`[${util.inspect(k)}, ${ref(v)}]`)
        }
        return sourceNode(def(inst.id, `new ArkStruct(${inst.descriptorId === undefined ? 'ArkAnonymousStruct' : ref(inst.descriptorId)}, new Map([${objInits.join(', ')}]))`))
      } else if (inst instanceof ArkImplInst) {
        const methodInits: string[] = []
        for (const [k, v] of inst.methods.entries()) {
          methodInits.push(`[${util.inspect(k)}, ${ref(v)}]`)
        }
        return sourceNode([
          `programImpls.addMethods(${ref(inst.descriptorId)}, new Map([${methodInits.join(', ')}]))\n`,
          def(inst.id, 'ArkVoid()'),
        ])
      } else if (inst instanceof ArkStructDeclInst) {
        const defaultInits: string[] = []
        for (const [k, v] of inst.defaults.entries()) {
          defaultInits.push(`[${util.inspect(k)}, ${ref(v)}]`)
        }
        return sourceNode(def(inst.id, `new ArkStructDescriptor(${util.inspect(inst.name)}, ${util.inspect(inst.memberNames)}, new Map([${defaultInits.join(', ')}]))`))
      } else if (inst instanceof ArkEnumDeclInst) {
        const variantInits = inst.variants.map(([name, memberNames, defaultIds]) => {
          const defaultInits = [...defaultIds.entries()].map(
            ([k, v]) => `[${util.inspect(k)}, ${ref(v)}]`,
          )
          return `[${util.inspect(name)}, ${memberNames === undefined ? 'undefined' : util.inspect(memberNames)}, new Map([${defaultInits.join(', ')}])]`
        })
        return sourceNode(def(inst.id, `new ArkEnumDescriptor(${util.inspect(inst.name)}, [${variantInits.join(', ')}])`))
      } else if (inst instanceof ArkIsVariantInst) {
        return sourceNode(def(inst.id, `ArkBoolean(ArkEnumDescriptor.isVariant(${ref(inst.valId)}, ${util.inspect(inst.variant)}))`))
      } else if (inst instanceof ArkErrorInst) {
        return sourceNode([
          `throw new Error(${util.inspect(inst.message)})\n`,
          def(inst.id, 'ArkVoid()'),
        ])
      } else if (inst instanceof ArkListLiteralInst) {
        return sourceNode(def(inst.id, `new ArkList([${inst.valIds.map(ref).join(', ')}])`))
      } else if (inst instanceof ArkMapLiteralInst) {
        const mapInits: string[] = []
        for (const [k, v] of inst.map.entries()) {
          mapInits.push(`[${ref(k)}, ${ref(v)}]`)
        }
        return sourceNode(def(inst.id, `new ArkMap(new Map([${mapInits.join(', ')}]))`))
      } else if (inst instanceof ArkPropertyInst) {
        return sourceNode(def(inst.id, `programImpls.getProperty(${ref(inst.objId)}, '${inst.prop}')`))
      } else if (inst instanceof ArkCaptureInst) {
        return sourceNode(def(inst.id, capture(inst.index, inst.name)))
      } else if (inst instanceof ArkLocalInst) {
        return sourceNode(def(inst.id, inGen() ? `$l[${inst.index}]` : jsMangle(inst.name)))
      } else {
        /* c8 ignore next 4 */
        console.log('Invalid ArkInst:')
        debug(inst)
        throw new Error('invalid ArkInst')
      }
    }

    const [line, col] = sourceLocToLineAndCol(insts.first.sourceLoc)
    return new SourceNode(line, col, file, [...insts].map((inst) => instToJs(inst)))
  }

  const sourceNode = new SourceNode(1, 1, 'src/ursa/flat-to-js.ts', [
    '"use strict";\n',
    // In interactive mode, the arguments are the session's impls, and an array to
    // which to add references to the top-level variables.
    '(function* (programImpls = new ProgramImpls(), $refs = []) {\n',
    instsToJs(insts),
    `return ${insts.id.description}\n})`,
  ])
  const jsCode = sourceNode.toStringWithSourceMap({file: file ?? undefined})
  if (process.env.DEBUG) {
    console.log(prettier.format(jsCode.code, {parser: 'babel'}))
  }
  return jsCode
}

export function arkToJs(exp: ArkExp, file: string | null = null): CodeWithSourceMap {
  const insts = expToInsts(exp)
  return flatToJs(insts, file)
}

// In interactive mode, `programImpls' holds the session's impls for built-in
// types, and references to the program's top-level variables are added to `refs'.
export async function evalArkJs(
  source: CodeWithSourceMap | string,
  file = '(Compiled Ark)',
  programImpls?: ProgramImpls,
  refs?: ArkRef[],
): Promise<ArkVal> {
  let jsSource: string
  if (typeof source === 'string') {
    jsSource = source
  } else {
    const urlString = `data:application/json;base64,${Buffer.from(source.map.toString()).toString('base64')}`
    jsSource = `${source.code}\n//# sourceMappingURL=${urlString}\n//# sourceURL=${path.basename(file)}`
    // Useful for debugging stack trace
    // fs.writeFileSync('tmp.js', source.code)
    // jsSource = `${source.code}\n//# sourceURL=tmp.js`
  }
  try {
    // eslint-disable-next-line no-eval
    const gen = eval(jsSource) as (programImpls?: ProgramImpls, refs?: ArkRef[]) => Operation<ArkVal>
    return await run<ArkVal>(() => gen(programImpls, refs))
  } catch (e) {
    assert(e instanceof Error)
    const dirtyStack = new UrsaStackTracey(e).withSources()
    // Useful for debugging stack trace
    // debug(dirtyStack.items.map((i) => `${i.file} ${i.line}:${i.column}:${i.sourceLine}`), null)
    let stackItems = dirtyStack.clean().items
    if (e instanceof ArkNativeError) {
      // Report errors from native code at the call: keep only the frames
      // of the program.
      stackItems = stackItems.filter((item) => !item.thirdParty && item.line !== undefined)
    }
    const newError = new JsRuntimeError(e.message)
    const trace = []
    const message = e.message
    if (stackItems.length > 0) {
      const curFrame = stackItems[0]
      let prefix: string
      if (curFrame.line !== undefined) {
        prefix = `Line ${curFrame.line}, col ${curFrame.column}:`
        const lineNumWidth = (curFrame.line + 1).toString().length
        const fileSource = getSource(file)
        if (curFrame.line > 1) {
          prefix += `\n  ${(curFrame.line - 1).toString().padStart(lineNumWidth, ' ')} | ${fileSource.resolve({line: curFrame.line - 1, column: 1}).sourceLine}`
        }
        prefix += `\n> ${curFrame.line.toString().padStart(lineNumWidth, ' ')} | ${curFrame.sourceLine}\n${' '.repeat(curFrame.column! + lineNumWidth + 4)}^`
        if (curFrame.line < fileSource.lines.length) {
          prefix += `\n  ${(curFrame.line + 1).toString()} | ${fileSource.resolve({line: curFrame.line + 1, column: 1}).sourceLine}\n`
        } else {
          prefix += '\n'
        }
      } else {
        /* c8 ignore next 2 */
        prefix = '(unknown location)'
      }
      newError.message = `${prefix}\n${message}`
      let consumer
      if (typeof source !== 'string') {
        consumer = await new SourceMapConsumer(source.map.toJSON())
      }
      for (const [i, frame] of stackItems.slice(1).entries()) {
        let fnLocation
        if (i === stackItems.length - 2) {
          fnLocation = 'at top level'
        } else {
          let fnName = '(anonymous function)'
          if (consumer) {
            const generatedPosition = consumer.generatedPositionFor({
              source: path.normalize(file),
              line: frame.line!,
              column: frame.column!,
            })
            if (generatedPosition.line !== null) {
              const origPosition = consumer.originalPositionFor(generatedPosition as Position)
              if (origPosition.name !== null) {
                fnName = origPosition.name
              }
            }
          }
          fnLocation = `in ${fnName}`
        }
        if (frame.line !== undefined) {
          trace.push(`line ${frame.line}\n    ${frame.sourceLine}, ${fnLocation}`)
        } else {
          /* c8 ignore next 2 */
          trace.push('(uninstrumented stack frame)')
        }
      }
      if (consumer) {
        consumer.destroy()
      }
    }
    if (trace.length > 0) {
      newError.message += `

Traceback (most recent call last)
${trace.map((s) => `  ${s}`).join('\n')}`
    }
    throw newError
  }
}
