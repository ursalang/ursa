// Run an Ursa program, in Node or in a browser.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.
import {
  ArkVoid, ArkVoidTraitType, globals, NativeFn, toJs,
} from '../../lib/ark/data.js'
import { serializeVal } from '../../lib/ark/serialize.js'
import { arkToWasm, CompilerSession } from '../../lib/ark/wasm/compiler.js'
import { WasmRunner } from '../../lib/ark/wasm/run.js'
import { compile } from '../../lib/ursa/compiler.js'

// Give what a program prints, and its result or the message of its error, with
// the stack from which its location was found. If `timeout' is given, interrupt
// the program after that many milliseconds.
export async function runProgram(source, timeout) {
  let output = ''
  globals.set('print', new NativeFn(undefined, ArkVoidTraitType, (...args) => {
    output += `${args.map((arg) => String(toJs(arg))).join(' ')}\n`
    return ArkVoid()
  }))
  globals.set('write', new NativeFn(undefined, ArkVoidTraitType, (str) => {
    output += toJs(str)
    return ArkVoid()
  }))
  const signal = timeout === undefined ? undefined : AbortSignal.timeout(timeout)
  try {
    const exp = compile(source, undefined, undefined, { relaxed: true })
    const result = await new WasmRunner().run(arkToWasm(exp, new CompilerSession()), signal)
    return { output, result: serializeVal(result) ?? 'null' }
  } catch (error) {
    return { output, error: signal?.aborted ? 'interrupted' : `${error}`, stack: error.cause?.stack }
  }
}
