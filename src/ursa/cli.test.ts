// Ursa REPL tests.
// © Reuben Thomas 2023-2024
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import test from 'ava'

import {ursaTest, run} from '../testutil.js'
import {format} from './fmt.js'
import version from '../version.js'

ursaTest('REPL: Evaluate a number', undefined, [], 'test/repl-number')
ursaTest('REPL: Test let followed by reference', undefined, [], 'test/repl-let-val')
ursaTest('REPL: Test syntax error', undefined, [], 'test/repl-syntax-error', true)
ursaTest('REPL: Run a loop', undefined, [], 'test/repl-loop')
ursaTest('REPL: Compile a generator', undefined, [], 'test/repl-generator')
ursaTest('REPL: Any is allowed by default', undefined, [], 'test/repl-relaxed')
ursaTest('REPL: Test values compiled in a script', 'test/yield', [], 'test/script-then-interact')

test('eval command', async (t) => {
  const {stdout} = await run(['eval', 'print(3 + 4)'], {})
  t.is(stdout, '7')
})

test('Run a program from standard input', async (t) => {
  const {stdout} = await run(['run', '-'], {input: 'print("hi")'})
  t.is(stdout, 'hi')
})

test('Compile to Ark JSON on standard output, and run the result', async (t) => {
  const {stdout: json} = await run(['compile', '--output=-', 'test/print.ursa'], {})
  t.deepEqual(JSON.parse(json as string), ['print', ['str', 'Hello, world!']])
  const {stdout} = await run(['--syntax=json', 'run', '-'], {input: json as string})
  t.is(stdout, fs.readFileSync('test/print.stdout', {encoding: 'utf-8'}))
})

test('Compile to JavaScript', async (t) => {
  const {stdout} = await run(['--target=js', 'compile', '--output=-', 'test/print.ursa'], {})
  t.regex(stdout as string, /ArkString\('Hello, world!'\)/)
})

test('fmt command', async (t) => {
  const file = 'test/fac-fn-let.ursa'
  const source = fs.readFileSync(file, {encoding: 'utf-8'})
  const {stdout} = await run(['fmt', file], {stripFinalNewline: false})
  t.is(stdout, format(source))
  const {stdout: twoSpaces} = await run(['fmt', '--indent=  ', file], {stripFinalNewline: false})
  t.is(twoSpaces, format(source, '  '))
})

test('interact command', async (t) => {
  const {stdout} = await run(['interact'], {input: 'print(1)\n'})
  t.is(stdout, `Welcome to Ursa ${version}.\n> 1\n> `)
})

test('Output of structs and enum variants', async (t) => {
  for (const target of ['ark', 'js']) {
    const {stdout} = await run(
      [`--target=${target}`, 'eval', '--output=-', 'struct P { x: Num; y: Str }; [Option.Some {value = P {x = 1; y = "a"}}, None]'],
      {},
    )
    t.deepEqual(JSON.parse(stdout as string), ['list', {value: {x: 1, y: ['str', 'a']}}, {}])
  }
})
