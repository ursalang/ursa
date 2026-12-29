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
      t.deepEqual(toJs(runWasm(program)), expected, source)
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

testGroup('Strings', [
  '"a" + "b" == "ab"',
  '"a" != "a"',
  '"héllo".len()',
  '"abc".get(1)',
  '"a,b,,c".split(",")',
  '"a👍b".iter() is Done',
  'var s = ""; for c in "a👍b".iter() { s := c + s }; s',
  '(3.5).toString() + (-1).toString()',
  // A string that is not valid UTF-16, and one that could be mistaken for a
  // property of an object.
  '"\\ud83d" + "\\udc4d"',
  '"__proto__" + "constructor"',
  'let f = fn(s: Str): Str { s + s }; let g = fn(h: fn(s: Str): Str): Str { h("a") }; g(f)',
  'let f = fn(): Str { var s = "a"; let g = fn(): Void { s := s + "b"; void }; g(); g(); s }; f()',
  'let s = "global"; let f = fn(): Str { s }; f()',
  'version == version',
])

testGroup('Bytes', [
  'b"ab\\xff"',
  'b"ab" + "é".toBytes()',
  '[b"ab" == b"ab", b"ab" == b"ac", b"ab" == b"abc", b"" == b""]',
  'b"abc".len() + b"abc".get(2)',
  '[b"abcde".slice(1, 3), b"abcde".slice(-2, 5), b"abcde".slice(3, 1), b"abcde".slice(-9, 99)]',
  'var n = 0; for b in b"\\x01\\x02\\xff".iter() { n := n * 2 + b }; n',
  '["é".toBytes().toStr().unwrapOr("?"), b"\\xff".toStr().unwrapOr("?")]',
  'bytes([0, 1, 255])',
  'let f = fn<T>(x: T): T { x }; f(b"a").len()',
])

testGroup('Lists', [
  '[1, 2, 3]',
  '["a", "b"].get(1)',
  '[[1], [2, 3]]',
  '[true, false].len()',
  'let l = [1, 2]; l.push(3).push(4).push(5).push(6).push(7).set(0, 9).set(7, 8); l',
  'let l = ["a"]; l.push("b"); l.set(2, "c"); l.set(0, "d"); l',
  'let l = [1, 2]; [l.pop().unwrapOr(0), l.pop().unwrapOr(0), l.pop().unwrapOr(7), l.len()]',
  'let l = [1, 2, 3, 4]; [l.slice(1, 3), l.slice(-1, 4), l.slice(2, 1), l.slice(0, 99)]',
  'let l = ["a", "b", "c"]; l.slice(1, 3)',
  // Lists are sorted as strings.
  '[10, 9, 1, 100].sorted()',
  '["b", "a", "c"].sorted()',
  'let l = [3, 1, 2]; l.sorted(); l',
  '["a", "b"].join("-") + [1, 2].join("")',
  // Iterating over a list sees items added to it.
  'let l = [1, 2]; var n = 0; for i in l.iter() { n := n + i; if n < 5 { l.push(i) } }; n',
  // The step of an iterator can be used again.
  'match [1, 2, 3].iter() { Yielded { value; next } => { let a = next(); [a is Done, next() is Done, value == 1] }; Done => [] }',
  // Lists are compared by identity.
  'let l = [1]; [l == l, l == [1]]',
  // Generic code makes and changes lists of any type.
  'let add = fn<T>(l: List<T>, x: T): List<T> { l.push(x) }; [add([1, 2], 3).get(2), add([4], 5).pop().unwrapOr(0)]',
  'let first = fn<T>(l: List<T>): T { l.get(0) }; first([1]) + first([2, 3])',
  'let make = fn<T>(x: T): List<T> { [x, x] }; let l = make(3); l.push(4); l.set(0, 1); l.get(0) + l.get(2)',
  '[void, void]',
  'var l: List<Num> = []; l.push(1); l',
  // A list that is too long to be made by one instruction.
  `[${Array.from({length: 10010}, (_, i) => i).join(', ')}].get(10005)`,
])

testGroup('Maps', [
  '{"a": 1, "b": 2}',
  '{1: "a", 1.5: "b", 2 ** 30: "c", 0: "d"}.get(2 ** 30).unwrapOr("?")',
  '{true: 1, false: 2}',
  'let m = {1: 2, 0: 5}; m.set(1, 3).set(2, 4).delete(0); m',
  '[{1: 2}.has(1), {1: 2}.has(2), {"a": 1}.has("a")]',
  'let m = {"a": 1}; [m.get("a").isSome(), m.get("b").isNone(), m.get("b").isSome()]',
  'let m = {"a": 1, "b": 2}; var n = 0; for k in m.keys() { m.set("c", 3); n := n * 10 + m.get(k).unwrapOr(0) }; n',
  'let m = {1: 10, 2: 20}; var n = 0; for v in m.values() { n := n + v }; for k in m.keys() { n := n + k }; n',
  'let m = {true: 10, false: 20}; let l = [true]; l.pop(); for k in m.keys() { l.push(k) }; l',
  'let m = {"a": 1}; var s = ""; for e in m.iter() { s := s + e.get(0) }; s',
  'let l = [1]; let m = {l: 1}; [m.has(l), m.has([1])]',
  'let m = {1: 1}; [m == m, m == {1: 1}]',
  'let m = {"v": void}; m.get("v").isSome()',
])

const point = 'struct Point { x: Num; var y: Num = 4 }; '
const shape = 'enum Shape { Circle { r: Num }; Rect { w: Num; r: Num = 2 }; Empty }; '

testGroup('Structs', [
  `${point}Point {x = 1}.y`,
  `${point}Point {y = 1; x = 2}.x`,
  `${point}let p = Point {x = 1}; p.y := 7; p.x + p.y + {p.y := 8}`,
  `${point}let p = Point {x = 1}; [p == p, p == Point {x = 1}, p != p]`,
  // The members are evaluated in the order in which they are given.
  `${point}var n = 0; let next = fn(): Num { n := n + 1; n }; let p = Point {y = next(); x = next()}; p.x * 10 + p.y`,
  `${point}impl Point { sum: fn(self): Num { self.x + self.y }; new: fn(x: Num): Point { Point {x = x} } }; Point.new(3).sum()`,
  `${point}impl Point { add: fn(self, n: Num): Num { self.x + n } }; let f = fn(g: fn(n: Num): Num): Num { g(1) }; let p = Point {x = 1}; f(fn(n: Num): Num { p.add(n) })`,
  // Members with no value.
  'struct V { a: Void; var b: Void; c: Num }; let v = V {a = void; b = void; c = 2}; v.b := v.a; v.c',
  // A struct declared in a function has different methods each time.
  `let f = fn(k: Num): Num {
     struct S { n: Num = k }
     impl S { get: fn(self): Num { self.n * 10 + k }; make: fn(): S { S {n = k + 1} } }
     impl Eq for S { equals: fn(self, o: S): Bool { self.n == o.n + k } }
     let s = S.make(); if s == S {} { s.get() } else { S {}.get() }
   }
   [f(1), f(2)]`,
  'struct Box<T> { value: T }; let b = Box {value = 3}; b.value + Box {value = "abc"}.value.len()',
  'struct Box<T> { value: T }; impl<T> Box<T> { map: fn<U>(self, f: fn(x: T): U): Box<U> { Box {value = f(self.value)} } }; Box {value = 3}.map(fn(n: Num): Str { n.toString() }).value',
  'struct Node { value: Num; next: Option<Node> }; let n = Node {value = 1; next = Some {value = Node {value = 2; next = None}}}; match n.next { Some {value} => value.value; None => 0 }',
])

testGroup('Enums', [
  `${shape}let area = fn(s: Shape): Num { match s { Circle { r } => r * 3; Rect {w; r} => w * r; Empty => 0 } }; [area(Circle {r = 2}), area(Rect {w = 5}), area(Empty)]`,
  `${shape}[Shape.Empty == Shape.Empty, Shape.Empty == Shape.Circle {r = 1}]`,
  `${shape}let s = Shape.Rect {w = 3}; if s is Rect { s.w } else { 0 }`,
  `${shape}impl Shape { big: fn(self): Bool { self is Circle or not (self is Empty) }; unit: fn(): Shape { Circle {r = 1} } }; [Shape.unit().big(), Shape.Empty.big()]`,
  'enum Tree<T> { Node { left: Tree<T>; value: T; right: Tree<T> }; Leaf }; let sum = fn(t: Tree<Num>): Num { match t { Node {left; value; right} => sum(left) + value + sum(right); Leaf => 0 } }; sum(Node {left = Node {left = Leaf; value = 2; right = Leaf}; value = 3; right = Leaf})',
  'let f = fn(ok: Bool): Result<Num, Str> { if ok { Ok {value = 1} } else { Err {error = "no"} } }; [f(true).isOk(), f(false).isOk(), f(true).isErr(), f(false).unwrapOr(3) == 3]',
  'let o: Option<Num> = None; [o == None, o.isSome(), Option<Num>.None == o]',
])

const show = `trait Show { show: fn(self): Str; twice: fn(self): Str { self.show() + self.show() } }
  impl Show for Num { show: fn(self) { "n" + self.toString() } }
  impl Show for Str { show: fn(self) { self }; twice: fn(self) { self } }
  impl Show for Bool { show: fn(self) { if self { "yes" } else { "no" } } }
  impl Show for Void { show: fn(self) { "void" } }
  impl Show for Bytes { show: fn(self) { "bytes" } }
  impl<T: Show> Show for List<T> { show: fn(self) { var s = ""; for i in self.iter() { s := s + i.show() }; s } }
  impl<K, V> Show for Map<K, V> { show: fn(self) { "map" } }
  impl<T: Show> Show for Option<T> { show: fn(self) { match self { Some { value } => value.show(); None => "none" } } }
  `

testGroup('Traits', [
  `${show}3.twice() + "a".twice() + true.show() + void.show() + b"a".show() + {1: 2}.show()`,
  `${show}let f = fn<T: Show>(x: T): Str { x.twice() }; f(3) + f("a") + f(true) + f(void) + f(b"a") + f([1, 2]) + f({1: 2}) + f(Option.Some {value = 4})`,
  `${show}let l: List<Show> = [3, "a", true, 1 == 1 and false, void, [1]]; var s = ""; for i in l.iter() { s := s + i.show() }; s`,
  `${show}let l: List<Show> = [{1: 2}, "a" + "b", 1 < 2 or false]; l.get(0).show() + l.get(1).show()`,
  'let f = fn<T: Num>(x: T): T { x + x }; f(2)',
  'let same = fn<T: Eq>(x: T, y: T): Bool { x == y }; [same(1, 1), same("a", "b"), same(true, true), same(b"a", b"a"), same(1, 2)]',
  `${point}impl Eq for Point { equals: fn(self, o: Point): Bool { self.x == o.x } }
   let same = fn<T: Eq>(x: T, y: T): Bool { x == y }
   [Point {x = 1} == Point {x = 1; y = 2}, same(Point {x = 1}, Point {x = 1}), same(Point {x = 1}, Point {x = 2})]`,
  `trait Default { default: fn(): Self }
   impl Default for Num { default: fn() { 5 } }
   impl Default for Str { default: fn() { "d" } }
   let make = fn<T: Default>(l: List<T>): T { l.push(T.default()); l.get(l.len() - 1) }
   make([1]).toString() + make(["a"])`,
  `trait Default { default: fn(): Self }
   impl Default for Num { default: fn() { 5 } }
   struct Box<T> { value: T }
   impl<T: Default> Default for Box<T> { default: fn() { Box {value = T.default()} } }
   let make = fn<T: Default>(l: List<T>): T { l.push(T.default()); l.get(l.len() - 1) }
   make([Box {value = 1}]).value`,
])

testGroup('Relaxed mode', [
  // Look-up of methods and members when the program runs.
  'let f = fn(x: Any, y: Any): Any { x + y }; [f(1, 2), f("a", "b"), f(b"a", b"b")]',
  'let f = fn(x: Any): Num { x.len() }; f("abc") + f([1]) + f(b"ab")',
  'let f = fn(x: Any): Any { x.slice(1, void) }; [f([1, 2]), f(b"abc")]',
  'let f = fn(x: Any): Any { not x }; f(true)',
  'let f = fn(x: Any): Any { x.unwrapOr(3) }; let o: Option<Num> = None; f(o)',
  'let f = fn(x: Any): Any { x.get("a") }; f({"a": 1}).value',
  'let f = fn(x: Any): Num { x & 6 }; f(3)',
  'let l: List<Any> = [1, "a"]; l.push(true); l.push(void); l',
  'let f = fn(l: Any): Any { l.push("a") }; f([1, 2])',
  `${point}let f = fn(p: Any): Any { p.y := p.x + 1; p.y }; f(Point {x = 1})`,
  `${shape}let f = fn(p: Any): Any { p is Shape.Circle }; [f(Shape.Empty), f(Shape.Circle {r = 1}), f(3)]`,
  `${shape}let f = fn(p: Any): Any { p.r }; f(Shape.Circle {r = 1}) + f(Shape.Rect {w = 1})`,
  `${point}impl Point { sum: fn(self): Num { self.x + self.y } }; let f = fn(p: Any): Num { p.sum() }; f(Point {x = 1})`,
  `${point}let eq = fn(x: Any, y: Any): Bool { x == y }; let p = Point {x = 1}
   [eq(1, 1), eq(1, "1"), eq("a", "a"), eq(b"a", b"a"), eq(true, true), eq(void, void), eq(void, 1), eq(p, p), eq(p, 1), eq({1: 1}, {1: 1}), eq("a", p)]`,
  `${point}impl Eq for Point { equals: fn(self, o: Point): Bool { self.x == o.x } }
   let eq = fn(x: Any, y: Any): Bool { x == y }; [eq(Point {x = 1}, Point {x = 1}), eq(Point {x = 1}, 1), eq(Point {x = 1}, fn(): Num { 1 })]`,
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
    ['let f = fs; 1', "`fs'"],
    ['let f = fn(a: Dir<Str>): Num { 1 }', 'the type Dir<Str>'],
    ['let f = fn(a: DirValue<Str>): Num { 1 }', 'the type DirValue<Str>'],
    ['sleep(1)', "`sleep'"],
    ['let p = print; 1', "`print'"],
    ['js', "`js'"],
    ['let g = gen(): Num { yield 1 }; 1', 'generators'],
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
