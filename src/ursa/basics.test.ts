// Ursa tests of basics using inline source snippets.
// © Reuben Thomas 2023-2025
// Released under the GPL version 3, or (at your option) any later version.

import test from 'ava'

import {
  debug,
} from '../ark/util.js'
import {ArkCompilerError} from '../ark/error.js'
// import {ArkState} from '../ark/interpreter.js'
import {compile /* , runWithTraceback */} from './compiler.js'

import {testUrsaGroup as testGroup, testUrsaRelaxedGroup as testRelaxedGroup} from '../testutil.js'
// import {expToInst} from '../ark/flatten.js'
import {
  ArkNullTraitType, ArkBooleanTraitType, ArkNumberTraitType, ArkStringTraitType,
  ArkMapTraitType, ArkListTraitType,
} from '../ark/data.js'
import {typeName} from '../ark/type.js'

testGroup('Comments', [
  ['// Comment', null, ArkNullTraitType],
  ['// Comment\n3', 3, ArkNumberTraitType],
])

testGroup('Concrete values', [
  ['4', 4, ArkNumberTraitType],
  [String.raw`"hello \u00e9"`, 'hello é', ArkStringTraitType],
])

testGroup('Intrinsics', [
  ['3 + 4', 7, ArkNumberTraitType],
  ['(3 + 4) * 5', 35, ArkNumberTraitType],
  ['3 + 4 == 7', true, ArkBooleanTraitType],
  ['not true', false, ArkBooleanTraitType],
  ['~2', -3, ArkNumberTraitType],
  ['34 & 48', 32, ArkNumberTraitType],
  ['34 | 48', 50, ArkNumberTraitType],
  ['34 ^ 48', 18, ArkNumberTraitType],
  ['34 << 4', 544, ArkNumberTraitType],
  ['-34 >> 4', -3, ArkNumberTraitType],
  ['34 >>> 4', 2, ArkNumberTraitType],
])

testGroup('Globals', [
  ['pi', Math.PI, ArkNumberTraitType],
])

testGroup('Sequences', [
  ['{ pi }', Math.PI, ArkNumberTraitType],
  ['{ pi; 3+4 }', 7, ArkNumberTraitType],
  ['{ pi; 3+4; }', 7, ArkNumberTraitType],
])

test('Assignment errors', (t) => {
  const error1 = t.throws(() => compile('4 := 5'), {instanceOf: ArkCompilerError})
  t.not(error1, undefined)
  t.is(error1.message, `\
Line 1, col 1:
> 1 | 4 := 5
      ^

Bad lvalue`)
  const error2 = t.throws(() => compile('range(1) := 5'), {instanceOf: ArkCompilerError})
  t.not(error2, undefined)
  t.is(error2.message, `\
Line 1, col 1:
> 1 | range(1) := 5
      ^~~~~~~~

Bad lvalue`)
})

testGroup('Assignment', [
  ['var a = 0; a := 3', 3, ArkNumberTraitType],
])

testGroup('Conditionals', [
  ['if true {3} else {4}', 3, ArkNumberTraitType],
  ['if false {3} else {4}', 4, ArkNumberTraitType],
  ['if 3 + 4 == 7 {1} else {0}', 1, ArkNumberTraitType],
  ['false or true', true, ArkBooleanTraitType],
  ['true and true', true, ArkBooleanTraitType],
  ['if 3 + 4 == 8 {1} else if 3 + 4 == 7 {2} else {3}', 2, ArkNumberTraitType],
  ['if true {3} else {loop {}}', 3, ArkNumberTraitType],
  ['if false {loop {}} else {4}', 4, ArkNumberTraitType],
])

test('Non-Boolean arguments to `and\' and `or\'', (t) => {
  const error1 = t.throws(() => compile('1 or 2'), {instanceOf: ArkCompilerError})
  t.not(error1, undefined)
  t.is(error1.message, `\
Line 1, col 1:
> 1 | 1 or 2
      ^~~~~~

Arguments to \`or' must be Bool`)
  const error2 = t.throws(() => compile('1 and 2'), {instanceOf: ArkCompilerError})
  t.not(error2, undefined)
  t.is(error2.message, `\
Line 1, col 1:
> 1 | 1 and 2
      ^~~~~~~

Arguments to \`and' must be Bool`)
})

test('Loop errors', (t) => {
  const error1 = t.throws(() => compile('break'), {instanceOf: ArkCompilerError})
  t.not(error1, undefined)
  t.is(error1.message, `\
Line 1, col 1:
> 1 | break
      ^~~~~

break used outside a loop`)
  const error2 = t.throws(() => compile('continue'), {instanceOf: ArkCompilerError})
  t.not(error2, undefined)
  t.is(error2.message, `\
Line 1, col 1:
> 1 | continue
      ^~~~~~~~

continue used outside a loop`)
})

testGroup('loop', [
  ['loop { break 3 }', 3, ArkNumberTraitType],
])

test('return outside function', (t) => {
  const error = t.throws(() => compile('return'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 1:
> 1 | return
      ^~~~~~

return used outside a function`)
})

testGroup('return', [
  ['fn (): Num { return 3 }()', 3, ArkNumberTraitType],
])

test('return type mismatch', (t) => {
  const error = t.throws(() => compile('fn (): Num { return "a" }'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 14:
> 1 | fn (): Num { return "a" }
                   ^~~~~~~~~~

Type of \`return' expression does not match function return type`)
})

testGroup('let', [
  ['let a = 3; a', 3, ArkNumberTraitType],
  ['var b = 5; b := 7; b', 7, ArkNumberTraitType],
])

test("Assignment to non-'var'", (t) => {
  const error = t.throws(() => compile('let a = 5; a := 7'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 12:
> 1 | let a = 5; a := 7
                 ^

Cannot assign to non-'var'`)
})

test('Assignment with `=\' instead of `:=\'', (t) => {
  const error = t.throws(() => compile('var a = 5\na = 7'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 2, col 3:
  1 | var a = 5
> 2 | a = 7
        ^

Assignment uses \`:=', not \`='`)
})

testGroup('Assignment is not confused with equality', [
  ['var a = 5; a == 5', true, ArkBooleanTraitType],
])

testGroup('fn', [
  ['let f = fn(x: Num): Num {x + 1}; f(1)', 2, ArkNumberTraitType],
])

testGroup('Type inference', [
  ['let f = fn(x) {x + 1}; f(1)', 2, ArkNumberTraitType],
  ['let add = fn(a, b) {a + b}; add(1, 2)', 3, ArkNumberTraitType],
  ['let id = fn(x) {x}; id(1); id("a")', 'a', ArkStringTraitType],
  ['let fac = fn(n) { if n == 0 {1} else {n * fac(n - 1)} }; fac(4)', 24, ArkNumberTraitType],
  ['let e = fn(n) { if n == 0 {true} else {o(n - 1)} } and let o = fn(n) { if n == 0 {false} else {e(n - 1)} }; o(3)', true, ArkBooleanTraitType],
  ['let twice = fn(f, x) {f(f(x))}; twice(fn(n) {n * 2}, 3)', 12, ArkNumberTraitType],
  ['let apply = fn<T>(f: fn(x: T): T, x: T): T {f(x)}; apply(fn(s) {s}, "a")', 'a', ArkStringTraitType],
  ['let f = fn(b) {not b}; f(true)', false, ArkBooleanTraitType],
  ['let f = fn(l) {l.push(1)}; f([]).len()', 1, ArkNumberTraitType],
  ['let f = fn() { return 3 }; f()', 3, ArkNumberTraitType],
  ['let f = fn(x) { if x {return 1}; 2 }; f(false)', 2, ArkNumberTraitType],
  ['var x = 0; if true {x := 1} else {print("a")}; x', 1, ArkNumberTraitType],
  ['let f = fn(c) { var x = 0; if c {x := 1} else {"a"}; x }; f(true)', 1, ArkNumberTraitType],
  ['var n = 0; loop { if n > 2 {break} else {n := n + 1} }; n', 3, ArkNumberTraitType],
  ['let g = gen(n) { var i = 0; loop { if i == n {return null}; yield i; i := i + 1 } }; var t = 0; for i in g(4) { t := t + i }; t', 6, ArkNumberTraitType],
])

testGroup('Generic types', [
  ['[1, 2].get(0) + 1', 2, ArkNumberTraitType],
  ['{"a": 1}.get("a") + 1', 2, ArkNumberTraitType],
  ['let l = []; l.push("a"); l.get(0)', 'a', ArkStringTraitType],
  ['let m = {}; m.set("a", 1); m.get("a") + 1', 2, ArkNumberTraitType],
  ['let f = fn(l: List<Num>) {l.get(0) + 1}; f([1])', 2, ArkNumberTraitType],
  ['let first = fn<T>(l: List<T>): T {l.get(0)}; first([1]); first(["a"])', 'a', ArkStringTraitType],
  ['let nth = fn<T>(l: List<T>, i: Num): T {l.get(i)}; nth(["a", "b"], 1)', 'b', ArkStringTraitType],
  ['let f = fn(l) {l.push(1)}; f([]).get(0) + 1', 2, ArkNumberTraitType],
  ['"a b".split(" ").get(1)', 'b', ArkStringTraitType],
  ['var t = 0; for x in [1, 2].iter() { t := t + x }; t', 3, ArkNumberTraitType],
  ['var t = 0; for v in {"a": 1, "b": 2}.values() { t := t + v }; t', 3, ArkNumberTraitType],
  ['let m = {"a": [1]}; m.get("a").push(2); m.get("a").len()', 2, ArkNumberTraitType],
])

testRelaxedGroup('Generic types in relaxed mode', [
  ['[1, "a"]', [1, 'a'], ArkListTraitType],
])

testGroup('Trait bounds', [
  ['let f = fn<T: Num>(x: T): Num {x + 1}; f(2)', 3, ArkNumberTraitType],
  ['let f = fn<T: List>(l: T) {l.len()}; f([1]) + f(["a", "b"])', 3, ArkNumberTraitType],
  ['let f = fn<T: List<Num>>(l: T) {l.get(0) + 1}; f([1])', 2, ArkNumberTraitType],
  ['let f = fn<T, L: List<T>>(l: L): T {l.get(0)}; f([1]); f(["a"])', 'a', ArkStringTraitType],
  ['let f = fn<T: Struct>(x: T, y: T) {x == y}; f(1, 1)', true, ArkBooleanTraitType],
])

test('Argument does not implement trait bound', (t) => {
  const error = t.throws(() => compile('let f = fn<T: List>(l: T) {l.len()}; f("a")'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 40:
> 1 | let f = fn<T: List>(l: T) {l.len()}; f("a")
                                             ^~~

Str does not implement List<T>, the bound of T`)
})

test('Trait bound propagates through inference', (t) => {
  const error = t.throws(() => compile('let f = fn<T: Num>(x: T) {x.neg()}; let g = fn(y) {f(y)}; g("a")'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 61:
> 1 | let f = fn<T: Num>(x: T) {x.neg()}; let g = fn(y) {f(y)}; g("a")
                                                                  ^~~

Str does not implement Num, the bound of T`)
})

test('Argument does not satisfy generic trait bound', (t) => {
  const error = t.throws(() => compile('let f = fn<T: List<Num>>(l: T) {l.len()}; f(["a"])'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 45:
> 1 | let f = fn<T: List<Num>>(l: T) {l.len()}; f(["a"])
                                                  ^~~~~

List<Str> does not implement List<Num>, the bound of T`)
})

test('Method not in trait bound', (t) => {
  const error = t.throws(() => compile('fn<T: Num>(x: T) {x.len()}'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 19:
> 1 | fn<T: Num>(x: T) {x.len()}
                        ^~~~~~~

Invalid method \`len'`)
})

test('Trait bound that is not a trait', (t) => {
  const error = t.throws(() => compile('fn<T: fn(): Num>(x: T) {x()}'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 7:
> 1 | fn<T: fn(): Num>(x: T) {x()}
            ^~~~~~~~~

The bound of type parameter T must be a trait`)
})

test('Inferred generic types', (t) => {
  const relaxed = {relaxed: true}
  t.is(typeName(compile('[1, 2]').type), 'List<Num>')
  t.is(typeName(compile('[[], [1]]').type), 'List<List<Num>>')
  t.is(typeName(compile('{"a": 1}').type), 'Map<Str, Num>')
  t.is(typeName(compile('[1, "a"]', undefined, undefined, relaxed).type), 'List<Any>')
  t.is(typeName(compile('{"a": 1, 3: 4}', undefined, undefined, relaxed).type), 'Map<Any, Num>')
  t.is(typeName(compile('let f = fn(l) {l.push(1)}; f').type), 'fn (List<Num>): List<Num>')
  t.is(typeName(compile('let f = fn(l: List) {l.get(0) + 1}; f').type), 'fn (List<Num>): Num')
  t.is(typeName(compile('let f = fn(x) {[x, 1, "a"]}; f', undefined, undefined, relaxed).type), 'fn (Any): List<Any>')
})

test('Type parameters in function types', (t) => {
  t.is(typeName(compile('let nth = fn<T>(l: List<T>, i: Num): T {l.get(i)}; nth').type), 'fn<T> (List<T>, Num): T')
  t.is(typeName(compile('fn<T, U>(x: T, y: U): T {x}').type), 'fn<T, U> (T, U): T')
})

test('Bad type', (t) => {
  const error = t.throws(() => compile('fn(x: Foo): Num {1}'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 7:
> 1 | fn(x: Foo): Num {1}
            ^~~

Bad type \`Foo'`)
})

test('Any is allowed in relaxed mode', (t) => {
  const relaxed = {relaxed: true}
  t.notThrows(() => compile('fn(): Num { let f = fn(x: Any): Num {1}; f(1) }', undefined, undefined, relaxed))
  t.notThrows(() => compile('JSON.parse("1") + 2', undefined, undefined, relaxed))
  t.notThrows(() => compile('let f = fn(x: Any): Num {1}; f(2)', undefined, undefined, relaxed))
  t.notThrows(() => compile('let f = fn(l) {l.get(0)}; f', undefined, undefined, relaxed))
})

test('Any from JavaScript is an error', (t) => {
  const error = t.throws(() => compile('JSON.parse("1") + 2'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 1:
> 1 | JSON.parse("1") + 2
      ^~~~

Expression has type Any, but Any is only allowed in relaxed mode`)
})

test('Any annotation is an error', (t) => {
  const error = t.throws(() => compile('fn(x: Any): Num {1}'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 7:
> 1 | fn(x: Any): Num {1}
            ^~~

Any is only allowed in relaxed mode`)
})

test('List elements of different types are an error', (t) => {
  const error = t.throws(() => compile('[1, "a"]'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 1:
> 1 | [1, "a"]
      ^~~~~~~~

List elements have different types`)
})

test('Uninferrable type is an error', (t) => {
  const error = t.throws(() => compile('let l = []; l.len()'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 9:
> 1 | let l = []; l.len()
              ^~

Cannot infer the type of this expression`)
})

test('Uninferrable type argument of a polymorphic call is an error', (t) => {
  const error = t.throws(() => compile('let nth = fn<T>(l: List<T>, i: Num): T {l.get(i)}; nth([], 0)'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 56:
> 1 | let nth = fn<T>(l: List<T>, i: Num): T {l.get(i)}; nth([], 0)
                                                             ^~

Cannot infer the type of this expression`)
})

test('Any in the body of a let is reported once', (t) => {
  const error = t.throws(() => compile('let nth = fn<T>(l: List<T>, i: Num): T {l.get(i)}; nth([1, "a"], 0)'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 56:
> 1 | let nth = fn<T>(l: List<T>, i: Num): T {l.get(i)}; nth([1, "a"], 0)
                                                             ^~~~~~~~

List elements have different types`)
})

test('Uninferrable method receiver is an error', (t) => {
  const error = t.throws(() => compile('let f = fn(l) {l.get(0)}; f'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 16:
> 1 | let f = fn(l) {l.get(0)}; f
                     ^~~~~~~~

Cannot infer the type of the object whose method \`get' is called`)
})

test('Wrong element type for List', (t) => {
  const error = t.throws(() => compile('let l = [1]; l.push("a")'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 21:
> 1 | let l = [1]; l.push("a")
                          ^~~

Expecting Num found Str`)
})

test('Wrong key type for Map', (t) => {
  const error = t.throws(() => compile('let m = {}; m.set("a", 1); m.set(1, 2)'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 34:
> 1 | let m = {}; m.set("a", 1); m.set(1, 2)
                                       ^

Expecting Str found Num`)
})

test('Wrong List type in function call', (t) => {
  const error = t.throws(() => compile('let f = fn(l: List<Num>) {l.len()}; f(["a"])'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 39:
> 1 | let f = fn(l: List<Num>) {l.len()}; f(["a"])
                                            ^~~~~

Expecting List<Num> found List<Str>`)
})

test('Wrong number of type arguments', (t) => {
  const error = t.throws(() => compile('fn(l: List<Num, Str>) {l.len()}'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 11:
> 1 | fn(l: List<Num, Str>) {l.len()}
                ^~~~~~~~~~

List takes 1 type argument, but was given 2`)
})

test('Type arguments for non-generic type', (t) => {
  const error = t.throws(() => compile('fn(x: Num<Str>) {x + 1}'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 10:
> 1 | fn(x: Num<Str>) {x + 1}
               ^~~~~

Num does not take type arguments`)
})

test('Inferred function types', (t) => {
  t.is(typeName(compile('let add = fn(a, b) {a + b}; add').type), 'fn (Num, Num): Num')
  t.is(typeName(compile('let f = fn(x) {x(3) + 1}; f').type), 'fn (fn (Num): Num): Num')
  t.is(typeName(compile('fn(x) {if x {"a"} else {"b"}}').type), 'fn (Bool): Str')
})

test('Type error in unannotated function call', (t) => {
  const error = t.throws(() => compile('let add = fn(a, b) {a + b}; add(1, "a")'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 36:
> 1 | let add = fn(a, b) {a + b}; add(1, "a")
                                         ^~~

Expecting Num found Str`)
})

test('Polymorphic function instantiated at a type without the method it needs', (t) => {
  const error = t.throws(() => compile('let twice = fn(f, x) {f(f(x))}; twice(fn(n) {n * 2}, "a")'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 46:
> 1 | let twice = fn(f, x) {f(f(x))}; twice(fn(n) {n * 2}, "a")
                                                   ^~~~~

Invalid method \`mul'`)
})

test('Mismatched if branches whose value is used', (t) => {
  const error = t.throws(() => compile('let x = if true {1} else {"a"}; x'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 9:
> 1 | let x = if true {1} else {"a"}; x
              ^~~~~~~~~~~

Branches of \`if' have different types: Num and Str`)
})

test('Invalid method on unannotated parameter', (t) => {
  const error = t.throws(() => compile('fn(x) {x.foo()}'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 8:
> 1 | fn(x) {x.foo()}
             ^~~~~~~

Invalid method \`foo'`)
})

test('Duplicate parameters', (t) => {
  const error = t.throws(() => compile('fn(a: Any,a: Any): U {}'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 4:
> 1 | fn(a: Any,a: Any): U {}
         ^~~~~~~~~~~~~

Duplicate parameters in list`)
})

testGroup('Lists', [
  ['[1, 2, 3]', [1, 2, 3], ArkListTraitType],
  ['[1, 2, 3].len()', 3, ArkNumberTraitType],
  ['[1, 2].push(3).len()', 3, ArkNumberTraitType],
  ['[1, 2, 3].get(1)', 2, ArkNumberTraitType],
  ['let l = [1, 2, 3]; l.set(1, 4); l', [1, 4, 3], ArkListTraitType],
  ['let x = [1]; x == x', true, ArkBooleanTraitType],
])

testRelaxedGroup('Lists in relaxed mode', [
  ['let x = []; x == x', true, ArkBooleanTraitType],
])

testGroup('Structs', [
  // ['Struct {;}', {}],
  ['let x = {;}; x == x', true, ArkBooleanTraitType],
  // ['Struct {a = 1; b = 2; c=3}', {a: 1, b: 2, c: 3}],
  // FIXME: use this test again once we have classes
  // ['let o = Struct {a = 1; b = 2}; o.b := 3; o', {a: 1, b: 3}],
])

// FIXME: reactivate once we can define structs
// test('Struct assign invalid property', async (t) => {
//   const error = await t.throwsAsync(async () => runWithTraceback(
//     new ArkState(expToInst(compile('let o = Struct {a = 1; b = 2}; o.c := "abc"'))),
//   ), {instanceOf: ArkCompilerError})
//   t.not(error, undefined)
//   t.is(error.message, `\
// Line 1, col 32:
// > 1 | let o = Struct {a = 1; b = 2}; o.c := "abc"
//                                      ^~~

// Invalid property \`c'`)
// })

testGroup('Maps', [
  ['{"a": 1, "b": 2 + 0}', new Map<unknown, unknown>([['a', 1], ['b', 2]]), ArkMapTraitType],
  ['let x = {"a": 1}; x == x', true, ArkBooleanTraitType],
  ['let t = {"a": 1}; t.set("b", 2); t', new Map<unknown, unknown>([['a', 1], ['b', 2]]), ArkMapTraitType],
])

testRelaxedGroup('Maps in relaxed mode', [
  ['{}', new Map<unknown, unknown>(), ArkMapTraitType],
  ['let x = {}; x == x', true, ArkBooleanTraitType],
  ['{"a": 1, "b": 2 + 0, 3: 4}', new Map<unknown, unknown>([['a', 1], ['b', 2], [3, 4]]), ArkMapTraitType],
  ['let t = {"a": 1, "b": 2 + 0, 3: 4}; t.set("b", 1); t', new Map<unknown, unknown>([['a', 1], ['b', 1], [3, 4]]), ArkMapTraitType],
])
