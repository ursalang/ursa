// Ursa REPL tests.
// © Reuben Thomas 2023-2024
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs-extra'
import path from 'path'
import {setTimeout} from 'timers/promises'
import {stripVTControlCharacters} from 'util'
import test, {type ExecutionContext} from 'ava'
import tmp from 'tmp'
import {execa} from 'execa'

import grammar from '../grammar/ursa.ohm-bundle.js'
import {
  ursaTest, run, testNative, ursaCommand,
} from '../testutil.js'
import {arkVersion} from '../ark/serialize.js'
import {isIncomplete} from './compiler.js'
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
  // Ignore the parts of errors that show the source, and tracebacks.
  const actualErrors = (stderr as string).split('\n')
    .filter((line) => line !== '' && !/^(?:Line \d+, col|> \d+ \||\s|Traceback)/.test(line))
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
  ['p', 'P {x = 1; y = 5}'],
  ['e', 'E.B {n = 3}'],
  ['[E.A]', '[ E.A ]'],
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
test('REPL: Type aliases', replTest, [
  ['typealias A = List<Num>'],
  ['let x: A = [1]'],
  ['typealias A = Str'],
  ['let y: A = "a"; y', "'a'"],
  ['let z: A = 3', {error: 'Expecting Str found Num'}],
  ['x.get(0)', '1'],
  ['typealias B = Bad', {error: "Bad type `Bad'"}],
  ['let b: B = 1', {error: "Bad type `B'"}],
  ['struct P { x: Num }; typealias Q = P'],
  ['struct P { y: Num }'],
  ['Q {x = 1}', {error: 'Struct P cannot be used here: it is hidden by another type named P'}],
])
test('REPL: Bounds of written types', replTest, [
  ['trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct P { x: Num }'],
  ['let f = fn(b: Box<P>): Num {b.v.x}', {error: 'P does not implement Show, the bound of T'}],
  ['impl Show for P { show: fn(self) {"p"} }'],
  ['let f = fn(b: Box<P>): Num {b.v.x}'],
  ['f(Box {v = P {x = 1}})', '1'],
  ['struct Tree { kids: List<Box<Tree>> }; impl Show for Tree { show: fn(self) {"tree"} }'],
  ['Tree {kids = []}.show()', "'tree'"],
  ['typealias A<T: Show> = Box<T>'],
  ['let g = fn(a: A<Num>): Num {1}', {error: 'Num does not implement Show, the bound of T'}],
])
test('REPL: Complex numbers', replTest, [
  ['Complex {re = 1}', {error: "Missing member of struct Complex: `im'"}],
  ['let z = Complex {re = 1; im = 2}'],
  ['z * z', '-3 + 4i'],
  ['z + 1i', '1 + 3i'],
  ['impl<T: Arith> Complex<T> { twice: fn(self): Complex<T> { self + self } }'],
  ['Complex {re = 0; im = 1}.twice() + z', '1 + 4i'],
  ['struct Complex { x: Num }'],
  ['Complex {x = 1}.x', '1'],
])
test('REPL: Imaginary literals', replTest, [
  ['1i * 1i', '-1 + 0i'],
  ['let z = 2i'],
  ['z + 1', '1 + 2i'],
])
test('REPL: Continuations', replTest, [
  ['let ask = fn(p: Prompt<Num>, n: Num): Num { p.shift(fn(k) { k(n) + k(n + 1) }) }'],
  ['reset(fn(p) { ask(p, 1) * 10 })', '30'],
  ['var saved = fn(x: Num): Num { x }'],
  ['reset(fn(p) { 1 + p.shift(fn(k) { saved := k; 0 }) })', '0'],
  // An error inside a `reset' does not affect later lines.
  ['reset(fn(p) { ask(p, 1); [1].get(2) })', {error: 'get: no element at index 2'}],
  ['saved(5)', '6'],
  ['reset(fn(p) { [1, 2].map(fn(n) { ask(p, n) }).get(1) + saved(ask(p, 1)) })', '40'],
  ['struct S { n: Num }; impl S { ask: fn(self, p: Prompt<Num>): Num { ask(p, self.n) } }'],
  ['reset(fn(p) { let g = gen(): Num { yield S { n = 1 }.ask(p) }; var t = 0; for i in g() { t := t + i }; t })', '3'],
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
test('REPL: Functions work on structs declared later', replTest, [
  ['let get = fn(o: Any): Any { o.m }; let set = fn(o: Any): Any { o.m := 5; o.m }'],
  ['let show = fn(o: Any): Str { o.show() }'],
  ['let apply = fn(f: Any): Any { f(1, 2, 3) }'],
  ['struct P { var m: Num }; enum E { A { x: Num }; B }; trait Show { show: fn(self): Str }'],
  ['let p = P {m = 3}'],
  ['get(p)', '3'],
  ['set(p) + p.m', '10'],
  ['get(E.B)', {error: 'Invalid property'}],
  ['set(E.B)', {error: 'Invalid property'}],
  ['show(p)', {error: 'Invalid method'}],
  ['impl Show for P { show: fn(self): Str { "P" } }; impl Show for Str { show: fn(self): Str { "S" + self } }'],
  ['show(p) + show("a")', "'PSa'"],
  ['apply(fn(a: Num, b: Num): Num { a + b })', '3'],
], ['interact'])
test('REPL: Values of every kind are shared', replTest, [
  ['var n = 1; let v = void; let s = "é"; let b = b"xy"; let m = {"k": [1]}; let o = Option.Some {value = 2}; let none: Option<Num> = Option.None'],
  ['let inc = fn(): Num { n := n + 1 }; let id = fn<T>(x: T): T { x }; let g = gen(k: Num): Num { yield k * n; yield n }'],
  ['v'],
  ['inc() + n', '4'],
  ['s + "a"', "'éa'"],
  ['b.len() + id(3)', '5'],
  ['m.get("k").unwrapOr([]).push(2)', '[ 1, 2 ]'],
  ['m.get("k").unwrapOr([]).len()', '2'],
  ['[none == Option.None, o == Option.None, o is Some]', '[ true, false, true ]'],
  ['var total = 0; for i in g(10) { total := total + i }; total', '22'],
  ['argv.push("a"); argv.len()', '1'],
  ['argv.len()', '1'],
], ['interact'])
test('REPL: Errors in functions of earlier lines', async (t) => {
  const {stderr} = await run(['interact'], {input: 'let f = fn(): Num { [1].get(2) }\nlet g = fn(): Num { f() + 1 }\n\ng()\n'})
  t.is(stderr, `\
Line 1, col 21:
> 1 | let f = fn(): Num { [1].get(2) }
                          ^~~~~~~~~~

get: no element at index 2

Traceback (most recent call last)
  line 1
    let g = fn(): Num { f() + 1 }, in g
  line 1
    g(), at top level`)
})
test('REPL: Too many names', async (t) => {
  const variants = Array.from({length: 4100}, (_, i) => `V${i}`).join('; ')
  const {stderr, stdout} = await run(['interact'], {input: `enum E { ${variants} }\n3\n`})
  t.is(stderr, 'Too many different names of members and methods for one session')
  t.is(stdout, `Welcome to Ursa ${version}.\n> > 3\n> `)
})
test('REPL: JSON syntax', replTest, [
  ['["let",[["const","a","Num",1],["var","b","Num",2]],"a"]', '1'],
  ['["set","b",5]', '5'],
  ['["invoke","a","add","b"]', '6'],
  ['["seq",["set","b",1],["let",[["const","c","Num",7]],"b"]]', '1'],
  ['"c"', '7'],
], ['--syntax=json', 'interact'])

test('Types declared in a script are kept', async (t) => {
  const {name} = tmp.fileSync({postfix: '.ursa'})
  t.teardown(() => fs.removeSync(name))
  fs.writeFileSync(name, 'struct Q { a: Num }\nlet q = Q {a = 4}\nlet f = fn(x: Q): Num {x.a}\n')
  const {stdout, stderr} = await run(['run', '-i', name], {input: 'f(q)\nQ {a = 7}.a\nq.a + "a"\n'})
  t.is(stdout, `Welcome to Ursa ${version}.\n> 4\n> 7\n> > `)
  t.regex(stderr as string, /Expecting Num found Str/)
})

test('Variables and impls of a script are shared', async (t) => {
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
  const {stdout, stderr} = await run(['run', '-i', name], {input})
  t.is(stdout, `Welcome to Ursa ${version}.\n> 'n'\n> 5\n> 5\n> 6\n> 6\n> > 12\n> > `)
  t.regex(stderr as string, /Type Num already implements Show/)
})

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

test('Incomplete input', (t) => {
  for (const source of [
    '4 +',
    'let x =',
    'let x',
    'x.',
    'not',
    'f(1,',
    '[1',
    '{"a":',
    'if true {',
    'if true {1} else',
    'match a {',
    'let f = fn(x',
    'let f = fn(x: Num): Num {',
    'let f = fn(): Num {\n  1 +',
    'struct P',
    'struct P { x: Num;',
    'enum E { A',
    '4 + // comment',
    '/* comment',
    '[1, /* comment',
    'r"a',
    'r#"a"',
    '"a\\',
  ]) {
    t.true(isIncomplete(source), source)
  }
  for (const source of [
    '', '4', '// comment', 'if true {1}', 'let x = 1', '4 4', '4 + )', 'let 3', '[1 }', '}', '"a', 'f("a', '{4 4', '4 +\n)',
  ]) {
    t.false(isIncomplete(source), source)
  }
})

test('Programs cut off at the end of a line are complete or incomplete, not wrong', (t) => {
  for (const file of ['enums', 'generators', 'is', 'type-annotations', 'fac-fn-let']) {
    const lines = fs.readFileSync(`test/${file}.ursa`, {encoding: 'utf-8'}).split('\n')
    for (let i = 1; i < lines.length; i += 1) {
      const source = lines.slice(0, i).join('\n')
      t.true(isIncomplete(source) || grammar.match(source).succeeded(), source)
    }
  }
})

test('REPL: Multi-line entries from standard input', async (t) => {
  const {stdout, stderr} = await run([], {input: 'let f = fn(x: Num): Num {\n  x + 1\n}\nf(\n41)\nif true {\n4 4\n2\n4 +'})
  t.is(stdout, `Welcome to Ursa ${version}.\n> | | > | 42\n> | > 2\n> | > `)
  t.regex(stderr as string, /^Line 1, col 9:[\s\S]*\nLine 1, col 4:\n> 1 \| 4 \+\n/)
})

// Run the REPL on a terminal, which Python can make without extra packages.
// Each step gives the keys to type, and the text to wait for after that.
async function runInTerminal(
  t: ExecutionContext,
  steps: Array<[keys: string, expected: string]>,
  {history = '', env = {}}: {history?: string, env?: Record<string, string>} = {},
) {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(() => tmpDir.removeCallback())
  const historyFile = path.join(tmpDir.name, 'history')
  fs.writeFileSync(historyFile, history)
  const terminal = execa('python3', [
    '-c', 'import os, pty, sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))', ursaCommand,
  ], {
    env: {TERM: 'xterm', URSA_HISTORY: historyFile, ...env}, reject: false, timeout: 60_000,
  })
  let rawOutput = ''
  let output = ''
  terminal.stdout.on('data', (data) => {
    rawOutput += String(data)
    output = stripVTControlCharacters(rawOutput).replaceAll('\r', '')
  })
  let running = true
  void terminal.finally(() => {
    running = false
  })
  let position = 0
  const waitFor = async (expected: string) => {
    while (!output.includes(expected, position)) {
      if (!running) {
        throw new Error(`"${expected}" not found in ${JSON.stringify(output.slice(position))}`)
      }
      await setTimeout(10)
    }
    position = output.indexOf(expected, position) + expected.length
  }
  await waitFor('> ')
  for (const [keys, expected] of steps) {
    terminal.stdin.write(keys)
    await waitFor(expected)
  }
  const {exitCode} = await terminal
  return {output, exitCode, history: fs.readFileSync(historyFile, {encoding: 'utf-8'})}
}
const up = '\u{1B}[A'
const down = '\u{1B}[B'
const end = '\u{1B}[F'
const ctrlC = '\u{3}'
const ctrlD = '\u{4}'

test('Terminal: Edit a multi-line entry', async (t) => {
  const {exitCode, history} = await runInTerminal(t, [
    ['{\r', '| '],
    // Typing a tab indents; one that is pasted with other text is kept.
    ['\t', '    '],
    ['4\r', '| '],
    // Go back to change the 4 to 42.
    ['\t', '    '],
    [`+ 1${up}`, '+ 1'],
    [`2${down}${end}\r`, '+ 1\n| '],
    ['}\r', '43\n> '],
    [`${up}${up}${up}`, '{'],
    [`${ctrlC}7\r`, '7\n> '],
    [ctrlD, ''],
  ])
  t.is(exitCode, 0)
  t.is(history, '}\r    + 1\r    42\r{\n7\n')
})

test('Terminal: Recall entries', async (t) => {
  const {history} = await runInTerminal(t, [
    [`${up}\r`, '}\n25\n> '],
    // Up moves through the lines of an entry before going to the previous one.
    [up.repeat(4), '> 4 + 5'],
    ['\r', '9\n> '],
    [`${up}${up}\r`, '}\n25\n> '],
    ['.exit\r', ''],
  ], {history: '4 + 5\n}\r  25\r{\n'})
  // Duplicates are removed.
  t.is(history, '4 + 5\n}\r  25\r{\n.exit\n')
})

test('Terminal: Paste several entries', async (t) => {
  const {output} = await runInTerminal(t, [
    ['let f = fn(): Num {\r  sleep(100); 6\r}\rlet a = f()\rlet g = fn(): Num {\r  a * 7\r}\rg()\r', '42\n> '],
    [ctrlD, ''],
  ])
  t.true(output.includes(`\
> let f = fn(): Num {
|   sleep(100); 6
| }
> let a = f()
> let g = fn(): Num {
|   a * 7
| }
> g()
42
> `), output)
})

test('REPL: A program reads the lines after it', async (t) => {
  const {stdout, stderr} = await run([], {input: 'let s = readLine()\nhello\ns.unwrapOr("")\nreadAll().len()\n1\n2'})
  t.is(stdout, `Welcome to Ursa ${version}.\n> > 'hello'\n> 3\n> `)
  t.is(stderr, '')
})

test('Terminal: A program reads what is typed', async (t) => {
  const {exitCode} = await runInTerminal(t, [
    // The second line is pasted with the first.
    ['readLine().unwrapOr("") + "!"\rhello\r', 'hello!'],
    ['print("Name?"); let name = readLine().unwrapOr("")\r', 'Name?\n'],
    ['Ursa\r', '> '],
    ['name.len()\r', '4\n> '],
    // Interrupt a program that is waiting.
    ['print("start"); readLine()\r', 'start\n'],
    [ctrlC, 'interrupted!\n> '],
    ['1 + 2\r', '3\n> '],
    [ctrlD, ''],
  ])
  t.is(exitCode, 0)
})

test('Terminal: Ctrl-C', async (t) => {
  const {output, exitCode} = await runInTerminal(t, [
    // Interrupt a running program.
    ['print("start"); loop {}\r', 'start\n'],
    [ctrlC, 'interrupted!\n> '],
    // Abandon an entry.
    ['if true {\r', '| '],
    [ctrlC, '> '],
    ['1 + 2\r', '3\n> '],
    // Quit.
    [ctrlC, '> '],
    [ctrlC, ''],
  ])
  t.is(exitCode, 0)
  t.notRegex(output, /Line \d/)
})

test('Terminal: Commands', async (t) => {
  const {name} = tmp.fileSync()
  t.teardown(() => fs.removeSync(name))
  fs.writeFileSync(name, 'let f = fn(x: Num): Num {\n    x + 1\n}\n')
  await runInTerminal(t, [
    [`.load ${name}\r`, '}\n\n| > '],
    ['f(\r', '| '],
    ['41)\r', '42\n> '],
    [`.save ${name}\r`, `Session saved to: ${name}\n> `],
    ['.save /\r', 'EISDIR'],
    ['.editor\r', 'to cancel)\n'],
    ['4 +\r', '4 +\n'],
    [ctrlD, 'Uncaught Incomplete input\n> '],
    ['.help\r', 'Load Ursa code'],
    [ctrlD, ''],
  ])
  t.is(fs.readFileSync(name, {encoding: 'utf-8'}), 'let f = fn(x: Num): Num {\n    x + 1\n}\n\nf(\n41)\n')
})

test('Terminal: Debugging', async (t) => {
  const {output, exitCode} = await runInTerminal(t, [['x\r', 'Undefined symbol x']], {env: {DEBUG: '1'}})
  t.regex(output, /Undefined symbol x\n +at /)
  t.is(exitCode, 1)
})

test('eval command', async (t) => {
  const {stdout} = await run(['eval', 'print(3 + 4)'], {})
  t.is(stdout, '7')
})

test('Print a function', async (t) => {
  const {stdout} = await run(['eval', 'let f = fn(): Num { 1 }; print(f)'], {})
  t.is(stdout, '[AsyncFunction (anonymous)]')
})

test('Run a program from standard input', async (t) => {
  const {stdout} = await run(['run', '-'], {input: 'print("hi")'})
  t.is(stdout, 'hi')
})

test('Compile to Ark JSON on standard output, and run the result', async (t) => {
  const {stdout: json} = await run(['--target=ark', 'compile', '--output=-', 'test/print.ursa'], {})
  const {ark, source, code} = JSON.parse(json as string) as Record<string, unknown>
  t.is(ark, arkVersion)
  t.is(source, fs.readFileSync('test/print.ursa', {encoding: 'utf-8'}))
  t.deepEqual(code, ['call', 'print', ['str', 'Hello, world!']])
  const {stdout} = await run(['--syntax=json', 'run', '-'], {input: json as string})
  t.is(stdout, fs.readFileSync('test/print.stdout', {encoding: 'utf-8'}))
})

test('fmt command', async (t) => {
  const file = 'test/fac-fn-let.ursa'
  const source = fs.readFileSync(file, {encoding: 'utf-8'})
  const {stdout} = await run(['fmt', file], {stripFinalNewline: false})
  t.is(stdout, format(source))
  const {stdout: twoSpaces} = await run(['fmt', '--indent=  ', file], {stripFinalNewline: false})
  t.is(twoSpaces, format(source, '  '))
})

test('Layout of formatted code', (t) => {
  const layout = (source: string) => format(source).trimEnd()
  // Brackets around operands, and semicolons.
  t.is(layout('{ f((1+2)*(3+4), 5-(if true {1} else {2})) ; g() }'), '{ f((1 + 2) * (3 + 4), 5 - (if true { 1 } else { 2 })); g() }')
  // Forms of number.
  t.is(layout('let a: Num=0xff+0b101\nlet b = 1e-9*2.5e3'), 'let a: Num = 0xff + 0b101\nlet b = 1e-9 * 2.5e3')
  // Mutually recursive declarations.
  t.is(layout('let f = fn() { g() }\nand let g = fn() { f() }'), 'let f = fn() { g() }\nand let g = fn() { f() }')
  // Arguments and items are indented if the first is on a new line.
  for (const source of [
    'f(\n    1, 2,\n    fn() {\n        g()\n    }\n)',
    'f(1, fn() {\n    g()\n})',
    '[\n    1, 2,\n    [3]\n]',
    '{\n    "a": 1,\n    "b": 2\n}',
    // A method call may follow on the same line as the closing bracket.
    'for x in [\n    1,\n    2,\n].iter().map(f) { print(x) }',
    'f(\n    1\n).g().h(fn() {\n    2\n}).x',
    // Lines that start with a dot are indented, with any comments before them.
    'let a = b\n    .c(fn() {\n        1\n    })\n    // d\n    .e.f\n    /* g */\n    .h(\n        1,\n        2\n    )\ni()',
    '[\n    1\n].map(f)\n    .g()',
    // So are lines that start with an operator.
    'let a = b\n    and c\n    // d\n    or not e(\n        1\n    )\nf()',
    'a\n    * b\n    + (c)\n    - d /* e */\n    is Num',
    'a\n    + b\n        * c',
    'if a\n    == b {\n    c\n        .d()\n}',
  ]) {
    t.is(layout(source), source)
    t.is(layout(source.replaceAll(/^ +/gm, '')), source)
  }
  // The value of `return', `break' and `yield' may be on the next line.
  t.is(layout('return\n1'), 'return 1')
})

test('interact command', async (t) => {
  const {stdout} = await run(['interact'], {input: 'print(1)\n'})
  t.is(stdout, `Welcome to Ursa ${version}.\n> 1\n> `)
})

test('Output of structs and enum variants', async (t) => {
  const {stdout} = await run(
    ['eval', '--output=-', 'struct P { x: Num; y: Str }; [Option.Some {value = P {x = 1; y = "a"}}, None]'],
    {},
  )
  t.deepEqual(JSON.parse(stdout as string), ['list', {value: {x: 1, y: ['str', 'a']}}, {}])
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
  const {stdout} = await run(['--target', 'wasm', 'test/print.ursa'], {})
  t.is(stdout, fs.readFileSync('test/print.stdout', {encoding: 'utf-8'}))
})

test('Debugging output', async (t) => {
  const env = {DEBUG: '1'}
  const {stdout} = await run(['eval', '3'], {env})
  t.regex(stdout as string, /^Compiled Ark\nArkLiteral/)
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
  t.deepEqual(await output('fs("/tmp")'), {directory: '/tmp', isBinary: false})
  t.deepEqual(await output('launch print'), ['promise'])
  t.deepEqual(await output('{"a": 1}'), ['map', [['str', 'a'], 1]])
  t.is(await output('print'), '[object Object]')
  t.deepEqual(await output('use js.JSON; JSON.parse("{\\"a\\": 1}")'), {a: 1})
})

test('Print structs and enums', async (t) => {
  const output = async (source: string) => {
    const {stdout} = await run(['--relaxed', 'eval', `struct Box<T> { v: T }; struct P { y: Num; x: Str }; impl P { get: fn(self) { self.x } }; ${source}`], {})
    return stdout
  }
  t.is(await output('print(Option.Some {value = 3}, Option.None)'), 'Option.Some {value = 3} Option.None')
  t.is(await output('struct Empty {}; print(P {x = "a"; y = 1/3}, Empty {})'), "P {y = 1/3; x = 'a'} Empty {}")
  t.is(
    await output('let o = Option.Some {value = 1}; print([o], {"a": o}, Box {v = o}, Box {v = [1 + 2i]}, Box {v = void})'),
    "[ Option.Some {value = 1} ] Map(1) { 'a' => Option.Some {value = 1} } Box {v = Option.Some {value = 1}} Box {v = [ 1 + 2i ]} Box {v = void}",
  )
  // As for other values, only a few levels are shown.
  t.is(
    await output('print(Box {v = Box {v = Box {v = Box {v = 1}}}}, Box {v = Box {v = Box {v = Option.None}}})'),
    'Box {v = Box {v = Box {v = [Box]}}} Box {v = Box {v = Box {v = Option.None}}}',
  )
  // Values that are too long for a line.
  const long = 'x'.repeat(100)
  t.is(
    await output(`print(Box {v = P {y = 1; x = "${long}"}})`),
    `Box {\n  v = P {\n    y = 1\n    x = '${long}'\n  }\n}`,
  )
  // A struct that has no declaration.
  const {stdout} = await run(['--relaxed', 'eval', 'print(js)'], {})
  t.is(stdout, '{use = [AsyncFunction (anonymous)]}')
})

test('Print and debug a value', async (t) => {
  const {stdout: printed} = await run(['eval', 'print(fs("/tmp"))'], {})
  t.regex(printed as string, /^ArkDir /)
  const {stdout: debugged} = await run(['eval', 'debug(3)'], {})
  t.regex(debugged as string, /^ArkNumberVal /)
})

test('Compile Ark JSON to Ark JSON', async (t) => {
  const code = '["let",[["const","f","Fn",["fn",[["b","Bytes"],["d","Dir"],["u","Unknown"]],"Num",3]]],["byte-string",0,255]]'
  const recompile = async (input: string) => {
    const {stdout} = await run(['--syntax=json', '--target=ark', 'compile', '--output=-', '-'], {input})
    return stdout as string
  }
  const program = await recompile(code)
  t.true(program.includes('["byte-string",0,255]'))
  t.is(await recompile(program), program)
})

test('Run-time error in a function of an Ark JSON program', async (t) => {
  const {stderr} = await run(
    ['--syntax=json', 'run', '-'],
    {input: '["let",[["const","f","Fn",["fn",[],"Num",["prop","get",3]]]],["call","f"]]', reject: false},
  )
  t.is(stderr, 'run.js: Error: Invalid property')
})

test('Run-time error in Ark JSON compiled from Ursa', async (t) => {
  const {stdout: json} = await run(['--target=ark', 'compile', '--output=-', 'test/bad-index.ursa'], {})
  const {stderr} = await run(['--syntax=json', 'run', '-'], {input: json as string, reject: false})
  t.is(stderr, `run.js: ${fs.readFileSync('test/bad-index.stderr', {encoding: 'utf-8'})}`)
})

test('Make an executable without the native compiler', async (t) => {
  const {stderr} = await run(
    ['--target=native', 'compile', '--output=-', 'test/print.ursa'],
    {env: {URSA_NATIVE_DIR: '/nonexistent'}, reject: false},
  )
  t.is(stderr, "run.js: Error: Cannot make native programs: `ursa-native' is not in /nonexistent")
})

testNative('Make an executable', async (t) => {
  const outputFile = tmp.fileSync({discardDescriptor: true})
  t.teardown(outputFile.removeCallback)
  await run(['--target=native', 'compile', `--output=${outputFile.name}`, 'test/print.ursa'], {})
  const {stdout} = await execa(outputFile.name)
  t.is(stdout, fs.readFileSync('test/print.stdout', {encoding: 'utf-8'}))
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
