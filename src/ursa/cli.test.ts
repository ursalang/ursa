// Ursa REPL tests.
// © Reuben Thomas 2023-2024
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import path from 'path'
import {setTimeout} from 'timers/promises'
import test from 'ava'
import tmp from 'tmp'
import {execa} from 'execa'

import {ursaTest, run} from '../testutil.js'
import {format, lockName, staleLockMs} from './fmt.js'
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

test('Formatting waits for a lock, but removes a stale one', async (t) => {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(() => tmpDir.removeCallback())
  // Make a lock that becomes stale while `format' is waiting for it.
  const {stdout} = await execa('node', ['--input-type=module', '--eval', `
    import fs from 'fs'
    import {format} from './lib/ursa/fmt.js'
    const mtime = new Date(Date.now() - process.env.STALE_LOCK_MS + 1000)
    fs.mkdirSync(process.env.LOCK_DIR)
    fs.utimesSync(process.env.LOCK_DIR, mtime, mtime)
    process.stdout.write(format('3+4'))
  `], {
    env: {
      TMPDIR: tmpDir.name,
      LOCK_DIR: path.join(tmpDir.name, lockName),
      STALE_LOCK_MS: staleLockMs.toString(),
    },
  })
  t.is(stdout, '3 + 4')
  t.deepEqual(fs.readdirSync(tmpDir.name), [])
})

test('Global options given as separate arguments, and no command', async (t) => {
  const {stdout} = await run(['--target', 'js', 'test/print.ursa'], {})
  t.is(stdout, fs.readFileSync('test/print.stdout', {encoding: 'utf-8'}))
})

test('Debugging output', async (t) => {
  const env = {DEBUG: '1'}
  const {stdout} = await run(['--target=js', 'eval', '3'], {env})
  t.regex(stdout as string, /^Compiled Ark\nArkLiteral/)
  t.regex(stdout as string, /ArkNumber\(3\)/)
  const {stderr} = await run(['eval', 'x'], {env, reject: false})
  t.regex(stderr as string, /Undefined symbol x\n +at /)
  const {stderr: replStderr, exitCode} = await run([], {env, input: 'x\n1\n', reject: false})
  t.regex(replStderr as string, /Undefined symbol x\n +at /)
  t.is(exitCode, 1)
})

test('REPL with a history file', async (t) => {
  const history = tmp.fileSync()
  t.teardown(() => history.removeCallback())
  fs.writeFileSync(history.name, 'print(1)\n')
  const {stdout} = await run([], {env: {URSA_HISTORY: history.name}, input: '2\n'})
  t.is(stdout, `Welcome to Ursa ${version}.\n> 2\n> `)
})

test('Output of values that have no Ark form', async (t) => {
  const output = async (source: string) => {
    const {stdout} = await run(['--relaxed', 'eval', '--output=-', source], {})
    return JSON.parse(stdout as string) as unknown
  }
  t.deepEqual(await output('fs("/tmp")'), {directory: '/tmp'})
  t.deepEqual(await output('launch print'), ['promise'])
  t.is(await output('print'), '[object Object]')
  t.deepEqual(await output('use js.JSON; JSON.parse("{\\"a\\": 1}")'), {a: 1})
})

test('Print and debug a value', async (t) => {
  const {stdout: printed} = await run(['eval', 'print(fs("/tmp"))'], {})
  t.regex(printed as string, /^ArkDir /)
  const {stdout: debugged} = await run(['eval', 'debug(3)'], {})
  t.regex(debugged as string, /^ArkNumberVal /)
})

test('Compile Ark JSON to Ark JSON', async (t) => {
  const source = '["let",[["const","f","Fn",["fn",[["d","Dir"],["u","Unknown"]],"Num",3]]],4]'
  const {stdout} = await run(['--syntax=json', 'compile', '--output=-', '-'], {input: source})
  t.is(stdout, source)
})

test('Run-time error in a function of an Ark JSON program', async (t) => {
  const {stderr} = await run(
    ['--syntax=json', 'run', '-'],
    {input: '["let",[["const","f","Fn",["fn",[],"Num",["prop","get",3]]]],["f"]]', reject: false},
  )
  t.is(stderr, `run.js: Error: Invalid property

Traceback (most recent call last)
  (uninstrumented stack frame)`)
})

test('REPL: Interrupt a line and carry on', async (t) => {
  const repl = run([], {})
  let output = ''
  repl.stdout!.on('data', (data) => {
    output += String(data)
  })
  const waitFor = async (s: string) => {
    while (!output.includes(s)) {
      await setTimeout(10)
    }
  }
  repl.stdin!.write('let a = 5\nlet f = fn() { loop { } }\n')
  const lines = [
    '{ let x = 1; print("loop"); loop { } }',
    'print("function"); f()',
    'print("sleep"); sleep(1000000)',
    'print("launch"); await launch { loop { } }',
  ]
  let expected = `Welcome to Ursa ${version}.\n> > `
  for (const line of lines) {
    const name = /"(.*)"/.exec(line)![1]
    expected += `> ${name}\ninterrupted!\n`
    repl.stdin!.write(`${line}\n`)
    await waitFor(expected.slice(0, -'interrupted!\n'.length))
    repl.kill('SIGINT')
    await waitFor(expected)
  }
  // Variables still have the right values.
  repl.stdin!.end('let y = 7\nprint(a)\nprint(y)\n')
  const {stdout, stderr} = await repl
  t.is(stdout, `${expected}> > 5\n> 7\n> `)
  t.is(stderr, '')
})
