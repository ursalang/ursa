// Ursa tests using example source files.
// © Reuben Thomas 2023-2025
// Released under the GPL version 3, or (at your option) any later version.

import test from 'ava'
import {execa} from 'execa'
import fs from 'fs'
import kill from 'tree-kill'
import tmp from 'tmp'
import util from 'util'

import {
  ursaTest, ursaDirTest, ursaRelaxedTest, ursaCommand, run,
} from '../testutil.js'

[
  ['Increment a variable in a loop', 'test/increment-variable-in-loop'],
  ['Sum ints from 1 to 10', 'test/sum-ints-from-1-to-10'],
  ['Call first-class function', 'test/first-class-function'],
  ['Factorial (recurse with let fn)', 'test/fac-fn-let'],
  ['Sum list (break result)', 'test/sum-list-break'],
  ['Sum list (return result)', 'test/sum-list-return'],
  ['Sum list (with iterator)', 'test/sum-list-iterator'],
  ['Sum list (with for)', 'test/sum-list-for'],
  ['Sum map (with for)', 'test/sum-map-for'],
  ['Sum map (with values iterator)', 'test/sum-map-values'],
  ['Get map keys as list', 'test/map-keys-to-list'],
  ['Double list', 'test/double-list'],
  ['Repeated closure', 'test/repeated-closure'],
  ['Two closures', 'test/two-closures'],
  ['Two double closures', 'test/two-double-closures'],
  ['Mutated capture', 'test/mutated-capture'],
  ['Test mixed lets and exps', 'test/mixed-lets-and-exps'],
  ['Mutual recursion', 'test/mutual-recursion'],
  ['String with line continuation', 'test/string-line-continuation'],
  ['Literal string', 'test/literal-string'],
  ['Test I/O', 'test/print'],
  ['Two sequential loops', 'test/two-sequential-loops'],
  ['else-if', 'test/else-if'],
  ['generator', 'test/generator'],
  ['launch', 'test/launch'],
  ['Timers and sleep', 'test/async'],
  ['Structs and methods', 'test/structs'],
  ['Traits', 'test/traits'],
  ['Enums and match', 'test/enums'],
  ['Byte strings', 'test/bytes'],
  ['Type annotations', 'test/type-annotations'],
  ['Type aliases', 'test/type-aliases'],
  ['Variant tests with is, and else in match', 'test/is'],

  // Compiler error tests
  ['Test error on bad function call', 'test/bad-call'],
  ['Test error on assignment to non-lvalue', 'test/bad-assignment'],
  ['Test error on re-assignment with wrong type', 'test/bad-reassignment'],
  ["Test error on duplicate identifiers in 'let'", 'test/duplicate-let'],
  ["Test error on 'yield' outside generator", 'test/bad-yield'],
  ['Test errors on bad argument types', 'test/bad-argument-types'],
  ['Test error on bad list index', 'test/bad-index'],
  ['Test error on number that is not a byte', 'test/bad-byte'],

  // Rosetta code examples
  ['Accumulator factory', 'rosettacode/Accumulator factory'],
  ['Ackermann function', 'rosettacode/Ackermann function'],
  ['Averages/Arithmetic mean', 'rosettacode/Averages-Arithmetic mean'],
  ['Averages/Root mean square', 'rosettacode/Averages-Root mean square'],
  // This program has an unbound variable
  // ['Conditional structures', 'rosettacode/Conditional structures'],
  ['FizzBuzz', 'rosettacode/FizzBuzz'],
  ['Generator/Exponential', 'rosettacode/Generator-Exponential'],
  ['Hailstone sequence', 'rosettacode/Hailstone sequence'],
  ['yield', 'test/yield'],
  ['Generators', 'test/generators'],
  ['Hello world/Text', 'rosettacode/Hello world-Text'],
  // This program does not terminate
  // ['Integer sequence', 'rosettacode/Integer sequence'],
  // This program produces non-deterministic output
  // ['Loops/Break', 'rosettacode/Loops-Break'],
  ['Loops/Continue', 'rosettacode/Loops-Continue'],
  ['Loops/For', 'rosettacode/Loops-For'],
  ['Loops/While', 'rosettacode/Loops-While'],
  ['Man or boy test', 'rosettacode/Man or boy test'],
].map(([title, file]) => ursaTest(title, file))

// Tests of programs that use Any, so need relaxed mode.
// (Factorial (recurse with function argument) needs a recursive type; the
// entries of a Map's iterator are List<Any>.)
const relaxedTests = [
  ['Factorial (recurse with function argument)', 'test/fac-function-argument'],
  ['Sum map (with iterator)', 'test/sum-map-iterator'],
  ['Test JSON', 'test/json'],
  ['use jslib.fs', 'test/use-jslib-fs'],
  ['Callbacks and values from JavaScript', 'test/callbacks'],
  ['Averages/Mode', 'rosettacode/Averages-Mode'],
  ['Test error on invalid method invocation', 'test/sum-map-iterator-invalid-method'],
  ['Test error on invalid property access', 'test/sum-map-iterator-invalid-property'],
  ['Test traceback of a run-time error', 'test/runtime-error-traceback'],
]
for (const [title, file] of relaxedTests) {
  ursaRelaxedTest(title, file)
}

// Tests with extra arguments
ursaRelaxedTest('Advent of Code 2023 day 25', 'test/advent-of-code-2023-day-25', ['./test/advent-of-code-2023-day-25-input.txt'])
ursaRelaxedTest('Find symbols in input', 'test/syms', ['./test/use-jslib-fs.ursa'])
ursaDirTest('fs', 'test/fs', 'test/fs.result')
ursaDirTest('fs: binary files', 'test/fs-bytes', 'test/fs-bytes.result')
ursaDirTest('fs: invalid file name in a map', 'test/fs-invalid-key', 'test/fs-invalid-key.result')

// Rosetta code examples with command-line arguments
ursaRelaxedTest('Anagrams', 'rosettacode/Anagrams', ['rosettacode/unixdict.txt'])

// Test executable script generation
test('Executable scripts', async (t) => {
  for (const target of ['ark', 'wasm']) {
    const tempExecFile = tmp.fileSync({discardDescriptor: true})
    t.teardown(() => tempExecFile.removeCallback())
    await execa(ursaCommand, [
      '--relaxed',
      `--target=${target}`,
      'compile',
      '--executable',
      'test/advent-of-code-2023-day-25.ursa',
      `--output=${tempExecFile.name}`,
    ])
    const {stdout} = await execa(tempExecFile.name, ['test/advent-of-code-2023-day-25-input.txt'])
    t.deepEqual(stdout, fs.readFileSync('test/advent-of-code-2023-day-25.stdout', {encoding: 'utf-8'}))
  }
})

// Complex tests
// This runs before the other tests, not at the same time, as they format and
// compile programs in this process, which could stop it from getting the
// server's response in time.
test.serial('Web server', async (t) => {
  t.timeout(60000)
  const proc = run(['--relaxed', './test/web-server.ursa'], {
    buffer: false, stdout: 'pipe', stderr: 'inherit', detached: true, reject: false,
  })
  // Always kill the server, even if the test fails, and wait until it has
  // been signalled, so that it cannot keep the test process alive.
  t.teardown(() => new Promise<void>((resolve) => {
    kill(proc.pid!, () => resolve())
  }))
  // Wait for the server to print its port. The output may arrive in several
  // chunks, so accumulate it until we have a complete line.
  const port = await new Promise<number>((resolve, reject) => {
    let output = ''
    proc.stdout!.setEncoding('utf-8')
    proc.stdout!.on('data', (data: string) => {
      output += data
      const matches = output.match(/http:\/\/127\.0\.0\.1: ([0-9]+)\n/)
      if (matches) {
        resolve(Number(matches[1]))
      }
    })
    void proc.then(({exitCode}) => reject(new Error(
      `server exited with code ${exitCode} before printing its port; output was: ${JSON.stringify(output)}`,
    )))
  })
  // Use a numeric address, not "localhost". "localhost" resolves to both ::1
  // and 127.0.0.1, so Node tries each in turn, allowing each attempt only
  // 250ms ("happy eyeballs"). Under load the attempt on the address the
  // server is listening on can time out, and the fetch then fails.
  let response: Response
  try {
    response = await fetch(`http://127.0.0.1:${port}`, {signal: AbortSignal.timeout(10000)})
  } catch (e) {
    // fetch's own message is just 'fetch failed'; the useful detail is in `cause`.
    throw new Error(`fetch from port ${port} failed: ${util.inspect((e as Error).cause ?? e)}`)
  }
  t.is(await response.text(), 'My first server!')
})
