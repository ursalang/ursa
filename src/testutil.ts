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
import {flatToJs, evalArkJs} from './ark/compiler/index.js'
import {expToInsts} from './ark/flatten.js'
import {ArkStruct, type ArkVal, toJs} from './ark/data.js'
import {type ArkExp} from './ark/code.js'
import {ArkState} from './ark/interpreter.js'
import {compile as doArkCompile} from './ark/reader.js'
import {programToJs} from './ark/serialize.js'
import {arkToWasm, type WasmProgram, WasmUnsupportedError} from './ark/wasm/compiler.js'
import {runWasm} from './ark/wasm/run.js'
import {type ArkType} from './ark/type.js'
import {typeEquals} from './ark/type-check.js'
import {compile as ursaCompile} from './ursa/compiler.js'
import {format} from './ursa/fmt.js'
import version from './version.js'

export const ursaCommand = './bin/run.js'

const arkTargets = new Set(['ark', 'js', 'wasm'])

// The programs that the WASM target cannot compile yet. A test checks that
// each fails for that reason, so remove a program from here once it works.
const wasmUnsupportedPrograms = new Set([
  'rosettacode/Anagrams',
  'rosettacode/Averages-Root mean square',
  'rosettacode/FizzBuzz',
  'rosettacode/Generator-Exponential',
  'rosettacode/Hailstone sequence',
  'rosettacode/Loops-Continue',
  'rosettacode/Loops-For',
  'test/advent-of-code-2023-day-25',
  'test/async',
  'test/callbacks',
  'test/else-if',
  'test/enums',
  'test/fs',
  'test/fs-bytes',
  'test/fs-invalid-key',
  'test/generator',
  'test/generators',
  'test/json',
  'test/launch',
  'test/syms',
  'test/type-annotations',
  'test/use-jslib-fs',
  'test/yield',
])

const wasmUnsupportedMessage = 'The WASM target does not support '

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

// Compile a program to WebAssembly, or return undefined if it needs something
// that the WASM target does not support yet.
function tryArkToWasm(exp: ArkExp): WasmProgram | undefined {
  try {
    return arkToWasm(exp)
  } catch (error) {
    if (error instanceof WasmUnsupportedError) {
      return undefined
    }
    throw error
  }
}

// Check that a program gives the same result in Wasmtime as in Node. Programs
// that use the host, or whose results Wasmtime cannot print, are not checked.
export async function testWasmtime(t: ExecutionContext, program: WasmProgram, expected: unknown) {
  if (!hasWasmtime || !['Num', 'Bool'].includes(program.resultRep)
    || WebAssembly.Module.imports(new WebAssembly.Module(program.bytes)).length > 0) {
    return
  }
  const tempFile = tmp.fileSync({postfix: '.wasm'})
  t.teardown(() => tempFile.removeCallback())
  fs.writeFileSync(tempFile.name, program.bytes)
  const {stdout} = await execa('wasmtime', ['run', '--invoke', 'main', tempFile.name])
  t.is(Number(stdout.replace('inf', 'Infinity')), Number(expected))
}

// Check the result of a program on the WASM target, if it supports it, and that
// its Ark JSON gives the same WebAssembly.
async function testWasm(t: ExecutionContext, exp: ArkExp, expected: unknown) {
  const program = checkSameWasm(t, exp, arkCompile(JSON.stringify(programToJs(exp))))
  if (program !== undefined) {
    checkResult(t, runWasm(program), expected)
    await testWasmtime(t, program, expected)
  }
}

// Check that a program and its Ark JSON are compiled to the same WebAssembly,
// which is returned.
function checkSameWasm(t: ExecutionContext, exp: ArkExp, fromJson: ArkExp): WasmProgram | undefined {
  const describe = (program: WasmProgram | undefined) => program && {
    ...program,
    bytes: Buffer.from(program.bytes).toString('hex'),
    positions: [...program.positions].map(([offset, {startIdx, endIdx}]) => [offset, startIdx, endIdx]),
  }
  const program = tryArkToWasm(exp)
  t.deepEqual(describe(tryArkToWasm(fromJson)), describe(program))
  return program
}

function checkResult(t: ExecutionContext, result: ArkVal, expected: unknown) {
  if (!(result instanceof ArkStruct)) {
    t.deepEqual(toJs(result), expected)
    return
  }
  assert(typeof expected === 'object')
  // Remove methods of ArkStruct
  // FIXME: remove this once we have separated methods from members.
  if (Object.keys(expected as object).length === 0) {
    t.deepEqual({}, expected)
  } else {
    t.like(toJs(result), expected as object)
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
      const flat = expToInsts(compiled)
      const jsSource = flatToJs(flat)
      const resArk = await new ArkState(flat.first).run()
      const resJs = await evalArkJs(jsSource, title)
      checkResult(t, resArk, expected)
      checkResult(t, resJs, expected)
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

// The interpreter is able to underline the extent of an error location,
// whereas JavaScript source maps, used by the JavaScript compiler, lack
// extent; so, remove the underlines from expected and actual output, and
// assume that they came at the end of a line.
function deleteErrorExtent(msg: string) {
  return msg.replaceAll(/~+$/gm, '')
}

async function doCliTest(
  t: ExecutionContext,
  syntax: string,
  inputBasename?: string,
  realSourceBasename?: string,
  extraArgs?: string[],
  replInputBasename?: string,
  target: string = 'ark',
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
  const args = [...globalArgs, `--syntax=${syntax}`, `--target=${target}`]
  let tempFile: tmp.FileResult
  if (inputBasename !== undefined) {
    tempFile = tmp.fileSync()
    t.teardown(() => tempFile.removeCallback())
    args.push('run', `--output=${tempFile.name}`, inputFile)
  }
  if (target === 'wasm' && wasmUnsupportedPrograms.has(inputBasename!)) {
    const {stderr} = await run([...args, ...extraArgs ?? []], {reject: false})
    t.true((stderr as string).includes(wasmUnsupportedMessage), stderr as string)
    return
  }
  try {
    if (inputBasename !== undefined && replInputBasename !== undefined) {
      args.push('--interactive')
    }
    const {stdout, stderr} = await run(
      [...args, ...extraArgs ?? []],
      {inputFile: replInputBasename !== undefined ? `${replInputBasename}.${syntax}` : undefined},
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
      t.is(deleteErrorExtent(stderr!.toString()), deleteErrorExtent(expectedStderr))
    }
  } catch (error) {
    if (expectedStderr !== undefined) {
      t.is(
        deleteErrorExtent(((error as ExecaError).stderr as string).slice('run.js: '.length)),
        deleteErrorExtent(expectedStderr),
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

// Test that a program fails at run time with the given message, on each
// target. The program is run in relaxed mode, as most run-time errors are
// type errors that strict mode would find at compile time.
export function testRuntimeError(title: string, source: string, message: string) {
  test(title, async (t) => {
    const tempFile = tmp.fileSync({postfix: '.ursa'})
    t.teardown(() => tempFile.removeCallback())
    fs.writeFileSync(tempFile.name, source)
    for (const target of arkTargets) {
      const {stderr, exitCode} = await run(
        ['--relaxed', `--target=${target}`, 'run', tempFile.name],
        {reject: false},
      )
      t.is(exitCode, 1)
      if (target === 'wasm' && (stderr as string).includes(wasmUnsupportedMessage)) {
        continue
      }
      t.is(deleteErrorExtent(stderr as string), deleteErrorExtent(`run.js: Error: ${message}`), target)
    }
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
    [...globalArgs, 'compile', `--output=${tempSourceName}.json`, `${inputBasename}.ursa`],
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
  for (const target of arkTargets) {
    await doCliTest(
      t,
      'ursa',
      inputBasename,
      undefined,
      extraArgs,
      replInputBasename,
      target,
      globalArgs,
    )
  }
  if (!syntaxErrorExpected && inputBasename !== undefined) {
    await doCliTest(
      t,
      'ursa',
      inputBasename,
      makeReformattedSource(t, inputBasename),
      extraArgs,
      replInputBasename,
      undefined,
      globalArgs,
    )
  }
  // Check that the program round-trips through Ark JSON: compile it, check
  // that reading and re-serializing the JSON gives the same JSON, and the same
  // WebAssembly, and run it.
  if (!syntaxErrorExpected && inputBasename !== undefined && replInputBasename === undefined) {
    const jsonBasename = await makeArkJsonSource(t, inputBasename, globalArgs)
    if (jsonBasename !== undefined) {
      await doCliTest(t, 'json', inputBasename, jsonBasename, extraArgs, undefined, 'ark', globalArgs)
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
  for (const target of arkTargets) {
    if (target === 'wasm' && wasmUnsupportedPrograms.has(inputBasename!)) {
      await doCliTest(t, 'ursa', inputBasename, undefined, extraArgs, undefined, target, globalArgs)
      continue
    }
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
          target,
          globalArgs,
        )
      ),
    )
  }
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
          undefined,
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
