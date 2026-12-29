// Tests of the WebAssembly target using inline source snippets.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'

import test from 'ava'
import tmp from 'tmp'

import {
  ArkVoid, ArkVoidTraitType, globals, NativeFn, toJs,
} from '../data.js'
import {ArkNativeError} from '../error.js'
import {expToInst} from '../flatten.js'
import {ArkState} from '../interpreter.js'
import {compile} from '../../ursa/compiler.js'
import {run, testWasmtime} from '../../testutil.js'
import {arkToWasm, WasmUnsupportedError} from './compiler.js'
import {signed, unsigned} from './encoder.js'
import {runWasm} from './run.js'

const compileToWasm = (source: string, relaxed = false) => (
  arkToWasm(compile(source, undefined, undefined, {relaxed}))
)

// Test that programs have the same results as in the interpreter.
function testGroup(title: string, sources: string[], relaxed = false) {
  test(title, async (t) => {
    for (const source of sources) {
      const compiled = compile(source, undefined, undefined, {relaxed})
      const expected = toJs(await new ArkState(expToInst(compiled)).run())
      const program = arkToWasm(compiled)
      t.is(toJs(runWasm(program)), expected, source)
      await testWasmtime(t, program, expected)
    }
  })
}

test('Encoding of numbers', (t) => {
  t.deepEqual(unsigned(0), [0])
  t.deepEqual(unsigned(300), [0xAC, 2])
  t.deepEqual(signed(63), [63])
  t.deepEqual(signed(64), [0xC0, 0])
  t.deepEqual(signed(-1), [0x7F])
  t.deepEqual(signed(-65), [0xBF, 0x7F])
})

testGroup('Numbers', [
  // Bitwise operations take their operands modulo 2^32.
  '(2 ** 32 + 5) | 0',
  '(2 ** 31) | 0',
  '(-(2 ** 31) - 1) | 0',
  '(2 ** 70 + 2 ** 60) | 0',
  '-(3 * 2 ** 63) | 0',
  '(2 ** 63 + 2 ** 11) ^ 1',
  '(1 / 0) | 0',
  '(0 / 0) | 7',
  '-1.9 | 0',
  '-1 >>> 0',
  '1 << 33',
  '~(2 ** 40 + 1)',
  // The remainder has the sign of the dividend.
  '-7 % 3',
  '7 % -3',
  '7.5 % 2',
  '-7.5 % 2',
  '7 % 0',
  '(1 / 0) % 2',
  '7 % (1 / 0)',
  '2 ** 70 % 7',
  '2 ** 53 % 10',
  '2 ** 0.5',
  '1 != 2',
  '3 >= 3',
  '-(0 / 0) == 0 / 0',
  'infinity',
])

testGroup('Bool and Void', [
  'true == false',
  'true != false',
  'not (1 < 2)',
  'void == void',
  'void != void',
  'false and (1 / 0 == 1)',
  'true or (loop {})',
  'let f = fn(x: Void, n: Num, y: Void): Void { x }; f(void, 3, void)',
  'let f = fn(x: Void): Num { 4 }; let g = fn(h: fn(x: Void): Num): Num { h(void) }; g(f)',
  'let f = fn(): Void {}; let g = fn(h: fn(): Void): Void { h() }; g(f)',
  'let v = void; let f = fn(n: Num): Void { v }; var k = 0; loop { let w = void; let g = fn(): Void { w }; g(); k := k + 1; if k == 2 { break } }; f(1)',
  'let not2 = fn(b: Bool): Bool { not not b }; let g = fn(h: fn(b: Bool): Bool): Bool { h(true) }; g(not2)',
])

testGroup('Control flow', [
  'var i = 0; loop { i := i + 1; if i < 5 { continue }; break i * 2 }',
  'var n = 0; var i = 0; loop { i := i + 1; if i > 3 { break }; var j = 0; loop { j := j + 1; if j > i { break }; n := n + 1 } }; n',
  'let f = fn(n: Num): Num { loop { if n > 1 { return n } else { return -n } } }; f(1) + f(2)',
  'let f = fn(n: Num): Num { if n == 1 { return 5 }; n }; f(1) * f(3)',
  'let x = if 1 < 2 { let y = 3; y * y } else { 0 }; x',
  'var b = false; if 1 < 2 { b := true }; b',
  '(3 : Num) + 1',
])

testGroup('Closures', [
  // A function that captures nothing, as a value and in a call.
  'let f = fn(n: Num): Num { n + 1 }; let g = fn(h: fn(n: Num): Num): Num { h(h(1)) }; g(f) + f(1)',
  // A captured variable that is assigned to, by a closure and by its owner.
  `let counter = fn(): fn(): Num { var n = 0; fn(): Num { n := n + 1; n } }
   let a = counter(); let b = counter(); a(); a(); a() * 10 + b()`,
  'let f = fn(): Num { var n = 1; let g = fn(): Num { n }; n := 5; g() }; f()',
  // Each time round a loop makes new variables.
  `var get = fn(): Num { 0 }; var i = 0
   loop { let j = i; if j == 1 { get := fn(): Num { j } }; i := i + 1; if i == 3 { break } }; get()`,
  // Recursive functions that capture variables.
  'let f = fn(k: Num): Num { let g = fn(n: Num): Num { if n == 0 { k } else { g(n - 1) + 1 } }; g(5) }; f(3)',
  'let f = fn(k: Num): Num { let g = fn(n: Num): Num { let h = fn(): Num { g(n - 1) }; if n == 0 { k } else { h() + 1 } }; g(5) }; f(3)',
  `let f = fn(k: Num): Bool {
     let even = fn(n: Num): Bool { if n == k { true } else { odd(n - 1) } } and
     let odd = fn(n: Num): Bool { if n == k { false } else { even(n - 1) } }
     even(10) and not odd(8)
   }
   f(2)`,
  // A function that uses itself as a value.
  'let ap = fn(f: fn(n: Num): Num, n: Num): Num { f(n) }; let f = fn(n: Num): Num { if n == 0 { 7 } else { ap(f, n - 1) } }; f(4)',
  'let ap = fn(f: fn(n: Num): Num, n: Num): Num { f(n) }; let g = fn(k: Num): Num { let f = fn(n: Num): Num { if n == 0 { k } else { ap(f, n - 1) } }; f(4) }; g(6)',
  // Captures of captures, and a function that is a global, but is changed.
  'let f = fn(a: Num): fn(b: Num): fn(c: Num): Num { fn(b: Num): fn(c: Num): Num { fn(c: Num): Num { a * 100 + b * 10 + c } } }; f(1)(2)(3)',
  'var f = fn(): Num { 1 }; let g = fn(): Num { f() }; f := fn(): Num { 2 }; g()',
  'var b = true; let g = fn(): Bool { b }; b := false; g()',
  'fn(n: Num): Num { n * 2 }(4)',
])

testGroup('Generic functions', [
  'let id = fn<T>(x: T): T { x }; if id(true) { id(3) + 1 } else { 0 }',
  'let ap = fn<T, U>(f: fn(x: T): U, x: T): U { f(x) }; ap(fn(n: Num): Bool { n == 3 }, 3)',
  'let id = fn<T>(x: T): T { x }; id(fn(n: Num): Num { n + 1 })(2)',
  'let id = fn<T>(x: T): T { x }; id(void)',
])

testGroup('Relaxed mode', [
  'let f = fn(x: Any): Num { x }; f(3) + 1',
  'let f = fn(x: Any): Bool { x }; f(false)',
  'let f = fn(x: Any): Void { x }; f(void)',
  'let f = fn(g: Any): Any { g(4) }; f(fn(n: Num): Num { n * 2 })',
  'var x: Any = 3; let set = fn(y: Any): Void { x := y; void }; set(5); x',
  'let f = fn(x: Any): Any { x }; f(true)',
  'let f = fn(x: Any): Any { x }; f(void)',
  // Extra arguments are ignored.
  'let f = fn(g: Any): Num { g(1, 2, 3) }; f(fn(a: Num): Num { a }) + f(fn(): Num { 4 })',
], true)

// The interpreter does not distinguish 0 from -0.
test('Negative zero', (t) => {
  t.is(toJs(runWasm(compileToWasm('1 / (-4 % 2)'))), -Infinity)
})

test('A function as a result', (t) => {
  for (const source of ['fn(): Num { 1 }', 'let f = fn(x: Any): Any { x }; f(f)']) {
    const fn = runWasm(compileToWasm(source, true))
    t.true(fn instanceof NativeFn)
    t.throws(() => (fn as NativeFn<[]>).body()[Symbol.iterator]().next(), {instanceOf: ArkNativeError})
  }
})

test.serial('Errors in native functions', (t) => {
  const print = globals.get('print')!
  t.teardown(() => globals.set('print', print))
  const failWith = (error: Error) => {
    globals.set('print', new NativeFn(undefined, ArkVoidTraitType, () => {
      throw error
    }))
  }
  const program = compileToWasm(`\
let show = fn(n: Num): Void {
    print(n, true, void)
}
let twice = fn(f: fn(n: Num): Void): Void {
    f(1)
}
twice(show)`)
  // The error must be made when the function is called.
  globals.set('print', new NativeFn(undefined, ArkVoidTraitType, (...args) => {
    throw new ArkNativeError(args.map((arg) => (arg === ArkVoid() ? 'void' : toJs(arg))).join(' '))
  }))
  t.throws(() => runWasm(program), {
    message: `\
Line 2, col 5:
  1 | let show = fn(n: Num): Void {
> 2 |     print(n, true, void)
          ^~~~~
  3 | }

1 true void

Traceback (most recent call last)
  line 5
        f(1), in twice
  line 7
    twice(show), at top level`,
  })
  // Other errors are internal errors, which are not changed.
  const error = new Error('internal')
  failWith(error)
  const thrown = t.throws(() => runWasm(program))
  t.is(thrown, error)
})

test('Stack overflow', (t) => {
  const {message} = t.throws(() => runWasm(compileToWasm('let f = fn(n: Num): Num { f(n) + 1 }\nf(1)')))
  t.regex(message, /^Line 1, col 27:/)
  t.regex(message, /\n\nStack overflow\n\nTraceback \(most recent call last\)\n {2}line 1\n {4}.*, in f\n/)
})

test('A value of the wrong type', (t) => {
  const {message} = t.throws(() => runWasm(compileToWasm('let f = fn(x: Any): Num { x }\nf(true)', true)))
  t.regex(message, /^Line 1, col 27:/)
  t.regex(message, /\nValue has the wrong type\n\nTraceback .*\n {2}line 2\n {4}f\(true\), at top level$/)
})

test('Too few arguments', (t) => {
  const {message} = t.throws(() => (
    runWasm(compileToWasm('let f = fn(g: Any): Num { g(1) }; f(fn(a: Num, b: Num): Num { a })', true))
  ))
  t.regex(message, /^Line 1, col 27:[\s\S]*\nValue has the wrong type\n/)
})

test('Things that are not supported yet', (t) => {
  for (const [source, what] of [
    ['"a"', 'the type Str'],
    ['let f = fn(a: Str): Num { 1 }', 'the type Str'],
    ['version; 1', 'the type Str'],
    ['sleep(1)', "`sleep'"],
    ['print(fn(): Num { 1 })', 'printing a value that is not a Num, Bool or Void'],
    ['3.toString()', 'the type Str'],
    ['let g = gen(): Num { yield 1 }; 1', 'generators'],
    ['let f = fn<T: Num>(x: T): T { x + x }; f(2)', "the method `add' of T"],
    ['launch 3; 1', 'this kind of expression (Launch)'],
  ]) {
    const error = t.throws(() => compileToWasm(source, true), {instanceOf: WasmUnsupportedError}, source)
    t.true(error.message.endsWith(`The WASM target does not support ${what} yet`), `${source}: ${error.message}`)
  }
})

test('WASM target: command line', async (t) => {
  const tempFile = tmp.fileSync()
  t.teardown(() => tempFile.removeCallback())
  const source = 'test/sum-ints-from-1-to-10.ursa'
  await run(['--target=wasm', 'compile', `--output=${tempFile.name}`, source], {})
  t.true(WebAssembly.validate(fs.readFileSync(tempFile.name)))
  for (const [args, what] of [
    [['run', '--interactive', source], 'interactive mode'],
    [['compile', '--executable', source], 'executables'],
  ] as const) {
    const {stderr} = await run(['--target=wasm', ...args], {reject: false})
    t.is(stderr, `run.js: Error: The WASM target does not support ${what} yet`)
  }
})
