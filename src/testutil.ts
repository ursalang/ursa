// Ursa test utilities.
// © Reuben Thomas 2023-2025
// Released under the GPL version 3, or (at your option) any later version.

import assert from 'assert'
import util from 'util'
import fs from 'fs'
import path from 'path'
import {spawnSync} from 'child_process'
import tmp from 'tmp'
import test, {type ExecutionContext, type Macro} from 'ava'
import {
  type ExecaError, type Options as ExecaOptions, type ResultPromise, execa,
} from 'execa'
import {compareSync, type Difference} from 'dir-compare'

import {debug} from './ark/util.js'
import {
  ArkFloatTraitType, ArkNumberTraitType, ArkStruct, type ArkVal, convertToJs,
} from './ark/data.js'
import {exactOps, roundingOps} from './ark/exact.js'
import {type ArkExp, ArkInvoke} from './ark/code.js'
import {compile as doArkCompile} from './ark/reader.js'
import {programToJs} from './ark/serialize.js'
import {intNames} from './ark/sized.js'
import {arkToWasm, type WasmProgram} from './ark/wasm/compiler.js'
import {runWasm} from './ark/wasm/run.js'
import {type ArkType} from './ark/type.js'
import {typeEquals} from './ark/type-check.js'
import {compile as ursaCompile} from './ursa/compiler.js'
import {format} from './ursa/fmt.js'
import {hasNative} from './ursa/native.js'
import version from './version.js'

export const ursaCommand = './bin/run.js'

export function run(args: string[], options: ExecaOptions): ResultPromise {
  if (process.env.DEBUG) {
    console.log(`run ${ursaCommand} ${args} ${options.inputFile}`)
  }
  return execa(ursaCommand, args, options)
}

function arkCompile(source: string) {
  return doArkCompile(JSON.parse(source))
}

// Whether Wasmtime is installed. It is needed when testing in GitHub Actions.
const hasWasmtime = process.env.GITHUB_ACTIONS !== undefined
  || spawnSync('wasmtime', ['--version']).status === 0

// Tests that need the native compiler. They are skipped if it has not been built,
// except in CI.
export const testNative = hasNative() || process.env.URSA_TEST_NATIVE !== undefined ? test : test.skip

// The functions that programs import for Nums that they can't work on themselves:
// see `Numbers'. Tests that call them fail.
const numStub = (() => {
  const func = (name: string, params: string, result: string) => (
    `(func $${name} (export "${name}") (param ${params}) (result ${result}) unreachable)`
  )
  return `(module $num
    ${func('fromInt', 'i64', 'externref')} ${func('toInt', 'externref', 'i64')}
    ${func('toNumber', 'externref', 'f64')} ${func('fromNumber', 'f64', 'externref')}
    ${func('fromUnsigned', 'i64', 'externref')} ${func('toFloat32', 'externref', 'f32')}
    ${intNames.map((name) => func(`to${name}`, 'externref', 'i64')).join('')}
    ${['isInt', 'isWhole'].map((name) => func(name, 'externref', 'i32')).join('')}
    ${func('compare', 'externref externref', 'i32')}
    ${[...Object.keys(roundingOps), 'bitwiseNot'].map((name) => func(name, 'externref', 'externref')).join('')}
    ${[...Object.keys(exactOps), 'toString', 'toFixed'].map((name) => func(name, 'externref externref', 'externref')).join('')}
  )`
})()

// Check that a program gives the same result in Wasmtime as in Node. Programs
// that use the host, or whose results Wasmtime cannot print, are not checked.
export async function testWasmtime(t: ExecutionContext, exp: ArkExp, expected: unknown) {
  // Wasmtime can print a Float, but not a Num.
  let printed = exp
  if (exp.type === ArkNumberTraitType) {
    printed = new ArkInvoke(exp, 'toFloat', [])
    printed.type = ArkFloatTraitType
  }
  const program = arkToWasm(printed)
  if (!hasWasmtime || !['Float', 'Bool'].includes(program.resultRep)
    || WebAssembly.Module.imports(new WebAssembly.Module(program.bytes)).some(({module}) => module !== 'num')) {
    return
  }
  const tempFile = tmp.fileSync({postfix: '.wasm'})
  t.teardown(() => tempFile.removeCallback())
  fs.writeFileSync(tempFile.name, program.bytes)
  const stubFile = tmp.fileSync({postfix: '.wat'})
  t.teardown(() => stubFile.removeCallback())
  fs.writeFileSync(stubFile.name, numStub)
  const {stdout, stderr, failed} = await execa(
    'wasmtime',
    ['run', `--preload=num=${stubFile.name}`, '--invoke', 'main', tempFile.name],
    {reject: false},
  )
  if (failed && /\bnum!/.test(stderr)) {
    return
  }
  t.false(failed, stderr)
  t.is(Number(stdout.replace('inf', 'Infinity')), Number(expected))
}

// Check the result of a program, and that its Ark JSON gives the same
// WebAssembly.
async function testWasm(t: ExecutionContext, exp: ArkExp, expected: unknown) {
  const program = checkSameWasm(t, exp, arkCompile(JSON.stringify(programToJs(exp))))
  checkResult(t, await runWasm(program), expected)
  await testWasmtime(t, exp, expected)
}

// Check that a program and its Ark JSON are compiled to the same WebAssembly,
// which is returned.
export function checkSameWasm(t: ExecutionContext, exp: ArkExp, fromJson: ArkExp): WasmProgram {
  const describe = (program: WasmProgram) => ({
    ...program,
    bytes: Buffer.from(program.bytes).toString('hex'),
    positions: [...program.positions].map(([offset, {startIdx, endIdx}]) => [offset, startIdx, endIdx]),
  })
  const program = arkToWasm(exp)
  t.deepEqual(describe(arkToWasm(fromJson)), describe(program))
  return program
}

// Convert a result to a JavaScript value. A Num that is not an integer that
// JavaScript can represent exactly becomes a string.
export function toExpected(val: ArkVal): unknown {
  return convertToJs(val, (n) => (Number.isSafeInteger(Number(n)) && typeof n === 'bigint' ? Number(n) : n.toString()))
}

function checkResult(t: ExecutionContext, result: ArkVal, expected: unknown) {
  if (!(result instanceof ArkStruct)) {
    t.deepEqual(toExpected(result), expected)
    return
  }
  assert(typeof expected === 'object')
  // Remove methods of ArkStruct
  // FIXME: remove this once we have separated methods from members.
  if (Object.keys(expected as object).length === 0) {
    t.deepEqual({}, expected)
  } else {
    t.like(toExpected(result) as object, expected as object)
  }
}

function doTestGroup(
  title: string,
  compile: (expr: string) => ArkExp,
  tests: [string, unknown, ArkType][],
) {
  test(title, async (t) => {
    for (const [source, expected, expectedType] of tests) {
      const compiled = compile(source)
      assert(typeEquals(compiled.type, expectedType, undefined))
      if (process.env.DEBUG) {
        debug(compiled, null)
      }
      await testWasm(t, compiled, expected)
    }
  })
}

export function testArkGroup(title: string, tests: [string, unknown, ArkType][]) {
  return doTestGroup(title, arkCompile, tests)
}

export function testUrsaGroup(title: string, tests: [string, unknown, ArkType][]) {
  return doTestGroup(title, (expr) => ursaCompile(expr), tests)
}

// Test expressions that use Any, so need relaxed mode.
export function testUrsaRelaxedGroup(title: string, tests: [string, unknown, ArkType][]) {
  return doTestGroup(title, (expr) => ursaCompile(expr, undefined, undefined, {relaxed: true}), tests)
}

async function doCliTest(
  t: ExecutionContext,
  syntax: string,
  inputBasename?: string,
  realSourceBasename?: string,
  extraArgs?: string[],
  replInputBasename?: string,
  globalArgs: string[] = [],
) {
  const actualSourceBasename = replInputBasename ?? realSourceBasename ?? inputBasename
  const resultJsonFilename = `${actualSourceBasename}.result.json`
  const stdoutFilename = `${actualSourceBasename}.stdout`
  let expectedStdout
  if (fs.existsSync(stdoutFilename)) {
    expectedStdout = fs.readFileSync(stdoutFilename, {encoding: 'utf-8'})
  }
  const stderrFilename = `${actualSourceBasename}.stderr`
  let expectedStderr
  if (fs.existsSync(stderrFilename)) {
    expectedStderr = fs.readFileSync(stderrFilename, {encoding: 'utf-8'})
  }
  const inputFile = `${realSourceBasename ?? inputBasename}.${syntax}`
  const args = [...globalArgs, `--syntax=${syntax}`]
  let tempFile: tmp.FileResult
  if (inputBasename !== undefined) {
    tempFile = tmp.fileSync()
    t.teardown(() => tempFile.removeCallback())
    args.push('run', `--output=${tempFile.name}`, inputFile)
  }
  try {
    if (inputBasename !== undefined && replInputBasename !== undefined) {
      args.push('--interactive')
    }
    // The input of a program, if it needs any.
    const stdinFile = `${inputBasename}.stdin`
    const programInput = fs.existsSync(stdinFile) ? stdinFile : undefined
    const {stdout, stderr} = await run(
      [...args, ...extraArgs ?? []],
      {inputFile: replInputBasename !== undefined ? `${replInputBasename}.${syntax}` : programInput},
    )
    let processedStdout = stdout
    if (replInputBasename !== undefined) {
      processedStdout = (processedStdout as string)?.replace(`Welcome to Ursa ${version}.\n`, '')
    } else {
      const result: unknown = JSON.parse(fs.readFileSync(tempFile!.name, {encoding: 'utf-8'}))
      const expected: unknown = fs.existsSync(resultJsonFilename)
        ? JSON.parse(fs.readFileSync(resultJsonFilename, {encoding: 'utf-8'}))
        : undefined
      if (expected !== undefined) {
        t.deepEqual(result, expected)
      }
    }
    if (syntax === 'json') {
      const source = fs.readFileSync(inputFile, {encoding: 'utf-8'})
      const compiled = arkCompile(source)
      t.deepEqual(programToJs(compiled), JSON.parse(source))
      const ursaSource = fs.readFileSync(`${inputBasename}.ursa`, {encoding: 'utf-8'}).replace(/^#!.*/, '')
      checkSameWasm(t, ursaCompile(ursaSource, undefined, undefined, {relaxed: globalArgs.includes('--relaxed')}), compiled)
    }
    if (expectedStdout !== undefined) {
      t.is(processedStdout, expectedStdout)
    }
    if (expectedStderr !== undefined) {
      t.is(stderr!.toString(), expectedStderr)
    }
  } catch (error) {
    if (expectedStderr !== undefined) {
      t.is(
        ((error as ExecaError).stderr as string).slice('run.js: '.length),
        expectedStderr,
      )
      let processedStdout = (error as ExecaError).stdout
      if (replInputBasename !== undefined) {
        processedStdout = (processedStdout as string).replace(`Welcome to Ursa ${version}.\n`, '')
      }
      if (expectedStdout !== undefined) {
        t.is(processedStdout, expectedStdout)
      }
    } else {
      throw error
    }
  }
}

// Test that a program fails at run time with the given message. The program
// is run in relaxed mode, as most run-time errors are type errors that strict mode would find at compile time.
export function testRuntimeError(title: string, source: string, message: string) {
  test(title, async (t) => {
    const tempFile = tmp.fileSync({postfix: '.ursa'})
    t.teardown(() => tempFile.removeCallback())
    fs.writeFileSync(tempFile.name, source)
    const {stderr, exitCode} = await run(['--relaxed', 'run', tempFile.name], {reject: false})
    t.is(exitCode, 1)
    t.is(stderr as string, `run.js: Error: ${message}`)
  })
}

function diffsetDiffsOnly(diffSet: Difference[]): Difference[] {
  return diffSet.filter((diff) => diff.state !== 'equal')
}

async function doDirTest(
  t: ExecutionContext,
  dir: string,
  callback: (t: ExecutionContext, tmpDirPath: string) => void | Promise<void>,
) {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(() => tmpDir.removeCallback())
  await callback(t, tmpDir.name)
  const compareResult = compareSync(tmpDir.name, dir, {
    compareContent: true,
    excludeFilter: '.gitkeep',
  })
  t.assert(
    compareResult.same,
    util.inspect(diffsetDiffsOnly(compareResult.diffSet as Difference[])),
  )
}

export const dirTest = test.macro(async (
  t: ExecutionContext,
  dir: string,
  callback: (t: ExecutionContext, tmpDirPath: string) => void | Promise<void>,
) => {
  await doDirTest(t, dir, callback)
})

function makeReformattedSource(
  t: ExecutionContext,
  inputBasename: string,
  replInputBasename?: string,
) {
  const sourceFile = `${inputBasename}.ursa`
  let source = fs.readFileSync(sourceFile, {encoding: 'utf-8'})
  if (source.startsWith('#!')) {
    source = source.substring(source.indexOf('\n'))
  }
  const reformattedSource = format(source)
  const tempDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(tempDir.removeCallback)
  // Copy optional related files into temporary directory.
  const extraFiles = [`${inputBasename}.result.json`, `${inputBasename}.stdout`]
  if (replInputBasename !== undefined) {
    extraFiles.push(replInputBasename)
  }
  for (const extraFile of extraFiles) {
    if (fs.existsSync(extraFile)) {
      fs.copyFileSync(extraFile, path.join(tempDir.name, path.parse(extraFile).base))
    }
  }
  const stderrFile = `${inputBasename}.stderr`
  const reformattedStderrFile = `${inputBasename}.reformatted-stderr`
  if (fs.existsSync(reformattedStderrFile)) {
    fs.copyFileSync(
      reformattedStderrFile,
      path.join(tempDir.name, `${path.parse(reformattedStderrFile).name}.stderr`),
    )
  } else if (fs.existsSync(stderrFile)) {
    fs.copyFileSync(
      stderrFile,
      path.join(tempDir.name, `${path.parse(stderrFile).name}.stderr`),
    )
  }
  const tempSourceFile = path.join(tempDir.name, path.basename(sourceFile))
  fs.writeFileSync(tempSourceFile, reformattedSource)
  const tempSourcePath = path.parse(tempSourceFile)
  const tempSourceName = path.join(tempSourcePath.dir, tempSourcePath.name)
  return tempSourceName
}

// Compile a program to Ark JSON, and return the basename of the result, with
// copies of the expected-output files alongside it; or return undefined if it
// is a program that is expected not to compile.
async function makeArkJsonSource(
  t: ExecutionContext,
  inputBasename: string,
  globalArgs: string[],
): Promise<string | undefined> {
  const tempDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(tempDir.removeCallback)
  const tempSourceName = path.join(tempDir.name, path.basename(inputBasename))
  const {failed} = await run(
    [...globalArgs, '--target=ark', 'compile', `--output=${tempSourceName}.json`, `${inputBasename}.ursa`],
    {reject: !fs.existsSync(`${inputBasename}.stderr`)},
  )
  if (failed) {
    return undefined
  }
  for (const ext of ['result.json', 'stdout', 'stderr']) {
    const extraFile = `${inputBasename}.${ext}`
    if (fs.existsSync(extraFile)) {
      fs.copyFileSync(extraFile, `${tempSourceName}.${ext}`)
    }
  }
  return tempSourceName
}

// `globalArgs` are given to Ursa before the command, as for `--relaxed`.
const reformattingCliTest = (globalArgs: string[]) => test.macro(async (
  t: ExecutionContext,
  inputBasename?: string,
  extraArgs?: string[],
  replInputBasename?: string,
  syntaxErrorExpected?: boolean,
) => {
  await doCliTest(
    t,
    'ursa',
    inputBasename,
    undefined,
    extraArgs,
    replInputBasename,
    globalArgs,
  )
  if (!syntaxErrorExpected && inputBasename !== undefined) {
    await doCliTest(
      t,
      'ursa',
      inputBasename,
      makeReformattedSource(t, inputBasename),
      extraArgs,
      replInputBasename,
      globalArgs,
    )
  }
  // Check that the program round-trips through Ark JSON: compile it, check
  // that reading and re-serializing the JSON gives the same JSON, and the same
  // WebAssembly, and run it.
  if (!syntaxErrorExpected && inputBasename !== undefined && replInputBasename === undefined) {
    const jsonBasename = await makeArkJsonSource(t, inputBasename, globalArgs)
    if (jsonBasename !== undefined) {
      await doCliTest(t, 'json', inputBasename, jsonBasename, extraArgs, undefined, globalArgs)
    }
  }
})

const reformattingCliDirTest = (globalArgs: string[]) => test.macro(async (
  t: ExecutionContext,
  inputBasename: string | undefined,
  expectedDirPath: string,
  extraArgs?: string[],
  replInputBasename?: string,
  syntaxErrorExpected?: boolean,
) => {
  await doDirTest(
    t,
    expectedDirPath,
    async (t, tmpDirPath) => (
      doCliTest(
        t,
        'ursa',
        inputBasename,
        undefined,
        [tmpDirPath, ...extraArgs ?? []],
        replInputBasename,
        globalArgs,
      )
    ),
  )
  if (!syntaxErrorExpected && inputBasename !== undefined) {
    await doDirTest(
      t,
      expectedDirPath,
      async (t, tmpDirPath) => (
        doCliTest(
          t,
          'ursa',
          inputBasename,
          makeReformattedSource(t, inputBasename),
          [tmpDirPath, ...extraArgs ?? []],
          replInputBasename,
          globalArgs,
        )
      ),
    )
  }
})

function mkTester<Args extends unknown[]>(macro: Macro<Args, unknown>) {
  return (title: string, ...args: Args) => {
    test(title, macro, ...args)
  }
}

export const ursaTest = mkTester(reformattingCliTest([]))
export const ursaDirTest = mkTester(reformattingCliDirTest([]))

// Tests of programs that need relaxed mode, as they use Any.
export const ursaRelaxedTest = mkTester(reformattingCliTest(['--relaxed']))
