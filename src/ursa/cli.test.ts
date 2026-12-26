// Ursa REPL tests.
// © Reuben Thomas 2023-2024
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs-extra'
import path from 'path'
import {setTimeout} from 'timers/promises'
import test, {type ExecutionContext} from 'ava'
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

// Test the lines entered in interactive mode. For each line, the output (or
// undefined, if there is none) or the error expected is given.
type Line = [input: string, expected?: string | {error: string}]
const replTest = test.macro(async (t: ExecutionContext, lines: Line[], args: string[] = ['--strict', 'interact']) => {
  const {stdout, stderr} = await run(args, {input: `${lines.map(([input]) => input).join('\n')}\n`})
  const outputs = lines.map(([_input, expected]) => (typeof expected === 'string' ? `${expected}\n` : ''))
  t.is(stdout, `Welcome to Ursa ${version}.\n${outputs.map((output) => `> ${output}`).join('')}> `)
  const errors = lines.map(([_input, expected]) => (typeof expected === 'object' ? expected.error : undefined))
    .filter((error) => error !== undefined)
  // Ignore the parts of errors that show the source.
  const actualErrors = (stderr as string).split('\n')
    .filter((line) => line !== '' && !/^(?:Line \d+, col|> \d+ \||\s)/.test(line))
  t.deepEqual(actualErrors, errors)
})

test('REPL: Variables keep their types', replTest, [
  ['let x = 1'],
  ['x + 2', '3'],
  ['x + "a"', {error: 'Expecting Num found Str'}],
  ['let l = [1]; l.push(2)', '[ 1, 2 ]'],
  ['match l.pop() { Some {v = value} => v; None => 0 }', '2'],
  ['l', '[ 1 ]'],
])
test('REPL: Annotated variables', replTest, [
  ['var o: Option<Num> = None'],
  ['o := Some {value = 3}; o is Some', 'true'],
  ['o.unwrapOr(0)', '3'],
  ['let f: fn(x: Num): Num = fn(x) { x + 1 }'],
  ['f(2)', '3'],
  ['f("a")', {error: 'Expecting Num found Str'}],
])

test('REPL: Assign to a variable', replTest, [
  ['var x = 1; let y = 1; let f = fn(): Num {x}'],
  ['x := 2', '2'],
  ['f()', '2'],
  ['x := "a"', {error: 'Type error in assignment'}],
  ['y := 2', {error: "Cannot assign to non-'var'"}],
  ['let inc = fn(): Num {x := x + 1; x}'],
  ['inc()', '3'],
  ['x', '3'],
])
test('REPL: Initializers are evaluated once', replTest, [
  ['let x = {print("hi"); 1}', 'hi'],
  ['x', '1'],
])
test('REPL: Redeclare a variable', replTest, [
  ['let x = 1; let f = fn(): Num {x}'],
  ['let x = "a"'],
  ['x', "'a'"],
  ['f()', '1'],
])
test("REPL: A block's variables are not kept", replTest, [
  ['let a = 2; {let b = 3; b}', '3'],
  ['b', {error: 'Undefined symbol b'}],
  ['a', '2'],
])
test('REPL: Polymorphic functions', replTest, [
  ['let id = fn<T>(x: T): T {x}; let g = fn(x) {x}'],
  ['id(1) + 1', '2'],
  ['id("a") + "b"', "'ab'"],
  ['g(1) + 1', '2'],
  ['g("a") + "b"', "'ab'"],
  ['let f = fn<T>(x: T): T {x} and let h = fn<T>(x: T): T {f(x)}'],
  ['h(1) + 1', '2'],
  ['h("a") + "b"', "'ab'"],
])
test('REPL: Structs and enums', replTest, [
  ['struct P { x: Num; y: Num = 5 }; impl P { sum: fn(self): Num {self.x + self.y} }'],
  ['let p = P {x = 1}'],
  ['p.x + p.sum()', '7'],
  ['p.z', {error: "Invalid property `z'"}],
  ['enum E { A; B {n: Num} }'],
  ['let e = E.B {n = 3}'],
  ['match e { A => 0; B {n} => n }', '3'],
  ['e is A', 'false'],
  ['struct P { x: Str }'],
  ['P {x = "a"}.x', "'a'"],
  ['p.x', '1'],
])
test('REPL: Type parameters with associated functions', replTest, [
  ['trait Named { name: fn(): Str }'],
  ['struct P { x: Num }; impl Named for P { name: fn(): Str {"P"} }'],
  ['let f = fn<T: Named>(_x: T): Str {T.name()}'],
  ['f(P {x = 1})', "'P'"],
  ['f(1)', {error: 'Num does not implement Named, the bound of T'}],
])
test('REPL: Impls on later lines', replTest, [
  ['struct P { x: Num }; enum E { A; B {n: Num} }; struct Box<T> { v: T }'],
  ['let p = P {x = 1}'],
  ['p.get()', {error: "Invalid method `get'"}],
  ['impl P { get: fn(self): Num {self.x}; new: fn(x: Num): P {P {x = x}} }'],
  ['p.get()', '1'],
  ['P.new(3).get()', '3'],
  ['impl E { isA: fn(self): Bool {self is A} }'],
  ['E.A.isA()', 'true'],
  ['impl<T> Box<T> { get: fn(self): T {self.v} }'],
  ['Box {v = "a"}.get() + "b"', "'ab'"],
  ['impl Eq for P { equals: fn(self, _other: Self): Bool {true} }'],
  ['p == P {x = 2}', 'true'],
  ['impl P { get: fn(self): Num {2} }', {error: "Duplicate method `get' for struct P"}],
  ['{ impl P { get2: fn(self): Num {2} } }', {error: 'An impl for P must be in the same block as its declaration'}],
])
test('REPL: Impls for built-in types', replTest, [
  ['trait Show { show: fn(self): Str; name: fn(): Str }'],
  ['impl Show for Num { show: fn(self): Str {"n"}; name: fn(): Str {"Num"} }'],
  ['3.show() + Num.name()', "'nNum'"],
  ['let f = fn<T: Show>(x: T): Str {x.show() + T.name()}'],
  ['f(3)', "'nNum'"],
  ['f("a")', {error: 'Str does not implement Show, the bound of T'}],
  ['impl Show for Str { show: fn(self): Str {self}; name: fn(): Str {"Str"} }'],
  ['f("a")', "'aStr'"],
  ['impl Show for Num { show: fn(self): Str {"m"}; name: fn(): Str {"Num"} }', {error: 'Type Num already implements Show'}],
])
test('REPL: A line that fails declares nothing', replTest, [
  ['let k = 5'],
  ['let a = 10; let b = [1].get(5)', {error: 'get: no element at index 5'}],
  ['a', {error: 'Undefined symbol a'}],
  ['let k = 6; struct P {x: Num}; k + "a"', {error: 'Expecting Num found Str'}],
  ['P {x = 1}', {error: "Bad type `P'"}],
  ['let z = 1'],
  ['k + z', '6'],
  ['loop { [1].get(5) }', {error: 'get: no element at index 5'}],
  ['for i in [1, 2].iter() { print(i) }', '1\n2'],
  ['z', '1'],
])
test('REPL: A line that fails leaves no impls', replTest, [
  ['struct P { x: Num }; trait Show { show: fn(self): Str }'],
  ['impl P { get: fn(self): Num {"a"} }', {error: 'Type of function body does not match function return type'}],
  ['impl P { get: fn(self): Num {self.x} }; [1].get(5)', {error: 'get: no element at index 5'}],
  ['P {x = 1}.get()', {error: "Invalid method `get'"}],
  ['impl P { get: fn(self): Num {self.x + 1} }'],
  ['P {x = 1}.get()', '2'],
  ['impl Eq for P { equals: fn(self, _other: Self): Bool {true} }; [1].get(5)', {error: 'get: no element at index 5'}],
  ['let p = P {x = 1}; p == P {x = 1}', 'false'],
  ['impl Show for Num { show: fn(self): Str {"n"} }; [1].get(5)', {error: 'get: no element at index 5'}],
  ['3.show()', {error: "Invalid method `show'"}],
  ['impl Show for Num { show: fn(self): Str {"m"} }'],
  ['3.show()', "'m'"],
])
test('REPL: A line that fails does not fix the type of a struct member', replTest, [
  ['struct P { x }'],
  ['P {x = 1} + 1', {error: "Invalid method `add'"}],
  ['P {x = "a"}.x', "'a'"],
  ['P {x = 1}.x', {error: "Member `x' of struct P should be Str, but is Num"}],
])
test('REPL: JSON syntax', replTest, [
  ['["let",[["const","a","Num",1],["var","b","Num",2]],"a"]', '1'],
  ['["set","b",5]', '5'],
  ['["invoke","a","add","b"]', '6'],
  ['["seq",["set","b",1],["let",[["const","c","Num",7]],"b"]]', '1'],
  ['"c"', '7'],
], ['--syntax=json', 'interact'])

for (const target of ['ark', 'js']) {
  test(`Types declared in a script are kept, with target ${target}`, async (t) => {
    const {name} = tmp.fileSync({postfix: '.ursa'})
    t.teardown(() => fs.removeSync(name))
    fs.writeFileSync(name, 'struct Q { a: Num }\nlet q = Q {a = 4}\nlet f = fn(x: Q): Num {x.a}\n')
    const {stdout, stderr} = await run([`--target=${target}`, 'run', '-i', name], {input: 'f(q)\nQ {a = 7}.a\nq.a + "a"\n'})
    t.is(stdout, `Welcome to Ursa ${version}.\n> 4\n> 7\n> > `)
    t.regex(stderr as string, /Expecting Num found Str/)
  })

  test(`Variables and impls of a script are shared, with target ${target}`, async (t) => {
    const {name} = tmp.fileSync({postfix: '.ursa'})
    t.teardown(() => fs.removeSync(name))
    fs.writeFileSync(name, [
      'trait Show { show: fn(self): Str }',
      'impl Show for Num { show: fn(self): Str {"n"} }',
      'var v = 1',
      'let get = fn(): Num {v} and let inc = fn(): Num {v := v + 1}',
    ].join('\n'))
    const input = [
      '3.show()',
      'v := 5',
      'get()',
      'inc()',
      'v',
      'let double = fn(): Num {v := v * 2; get()}',
      'double()',
      'impl Show for Num { show: fn(self): Str {"m"} }',
      '',
    ].join('\n')
    const {stdout, stderr} = await run([`--target=${target}`, 'run', '-i', name], {input})
    t.is(stdout, `Welcome to Ursa ${version}.\n> 'n'\n> 5\n> 5\n> 6\n> 6\n> > 12\n> > `)
    t.regex(stderr as string, /Type Num already implements Show/)
  })
}

test('REPL: A line that is interrupted declares nothing', async (t) => {
  const proc = run(['interact'], {input: 'let x = 1\nlet y = 2; print("start"); loop {}\nx\ny\nlet z = 3; z\n'})
  proc.stdout!.on('data', (data: Buffer) => {
    if (data.toString().includes('start')) {
      proc.kill('SIGINT')
    }
  })
  const {stdout, stderr} = await proc
  t.is(stdout, `Welcome to Ursa ${version}.\n> > start\ninterrupted!\n> 1\n> > 3\n> `)
  t.regex(stderr as string, /Undefined symbol y/)
})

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
