// Tests of the WebAssembly target using inline source snippets.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'

import test from 'ava'
import {execa} from 'execa'
import tmp from 'tmp'

import {
  ArkVoid, ArkVoidTraitType, globals, NativeFn, toJs,
} from '../data.js'
import {ArkNativeError} from '../error.js'
import programVersion from '../../version.js'
import {compile} from '../../ursa/compiler.js'
import {run, testWasmtime, toExpected} from '../../testutil.js'
import {arkToWasm} from './compiler.js'
import {signed, unsigned} from './encoder.js'
import {programFromFile} from './file.js'
import {runWasm} from './run.js'

const compileToWasm = (source: string, relaxed = false) => (
  arkToWasm(compile(source, undefined, undefined, {relaxed}))
)

// Test the results of programs.
function testGroup(title: string, tests: [string, unknown][], relaxed = false) {
  test(title, async (t) => {
    for (const [source, expected] of tests) {
      const exp = compile(source, undefined, undefined, {relaxed})
      t.deepEqual(toExpected(await runWasm(arkToWasm(exp))), expected, source)
      await testWasmtime(t, exp, expected)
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
  // The remainder has the sign of the dividend.
  ['-7 % 3', -1],
  ['7 % -3', 1],
  ['7.5 % 2', '1.5'],
  ['-7.5 % 2', '-1.5'],
  ['2 ** 70 % 7', 2],
  ['2 ** 53 % 10', 2],
  ['1 != 2', true],
  ['3 >= 3', true],
  ['infinity', Infinity],
])

testGroup('Bool and Void', [
  ['true == false', false],
  ['true != false', true],
  ['not (1 < 2)', false],
  ['void == void', true],
  ['void != void', false],
  ['false and (1 / 0 == 1)', false],
  ['true or (loop {})', true],
  ['let f = fn(x: Void, n: Num, y: Void): Void { x }; f(void, 3, void)', undefined],
  ['let f = fn(x: Void): Num { 4 }; let g = fn(h: fn(x: Void): Num): Num { h(void) }; g(f)', 4],
  ['let f = fn(): Void {}; let g = fn(h: fn(): Void): Void { h() }; g(f)', undefined],
  ['let v = void; let f = fn(n: Num): Void { v }; var k = 0; loop { let w = void; let g = fn(): Void { w }; g(); k := k + 1; if k == 2 { break } }; f(1)', undefined],
  ['let not2 = fn(b: Bool): Bool { not not b }; let g = fn(h: fn(b: Bool): Bool): Bool { h(true) }; g(not2)', true],
])

testGroup('Control flow', [
  ['var i = 0; loop { i := i + 1; if i < 5 { continue }; break i * 2 }', 10],
  ['var n = 0; var i = 0; loop { i := i + 1; if i > 3 { break }; var j = 0; loop { j := j + 1; if j > i { break }; n := n + 1 } }; n', 6],
  ['let f = fn(n: Num): Num { loop { if n > 1 { return n } else { return -n } } }; f(1) + f(2)', 1],
  ['let f = fn(n: Num): Num { if n == 1 { return 5 }; n }; f(1) * f(3)', 15],
  ['let x = if 1 < 2 { let y = 3; y * y } else { 0 }; x', 9],
  ['var b = false; if 1 < 2 { b := true }; b', true],
  ['(3 : Num) + 1', 4],
])

testGroup('Closures', [
  // A function that captures nothing, as a value and in a call.
  ['let f = fn(n: Num): Num { n + 1 }; let g = fn(h: fn(n: Num): Num): Num { h(h(1)) }; g(f) + f(1)', 5],
  // A captured variable that is assigned to, by a closure and by its owner.
  [`let counter = fn(): fn(): Num { var n = 0; fn(): Num { n := n + 1; n } }
   let a = counter(); let b = counter(); a(); a(); a() * 10 + b()`, 31],
  ['let f = fn(): Num { var n = 1; let g = fn(): Num { n }; n := 5; g() }; f()', 5],
  // Each time round a loop makes new variables.
  [`var get = fn(): Num { 0 }; var i = 0
   loop { let j = i; if j == 1 { get := fn(): Num { j } }; i := i + 1; if i == 3 { break } }; get()`, 1],
  // Recursive functions that capture variables.
  ['let f = fn(k: Num): Num { let g = fn(n: Num): Num { if n == 0 { k } else { g(n - 1) + 1 } }; g(5) }; f(3)', 8],
  ['let f = fn(k: Num): Num { let g = fn(n: Num): Num { let h = fn(): Num { g(n - 1) }; if n == 0 { k } else { h() + 1 } }; g(5) }; f(3)', 8],
  [`let f = fn(k: Num): Bool {
     let even = fn(n: Num): Bool { if n == k { true } else { odd(n - 1) } } and
     let odd = fn(n: Num): Bool { if n == k { false } else { even(n - 1) } }
     even(10) and not odd(8)
   }
   f(2)`, true],
  // A function that uses itself as a value.
  ['let ap = fn(f: fn(n: Num): Num, n: Num): Num { f(n) }; let f = fn(n: Num): Num { if n == 0 { 7 } else { ap(f, n - 1) } }; f(4)', 7],
  ['let ap = fn(f: fn(n: Num): Num, n: Num): Num { f(n) }; let g = fn(k: Num): Num { let f = fn(n: Num): Num { if n == 0 { k } else { ap(f, n - 1) } }; f(4) }; g(6)', 6],
  // Captures of captures, and a function that is a global, but is changed.
  ['let f = fn(a: Num): fn(b: Num): fn(c: Num): Num { fn(b: Num): fn(c: Num): Num { fn(c: Num): Num { a * 100 + b * 10 + c } } }; f(1)(2)(3)', 123],
  ['var f = fn(): Num { 1 }; let g = fn(): Num { f() }; f := fn(): Num { 2 }; g()', 2],
  ['var b = true; let g = fn(): Bool { b }; b := false; g()', false],
  ['fn(n: Num): Num { n * 2 }(4)', 8],
])

testGroup('Generic functions', [
  ['let id = fn<T>(x: T): T { x }; if id(true) { id(3) + 1 } else { 0 }', 4],
  ['let ap = fn<T, U>(f: fn(x: T): U, x: T): U { f(x) }; ap(fn(n: Num): Bool { n == 3 }, 3)', true],
  ['let id = fn<T>(x: T): T { x }; id(fn(n: Num): Num { n + 1 })(2)', 3],
  ['let id = fn<T>(x: T): T { x }; id(void)', undefined],
])

testGroup('Strings', [
  ['"a" + "b" == "ab"', true],
  ['"a" != "a"', false],
  ['"héllo".len()', 5],
  ['"abc".get(1)', 'b'],
  ['"a,b,,c".split(",")', ['a', 'b', '', 'c']],
  ['"a👍b".iter() is Done', false],
  ['var s = ""; for c in "a👍b".iter() { s := c + s }; s', 'b👍a'],
  ['(3.5).toString() + (-1).toString()', '3.5-1'],
  // A string that is not valid UTF-16, and one that could be mistaken for a
  // property of an object.
  ['"\\ud83d" + "\\udc4d"', '👍'],
  ['"__proto__" + "constructor"', '__proto__constructor'],
  ['let f = fn(s: Str): Str { s + s }; let g = fn(h: fn(s: Str): Str): Str { h("a") }; g(f)', 'aa'],
  ['let f = fn(): Str { var s = "a"; let g = fn(): Void { s := s + "b"; void }; g(); g(); s }; f()', 'abb'],
  ['let s = "global"; let f = fn(): Str { s }; f()', 'global'],
  ['version == version', true],
])

testGroup('Bytes', [
  ['b"ab\\xff"', Uint8Array.of(97, 98, 255)],
  ['b"ab" + "é".toBytes()', Uint8Array.of(97, 98, 195, 169)],
  ['[b"ab" == b"ab", b"ab" == b"ac", b"ab" == b"abc", b"" == b""]', [true, false, false, true]],
  ['b"abc".len() + b"abc".get(2)', 102],
  ['[b"abcde".slice(1, 3), b"abcde".slice(-2, 5), b"abcde".slice(3, 1), b"abcde".slice(-9, 99)]', [Uint8Array.of(98, 99), Uint8Array.of(100, 101), Uint8Array.of(), Uint8Array.of(97, 98, 99, 100, 101)]],
  ['var n = 0; for b in b"\\x01\\x02\\xff".iter() { n := n * 2 + b }; n', 263],
  ['["é".toBytes().toStr().unwrapOr("?"), b"\\xff".toStr().unwrapOr("?")]', ['é', '?']],
  ['bytes([0, 1, 255])', Uint8Array.of(0, 1, 255)],
  ['let f = fn<T>(x: T): T { x }; f(b"a").len()', 1],
])

testGroup('Lists', [
  ['[1, 2, 3]', [1, 2, 3]],
  ['["a", "b"].get(1)', 'b'],
  ['[[1], [2, 3]]', [[1], [2, 3]]],
  ['[true, false].len()', 2],
  ['let l = [1, 2]; l.push(3).push(4).push(5).push(6).push(7).set(0, 9).set(7, 8); l', [9, 2, 3, 4, 5, 6, 7, 8]],
  ['let l = ["a"]; l.push("b"); l.set(2, "c"); l.set(0, "d"); l', ['d', 'b', 'c']],
  ['let l = [1, 2]; [l.pop().unwrapOr(0), l.pop().unwrapOr(0), l.pop().unwrapOr(7), l.len()]', [2, 1, 7, 0]],
  ['let l = [1, 2, 3, 4]; [l.slice(1, 3), l.slice(-1, 4), l.slice(2, 1), l.slice(0, 99)]', [[2, 3], [4], [], [1, 2, 3, 4]]],
  ['let l = ["a", "b", "c"]; l.slice(1, 3)', ['b', 'c']],
  // Numbers are sorted as numbers, and other values as strings.
  ['[10, 9, -1, 100, 0.5, -20].sorted()', [-20, -1, '0.5', 9, 10, 100]],
  ['let zero: Float = 0; [1, 0 / zero, 1 / zero, -1 / zero, 0 / zero, 0].sorted()', [-Infinity, 0, 1, Infinity, NaN, NaN]],
  ['["10", "9", "1"].sorted()', ['1', '10', '9']],
  ['["b", "a", "c"].sorted()', ['a', 'b', 'c']],
  ['let l = [3, 1, 2]; l.sorted(); l', [3, 1, 2]],
  ['["a", "b"].join("-") + [1, 2].join("")', 'a-b12'],
  // Iterating over a list sees items added to it.
  ['let l = [1, 2]; var n = 0; for i in l.iter() { n := n + i; if n < 5 { l.push(i) } }; n', 7],
  // The step of an iterator can be used again.
  ['match [1, 2, 3].iter() { Yielded { value; next } => { let a = next(); [a is Done, next() is Done, value == 1] }; Done => [] }', [false, false, true]],
  // Lists are compared by identity.
  ['let l = [1]; [l == l, l == [1]]', [true, false]],
  // Generic code makes and changes lists of any type.
  ['let add = fn<T>(l: List<T>, x: T): List<T> { l.push(x) }; [add([1, 2], 3).get(2), add([4], 5).pop().unwrapOr(0)]', [3, 5]],
  ['let first = fn<T>(l: List<T>): T { l.get(0) }; first([1]) + first([2, 3])', 3],
  ['let make = fn<T>(x: T): List<T> { [x, x] }; let l = make(3); l.push(4); l.set(0, 1); l.get(0) + l.get(2)', 5],
  ['[void, void]', [undefined, undefined]],
  ['var l: List<Num> = []; l.push(1); l', [1]],
  // A list that is too long to be made by one instruction.
  [`[${Array.from({length: 10010}, (_, i) => i).join(', ')}].get(10005)`, 10005],
])

testGroup('Maps', [
  ['{"a": 1, "b": 2}', new Map<unknown, unknown>([['a', 1], ['b', 2]])],
  ['{1: "a", 1.5: "b", 2 ** 30: "c", 0: "d"}.get(2 ** 30).unwrapOr("?")', 'c'],
  ['{true: 1, false: 2}', new Map<unknown, unknown>([[true, 1], [false, 2]])],
  ['let m = {1: 2, 0: 5}; m.set(1, 3).set(2, 4).delete(0); m', new Map<unknown, unknown>([[1, 3], [2, 4]])],
  ['[{1: 2}.has(1), {1: 2}.has(2), {"a": 1}.has("a")]', [true, false, true]],
  ['let m = {"a": 1}; [m.get("a").isSome(), m.get("b").isNone(), m.get("b").isSome()]', [true, true, false]],
  ['let m = {"a": 1, "b": 2}; var n = 0; for k in m.keys() { m.set("c", 3); n := n * 10 + m.get(k).unwrapOr(0) }; n', 12],
  ['let m = {1: 10, 2: 20}; var n = 0; for v in m.values() { n := n + v }; for k in m.keys() { n := n + k }; n', 33],
  ['let m = {true: 10, false: 20}; let l = [true]; l.pop(); for k in m.keys() { l.push(k) }; l', [true, false]],
  ['let m = {"a": 1}; var s = ""; for e in m.iter() { s := s + e.get(0) }; s', 'a'],
  ['let l = [1]; let m = {l: 1}; [m.has(l), m.has([1])]', [true, false]],
  ['let m = {1: 1}; [m == m, m == {1: 1}]', [true, false]],
  ['let m = {"v": void}; m.get("v").isSome()', true],
])

const point = 'struct Point { x: Num; var y: Num = 4 }; '
const shape = 'enum Shape { Circle { r: Num }; Rect { w: Num; r: Num = 2 }; Empty }; '

testGroup('Structs', [
  [`${point}Point {x = 1}.y`, 4],
  [`${point}Point {y = 1; x = 2}.x`, 2],
  [`${point}let p = Point {x = 1}; p.y := 7; p.x + p.y + {p.y := 8}`, 16],
  [`${point}let p = Point {x = 1}; [p == p, p == Point {x = 1}, p != p]`, [true, false, false]],
  // The members are evaluated in the order in which they are given.
  [`${point}var n = 0; let next = fn(): Num { n := n + 1; n }; let p = Point {y = next(); x = next()}; p.x * 10 + p.y`, 21],
  [`${point}impl Point { sum: fn(self): Num { self.x + self.y }; new: fn(x: Num): Point { Point {x = x} } }; Point.new(3).sum()`, 7],
  [`${point}impl Point { add: fn(self, n: Num): Num { self.x + n } }; let f = fn(g: fn(n: Num): Num): Num { g(1) }; let p = Point {x = 1}; f(fn(n: Num): Num { p.add(n) })`, 2],
  // Members with no value.
  ['struct V { a: Void; var b: Void; c: Num }; let v = V {a = void; b = void; c = 2}; v.b := v.a; v.c', 2],
  // A struct declared in a function has different methods each time.
  [`let f = fn(k: Num): Num {
     struct S { n: Num = k }
     impl S { get: fn(self): Num { self.n * 10 + k }; make: fn(): S { S {n = k + 1} } }
     impl Eq for S { equals: fn(self, o: S): Bool { self.n == o.n + k } }
     let s = S.make(); if s == S {} { s.get() } else { S {}.get() }
   }
   [f(1), f(2)]`, [21, 22]],
  ['struct Box<T> { value: T }; let b = Box {value = 3}; b.value + Box {value = "abc"}.value.len()', 6],
  ['struct Box<T> { value: T }; impl<T> Box<T> { map: fn<U>(self, f: fn(x: T): U): Box<U> { Box {value = f(self.value)} } }; Box {value = 3}.map(fn(n: Num): Str { n.toString() }).value', '3'],
  ['struct Node { value: Num; next: Option<Node> }; let n = Node {value = 1; next = Some {value = Node {value = 2; next = None}}}; match n.next { Some {value} => value.value; None => 0 }', 2],
])

testGroup('Enums', [
  [`${shape}let area = fn(s: Shape): Num { match s { Circle { r } => r * 3; Rect {w; r} => w * r; Empty => 0 } }; [area(Circle {r = 2}), area(Rect {w = 5}), area(Empty)]`, [6, 10, 0]],
  [`${shape}[Shape.Empty == Shape.Empty, Shape.Empty == Shape.Circle {r = 1}]`, [true, false]],
  [`${shape}let s = Shape.Rect {w = 3}; if s is Rect { s.w } else { 0 }`, 3],
  [`${shape}impl Shape { big: fn(self): Bool { self is Circle or not (self is Empty) }; unit: fn(): Shape { Circle {r = 1} } }; [Shape.unit().big(), Shape.Empty.big()]`, [true, false]],
  ['enum Tree<T> { Node { left: Tree<T>; value: T; right: Tree<T> }; Leaf }; let sum = fn(t: Tree<Num>): Num { match t { Node {left; value; right} => sum(left) + value + sum(right); Leaf => 0 } }; sum(Node {left = Node {left = Leaf; value = 2; right = Leaf}; value = 3; right = Leaf})', 5],
  ['let f = fn(ok: Bool): Result<Num, Str> { if ok { Ok {value = 1} } else { Err {error = "no"} } }; [f(true).isOk(), f(false).isOk(), f(true).isErr(), f(false).unwrapOr(3) == 3]', [true, false, false, true]],
  ['let o: Option<Num> = None; [o == None, o.isSome(), Option<Num>.None == o]', [true, false, true]],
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
  [`${show}3.twice() + "a".twice() + true.show() + void.show() + b"a".show() + {1: 2}.show()`, 'n3n3ayesvoidbytesmap'],
  [`${show}let f = fn<T: Show>(x: T): Str { x.twice() }; f(3) + f("a") + f(true) + f(void) + f(b"a") + f([1, 2]) + f({1: 2}) + f(Option.Some {value = 4})`, 'n3n3ayesyesvoidvoidbytesbytesn1n2n1n2mapmapn4n4'],
  [`${show}let l: List<Show> = [3, "a", true, 1 == 1 and false, void, [1]]; var s = ""; for i in l.iter() { s := s + i.show() }; s`, 'n3ayesnovoidn1'],
  [`${show}let l: List<Show> = [{1: 2}, "a" + "b", 1 < 2 or false]; l.get(0).show() + l.get(1).show()`, 'mapab'],
  ['let f = fn<T: Num>(x: T): T { x + x }; f(2)', 4],
  ['let same = fn<T: Eq>(x: T, y: T): Bool { x == y }; [same(1, 1), same("a", "b"), same(true, true), same(b"a", b"a"), same(1, 2)]', [true, false, true, true, false]],
  [`${point}impl Eq for Point { equals: fn(self, o: Point): Bool { self.x == o.x } }
   let same = fn<T: Eq>(x: T, y: T): Bool { x == y }
   [Point {x = 1} == Point {x = 1; y = 2}, same(Point {x = 1}, Point {x = 1}), same(Point {x = 1}, Point {x = 2})]`, [true, true, false]],
  [`trait Default { default: fn(): Self }
   impl Default for Num { default: fn() { 5 } }
   impl Default for Str { default: fn() { "d" } }
   let make = fn<T: Default>(l: List<T>): T { l.push(T.default()); l.get(l.len() - 1) }
   make([1]).toString() + make(["a"])`, '5d'],
  [`trait Default { default: fn(): Self }
   impl Default for Num { default: fn() { 5 } }
   struct Box<T> { value: T }
   impl<T: Default> Default for Box<T> { default: fn() { Box {value = T.default()} } }
   let make = fn<T: Default>(l: List<T>): T { l.push(T.default()); l.get(l.len() - 1) }
   make([Box {value = 1}]).value`, 5],
])

testGroup('Relaxed mode', [
  // Look-up of methods and members when the program runs.
  ['let f = fn(x: Any, y: Any): Any { x + y }; [f(1, 2), f("a", "b"), f(b"a", b"b")]', [3, 'ab', Uint8Array.of(97, 98)]],
  ['let f = fn(x: Any): Num { x.len() }; f("abc") + f([1]) + f(b"ab")', 6],
  ['let f = fn(x: Any): Any { x.slice(1, void) }; [f([1, 2]), f(b"abc")]', [[2], Uint8Array.of(98, 99)]],
  ['let f = fn(x: Any): Any { x.slice(1) }; [f([1, 2]), f(b"abc")]', [[2], Uint8Array.of(98, 99)]],
  ['let f = fn(x: Any, y: Any): Any { x < y }; [f("10", "9"), f(10, 9)]', [true, false]],
  ['let f = fn(x: Any): Any { [x.padStart(2), x.padStart(2, "0")] }; f("1")', [' 1', '01']],
  ['let l: List<Any> = [10, "9", 1]; l.sorted()', [1, 10, '9']],
  ['let f = fn(x: Any): Any { not x }; f(true)', false],
  ['let f = fn(x: Any): Any { x.unwrapOr(3) }; let o: Option<Num> = None; f(o)', 3],
  ['let f = fn(x: Any): Any { x.get("a") }; f({"a": 1}).value', 1],
  ['let f = fn(x: Any): Num { x & 6 }; f(3)', 2],
  ['let l: List<Any> = [1, "a"]; l.push(true); l.push(void); l', [1, 'a', true, undefined]],
  ['let f = fn(l: Any): Any { l.push("a") }; f([1, 2])', [1, 2, 'a']],
  [`${point}let f = fn(p: Any): Any { p.y := p.x + 1; p.y }; f(Point {x = 1})`, 2],
  [`${shape}let f = fn(p: Any): Any { p is Shape.Circle }; [f(Shape.Empty), f(Shape.Circle {r = 1}), f(3)]`, [false, true, false]],
  [`${shape}let f = fn(p: Any): Any { p.r }; f(Shape.Circle {r = 1}) + f(Shape.Rect {w = 1})`, 3],
  [`${point}impl Point { sum: fn(self): Num { self.x + self.y } }; let f = fn(p: Any): Num { p.sum() }; f(Point {x = 1})`, 5],
  [`${point}let eq = fn(x: Any, y: Any): Bool { x == y }; let p = Point {x = 1}
   [eq(1, 1), eq(1, "1"), eq("a", "a"), eq(b"a", b"a"), eq(true, true), eq(void, void), eq(void, 1), eq(p, p), eq(p, 1), eq({1: 1}, {1: 1}), eq("a", p)]`, [true, false, true, true, true, true, false, true, false, false, false]],
  [`${point}impl Eq for Point { equals: fn(self, o: Point): Bool { self.x == o.x } }
   let eq = fn(x: Any, y: Any): Bool { x == y }; [eq(Point {x = 1}, Point {x = 1}), eq(Point {x = 1}, 1), eq(Point {x = 1}, fn(): Num { 1 })]`, [true, false, false]],
  ['let f = fn(x: Any): Num { x }; f(3) + 1', 4],
  ['let f = fn(x: Any): Bool { x }; f(false)', false],
  ['let f = fn(x: Any): Void { x }; f(void)', undefined],
  ['let f = fn(g: Any): Any { g(4) }; f(fn(n: Num): Num { n * 2 })', 8],
  ['var x: Any = 3; let set = fn(y: Any): Void { x := y; void }; set(5); x', 5],
  ['let f = fn(x: Any): Any { x }; f(true)', true],
  ['let f = fn(x: Any): Any { x }; f(void)', undefined],
  // Extra arguments are ignored.
  ['let f = fn(g: Any): Num { g(1, 2, 3) }; f(fn(a: Num): Num { a }) + f(fn(): Num { 4 })', 5],
], true)

testGroup('Generators', [
  // Values computed before a `yield' are kept.
  [`let g = gen(a: Num): Step<Num, Num> {
       let l = [a, yield 1, yield 2, 7]
       let m = {"k": yield 3, "n": l.get(yield 0)}
       let o = Option.Some {value = yield m.get("n").unwrapOr(0)}
       if (yield 4) == (yield 5) or { yield 6; false } { yield o.unwrapOr(0) }
       let f = fn(x: Num, y: Num): Num { x - y }
       yield f(yield 10, yield 20) + l.len()
   }
   let run = fn(s: Step<Num, Num>, n: Num, out: List<Num>): List<Num> {
       match s { Done => out; Yielded { value; next } => run(next(n), n - 1, out.push(value)) }
   }
   run(g(9), 3, [])`, [1, 2, 3, 0, 9, 4, 5, 6, 10, 20, 5]],
  // Loops that contain a `yield', and jumps out of them.
  [`let g = gen(n: Num): Num {
       for i in range(n) {
           if i == 1 { continue }
           for j in range(n) { if j == 2 { break }; yield i * 10 + j }
           if i == 3 { return }
       }
   }
   let l: List<Num> = []; for x in g(5) { l.push(x) }; l`, [0, 1, 20, 21, 30, 31]],
  // A generator with captures, one of them shared, and a struct member.
  [`struct P { var x: Num }
   let f = fn(k: Num): List<Num> {
       var total = 0
       let p = P {x = 0}
       let g = gen(): Num { total := total + k; yield total; p.x := k; yield p.x }
       let l: List<Num> = []
       for x in g() { l.push(1) }
       l.push(total)
   }
   f(3)`, [1, 1, 3]],
  [`let g = gen(x: Num): Step<Num, Num> { struct Q { var a: Num }; let q = Q {a = 1}; q.a := yield x; yield q.a }
   match g(1) { Done => 0; Yielded { next } => match next(5) { Done => 0; Yielded { value } => value } }`, 5],
  // Values sent to a generator, used at once.
  [`${point}let g = gen(): Step<Point, Num> { yield 10 + (yield 1).x }
   match g() { Done => 0; Yielded { next } => match next(Point {x = 5}) { Done => 0; Yielded { value } => value } }`, 15],
  [`${shape}let g = gen(): Step<Shape, Bool> { yield [true, (yield true) is Shape.Circle].get(1) }
   match g() { Done => false; Yielded { next } => match next(Shape.Circle {r = 1}) { Done => false; Yielded { value } => value } }`, true],
])

testGroup('Host functions and values', [
  // The functions in the prelude can be used as values.
  ['let f = fn(g: Any): Any { g(2) }; match f(range) { Step.Yielded {value} => value; Step.Done => 1 }', 0],
  ['[sqrt(16), exp(0), log(1), sin(0), cos(0), tan(0)]', [4, 1, 0, 0, 1, 0]],
  ['let l = [sqrt, cos]; l.get(0)(9) + l.get(1)(0)', 4],
  ['[fromNullable(3).unwrapOr(1), fromNullable(toNullable(Option.None)).unwrapOr(1)]', [3, 1]],
  ['let l = [1]; fromNullable(l).unwrapOr([]).push(2); l', [1, 2]],
  ['use js.JSON; let o = JSON.parse("{\\"a\\": [1, null, true, \\"s\\"], \\"b\\": {}}"); o.a := 3; o.c := [o.a, 2]; o.c', [3, 2]],
  ['use js.Math; let max = Math.max; [Math.max(1, 2, 3), max(4, 5), Math.PI]', [3, 5, Math.PI]],
  ['use js.structuredClone; [structuredClone({1: "a", "b": [void], true: b"xy"}), structuredClone(b"abc")]', [new Map<unknown, unknown>([[1, 'a'], ['b', [undefined]], [true, Uint8Array.of(120, 121)]]), Uint8Array.of(97, 98, 99)]],
  ['use js.structuredClone; let f: fn(x: Num): Float = structuredClone; f(4)', 4],
  ['let d = fs("test"); [d.has("nonesuch"), d.isDir("fs"), d == d, d.get("nonesuch").isNone()]', [false, false, true, true]],
  ['trait Count { count: fn(self): Num }; impl<T> Count for Dir<T> { count: fn(self): Num { if self.has("nonesuch") { 1 } else { 2 } } }; let d: Any = fs("test"); d.count()', 2],
  ['let f = fn(x: Any): Any { x }; let n = f(toNullable(Option.None)); [n == n, n == 1]', [true, false]],
  ['let f = fn(x: Any, y: Any): Any { x.notEquals(y) }; let d = fs("test"); [f(d, d), f(toNullable(Option.None), 1)]', [false, true]],
  ['let f = bytes; f([1, 2])', Uint8Array.of(1, 2)],
  ['argv.len()', 0],
], true)

testGroup('Tasks', [
  ['let t = launch { sleep(1); 3 }; (await t) + 1', 4],
  ['var n = 0; let ts = [launch { sleep(3); n := n + 1; n }, launch { sleep(1); n := n * 10 + 5; n }]; [await ts.get(0), await ts.get(1)]', [6, 5]],
  ['let f = fn(n: Num): Operation<Num> { launch { sleep(1); n * 2 } }; await f(4)', 8],
  ['let l = [1]; let t = launch l; (await t).push(2); l', [1, 2]],
  ['let g = gen(): Num { let t = launch 5; yield 1; yield await t }; let l: List<Num> = []; for x in g() { l.push(x) }; l', [1, 5]],
  // Unfinished tasks are stopped when the task that launched them ends.
  ['var n = 0; let t = launch { let u = launch { sleep(5); n := 1 }; 2 }; await t; sleep(20); n', 0],
  ['let t = launch { launch 3 }; await await t', 3],
])

testGroup('Tail calls', [
  ['let f = fn(n: Num, acc: Num): Num { if n == 0 { acc } else { f(n - 1, acc + n) } }; f(1000000, 0)', 500000500000],
  [`let even = fn(n: Num): Bool { if n == 0 { return true }; let m = n - 1; odd(m) } and
   let odd = fn(n: Num): Bool { if n == 0 { return false }; return even(n - 1) }; even(100001)`, false],
  [`struct P { n: Num }; impl P { down: fn(self): Num { if self.n == 0 { 7 } else { (P {n = self.n - 1}).down() } } }
   (P {n = 100000}).down()`, 7],
])

// The result of a function value is boxed, so try results that are boxed in different ways.
testGroup('Tail calls through function values', [
  ...([
    ['Num', '7', 7],
    ['Float', '1.5', 1.5],
    ['Bool', 'n == 0', true],
    ['Str', '"a"', 'a'],
    ['Int32', '7.toInt32()', 7],
    ['List<Num>', '[7]', [7]],
    ['Void', 'void', undefined],
  ] as const).map(([type, result, expected]): [string, unknown] => [
    `let apply = fn(g: fn(n: Num): ${type}, n: Num): ${type} { g(n) }
     let f = fn(n: Num): ${type} { if n == 0 { return ${result} }; apply(f, n - 1) }; f(300000)`,
    expected,
  ]),
  // The function called is a closure, or the function that makes the call is called in a loop of known functions.
  [`let count = fn(n: Num, k: fn(x: Float): Float): Float { if n == 0 { k(0.5) } else { count(n - 1, fn(x: Float): Float { k(x + 1) }) } }
   count(100000, fn(x: Float): Float { x })`, 100000.5],
  [`let apply = fn<T>(g: fn(n: Num): T, n: Num): T { g(n) }; let odd = fn(n: Num): Bool { if n == 0 { false } else { even(n - 1) } }
   and let even = fn(n: Num): Bool { if n == 0 { true } else { apply(odd, n - 1) } }; if even(300001) { 1 } else { 2 }`, 2],
  // A variable function, and one in a list.
  ['var f = fn(n: Num): Bool { n == 0 }; f := fn(n: Num): Bool { if n == 0 { true } else { f(n - 1) } }; f(300000)', true],
  ['let fs = [fn(n: Num): Float { 0.5 }]; fs.push(fn(n: Num): Float { if n == 0 { 1.5 } else { fs.get(1)(n - 1) } }); fs.get(1)(300000)', 1.5],
  // Methods that are found when the program runs.
  [`trait Down { down: fn(self, n: Num): Float }; struct P { x: Float }; struct Q { x: Float }
   let down = fn(d: Down, n: Num): Float { d.down(n) }
   impl Down for P { down: fn(self, n: Num): Float { if n == 0 { self.x } else { down(self, n - 1) } } }
   impl Down for Q { down: fn(self, n: Num): Float { self.x } }
   down(P {x = 1.5}, 300000)`, 1.5],
  // Functions that can be suspended.
  [`let apply = fn(g: fn(n: Num, p: Prompt<Float>): Float, n: Num, p: Prompt<Float>): Float { g(n, p) }
   let f = fn(n: Num, p: Prompt<Float>): Float {
     if n == 0 { return p.shift(fn(k: fn(x: Float): Float): Float { k(1.5) + k(2.5) }) }; apply(f, n - 1, p)
   }
   reset(fn(p: Prompt<Float>): Float { f(300000, p) * 2.0 })`, 8],
  // A call in the arguments may suspend the function.
  [`let f = fn(g: fn(n: Num): Float, p: Prompt<Float>, n: Num): Float {
     if n == 0 { 0.5 } else { g(n - p.shift(fn(k: fn(x: Num): Float): Float { k(1) })) }
   }
   reset(fn(p: Prompt<Float>): Float { let h = fn(n: Num): Float { f(h, p, n) }; h(30000) })`, 0.5],
])

testGroup('Tail calls through function values of unknown type', [
  ['let apply = fn(g: Any, n: Any): Any { g(n) }; let f = fn(n: Any): Any { if n == 0 { 7 } else { apply(f, n - 1) } }; f(300000)', 7],
  ['let fs: List<Any> = []; fs.push(fn(n: Num): Any { if n == 0 { true } else { fs.get(0)(n - 1) } }); fs.get(0)(300000)', true],
], true)

test('Tracebacks with tail calls through function values', async (t) => {
  // Only the functions that may be called again are missing.
  const {message} = await t.throwsAsync(runWasm(compileToWasm(`\
let call = fn(g: fn(n: Num): Str): Str {
    g(1)
}
let fail = fn(n: Num): Str {
    ["a"].get(n)
}
let f = fn(h: fn(n: Num, m: Num): Str, n: Num): Str {
    if n == 0 { call(fail) } else { h(n, 1) }
}
let g = fn(n: Num, m: Num): Str {
    f(g, n - m)
}
g(3, 1)`)))
  t.is(message.slice(message.indexOf('Traceback')), `\
Traceback (most recent call last)
  line 2
        g(1), in call
  line 8
        if n == 0 { call(fail) } else { h(n, 1) }, in f
  line 13
    g(3, 1), at top level`)
})

test('Errors in tasks', async (t) => {
  for (const [source, message] of [
    ['let f = fn(x: Any): Any { await x }\nf(3)', /^Line 1, col 27:[\s\S]*Only an Operation can be awaited[\s\S]*line 2\n {4}f\(3\), at top level$/],
    ['let f = fn(): Num { sleep(1); [1].get(3) }\nlet t = launch { f() + 1 }\nawait t', /^Line 1, col 31:[\s\S]*\nget: no element at index 3\n[\s\S]*line 2\n[^\n]*, at top level$/],
    ['let f = bytes\nf([256])', /^Line 2, col 1:[\s\S]*\nbytes: 256 is not a whole number from 0 to 255$/],
    // An error in a task stops the task that launched it.
    ['launch { sleep(1); [1].get(3) }\nsleep(1000000)', /^Line 1, col 20:[\s\S]*\nget: no element at index 3$/],
    ['launch { launch { [1].get(3) }; 3 }\n[1].get(4)', /^Line 1, col 19:[\s\S]*\nget: no element at index 3$/],
    // When a task ends, those that it launched are stopped.
    ['let t = launch { launch { sleep(1000000); 3 } }\nlet u = await t\nawait u', /^Line 3, col 1:[\s\S]*\nThe operation was stopped before it finished$/],
    ['let f = fn(x: Any): Any { x.foo }\nf(js)', /^Line 1, col 27:[\s\S]*\nInvalid property\n/],
    ['let f = fn(x: Any): Any { x.foo() }\nf(js)', /^Line 1, col 27:[\s\S]*\nInvalid method\n/],
    ['let f = fn(x: Any): Any { x.foo := 1 }\nf(js)', /^Line 1, col 27:[\s\S]*\nInvalid property\n/],
  ] as const) {
    const {message: actual} = await t.throwsAsync(runWasm(compileToWasm(source, true)), undefined, source)
    t.regex(actual, message, source)
  }
})

test('Negative zero', async (t) => {
  t.is(toJs(await runWasm(compileToWasm('1.toFloat() / (-4 % 2)'))), -Infinity)
})

test('A function as a result', async (t) => {
  for (const source of ['fn(x: Float): Float { x + 1 }', 'let f = fn(x: Any): Any { x }; f(fn(x: Float): Float { x + 1 })']) {
    const fn = toJs(await runWasm(compileToWasm(source, true))) as (x: number) => Promise<number>
    t.is(await fn(2), 3)
  }
})

test.serial('Errors in native functions', async (t) => {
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
  await t.throwsAsync(runWasm(program), {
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
  // Safari's stacks don't have the offsets of instructions.
  const errorInSafari = new ArkNativeError('native')
  globals.set('print', new NativeFn(undefined, ArkVoidTraitType, () => {
    Error.captureStackTrace(errorInSafari)
    errorInSafari.stack = errorInSafari.stack!.replaceAll(/:0x[\da-f]+/g, '')
    throw errorInSafari
  }))
  await t.throwsAsync(runWasm(program), {
    message: `\
native

Traceback (most recent call last)
  in show
  in twice
  at top level`,
  })
  // Other errors are internal errors, which are not changed.
  const error = new Error('internal')
  failWith(error)
  const thrown = await t.throwsAsync(runWasm(program))
  t.is(thrown, error)
  // Firefox's error for a stack overflow.
  class InternalError extends Error {
    name = 'InternalError'
  }
  globals.set('print', new NativeFn(undefined, ArkVoidTraitType, () => {
    throw new InternalError('too much recursion')
  }))
  await t.throwsAsync(runWasm(program), {message: /\n\nStack overflow\n\nTraceback/})
})

test('Stack overflow', async (t) => {
  const {message} = await t.throwsAsync(runWasm(compileToWasm('let f = fn(n: Num): Num { f(n) + 1 }\nf(1)')))
  t.regex(message, /^Line 1, col 27:/)
  t.regex(message, /\n\nStack overflow\n\nTraceback \(most recent call last\)\n {2}line 1\n {4}.*, in f\n/)
})

test('A value of the wrong type', async (t) => {
  const {message} = await t.throwsAsync(runWasm(compileToWasm('let f = fn(x: Any): Num { x }\nf(true)', true)))
  t.regex(message, /^Line 1, col 27:/)
  t.regex(message, /\nValue has the wrong type\n\nTraceback .*\n {2}line 2\n {4}f\(true\), at top level$/)
})

test('Too few arguments', async (t) => {
  const {message} = await t.throwsAsync((
    runWasm(compileToWasm('let f = fn(g: Any): Num { g(1) }; f(fn(a: Num, b: Num): Num { a })', true))
  ))
  t.regex(message, /^Line 1, col 27:[\s\S]*\nValue has the wrong type\n/)
})

test('Compiled programs in files', async (t) => {
  const tempFile = tmp.fileSync()
  t.teardown(() => tempFile.removeCallback())
  const {name} = tempFile
  await run(['--relaxed', 'compile', `--output=${name}`, 'test/runtime-error-traceback.ursa'], {})
  const expected = fs.readFileSync('test/runtime-error-traceback.stderr', {encoding: 'utf-8'})
  const {stderr} = await run([name], {reject: false})
  t.is(stderr, `run.js: ${expected}`)
  const {stderr: interactiveError} = await run(['run', '-i', name], {reject: false})
  t.is(interactiveError, 'run.js: Error: A compiled program cannot be followed by interactive mode')

  // What an executable does.
  const file = fs.readFileSync(name)
  const {stderr: executableError} = await execa('node', ['--input-type=module', '--eval', `
    import {runExecutable} from './lib/ark/wasm/node.js'
    await runExecutable('${file.toString('base64')}')
  `, 'name'], {reject: false})
  t.is(executableError, `name: ${expected}`)

  // A file from another version, and one that is not from Ursa.
  const version = Buffer.from(`"version":"${programVersion}"`)
  file[file.indexOf(version) + version.length - 2] = 'x'.codePointAt(0)!
  t.throws(() => programFromFile(file), {message: /was compiled by version .*x of Ursa, but this is version/})
  t.throws(() => programFromFile(Uint8Array.from(file.subarray(0, 8))), {message: 'This WebAssembly file was not made by Ursa'})
})

test('The result and arguments of a compiled program', async (t) => {
  const tempFile = tmp.fileSync()
  t.teardown(() => tempFile.removeCallback())
  const {stdout: file} = await run(['compile', '--output=-', '-'], {input: 'argv.get(1)', encoding: 'buffer'})
  fs.writeFileSync(tempFile.name, file as Uint8Array)
  const {stdout} = await run(['run', '--output=-', tempFile.name, 'foo'], {})
  t.is(stdout, '["str","foo"]')
})
