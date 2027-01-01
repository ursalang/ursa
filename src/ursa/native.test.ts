// Test that programs do the same when compiled to machine code as in Node.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import path from 'path'

import {execa} from 'execa'
import tmp from 'tmp'

import {ArkCompilerError, ArkError} from '../ark/error.js'
import {arkToWasm, type WasmProgram} from '../ark/wasm/compiler.js'
import {compile} from './compiler.js'
import {compileNative} from './native.js'
import {testNative} from '../testutil.js'

// Programs that need something that native programs do not yet support, one on
// each line. When support for it is added, remove them.
const unsupportedFile = 'test/native-unsupported.txt'
const unsupported = new Set(fs.readFileSync(unsupportedFile, {encoding: 'utf-8'}).split('\n'))

// The arguments of programs that need them.
const programArgs = new Map([
  ['rosettacode/Arithmetic-Integer', ['17', '-5']],
])

function compileProgram(file: string): WasmProgram | undefined {
  const source = fs.readFileSync(file, {encoding: 'utf-8'}).replace(/^#!.*/, '')
  for (const relaxed of [false, true]) {
    try {
      return arkToWasm(compile(source, undefined, undefined, {relaxed}))
    } catch (error) {
      if (!(error instanceof ArkCompilerError)) {
        throw error
      }
    }
  }
  return undefined // The program is a test of an error.
}

function read(file: string): string | undefined {
  return fs.existsSync(file) ? fs.readFileSync(file, {encoding: 'utf-8'}) : undefined
}

for (const dir of ['test', 'rosettacode']) {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.ursa') && !name.startsWith('repl-'))
  for (const file of files) {
    const name = path.join(dir, path.basename(file, '.ursa'))
    testNative(name, async (t) => {
      const program = compileProgram(`${name}.ursa`)
      if (program === undefined) {
        t.false(unsupported.has(name))
        return
      }
      if (unsupported.has(name)) {
        await t.throwsAsync(compileNative(program), {instanceOf: ArkError, message: /^Native programs do not yet support/})
        return
      }
      const tempDir = tmp.dirSync({unsafeCleanup: true})
      t.teardown(tempDir.removeCallback)
      const executable = path.join(tempDir.name, 'program')
      fs.writeFileSync(executable, await compileNative(program), {mode: 0o775})
      const [stdout, stderr] = [read(`${name}.stdout`), read(`${name}.stderr`)]
      // If there is no expected output, the program may not end, or its output may
      // vary.
      if (dir === 'rosettacode' && stdout === undefined) {
        t.pass()
        return
      }
      const result = await execa(executable, programArgs.get(name) ?? [], {input: read(`${name}.stdin`) ?? '', reject: false})
      if (stdout !== undefined) {
        t.is(result.stdout, stdout)
      }
      t.is(result.stderr, stderr === undefined ? '' : `program: ${stderr}`)
      t.is(result.exitCode, stderr === undefined ? 0 : 1)
    })
  }
}
