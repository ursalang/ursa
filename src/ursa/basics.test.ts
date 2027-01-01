// Ursa tests of basics using inline source snippets.
// © Reuben Thomas 2023-2025
// Released under the GPL version 3, or (at your option) any later version.

import test from 'ava'

import {
  debug,
} from '../ark/util.js'
import {ArkCompilerError} from '../ark/error.js'
import {compile} from './compiler.js'
import {arkToWasm} from '../ark/wasm/compiler.js'
import {runWasm} from '../ark/wasm/run.js'

import {testUrsaGroup as testGroup, testUrsaRelaxedGroup as testRelaxedGroup} from '../testutil.js'
import {
  ArkVoidTraitType, ArkBooleanTraitType, ArkFloatTraitType, ArkNumberTraitType, ArkStringTraitType, ArkBytesTraitType,
  ArkMapTraitType, ArkListTraitType, type ArkStruct, type ArkNumberVal,
} from '../ark/data.js'
import {
  type ArkType, typeName, ArkAnyType, ArkStructType, ArkMemberType, ArkInstantiatedType,
} from '../ark/type.js'

testGroup('Comments', [
  ['// Comment', undefined, ArkVoidTraitType],
  ['// Comment\n3', 3, ArkNumberTraitType],
])

testGroup('Concrete values', [
  ['4', 4, ArkNumberTraitType],
  ['.5', '0.5', ArkNumberTraitType],
  ['1.25', '1.25', ArkNumberTraitType],
  [String.raw`"hello \u00e9"`, 'hello é', ArkStringTraitType],
  [String.raw`"\x41\t\"\\"`, 'A\t"\\', ArkStringTraitType],
  // An escaped character that has no special meaning stands for itself.
  [String.raw`"\q"`, 'q', ArkStringTraitType],
])

testGroup('Intrinsics', [
  ['3 + 4', 7, ArkNumberTraitType],
  ['(3 + 4) * 5', 35, ArkNumberTraitType],
  ['3 + 4 == 7', true, ArkBooleanTraitType],
  ['not true', false, ArkBooleanTraitType],
  ['~2', -3, ArkNumberTraitType],
  ['+3', 3, ArkNumberTraitType],
  ['-(+3)', -3, ArkNumberTraitType],
  ['2 ** 10', 1024, ArkNumberTraitType],
  ['2 ** 3 ** 2', 512, ArkNumberTraitType],
  ['7 % 3', 1, ArkNumberTraitType],
  ['7 / 2', '3.5', ArkNumberTraitType],
  ['34 & 48', 32, ArkNumberTraitType],
  ['34 | 48', 50, ArkNumberTraitType],
  ['34 ^ 48', 18, ArkNumberTraitType],
  ['34 << 4', 544, ArkNumberTraitType],
  ['-34 >> 4', -3, ArkNumberTraitType],
])

testGroup('Globals', [
  ['pi', Math.PI, ArkFloatTraitType],
])

testGroup('Sequences', [
  ['{ pi }', Math.PI, ArkFloatTraitType],
  ['{ let _ = pi; 3+4 }', 7, ArkNumberTraitType],
  ['{ void; 3+4; }', 7, ArkNumberTraitType],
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
  ['var a = 0; a := 3; a', 3, ArkNumberTraitType],
  ['var a = 0; a := 3', undefined, ArkVoidTraitType],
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

test('Errors in launch and await', (t) => {
  for (const [source, message] of [
    // A launched task is not part of the function or loop that launches it.
    ['loop { launch { break } }', /break used outside a loop$/],
    ['loop { launch { continue } }', /continue used outside a loop$/],
    ['fn(): Num { launch { return 1 }; 2 }', /return used outside a function$/],
    ['gen(): Num { launch { yield 1 }; yield 2 }', /yield /],
    ['await 3', /Only an Operation can be awaited, not a value of type Num$/],
  ] as const) {
    t.throws(() => compile(source), {instanceOf: ArkCompilerError, message}, source)
  }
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
  ['let sub = fn(a, b) {a - b}; sub(3, 1)', 2, ArkNumberTraitType],
  // `+' is a method of both Num and Str: the type of an argument or of the
  // result shows which is meant.
  ['let f = fn(x) {x + "!"}; f("a")', 'a!', ArkStringTraitType],
  ['let add = fn(a, b: Num) {a + b}; add(1, 2)', 3, ArkNumberTraitType],
  ['let add = fn(a, b): Str {a + b}; add("a", "b")', 'ab', ArkStringTraitType],
  ['let f = fn(a, b) {let c = a + b; c * 2}; f(1, 2)', 6, ArkNumberTraitType],
  ['let id = fn(x) {x}; let _ = id(1); id("a")', 'a', ArkStringTraitType],
  ['let fac = fn(n) { if n == 0 {1} else {n * fac(n - 1)} }; fac(4)', 24, ArkNumberTraitType],
  ['let e = fn(n) { if n == 0 {true} else {o(n - 1)} } and let o = fn(n) { if n == 0 {false} else {e(n - 1)} }; o(3)', true, ArkBooleanTraitType],
  ['let twice = fn(f, x) {f(f(x))}; twice(fn(n) {n * 2}, 3)', 12, ArkNumberTraitType],
  ['let apply = fn<T>(f: fn(x: T): T, x: T): T {f(x)}; apply(fn(s) {s}, "a")', 'a', ArkStringTraitType],
  ['let f = fn(b) {not b}; f(true)', false, ArkBooleanTraitType],
  ['let f = fn(l) {l.push(1); l}; f([]).len()', 1, ArkNumberTraitType],
  ['let f = fn() { return 3 }; f()', 3, ArkNumberTraitType],
  ['let f = fn(x) { if x {return 1}; 2 }; f(false)', 2, ArkNumberTraitType],
  ['var x = 0; if true {x := 1} else {print("a")}; x', 1, ArkNumberTraitType],
  ['let f = fn(c) { var x = 0; if c {x := 1} else {"a"}; x }; f(true)', 1, ArkNumberTraitType],
  ['var n = 0; loop { if n > 2 {break} else {n := n + 1} }; n', 3, ArkNumberTraitType],
  ['let g = gen(n) { var i = 0; loop { if i == n {return void}; yield i; i := i + 1 } }; var t = 0; for i in g(4) { t := t + i }; t', 6, ArkNumberTraitType],
])

testGroup('Generators', [
  ['let g = gen(): Num { yield 1; yield 2 }; var t = 0; for x in g() { t := t + x }; t', 3, ArkNumberTraitType],
  ['let g = gen(): Void { yield void; yield void }; var n = 0; for x in g() { n := n + 1 }; n', 2, ArkNumberTraitType],
  ['let g = gen(): Num { yield 1 }; match g() { Done => 0; Yielded { value } => value }', 1, ArkNumberTraitType],
  ['let g = gen(): Num { yield 1 }; match g() { Done => 0; Yielded { next } => match next() { Done => 2; Yielded { value } => value } }', 2, ArkNumberTraitType],
  ['let g = gen(): Num { yield 1 }; match g() { Done => 0; Yielded { next } => match next(void) { Done => 2; Yielded { value } => value } }', 2, ArkNumberTraitType],
  ['let g = gen(): Num { var i = 0; loop { i := i + 1; yield i } }; match g() { Done => 0; Yielded { next } => { let _ = next(); match next() { Done => 0; Yielded { value } => value } } }', 2, ArkNumberTraitType],
  ['let g = gen(): Step<Num, Num> { var t = 0; loop { t := t + (yield t) } }; match g() { Done => 0; Yielded { next } => { let _ = next(5); match next(1) { Done => 0; Yielded { value } => value } } }', 1, ArkNumberTraitType],
  ['let g = gen() { yield "a" }; match g() { Done => ""; Yielded { value } => value }', 'a', ArkStringTraitType],
  ['let first = fn(g: Gen<Void, Num>): Num { match g(void) { Done => 0; Yielded { value } => value } }; first(fn(x: Void): Step<Void, Num> { gen(): Num { yield 3 }() })', 3, ArkNumberTraitType],
  ['let f = fn(g: gen(n: Num): Num): Step<Void, Num> { g(1) }; var t = 0; for x in f(gen(n: Num): Num { yield n; yield n }) { t := t + x }; t', 2, ArkNumberTraitType],
  ['var t = 0; for x in [1, 2].iter() { for y in [10, 20].iter() { t := t + x * y } }; t', 90, ArkNumberTraitType],
])

testGroup('Generic types', [
  ['[1, 2].get(0) + 1', 2, ArkNumberTraitType],
  ['{"a": 1}.get("a").unwrapOr(0) + 1', 2, ArkNumberTraitType],
  ['let l = []; l.push("a"); l.get(0)', 'a', ArkStringTraitType],
  ['let m = {}; m.set("a", 1); m.get("a").unwrapOr(0) + 1', 2, ArkNumberTraitType],
  ['let f = fn(l: List<Num>) {l.get(0) + 1}; f([1])', 2, ArkNumberTraitType],
  ['let first = fn<T>(l: List<T>): T {l.get(0)}; let _ = first([1]); first(["a"])', 'a', ArkStringTraitType],
  ['let nth = fn<T>(l: List<T>, i: Num): T {l.get(i)}; nth(["a", "b"], 1)', 'b', ArkStringTraitType],
  ['let f = fn(l) {l.push(1); l}; f([]).get(0) + 1', 2, ArkNumberTraitType],
  ['"a b".split(" ").get(1)', 'b', ArkStringTraitType],
  ['var t = 0; for x in [1, 2].iter() { t := t + x }; t', 3, ArkNumberTraitType],
  ['var t = 0; for v in {"a": 1, "b": 2}.values() { t := t + v }; t', 3, ArkNumberTraitType],
  ['let m = {"a": [1]}; m.get("a").unwrapOr([]).push(2); m.get("a").unwrapOr([]).len()', 2, ArkNumberTraitType],
])

testRelaxedGroup('Generic types in relaxed mode', [
  ['[1, "a"]', [1, 'a'], ArkListTraitType],
])

testGroup('Trait bounds', [
  ['let f = fn<T: Num>(x: T): Num {x + 1}; f(2)', 3, ArkNumberTraitType],
  ['let f = fn<T: List>(l: T) {l.len()}; f([1]) + f(["a", "b"])', 3, ArkNumberTraitType],
  ['let f = fn<T: List<Num>>(l: T) {l.get(0) + 1}; f([1])', 2, ArkNumberTraitType],
  ['let f = fn<T, L: List<T>>(l: L): T {l.get(0)}; let _ = f([1]); f(["a"])', 'a', ArkStringTraitType],
  ['let f = fn<T>(x: T, y: T) {x == y}; f(1, 1)', true, ArkBooleanTraitType],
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

Invalid method \`len': type parameter T has only the methods of Num`)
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
  t.is(typeName(compile('let f = fn(l) {l.push(1); l}; f').type), 'fn(l: List<Num>): List<Num>')
  t.is(typeName(compile('let f = fn(l: List) {l.get(0) + 1}; f').type), 'fn(l: List<Num>): Num')
  t.is(typeName(compile('let f = fn(x) {[x, 1, "a"]}; f', undefined, undefined, relaxed).type), 'fn(x: Any): List<Any>')
})

test('Type parameters in function types', (t) => {
  t.is(typeName(compile('let nth = fn<T>(l: List<T>, i: Num): T {l.get(i)}; nth').type), 'fn<T>(l: List<T>, i: Num): T')
  t.is(typeName(compile('fn<T, U>(x: T, y: U): T {x}').type), 'fn<T, U>(x: T, y: U): T')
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
  t.is(typeName(compile('let sub = fn(a, b) {a - b}; sub').type), 'fn(a: Num, b: Num): Num')
  t.is(typeName(compile('let f = fn(x) {x(3) + 1}; f').type), 'fn(x: fn(arg0: Num): Num): Num')
  t.is(typeName(compile('fn(x) {if x {"a"} else {"b"}}').type), 'fn(x: Bool): Str')
})

test('Type error in unannotated function call', (t) => {
  const error = t.throws(() => compile('let sub = fn(a, b) {a - b}; sub(1, "a")'), {instanceOf: ArkCompilerError})
  t.not(error, undefined)
  t.is(error.message, `\
Line 1, col 36:
> 1 | let sub = fn(a, b) {a - b}; sub(1, "a")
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
  ['let l = [1, 2]; l.push(3); l.len()', 3, ArkNumberTraitType],
  ['[1, 2].push(3)', undefined, ArkVoidTraitType],
  ['[1, 2, 3].get(1)', 2, ArkNumberTraitType],
  ['let l = [1, 2, 3]; l.set(1, 4); l', [1, 4, 3], ArkListTraitType],
  ['let x = [1]; x == x', true, ArkBooleanTraitType],
])

testRelaxedGroup('Lists in relaxed mode', [
  ['let x = []; x == x', true, ArkBooleanTraitType],
])

// Test that compiling `source` gives the error `message`, in both strict
// and relaxed mode, or only in strict mode if `strictOnly` is true.
function testCompileError(title: string, source: string, message: string, strictOnly = false) {
  test(title, (t) => {
    const error = t.throws(() => compile(source), {instanceOf: ArkCompilerError})
    t.is(error.message, message)
    const relaxed = () => compile(source, undefined, undefined, {relaxed: true})
    if (strictOnly) {
      t.notThrows(relaxed)
    } else {
      const relaxedError = t.throws(relaxed, {instanceOf: ArkCompilerError})
      t.is(relaxedError.message, message)
    }
  })
}

// Test that compiling `source` in relaxed mode gives the error `message`.
function testRelaxedCompileError(title: string, source: string, message: string) {
  test(title, (t) => {
    const error = t.throws(
      () => compile(source, undefined, undefined, {relaxed: true}),
      {instanceOf: ArkCompilerError},
    )
    t.is(error.message, message)
  })
}

testGroup('String concatenation', [
  ['"a" + "b"', 'ab', ArkStringTraitType],
  ['let s = "a"; s + "" + s', 'aa', ArkStringTraitType],
])

testCompileError('String plus number', '"a" + 1', `\
Line 1, col 7:
> 1 | "a" + 1
            ^

Expecting Str found Num`)

testCompileError('`+\' whose operands could be Num or Str', 'let f = fn(a, b) {a + b}; f', `\
Line 1, col 19:
> 1 | let f = fn(a, b) {a + b}; f
                        ^~~~~

Cannot infer the type of the object whose method \`add' is called`, true)

testCompileError('Property of an object of unknown type', 'let f = fn(r) { r.a }; f(3)', `\
Line 1, col 17:
> 1 | let f = fn(r) { r.a }; f(3)
                      ^~~

Cannot infer the type of the object whose property \`a' is used: declare a struct with that member, and give it as the type

Line 1, col 24:
> 1 | let f = fn(r) { r.a }; f(3)
                             ^~~~

Expression has type Any, but Any is only allowed in relaxed mode`, true)

testCompileError('Property of an object of unknown type, with a known type', 'let f = fn(r) { r.a + 1 }; f(3)', `\
Line 1, col 17:
> 1 | let f = fn(r) { r.a + 1 }; f(3)
                      ^~~

Cannot infer the type of the object whose property \`a' is used: declare a struct with that member, and give it as the type`, true)

testCompileError('Property of an object of unknown type, whose value is discarded', 'let f = fn(r) { r.a; 1 }; f(3)', `\
Line 1, col 17:
> 1 | let f = fn(r) { r.a; 1 }; f(3)
                      ^~~

Cannot infer the type of the object whose property \`a' is used: declare a struct with that member, and give it as the type`, true)

testCompileError('Assignment to a property of an object of unknown type', 'let f = fn(r) { r.a := 2 }; f(3)', `\
Line 1, col 17:
> 1 | let f = fn(r) { r.a := 2 }; f(3)
                      ^~~

Cannot infer the type of the object whose property \`a' is used: declare a struct with that member, and give it as the type`, true)

testCompileError('Property of two structs', 'struct A { a: Num }; struct B { a: Num }; let f = fn(r) { r.a + 1 }; f(A {a = 1})', `\
Line 1, col 59:
> 1 | struct A { a: Num }; struct B { a: Num }; let f = fn(r) { r.a + 1 }; f(A {a = 1})
                                                                ^~~

Cannot infer the type of the object whose property \`a' is used: give its type, which could be A or B`, true)

testRelaxedGroup('Property of an object of unknown type in relaxed mode', [
  ['struct P { a: Num }; struct Q { a: Num }; let f = fn(r) { r.a }; f(P {a = 3})', 3, ArkAnyType],
])

testCompileError('Struct assign invalid property', 'struct P { var a: Num }; let o = P {a = 1}; o.c := "abc"', `\
Line 1, col 45:
> 1 | struct P { var a: Num }; let o = P {a = 1}; o.c := "abc"
                                                  ^~~

Invalid property \`c'`)

testCompileError('There are no anonymous structs', 'let s = Struct {a = 1}; s', `\
Line 1, col 9:
> 1 | let s = Struct {a = 1}; s
              ^~~~~~

Bad type \`Struct'`)

testGroup('Structs', [
  ['struct Point { x: Num; y: Num }; let p = Point {x = 3; y = 4}; p.x + p.y', 7, ArkNumberTraitType],
  ['struct Point { x: Num; y: Num }; Point {y = 4; x = 3}', {x: 3, y: 4}, ArkAnyType],
  ['struct P { a: Num; b: Str }; let p = P {a = 1; b = "x"}; p.b', 'x', ArkStringTraitType],
  ['struct P { a: Num }; let p = P {a = 1}; let q = P {a = 1}; [p == p, p == q, p != q]', [true, false, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  // Defaults.
  ['struct P { x: Num; y = 0 }; P {x = 1}', {x: 1, y: 0}, ArkAnyType],
  ['struct P { x: Num; y = 0 }; P {x = 1; y = 2}.y', 2, ArkNumberTraitType],
  ['struct P { a = "x" }; P {}.a', 'x', ArkStringTraitType],
  ['let k = 10; { struct P { a = k + 1 }; let f = fn() { P {} }; f().a }', 11, ArkNumberTraitType],
  // A default is evaluated afresh for each literal.
  ['struct P { xs: List<Num> = [] }; let p = P {}; let q = P {}; p.xs.push(1); [p.xs.len(), q.xs.len()]', [1, 0], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  // var members.
  ['struct O { a: Num; var b: Num }; let o = O {a = 1; b = 2}; o.b := 3; o', {a: 1, b: 3}, ArkAnyType],
  ['struct P { x: Num; var visits = 0 }; let p = P {x = 1}; p.visits := p.visits + 1; p.visits', 1, ArkNumberTraitType],
  // Member types inferred from uses.
  ['struct P { a }; let p = P {a = 3}; p.a + 1', 4, ArkNumberTraitType],
  // Recursive and mutually recursive structs.
  ['struct Node { v: Num; var next: Option<Node> }; let n = Node {v = 1; next = Some {value = Node {v = 2; next = None}}}; n.next := None; n.v', 1, ArkNumberTraitType],
  ['struct A { n: Num; b: Option<B> }; struct B { a: A }; let b = B {a = A {n = 5; b = None}}; b.a.n', 5, ArkNumberTraitType],
  // Struct names are block-scoped, and may be shadowed.
  ['struct P { a: Num }; let x = { struct P { b: Str }; P {b = "x"}.b }; P {a = 1}.a', 1, ArkNumberTraitType],
  ['let f = fn() { struct P { a: Num }; P {a = 2} }; f().a', 2, ArkNumberTraitType],
  // A struct name does not clash with a variable name.
  ['struct P { a: Num }; let P = 3; P {a = P}.a', 3, ArkNumberTraitType],
  // The type of an object is inferred from the name of a property.
  ['struct P { a: Num; b: Str }; let f = fn(p) { p.b }; f(P {a = 1; b = "x"})', 'x', ArkStringTraitType],
  ['struct P { a: Num }; struct Q { b: Num }; let f = fn(p) { p.a + 1 }; f(P {a = 2})', 3, ArkNumberTraitType],
])

test('Type of a struct literal', (t) => {
  t.is(typeName(compile('struct P { a: Num }; P {a = 1}').type), 'P')
})

testRelaxedGroup('Structs in relaxed mode', [
  ['struct P { a }; let f = fn(p: P) { p.a }; 1', 1, ArkNumberTraitType],
])

testCompileError('Struct literal with a missing member', 'struct P { x: Num; y: Num }; P {x = 1}', `\
Line 1, col 30:
> 1 | struct P { x: Num; y: Num }; P {x = 1}
                                   ^~~~~~~~~

Missing member of struct P: \`y'`)

testCompileError('Struct literal with an unknown member', 'struct P { x: Num }; P {x = 1; z = 2}', `\
Line 1, col 36:
> 1 | struct P { x: Num }; P {x = 1; z = 2}
                                         ^

Struct P has no member \`z'`)

testCompileError('Struct literal with a duplicate member', 'struct P { x: Num }; P {x = 1; x = 2}', `\
Line 1, col 32:
> 1 | struct P { x: Num }; P {x = 1; x = 2}
                                     ^

Duplicate member \`x' in struct literal`)

testCompileError('Struct literal with a member of the wrong type', 'struct P { x: Num }; P {x = "a"}', `\
Line 1, col 29:
> 1 | struct P { x: Num }; P {x = "a"}
                                  ^~~

Member \`x' of struct P should be Num, but is Str`)

testCompileError('Struct with a duplicate member', 'struct P { a: Num; a: Str }', `\
Line 1, col 20:
> 1 | struct P { a: Num; a: Str }
                         ^

Duplicate member \`a' in struct P`)

testCompileError('Duplicate struct in a block', 'struct P { a: Num }; struct P { b: Num }', `\
Line 1, col 29:
> 1 | struct P { a: Num }; struct P { b: Num }
                                  ^

Duplicate struct P in block`)

testCompileError('Default of the wrong type', 'struct P { a: Num = "x" }', `\
Line 1, col 21:
> 1 | struct P { a: Num = "x" }
                          ^~~

Default of member \`a' does not match its type`)

testCompileError('Assigning a non-var member', 'struct P { x: Num }; let p = P {x = 1}; p.x := 2', `\
Line 1, col 41:
> 1 | struct P { x: Num }; let p = P {x = 1}; p.x := 2
                                              ^~~

Cannot assign to non-'var' member \`x'`)

testCompileError('Struct out of scope', 'let f = {struct P { a: Num }; P {a = 1}}; P {a = 2}', `\
Line 1, col 43:
> 1 | let f = {struct P { a: Num }; P {a = 1}}; P {a = 2}
                                                ^

Bad type \`P'`)

testCompileError('Method using a later variable of its block', 'struct C { n: Num }; impl C { addk: fn(self) { self.n + k } }; let k = 3; C {n = 1}.addk()', `\
Line 1, col 57:
> 1 | struct C { n: Num }; impl C { addk: fn(self) { self.n + k } }; let k = 3; C {n = 1}.addk()
                                                              ^

\`k' is not available here: it is declared later in the block`)

testCompileError('Default using a later variable of its block', 'struct P { a = k + 1 }; let k = 10; P {}.a', `\
Line 1, col 16:
> 1 | struct P { a = k + 1 }; let k = 10; P {}.a
                     ^

\`k' is not available here: it is declared later in the block`)

testCompileError('Struct used before its declaration', 'P {a = 1}; struct P { a: Num }', `\
Line 1, col 1:
> 1 | P {a = 1}; struct P { a: Num }
      ^

Struct P used before its declaration`)

testCompileError('Variant used before the declaration of its enum', 'let x = A; enum E { A; B }', `\
Line 1, col 9:
> 1 | let x = A; enum E { A; B }
              ^

Enum E used before its declaration`)

testCompileError('Variant with members used before the declaration of its enum', 'let x = Foo {a = 1}; enum E { Foo {a: Num} }', `\
Line 1, col 9:
> 1 | let x = Foo {a = 1}; enum E { Foo {a: Num} }
              ^~~

Enum E used before its declaration`)

testCompileError('Method used before its impl', 'struct C { n: Num }; let c = C {n = 2}; c.twice(); impl C { twice: fn(self) { self.n * 2 } }', `\
Line 1, col 41:
> 1 | struct C { n: Num }; let c = C {n = 2}; c.twice(); impl C { twice: fn(self) { self.n * 2 } }
                                              ^~~~~~~~~

Method \`twice' of C is not available here: it can only be used after its impl, in the same block`)

testCompileError('Method used before its impl in an earlier function', 'struct C { n: Num }; let f = fn(c: C) { c.twice() }; impl C { twice: fn(self) { self.n * 2 } }; f(C {n = 1})', `\
Line 1, col 41:
> 1 | struct C { n: Num }; let f = fn(c: C) { c.twice() }; impl C { twice: fn(self) { self.n * 2 } }; f(C {n = 1})
                                              ^~~~~~~~~

Method \`twice' of C is not available here: it can only be used after its impl, in the same block`)

testCompileError('Method used outside the block of its impl', 'let make = fn(early: Bool) { struct C { n: Num }; if early { return C {n = 1} }; impl C { get: fn(self) { self.n } }; C {n = 2} }; [make(false).get(), make(true).get()]', `\
Line 1, col 133:
> 1 | let make = fn(early: Bool) { struct C { n: Num }; if early { return C {n = 1} }; impl C { get: fn(self) { self.n } }; C {n = 2} }; [make(false).get(), make(true).get()]
                                                                                                                                          ^~~~~~~~~~~~~~~~~

Method \`get' of C is not available here: it can only be used after its impl, in the same block

Line 1, col 152:
> 1 | let make = fn(early: Bool) { struct C { n: Num }; if early { return C {n = 1} }; impl C { get: fn(self) { self.n } }; C {n = 2} }; [make(false).get(), make(true).get()]
                                                                                                                                                             ^~~~~~~~~~~~~~~~

Method \`get' of C is not available here: it can only be used after its impl, in the same block`)

testCompileError('Trait bound outside the block of its impl', 'trait Shape { area: fn(self): Num }; let f = fn<T: Shape>(x: T) { x.area() }; let make = fn() { struct Sq { s: Num }; impl Shape for Sq { area: fn(self) { self.s } }; Sq {s = 3} }; f(make())', `\
Line 1, col 184:
> 1 | trait Shape { area: fn(self): Num }; let f = fn<T: Shape>(x: T) { x.area() }; let make = fn() { struct Sq { s: Num }; impl Shape for Sq { area: fn(self) { self.s } }; Sq {s = 3} }; f(make())
                                                                                                                                                                                             ^~~~~~

Sq does not implement Shape here: its impl can only be used after it, in the same block`)

testCompileError('Impl for a struct of an enclosing block', 'struct C { n: Num }; { impl C { twice: fn(self) { self.n * 2 } } }', `\
Line 1, col 29:
> 1 | struct C { n: Num }; { impl C { twice: fn(self) { self.n * 2 } } }
                                  ^

An impl for C must be in the same block as its declaration`)

testCompileError('Trait bound satisfied by a later impl', 'trait Shape { area: fn(self): Num }; struct Sq { s: Num }; let f = fn<T: Shape>(x: T) { x.area() }; let a = f(Sq {s = 3}); impl Shape for Sq { area: fn(self) { self.s } }', `\
Line 1, col 111:
> 1 | trait Shape { area: fn(self): Num }; struct Sq { s: Num }; let f = fn<T: Shape>(x: T) { x.area() }; let a = f(Sq {s = 3}); impl Shape for Sq { area: fn(self) { self.s } }
                                                                                                                    ^~~~~~~~~~

Sq does not implement Shape here: its impl can only be used after it, in the same block`)

testCompileError('Literal of a type that is not a struct', 'Num {a = 1}', `\
Line 1, col 1:
> 1 | Num {a = 1}
      ^~~

Num is not a struct`)

testCompileError('Uninferred struct member', 'struct P { a }; let f = fn(p: P) { p.a }; 1', `\
Line 1, col 36:
> 1 | struct P { a }; let f = fn(p: P) { p.a }; 1
                                         ^~~

Cannot infer the type of this expression`, true)

testCompileError('Invalid struct property', 'struct P { a: Num }; P {a = 1}.b', `\
Line 1, col 22:
> 1 | struct P { a: Num }; P {a = 1}.b
                           ^~~~~~~~~~~

Invalid property \`b'`)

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

testGroup('Methods', [
  ['struct Point { x: Num; y: Num }; impl Point { norm2: fn(self) { self.x * self.x + self.y * self.y }; scaled: fn(self, k: Num): Self { Point {x = self.x * k; y = self.y * k} } }; Point {x = 3; y = 4}.scaled(2).norm2()', 100, ArkNumberTraitType],
  // Several impls for one struct; methods may assign var members.
  ['struct C { var n: Num }; impl C { inc: fn(self) { self.n := self.n + 1; self } }; impl C { get: fn(self) { self.n } }; let c = C {n = 0}; c.inc().inc().get()', 2, ArkNumberTraitType],
  // Methods may call each other, and capture variables.
  ['struct C { n: Num }; impl C { f: fn(self) { self.g() }; g: fn(self) { self.n } }; C {n = 7}.f()', 7, ArkNumberTraitType],
  ['let k = 3; { struct C { n: Num }; impl C { addk: fn(self) { self.n + k } }; C {n = 1}.addk() }', 4, ArkNumberTraitType],
  // An impl runs where it is, so its methods can be used after it, even in
  // a declaration followed by others.
  ['struct Point { x: Num; y: Num = 0 }; impl Point { norm2: fn(self) { self.x * self.x + self.y * self.y } }; struct Stack<T> { items: List<T> = [] }; let p = Point {x = 3}; let n = p.norm2(); let s = Stack<Num> {}; n', 9, ArkNumberTraitType],
  // Methods may be used after their impl in nested functions and blocks.
  ['struct C { n: Num }; impl C { get: fn(self) { self.n } }; let g = fn(c: C) { { c.get() } }; g(C {n = 2})', 2, ArkNumberTraitType],
  // A value of a local struct may leave its block, but without its methods.
  ['let make = fn() { struct C { n: Num }; impl C { get: fn(self) { self.n } }; C {n = 2} }; let a = make(); if a == a { a.n } else { 0 }', 2, ArkNumberTraitType],
  // Methods and defaults may use earlier variables of their block.
  ['let k = 3; struct C { n: Num = k }; impl C { addk: fn(self) { self.n + k } }; C {}.addk()', 6, ArkNumberTraitType],
  // Methods and defaults may use variables of enclosing blocks, and their
  // own variables.
  ['let g = fn() { 5 }; { struct C { n: Num = g() }; impl C { f: fn(self) { let factor = 2; g() + self.n * factor } }; let k = C {}.f(); k }', 15, ArkNumberTraitType],
  // The type of an object is inferred from the name of a method.
  ['struct C { n: Num }; impl C { twice: fn(self) { self.n * 2 } }; let g = fn(c) { c.twice() }; g(C {n = 5})', 10, ArkNumberTraitType],
  // Operators invoke methods.
  ['struct V { x: Num }; impl V { add: fn(self, o: V): V { V {x = self.x + o.x} } }; (V {x = 1} + V {x = 2}).x', 3, ArkNumberTraitType],
  // Methods with omitted annotations.
  ['struct C { n: Num }; impl C { addTo: fn(self, m) { self.n + m } }; C {n = 1}.addTo(2)', 3, ArkNumberTraitType],
])

testCompileError('Duplicate method', 'struct C { n: Num }; impl C { get: fn(self) { self.n } }; impl C { get: fn(self) { 1 } }', `\
Line 1, col 68:
> 1 | struct C { n: Num }; impl C { get: fn(self) { self.n } }; impl C { get: fn(self) { 1 } }
                                                                         ^~~

Duplicate method \`get' for struct C`)

testCompileError('Self outside a trait or impl', 'fn(x: Self) { x }', `\
Line 1, col 7:
> 1 | fn(x: Self) { x }
            ^~~~

Self may only be used in a trait or impl`)

testCompileError('Invalid method of a struct', 'struct C { n: Num }; C {n = 1}.f()', `\
Line 1, col 22:
> 1 | struct C { n: Num }; C {n = 1}.f()
                           ^~~~~~~~~~~~~

Invalid method \`f'`)

testGroup('Traits', [
  // A trait bound is satisfied after the impl of the trait.
  ['trait Shape { area: fn(self): Num }; struct Sq { s: Num }; let f = fn<T: Shape>(x: T) { x.area() }; impl Shape for Sq { area: fn(self) { self.s } }; f(Sq {s = 3})', 3, ArkNumberTraitType],
  ['struct Sq { s: Num }; trait Shape { area: fn(self): Num; isBig: fn(self): Bool { self.area() > 100 } }; impl Shape for Sq { area: fn(self) { self.s * self.s } }; let big = fn<T: Shape>(a: T, b: T): T { if a.area() >= b.area() {a} else {b} }; [Sq {s = 3}.area(), big(Sq {s = 2}, Sq {s = 20}).s, if Sq {s = 11}.isBig() {1} else {0}]', [9, 20, 1], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  // An impl may override a default method.
  ['trait Shape { area: fn(self): Num; isBig: fn(self) { self.area() > 100 } }; struct Sq { s: Num }; impl Shape for Sq { area: fn(self) { self.s }; isBig: fn(self) { true } }; Sq {s = 1}.isBig()', true, ArkBooleanTraitType],
  // Super-traits.
  ['trait Eq2 { eq: fn(self, o: Self): Bool }; trait Ord2: Eq2 { lt: fn(self, o: Self): Bool; le: fn(self, o: Self): Bool { self.lt(o) or self.eq(o) } }; struct N { n: Num }; impl Eq2 for N { eq: fn(self, o) { self.n == o.n } }; impl Ord2 for N { lt: fn(self, o) { self.n < o.n } }; [N {n = 1}.le(N {n = 1}), N {n = 2}.le(N {n = 1})]', [true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  // A trait may be implemented in an inner block.
  ['trait Named { name: fn(self): Str }; struct A { }; impl Named for A { name: fn(self) { "a" } }; let show = fn<T: Named>(x: T) { x.name() }; { struct B { }; impl Named for B { name: fn(self) { "b" } }; [show(A {}), show(B {})] }', ['a', 'b'], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])],
  // The type of an object is inferred from the name of a trait's method.
  ['trait Shape { area: fn(self): Num }; struct Sq { s: Num }; impl Shape for Sq { area: fn(self) { self.s * self.s } }; let f = fn(x) { x.area() }; f(Sq {s = 4})', 16, ArkNumberTraitType],
])

testCompileError('Impl missing a trait method', 'trait Shape { area: fn(self): Num }; struct Sq { s: Num }; impl Shape for Sq { }', `\
Line 1, col 60:
> 1 | trait Shape { area: fn(self): Num }; struct Sq { s: Num }; impl Shape for Sq { }
                                                                 ^~~~~~~~~~~~~~~~~~~~~

Missing method of trait Shape: \`area'`)

testCompileError('Impl with a method not in its trait', 'trait Shape { area: fn(self): Num }; struct Sq { s: Num }; impl Shape for Sq { area: fn(self) { 1 }; peri: fn(self) { 2 } }', `\
Line 1, col 102:
> 1 | trait Shape { area: fn(self): Num }; struct Sq { s: Num }; impl Shape for Sq { area: fn(self) { 1 }; peri: fn(self) { 2 } }
                                                                                                           ^~~~

Method \`peri' is not in trait Shape`)

testCompileError('Impl method of the wrong type', 'trait Shape { area: fn(self): Num }; struct Sq { s: Num }; impl Shape for Sq { area: fn(self, n: Num) { 1 } }', `\
Line 1, col 80:
> 1 | trait Shape { area: fn(self): Num }; struct Sq { s: Num }; impl Shape for Sq { area: fn(self, n: Num) { 1 } }
                                                                                     ^~~~~~~~~~~~~~~~~~~~~~~~~~~~

Method \`area' should have type fn(self: Sq): Num, as in trait Shape, but has type fn(self: Sq, n: Num): Num`)

testCompileError('Impl of a trait without its super-trait', 'trait Eq2 { eq: fn(self, o: Self): Bool }; trait Ord2: Eq2 { lt: fn(self, o: Self): Bool }; struct N { n: Num }; impl Ord2 for N { lt: fn(self, o) { self.n < o.n } }', `\
Line 1, col 114:
> 1 | trait Eq2 { eq: fn(self, o: Self): Bool }; trait Ord2: Eq2 { lt: fn(self, o: Self): Bool }; struct N { n: Num }; impl Ord2 for N { lt: fn(self, o) { self.n < o.n } }
                                                                                                                       ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Implementing Ord2 for N requires an impl of Eq2`)

testCompileError('Clashing methods', 'trait A { f: fn(self): Num }; trait B { f: fn(self): Num }; struct S { }; impl A for S { f: fn(self) { 1 } }; impl B for S { f: fn(self) { 2 } }', `\
Line 1, col 116:
> 1 | trait A { f: fn(self): Num }; trait B { f: fn(self): Num }; struct S { }; impl A for S { f: fn(self) { 1 } }; impl B for S { f: fn(self) { 2 } }
                                                                                                                         ^

Struct S already has a method \`f'`)

testCompileError('Impl of a built-in trait', 'struct S { }; impl Num for S { }', `\
Line 1, col 20:
> 1 | struct S { }; impl Num for S { }
                         ^~~

Num is not a user-defined trait`)

testCompileError('Unsatisfied trait bound', 'trait Shape { area: fn(self): Num }; let f = fn<T: Shape>(x: T) { x.area() }; f(3)', `\
Line 1, col 81:
> 1 | trait Shape { area: fn(self): Num }; let f = fn<T: Shape>(x: T) { x.area() }; f(3)
                                                                                      ^

Num does not implement Shape, the bound of T`)

const eqStruct = 'struct P { x: Num }; impl Eq for P { equals: fn(self, other) { self.x == other.x } }; let a = P {x = 1}; let b = P {x = 1}; let c = P {x = 2}; '
const boolList = new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])

testGroup('Type parameters in the bodies of generic functions', [
  // A type parameter bounded by a built-in type can only be that type.
  ['let f = fn<T: Num>(x: T): T {x + 1}; f(2)', 3, ArkNumberTraitType],
  ['let f = fn<T: List<Num>>(x: T): Num {x.get(0) + x.len()}; f([1])', 2, ArkNumberTraitType],
  // Recursion, and functions within generic functions.
  ['let rec = fn<T>(x: T, n: Num): T { if n == 0 {x} else {rec(x, n - 1)} }; let _ = rec(1, 2); rec("a", 3)', 'a', ArkStringTraitType],
  ['let f = fn<T>(x: T): Num { let g = fn<U>(u: U, t: T): U {u}; g(1, x) + g("a", x).len() }; f(true)', 2, ArkNumberTraitType],
  // A generic function used without a `let'.
  ['(fn<T>(x: T): T {x})(4)', 4, ArkNumberTraitType],
  // A generator, whose values are of the type parameter's type.
  ['let g = gen<T>(x: T): Step<T, T> { var y = x; loop { y := yield y } }; match g("a") { Yielded { next } => match next("b") { Yielded { value } => value; Done => "" }; Done => "" }', 'b', ArkStringTraitType],
])

testGroup('Mutually recursive generic functions', [
  // Each function uses the other with different type arguments.
  ['let a = fn<T>(x: T, n: Num): T { if n == 0 {x} else {b(x, n - 1)} } and let b = fn<U>(y: U, n: Num): U { if n == 0 {y} else {a(y, n - 1)} }; a(1, 3) + b("hi", 2).len()', 3, ArkNumberTraitType],
  ['let a = fn<T>(x: T, n: Num): Num { if n == 0 {0} else {b([x], n - 1) + 1} } and let b = fn<T>(x: T, n: Num): Num { if n == 0 {0} else {a("a", n - 1) + a(true, n - 1)} }; a(1, 3)', 3, ArkNumberTraitType],
  // One is not generic.
  ['let a = fn<T>(x: T, n: Num): T { if n == 0 {x} else {let _ = b(n - 1); x} } and let b = fn(n: Num): Num { a(n, 0) + a("a", 0).len() }; b(1) + a("a", 1).len()', 3, ArkNumberTraitType],
  // The result type of one is inferred, whichever comes first.
  ['let a = fn<T>(x: T, n: Num): T { if n == 0 {x} else {b(x, n - 1)} } and let b = fn<T>(x: T, n: Num) { a(x, n) }; a(1, 3) + b("hi", 2).len()', 3, ArkNumberTraitType],
  ['let b = fn<T>(x: T, n: Num) { a(x, n) } and let a = fn<T>(x: T, n: Num): T { if n == 0 {x} else {b(x, n - 1)} }; a(1, 3) + b("hi", 2).len()', 3, ArkNumberTraitType],
  // Neither result type is declared, but they don't involve the type parameters.
  ['let a = fn<T>(x: T, n: Num) { if n == 0 {0} else {b([x], n - 1) + 1} } and let b = fn<T>(x: T, n: Num) { if n == 0 {0} else {a(x, n - 1) + a("a", n - 1)} }; a(1, 3)', 3, ArkNumberTraitType],
  // Within a generic function, whose type parameter they use.
  ['let f = fn<T>(x: T): T { let a = fn<U>(u: U, t: T, n: Num): T { if n == 0 {t} else {b(u, t, n - 1)} } and let b = fn<U>(u: U, t: T, n: Num): T { if n == 0 {t} else {a([u], t, n - 1)} }; a(1, x, 3) }; f("a").len() + f(2)', 3, ArkNumberTraitType],
])

testCompileError('Mutually recursive generic function used at the wrong type', 'let a = fn<T>(x: T): T { b(x) } and let b = fn<U>(y: U): U { a(1) }', `\
Line 1, col 45:
> 1 | let a = fn<T>(x: T): T { b(x) } and let b = fn<U>(y: U): U { a(1) }
                                                  ^~~~~~~~~~~~~~~~~~~~~~~

Type of function body does not match function return type`)

testCompileError('Mutually recursive generic function whose argument does not satisfy a bound', 'let a = fn<T: Num>(x: T): Num { b(x) } and let b = fn<U>(y: U): Num { a(y) }', `\
Line 1, col 73:
> 1 | let a = fn<T: Num>(x: T): Num { b(x) } and let b = fn<U>(y: U): Num { a(y) }
                                                                              ^

U does not implement Num, the bound of T`)

testCompileError('Mutually recursive generic functions without return types', 'let a = fn<T>(x: T, n: Num) { if n == 0 { x } else {b(x, n - 1)} } and let b = fn<U>(y: U, n: Num) { if n == 0 { y } else {a(y, n - 1)} }', `\
Line 1, col 53:
> 1 | let a = fn<T>(x: T, n: Num) { if n == 0 { x } else {b(x, n - 1)} } and let b = fn<U>(y: U, n: Num) { if n == 0 { y } else {a(y, n - 1)} }
                                                          ^

Cannot infer the type of \`b' for its use here: declare the types of its parameters and its return type

Line 1, col 80:
> 1 | let a = fn<T>(x: T, n: Num) { if n == 0 { x } else {b(x, n - 1)} } and let b = fn<U>(y: U, n: Num) { if n == 0 { y } else {a(y, n - 1)} }
                                                                                     ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Type of function body does not match function return type`)

testCompileError('Mutually recursive generic function used before its return type is known', 'let a = fn<T>(x: T) { b(x); x } and let b = fn<U>(y: U) { let _ = a(y); y }', `\
Line 1, col 23:
> 1 | let a = fn<T>(x: T) { b(x); x } and let b = fn<U>(y: U) { let _ = a(y); y }
                            ^

Cannot infer the type of \`b' for its use here: declare the types of its parameters and its return type`)

testCompileError('Method of an unbounded type parameter', 'fn<T>(x: T): Num { x + 1 }', `\
Line 1, col 20:
> 1 | fn<T>(x: T): Num { x + 1 }
                         ^~~~~

Invalid method \`add': nothing is known about type parameter T, which has no bound`)

testCompileError('Method of an unbounded type parameter of a struct', 'struct Box<T> { v: T }; impl<T> Box<T> { inc: fn(self): Num { self.v + 1 } }', `\
Line 1, col 63:
> 1 | struct Box<T> { v: T }; impl<T> Box<T> { inc: fn(self): Num { self.v + 1 } }
                                                                    ^~~~~~~~~~

Invalid method \`add': nothing is known about type parameter T, which has no bound`)

testCompileError('Method that is not in a trait, in a default method', 'trait A { f: fn(self): Num; g: fn(self): Num { self + 1 } }', `\
Line 1, col 48:
> 1 | trait A { f: fn(self): Num; g: fn(self): Num { self + 1 } }
                                                     ^~~~~~~~

Invalid method \`add': type parameter Self has only the methods of A`)

testCompileError('Property of a type parameter', 'fn<T>(x: T) { x.a }', `\
Line 1, col 15:
> 1 | fn<T>(x: T) { x.a }
                    ^~~

Invalid property \`a': type parameter T has no members`)

testCompileError('Yielding a value that is not of a type parameter\'s type', 'gen<T>(x: T): T { yield 1 }', `\
Line 1, col 19:
> 1 | gen<T>(x: T): T { yield 1 }
                        ^~~~~~~

Type of \`yield' expression Num does not match generator's yield type T`)

testCompileError('Returning a value that is not of a type parameter\'s type', 'fn<T, U>(x: T): U { x }', `\
Line 1, col 1:
> 1 | fn<T, U>(x: T): U { x }
      ^~~~~~~~~~~~~~~~~~~~~~~

Type of function body does not match function return type`)

testCompileError('Default that is not of a type parameter\'s type', 'struct Box<T> { v: T = 1 }', `\
Line 1, col 24:
> 1 | struct Box<T> { v: T = 1 }
                             ^

Default of member \`v' does not match its type`)

testCompileError('Type parameter passed where its bound is not enough', 'trait A { a: fn(self): Num }; trait B { b: fn(self): Num }; let f = fn<T: A>(x: T) { x.a() }; fn<T: B>(x: T) { f(x) }', `\
Line 1, col 114:
> 1 | trait A { a: fn(self): Num }; trait B { b: fn(self): Num }; let f = fn<T: A>(x: T) { x.a() }; fn<T: B>(x: T) { f(x) }
                                                                                                                       ^

T does not implement A, the bound of T`)

const newP = 'struct P { x: Num }; impl P { new: fn(x: Num): Self { P {x = x} }; x: fn(): Num { 42 }; next: fn(self): Self { Self.new(self.x + Self.x()) } }; '

testGroup('Associated functions', [
  [`${newP}P.new(1).x`, 1, ArkNumberTraitType],
  [`${newP}P.new(1).next().x`, 43, ArkNumberTraitType],
  // An associated function is a value.
  [`${newP}let f = P.new; f(2).x`, 2, ArkNumberTraitType],
  // A variable may have the same name as a struct.
  [`${newP}struct Q { y: Num }; let P = Q {y = 1}; P.x() + P.y`, 43, ArkNumberTraitType],
  // The type arguments of a generic struct are inferred.
  ['struct S<T> { l: List<T> = [] }; impl<T> S<T> { new: fn(): Self { S {} }; of: fn(x: T): S<T> { let s = S.new(); s.l.push(x); s } }; let s = S.new(); s.l.push(1); s.l.get(0) + S.of("a").l.get(0).len()', 2, ArkNumberTraitType],
  // Enums and generators.
  ['enum E { A { n: Num }; B }; impl E { of: fn(n: Num): E { if n == 0 {E.B} else {E.A {n = n}} } }; [E.of(0) is B, E.of(1) is A]', [true, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['struct P { x: Num }; impl P { upTo: gen(n: Num): Num { for i in range(n) {yield i} } }; var t = 0; for i in P.upTo(4) { t := t + i }; t', 6, ArkNumberTraitType],
])

testCompileError('Associated function called as a method', 'struct P { x: Num }; impl P { new: fn(x: Num): Self { P {x = x} } }; P.new(1).new(2)', `\
Line 1, col 70:
> 1 | struct P { x: Num }; impl P { new: fn(x: Num): Self { P {x = x} } }; P.new(1).new(2)
                                                                           ^~~~~~~~~~~~~~~

Invalid method \`new': it is a function without \`self', so write P.new(…)`)

testCompileError('Missing associated function', 'struct P { x: Num }; P.new(1)', `\
Line 1, col 24:
> 1 | struct P { x: Num }; P.new(1)
                             ^~~

Struct P has no function \`new'`)

testCompileError('Associated function used before its impl', 'struct P { x: Num }; P.new(1); impl P { new: fn(x: Num): Self { P {x = x} } }', `\
Line 1, col 22:
> 1 | struct P { x: Num }; P.new(1); impl P { new: fn(x: Num): Self { P {x = x} } }
                           ^~~~~

Function \`new' of P is not available here: it can only be used after its impl, in the same block`)

testCompileError('Associated function with the name of a variant', 'enum E { A; B }; impl E { A: fn(): E { E.B } }', `\
Line 1, col 27:
> 1 | enum E { A; B }; impl E { A: fn(): E { E.B } }
                                ^

Enum E already has a variant \`A'`)

testCompileError('Associated function and method with the same name', 'struct P { x: Num }; impl P { f: fn() { 1 }; f: fn(self) { 1 } }', `\
Line 1, col 46:
> 1 | struct P { x: Num }; impl P { f: fn() { 1 }; f: fn(self) { 1 } }
                                                   ^

Duplicate method \`f' in impl`)

testCompileError('Associated function and method in two impls', 'struct P { x: Num }; impl P { f: fn() { 1 } }; impl P { f: fn(self) { 1 } }', `\
Line 1, col 57:
> 1 | struct P { x: Num }; impl P { f: fn() { 1 } }; impl P { f: fn(self) { 1 } }
                                                              ^

Duplicate method \`f' for struct P`)

testCompileError('Wrong argument of an associated function', 'struct P { x: Num }; impl P { new: fn(x: Num): Self { P {x = x} } }; P.new("a")', `\
Line 1, col 76:
> 1 | struct P { x: Num }; impl P { new: fn(x: Num): Self { P {x = x} } }; P.new("a")
                                                                                 ^~~

Expecting Num found Str`)

testGroup('Explicit type arguments', [
  ['struct Stack<T> { items: List<T> }; impl<T> Stack<T> { new: fn(): Self { Stack {items = []} }; push: fn(self, x: T) { self.items.push(x); self } }; let s = Stack<Num>.new(); s.push(3).items.get(0)', 3, ArkNumberTraitType],
  ['let o = Option<Num>.None; o is None', true, ArkBooleanTraitType],
  ['var o = Option<Num>.None; o := Some {value = 3}; o.unwrapOr(1)', 3, ArkNumberTraitType],
  ['Option<List<Num>>.Some {value = []}.unwrapOr([1]).len()', 0, ArkNumberTraitType],
  // In terms of a type parameter.
  ['let f = fn<T>(x: T) { let o = Option<T>.None; o.unwrapOr(x) }; f("a") + f("b")', 'ab', ArkStringTraitType],
  // Comparisons still parse as such.
  ['let a = 1; let b = 2; let c = 3; let f = fn(x: Bool, y: Bool) { [x, y] }; f(a < b, c > (3))', [true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
])

testCompileError('Wrong argument of a method of a type whose type arguments are given', 'struct Stack<T> { items: List<T> }; impl<T> Stack<T> { new: fn(): Self { Stack {items = []} }; push: fn(self, x: T) { self.items.push(x); self } }; Stack<Num>.new().push("a")', `\
Line 1, col 171:
> 1 | struct Stack<T> { items: List<T> }; impl<T> Stack<T> { new: fn(): Self { Stack {items = []} }; push: fn(self, x: T) { self.items.push(x); self } }; Stack<Num>.new().push("a")
                                                                                                                                                                                ^~~

Expecting Num found Str`)

testCompileError('Wrong member of a variant whose type arguments are given', 'Option<Num>.Some {value = "a"}', `\
Line 1, col 27:
> 1 | Option<Num>.Some {value = "a"}
                                ^~~

Member \`value' of variant Option.Some should be Num, but is Str`)

testCompileError('Type argument that does not satisfy the bound of a struct', 'trait A { a: fn(self): Num }; struct Box<T: A> { v: List<T> }; impl<T: A> Box<T> { new: fn(): Self { Box {v = []} } }; Box<Str>.new()', `\
Line 1, col 120:
> 1 | trait A { a: fn(self): Num }; struct Box<T: A> { v: List<T> }; impl<T: A> Box<T> { new: fn(): Self { Box {v = []} } }; Box<Str>.new()
                                                                                                                             ^~~~~~~~~~~~

Str does not implement A, the bound of T`)

testCompileError('Type argument that does not satisfy the condition of an impl', 'trait A { a: fn(self): Num }; struct Box<T> { v: List<T> }; impl<T: A> Box<T> { new: fn(): Self { Box {v = []} } }; Box<Str>.new()', `\
Line 1, col 117:
> 1 | trait A { a: fn(self): Num }; struct Box<T> { v: List<T> }; impl<T: A> Box<T> { new: fn(): Self { Box {v = []} } }; Box<Str>.new()
                                                                                                                          ^~~~~~~~~~~~

Function \`new' of Box<Str> is not available, as Str does not implement A, the bound of T`)

testCompileError('Associated function of a type that has none', 'List<Num>.new()', `\
Line 1, col 1:
> 1 | List<Num>.new()
      ^~~~

List is not a struct or enum`)

testCompileError('Wrong number of type arguments of an enum', 'Option<Num, Num>.None', `\
Line 1, col 7:
> 1 | Option<Num, Num>.None
            ^~~~~~~~~~

Option takes 1 type argument, but was given 2`)

testCompileError('Missing variant of an enum whose type arguments are given', 'Option<Num>.Many', `\
Line 1, col 13:
> 1 | Option<Num>.Many
                  ^~~~

Enum Option has no variant \`Many'`)

testCompileError('Missing associated function of a struct whose type arguments are given', 'struct Box<T> { v: T }; Box<Num>.new()', `\
Line 1, col 34:
> 1 | struct Box<T> { v: T }; Box<Num>.new()
                                       ^~~

Struct Box has no function \`new'`)

testCompileError('Type arguments of a non-generic struct', 'struct P { x: Num }; impl P { new: fn(): Self { P {x = 1} } }; P<Num>.new()', `\
Line 1, col 65:
> 1 | struct P { x: Num }; impl P { new: fn(): Self { P {x = 1} } }; P<Num>.new()
                                                                      ^~~~~

P does not take type arguments`)

testGroup('User-defined equality', [
  [`${eqStruct}[a == b, a != b, a == c, a != c]`, [true, false, false, true], boolList],
  [`${eqStruct}[a.equals(b), a.notEquals(b)]`, [true, false], boolList],
  // A value of another type is not passed to the method.
  // Every type can be compared, whether or not it is bounded by Eq.
  [`${eqStruct}let same = fn<T>(x: T, y: T): Bool { x == y }; [same(a, b), same(1, 2), same("a", "a")]`, [true, false, true], boolList],
  [`${eqStruct}let same = fn<T: Eq>(x: T, y: T): Bool { x == y }; [same(a, b), same(1, 2), same("a", "a")]`, [true, false, true], boolList],
  // Enums, whose variants may be compared.
  ['enum E { A { n: Num }; B }; impl Eq for E { equals: fn(self, o) { match self { A { n } => match o { A { m = n } => n == m; B => false }; B => o is B } } }; [E.A {n = 1} == E.A {n = 1}, E.A {n = 1} == E.B, E.B == E.B, E.B != E.A {n = 2}]', [true, false, true, true], boolList],
  // Eq as a super-trait.
  [`${eqStruct}trait Ord: Eq { lt: fn(self, o: Self): Bool; le: fn(self, o: Self): Bool { self < o or self == o } }; impl Ord for P { lt: fn(self, o) { self.x < o.x } }; [a.le(b), c.le(a)]`, [true, false], boolList],
  // In a generator.
  [`${eqStruct}let g = gen(): Bool { yield a == b; yield a != b }; var l = [true]; for v in g() { l.push(v) }; l`, [true, true, false], boolList],
  // Values may be compared outside the block of the impl.
  ['let l = { struct Q { x: Num }; impl Eq for Q { equals: fn(self, o) { self.x == o.x } }; [Q {x = 1}, Q {x = 1}] }; l.get(0) == l.get(1)', true, ArkBooleanTraitType],
])

testCompileError('Comparison before an impl of Eq', 'struct P { x: Num }; P {x = 1} == P {x = 1}; impl Eq for P { equals: fn(self, o) { self.x == o.x } }', `\
Line 1, col 22:
> 1 | struct P { x: Num }; P {x = 1} == P {x = 1}; impl Eq for P { equals: fn(self, o) { self.x == o.x } }
                           ^~~~~~~~~~~~~~~~~~~~~~

Method \`equals' of P is not available here: it can only be used after its impl, in the same block`)

testCompileError('Inherent equals method', 'struct P { x: Num }; impl P { equals: fn(self, o: Self) { self.x == o.x } }', `\
Line 1, col 31:
> 1 | struct P { x: Num }; impl P { equals: fn(self, o: Self) { self.x == o.x } }
                                    ^~~~~~

Method \`equals' is reserved for \`==' and \`!=': implement Eq instead, as in impl Eq for P`)

testCompileError('Trait with a method called notEquals', 'trait T { notEquals: fn(self, o: Self): Bool }', `\
Line 1, col 11:
> 1 | trait T { notEquals: fn(self, o: Self): Bool }
                ^~~~~~~~~

Method \`notEquals' is reserved for \`==' and \`!=': use the trait Eq`)

testCompileError('Unsatisfied Eq bound', 'struct P { x: Num }; let f = fn<T: Eq>(x: T) { x == x }; f(P {x = 1})', `\
Line 1, col 60:
> 1 | struct P { x: Num }; let f = fn<T: Eq>(x: T) { x == x }; f(P {x = 1})
                                                                 ^~~~~~~~~

P does not implement Eq, the bound of T`)

testCompileError('Comparison of different structs', 'struct P { x: Num }; struct Q { x: Num }; P {x = 1} == Q {x = 1}', `\
Line 1, col 56:
> 1 | struct P { x: Num }; struct Q { x: Num }; P {x = 1} == Q {x = 1}
                                                             ^~~~~~~~~

Expecting P found Q`)

testGroup('Generic structs and traits', [
  ['struct Box<T> { v: T }; let b = Box {v = 1}; b.v + 1', 2, ArkNumberTraitType],
  ['struct Box<T> { v: T }; Box<Num> {v = 1}.v', 1, ArkNumberTraitType],
  ['struct Box<T> { v: T }; impl<T> Box<T> { get: fn(self): T { self.v } }; [Box {v = 1}.get() + 1, Box {v = "a"}.get().len()]', [2, 1], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['struct Pair<A, B> { a: A; b: B }; impl<A, B> Pair<A, B> { swap: fn(self): Pair<B, A> { Pair {a = self.b; b = self.a} } }; let f = fn() { let p = Pair {a = 1; b = "x"}.swap(); p.a.len() + p.b }; f()', 2, ArkNumberTraitType],
  // A default of a generic member.
  ['struct L<T> { xs: List<T> = [] }; let l = L {}; l.xs.push(1); l.xs.len()', 1, ArkNumberTraitType],
  // A generic trait, implemented for a struct and for a generic struct.
  ['trait Container<T> { get: fn(self, i: Num): T; first: fn(self): T { self.get(0) } }; struct Bag { items: List<Num> }; impl Container<Num> for Bag { get: fn(self, i) { self.items.get(i) } }; struct Box<T> { v: T }; impl<T> Container<T> for Box<T> { get: fn(self, i) { self.v } }; let firstOf = fn<U, C: Container<U>>(c: C): U { c.first() }; [firstOf(Bag {items = [3, 4]}), Bag {items = [5]}.get(0), Box {v = 7}.first(), firstOf(Box {v = 8})]', [3, 5, 7, 8], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
])

testCompileError('Wrong type argument of a generic struct literal', 'struct Box<T> { v: T }; Box<Str> {v = 1}', `\
Line 1, col 39:
> 1 | struct Box<T> { v: T }; Box<Str> {v = 1}
                                            ^

Member \`v' of struct Box should be Str, but is Num`)

testCompileError('Wrong argument of a method of a generic struct', 'struct Box<T> { var v: T }; impl<T> Box<T> { set: fn(self, x: T) { self.v := x } }; let b = Box {v = 1}; b.set("a")', `\
Line 1, col 112:
> 1 | struct Box<T> { var v: T }; impl<T> Box<T> { set: fn(self, x: T) { self.v := x } }; let b = Box {v = 1}; b.set("a")
                                                                                                                     ^~~

Expecting Num found Str`)

testCompileError('Unsatisfied generic trait bound', 'trait Container<T> { get: fn(self, i: Num): T }; struct Box<T> { v: T }; impl<T> Container<T> for Box<T> { get: fn(self, i) { self.v } }; let s = fn<C: Container<Str>>(c: C) { c.get(0) }; s(Box {v = 1})', `\
Line 1, col 191:
> 1 | trait Container<T> { get: fn(self, i: Num): T }; struct Box<T> { v: T }; impl<T> Container<T> for Box<T> { get: fn(self, i) { self.v } }; let s = fn<C: Container<Str>>(c: C) { c.get(0) }; s(Box {v = 1})
                                                                                                                                                                                                    ^~~~~~~~~~~

Box<Num> does not implement Container<Str>, the bound of C`)

testCompileError('Impl for an instance of a generic struct', 'struct Box<T> { v: T }; impl Box<Num> { get: fn(self) { self.v } }', `\
Line 1, col 30:
> 1 | struct Box<T> { v: T }; impl Box<Num> { get: fn(self) { self.v } }
                                   ^~~~~~~~

An impl for Box must be for all its instances, as in impl<T> Box<T>`)

testCompileError('Impl with type arguments of a non-generic struct', 'struct P { a: Num }; impl<T> P<T> { get: fn(self) { self.a } }', `\
Line 1, col 30:
> 1 | struct P { a: Num }; impl<T> P<T> { get: fn(self) { self.a } }
                                   ^~~~

Struct P is not generic`)

const box = 'struct Box<T> { v: T }; impl<T> Box<T> { map: fn<U>(self, f: fn(x: T): U): Box<U> { Box {v = f(self.v)} }; each: gen<U>(self, f: fn(x: T): U): U { yield f(self.v) } }; '

testGroup('Generic methods', [
  [`${box}Box {v = 1}.map(fn(x) { x.toString() }).v`, '1', ArkStringTraitType],
  [`${box}let b = Box {v = 1}; b.map(fn(x) { x.toString() }).v.len() + b.map(fn(x) { x * 3 }).v`, 4, ArkNumberTraitType],
  [`${box}var s = ""; for x in Box {v = 1}.each(fn(x) { x.toString() }) { s := s + x }; s`, '1', ArkStringTraitType],
  // A generic method of a trait, used by a default method and by a function.
  ['trait Coll<T> { fold: fn<A>(self, init: A, f: fn(a: A, x: T): A): A; count: fn(self): Num { self.fold(0, fn(a, x) { a + 1 }) } }; struct L<T> { l: List<T> }; impl<T> Coll<T> for L<T> { fold: fn<B>(self, init, f) { var r = init; for x in self.l.iter() { r := f(r, x) }; r } }; let total = fn<C: Coll<Num>>(c: C): Num { c.fold(0, fn(a, x: Num) { a + x }) + c.fold("", fn(a, x) { a + x.toString() }).len() }; let l = L {l = [1, 2, 3]}; [total(l), l.count()]', [9, 3], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  // A bound on a method's type parameter.
  ['trait Show { show: fn(self): Str }; struct S { }; impl Show for S { show: fn(self) { "s" } }; trait Fmt { fmt: fn<T: Show>(self, x: T): Str }; struct D { }; impl Fmt for D { fmt: fn<X: Show>(self, x) { x.show() } }; D {}.fmt(S {})', 's', ArkStringTraitType],
  // A generic associated function.
  ['struct P<A, B> { a: A; b: B }; struct F { }; impl F { pair: fn<A, B>(a: A, b: B): P<A, B> { P {a = a; b = b} } }; F.pair(1, "a").b', 'a', ArkStringTraitType],
])

testCompileError('Generic method with the wrong bounds for its trait', 'trait A { a: fn(self): Num }; trait F { f: fn<T>(self, x: T): Num }; struct P { x: Num }; impl F for P { f: fn<T: A>(self, x: T): Num { x.a() } }', `\
Line 1, col 106:
> 1 | trait A { a: fn(self): Num }; trait F { f: fn<T>(self, x: T): Num }; struct P { x: Num }; impl F for P { f: fn<T: A>(self, x: T): Num { x.a() } }
                                                                                                               ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Method \`f' should have type fn<T>(self: P, x: T): Num, as in trait F, but has type fn<T: A>(self: P, x: T): Num`)

testCompileError('Generic method with too few type parameters for its trait', 'trait F { f: fn<T>(self, x: T): Num }; struct P { x: Num }; impl F for P { f: fn(self, x: Num): Num { x } }', `\
Line 1, col 76:
> 1 | trait F { f: fn<T>(self, x: T): Num }; struct P { x: Num }; impl F for P { f: fn(self, x: Num): Num { x } }
                                                                                 ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Method \`f' should have type fn<T>(self: P, x: T): Num, as in trait F, but has type fn(self: P, x: Num): Num`)

testCompileError('Argument that does not satisfy a bound of a generic method', 'trait A { a: fn(self): Num }; struct P { x: Num }; impl P { f: fn<T: A>(self, t: T): Num { t.a() } }; P {x = 1}.f("a")', `\
Line 1, col 115:
> 1 | trait A { a: fn(self): Num }; struct P { x: Num }; impl P { f: fn<T: A>(self, t: T): Num { t.a() } }; P {x = 1}.f("a")
                                                                                                                        ^~~

Str does not implement A, the bound of T`)

testCompileError('Generic method called with inconsistent types', 'struct P { x: Num }; impl P { f: fn<T>(self, a: T, b: T): T { a } }; P {x = 1}.f(1, "a")', `\
Line 1, col 85:
> 1 | struct P { x: Num }; impl P { f: fn<T>(self, a: T, b: T): T { a } }; P {x = 1}.f(1, "a")
                                                                                          ^~~

Expecting Num found Str`)

const showBox = 'struct Box<T> { v: T }; trait Show { show: fn(self): Str; twice: fn(self): Str { self.show() + self.show() } }; struct S { }; impl Show for S { show: fn(self) { "s" } }; impl<A: Show> Show for Box<A> { show: fn(self) { "[" + self.v.show() + "]" } }; '

testGroup('Conditional impls', [
  [`${showBox}Box {v = Box {v = S {}}}.twice()`, '[[s]][[s]]', ArkStringTraitType],
  [`${showBox}let f = fn<T: Show>(x: T): Str { x.show() }; f(Box {v = Box {v = S {}}})`, '[[s]]', ArkStringTraitType],
  // The condition follows from the bound of a type parameter.
  [`${showBox}let f = fn<T: Show>(x: T): Str { Box {v = x}.show() }; f(S {})`, '[s]', ArkStringTraitType],
  // The other members of a struct whose type arguments do not meet the
  // condition may still be used.
  [`${showBox}Box {v = 1}.v`, 1, ArkNumberTraitType],
  // The impl's type parameters may have other names and another order than
  // the struct's.
  ['struct P<A, B> { a: A; b: B }; impl<X: Num, Y: Str> P<Y, X> { f: fn(self): Num { self.a.len() + self.b } }; P {a = "abc"; b = 4}.f()', 7, ArkNumberTraitType],
  // Conditional equality.
  ['struct Box<T> { v: T }; impl<T: Eq> Eq for Box<T> { equals: fn(self, o) { self.v == o.v } }; let b = fn(v: Num) { Box {v = Box {v = v}} }; [b(1) == b(1), b(1) == b(2)]', [true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  // A conditional impl of a generic trait.
  ['trait Seq<T> { first: fn(self): T }; struct L<T> { l: List<T> }; impl<T: Num> Seq<T> for L<T> { first: fn(self) { self.l.get(0) } }; let f = fn<Q: Seq<Num>>(q: Q): Num { q.first() + 1 }; f(L {l = [1]})', 2, ArkNumberTraitType],
  // A bound on a struct's type parameter holds in its impls.
  ['trait A { a: fn(self): Num }; struct P { }; impl A for P { a: fn(self) { 3 } }; struct Box<T: A> { v: T }; impl<T> Box<T> { b: fn(self): Num { self.v.a() } }; Box {v = P {}}.b()', 3, ArkNumberTraitType],
])

testCompileError('Method of a conditional impl whose condition is not met', 'struct Box<T> { v: T }; trait Show { show: fn(self): Str }; impl<T: Show> Show for Box<T> { show: fn(self) { self.v.show() } }; Box {v = 1}.show()', `\
Line 1, col 129:
> 1 | struct Box<T> { v: T }; trait Show { show: fn(self): Str }; impl<T: Show> Show for Box<T> { show: fn(self) { self.v.show() } }; Box {v = 1}.show()
                                                                                                                                      ^~~~~~~~~~~~~~~~~~

Method \`show' of Box<Num> is not available, as Num does not implement Show, the bound of T`)

testCompileError('Conditional impl that does not satisfy a bound', 'struct Box<T> { v: T }; trait Show { show: fn(self): Str }; impl<T: Show> Show for Box<T> { show: fn(self) { self.v.show() } }; let f = fn<S: Show>(x: S): Str { x.show() }; f(Box {v = 1})', `\
Line 1, col 176:
> 1 | struct Box<T> { v: T }; trait Show { show: fn(self): Str }; impl<T: Show> Show for Box<T> { show: fn(self) { self.v.show() } }; let f = fn<S: Show>(x: S): Str { x.show() }; f(Box {v = 1})
                                                                                                                                                                                     ^~~~~~~~~~~

Box<Num> does not implement Show, as Num does not implement Show, the bound of T`)

testCompileError('Conditional impl of Eq whose condition is not met', 'struct Box<T> { v: T }; struct P { }; impl<T: Eq> Eq for Box<T> { equals: fn(self, o) { self.v == o.v } }; Box {v = P {}} == Box {v = P {}}', `\
Line 1, col 108:
> 1 | struct Box<T> { v: T }; struct P { }; impl<T: Eq> Eq for Box<T> { equals: fn(self, o) { self.v == o.v } }; Box {v = P {}} == Box {v = P {}}
                                                                                                                 ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Method \`equals' of Box<P> is not available, as P does not implement Eq, the bound of T`)

testCompileError('Conditional impl of a super-trait', 'struct Box<T> { v: T }; trait A { a: fn(self): Num }; trait B: A { b: fn(self): Num }; impl<T: A> A for Box<T> { a: fn(self) { self.v.a() } }; impl<T> B for Box<T> { b: fn(self) { 1 } }', `\
Line 1, col 144:
> 1 | struct Box<T> { v: T }; trait A { a: fn(self): Num }; trait B: A { b: fn(self): Num }; impl<T: A> A for Box<T> { a: fn(self) { self.v.a() } }; impl<T> B for Box<T> { b: fn(self) { 1 } }
                                                                                                                                                     ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Implementing B for Box<T> requires it to implement A, but T does not implement A, the bound of T`)

testCompileError('Conditional inherent impl whose condition is not met', 'struct Box<T> { v: T }; impl<T: Num> Box<T> { double: fn(self): Num { self.v * 2 } }; Box {v = "a"}.double()', `\
Line 1, col 87:
> 1 | struct Box<T> { v: T }; impl<T: Num> Box<T> { double: fn(self): Num { self.v * 2 } }; Box {v = "a"}.double()
                                                                                            ^~~~~~~~~~~~~~~~~~~~~~

Method \`double' of Box<Str> is not available, as Str does not implement Num, the bound of T`)

testCompileError('Associated function of a conditional impl whose condition is not met', 'struct Box<T> { v: T }; impl<T: Num> Box<T> { new: fn(v: T): Box<T> { Box {v = v} } }; Box.new("a")', `\
Line 1, col 96:
> 1 | struct Box<T> { v: T }; impl<T: Num> Box<T> { new: fn(v: T): Box<T> { Box {v = v} } }; Box.new("a")
                                                                                                     ^~~

Str does not implement Num, the bound of T`)

testCompileError('Second conditional impl of a trait', 'struct Box<T> { v: T }; trait A { a: fn(self): Num }; impl<T: Num> A for Box<T> { a: fn(self) { 1 } }; impl<T: Str> A for Box<T> { a: fn(self) { 2 } }', `\
Line 1, col 117:
> 1 | struct Box<T> { v: T }; trait A { a: fn(self): Num }; impl<T: Num> A for Box<T> { a: fn(self) { 1 } }; impl<T: Str> A for Box<T> { a: fn(self) { 2 } }
                                                                                                                          ^

Struct Box already implements A`)

testGroup('Bounds of the types written in a program', [
  // A type parameter with the bound that a type needs.
  ['trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct Yes { x: Num }; impl Show for Yes { show: fn(self) { "yes" } }; struct S<T: Show> { b: Box<T> }; let f = fn<T: Show>(b: Box<T>): Str { b.v.show() }; f(S {b = Box {v = Yes {x = 1}}}.b)', 'yes', ArkStringTraitType],
  // Self satisfies the super-traits of a trait.
  ['trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; trait M: Show { m: fn(self, b: Box<Self>): Str }; struct Yes { x: Num }; impl Show for Yes { show: fn(self) { "yes" } }; impl M for Yes { m: fn(self, b) { b.v.show() } }; let y = Yes {x = 1}; y.m(Box {v = y})', 'yes', ArkStringTraitType],
  // Type arguments that are not given are not checked.
  ['trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; let f = fn(b: Box): Num { 1 }; 1', 1, ArkNumberTraitType],
  // A type may come before the impl that it needs, even in an inner block.
  ['trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; let f = fn(b: Box<Yes>): Num { let o: Option<Box<Yes>> = None; b.v.x }; struct Yes { x: Num }; impl Show for Yes { show: fn(self) { "yes" } }; f(Box {v = Yes {x = 1}})', 1, ArkNumberTraitType],
  // So a struct's members may need its own impls.
  ['trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct Tree { kids: List<Box<Tree>> }; impl Show for Tree { show: fn(self) { "tree" } }; Tree {kids = [Box {v = Tree {kids = []}}]}.kids.get(0).v.show()', 'tree', ArkStringTraitType],
])

testRelaxedGroup('Any satisfies the bounds of written types', [
  ['trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; let f = fn(b: Box<Any>): Num { 1 }; 1', 1, ArkNumberTraitType],
])

testCompileError('Type of a parameter that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; fn(b: Box<Num>): Num { 1 }', `\
Line 1, col 73:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; fn(b: Box<Num>): Num { 1 }
                                                                              ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Return type that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; fn(): Option<Box<Num>> { None }', `\
Line 1, col 80:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; fn(): Option<Box<Num>> { None }
                                                                                     ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type annotation that does not satisfy a bound', 'trait Show { show: fn(self): Str }; enum E<T: Show> { A {v: T}; B }; let e: E<Num> = E.B; 1', `\
Line 1, col 77:
> 1 | trait Show { show: fn(self): Str }; enum E<T: Show> { A {v: T}; B }; let e: E<Num> = E.B; 1
                                                                                  ^~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type inside another type that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; let o: Option<Box<Num>> = None; 1', `\
Line 1, col 81:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; let o: Option<Box<Num>> = None; 1
                                                                                      ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type inside a function type that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; fn(g: fn(b: Box<Num>): Num): Num { 1 }', `\
Line 1, col 79:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; fn(g: fn(b: Box<Num>): Num): Num { 1 }
                                                                                    ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type of a struct member that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct S { b: Box<Num> }; 1', `\
Line 1, col 81:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct S { b: Box<Num> }; 1
                                                                                      ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type of a variant member that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; enum E { A {b: Box<Num>}; B }; 1', `\
Line 1, col 82:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; enum E { A {b: Box<Num>}; B }; 1
                                                                                       ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type in a trait that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; trait M { m: fn(self, b: Box<Num>): Num }; 1', `\
Line 1, col 92:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; trait M { m: fn(self, b: Box<Num>): Num }; 1
                                                                                                 ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Self that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; trait M { m: fn(self, b: Box<Self>): Num }; 1', `\
Line 1, col 92:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; trait M { m: fn(self, b: Box<Self>): Num }; 1
                                                                                                 ^~~~~~~~~

Self does not implement Show, the bound of T`)

testCompileError('Type parameter of a struct without the bound that a member needs', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct S<T> { b: Box<T> }; 1', `\
Line 1, col 84:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct S<T> { b: Box<T> }; 1
                                                                                         ^~~~~~

T does not implement Show, the bound of T`)

testCompileError('Type parameter of a function without the bound that a parameter needs', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; fn<T>(b: Box<T>): Num { 1 }', `\
Line 1, col 76:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; fn<T>(b: Box<T>): Num { 1 }
                                                                                 ^~~~~~

T does not implement Show, the bound of T`)

testCompileError('Trait in an impl that does not satisfy a bound', 'trait Show { show: fn(self): Str }; trait Get<T: Show> { get: fn(self): T }; struct G { x: Num }; impl Get<Num> for G { get: fn(self) { self.x } }; 1', `\
Line 1, col 104:
> 1 | trait Show { show: fn(self): Str }; trait Get<T: Show> { get: fn(self): T }; struct G { x: Num }; impl Get<Num> for G { get: fn(self) { self.x } }; 1
                                                                                                             ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Trait in a bound that does not satisfy a bound', 'trait Show { show: fn(self): Str }; trait Get<T: Show> { get: fn(self): T }; fn<T: Get<Num>>(x: T): Num { x.get() }', `\
Line 1, col 84:
> 1 | trait Show { show: fn(self): Str }; trait Get<T: Show> { get: fn(self): T }; fn<T: Get<Num>>(x: T): Num { x.get() }
                                                                                         ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type argument in an expression that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct S<T> { l: List<T> }; impl<T> S<T> { new: fn(): Self { S {l = []} } }; S<Box<Num>>.new(); 1', `\
Line 1, col 146:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct S<T> { l: List<T> }; impl<T> S<T> { new: fn(): Self { S {l = []} } }; S<Box<Num>>.new(); 1
                                                                                                                                                       ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type that does not satisfy the condition of an impl', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; impl<T: Show> Show for Box<T> { show: fn(self) { self.v.show() } }; let o: Option<Box<Box<Num>>> = None; 1', `\
Line 1, col 153:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; impl<T: Show> Show for Box<T> { show: fn(self) { self.v.show() } }; let o: Option<Box<Box<Num>>> = None; 1
                                                                                                                                                              ^~~~~~~~

Num does not implement Show, the bound of T

Line 1, col 149:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; impl<T: Show> Show for Box<T> { show: fn(self) { self.v.show() } }; let o: Option<Box<Box<Num>>> = None; 1
                                                                                                                                                          ^~~~~~~~~~~~~

Box<Num> does not implement Show, as Num does not implement Show, the bound of T`)

testCompileError('Value and annotation that do not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; let b: Box<Num> = Box<Num> {v = 1}; 1', `\
Line 1, col 85:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; let b: Box<Num> = Box<Num> {v = 1}; 1
                                                                                          ^~~~~~~~~~~~~~~~

Num does not implement Show, the bound of T

Line 1, col 74:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; let b: Box<Num> = Box<Num> {v = 1}; 1
                                                                               ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Variant that does not satisfy a bound', 'trait Show { show: fn(self): Str }; enum E<T: Show> { A {v: T}; B }; E.A {v = 1}; 1', `\
Line 1, col 79:
> 1 | trait Show { show: fn(self): Str }; enum E<T: Show> { A {v: T}; B }; E.A {v = 1}; 1
                                                                                    ^

Num does not implement Show, the bound of T`)

testCompileError('Struct literal that does not satisfy a bound', 'trait A { a: fn(self): Num }; struct Box<T: A> { v: T }; Box {v = 1}', `\
Line 1, col 67:
> 1 | trait A { a: fn(self): Num }; struct Box<T: A> { v: T }; Box {v = 1}
                                                                        ^

Num does not implement A, the bound of T`)

testCompileError('Struct literal whose type argument does not satisfy a bound', 'trait A { a: fn(self): Num }; struct Box<T: A> { v: T }; Box<Num> {v = 1}', `\
Line 1, col 58:
> 1 | trait A { a: fn(self): Num }; struct Box<T: A> { v: T }; Box<Num> {v = 1}
                                                               ^~~~~~~~~~~~~~~~

Num does not implement A, the bound of T`)

const showBuiltins = 'trait Show { show: fn(self): Str; twice: fn(self): Str { self.show() + self.show() } }; impl Show for Num { show: fn(self) { "#" + self.toString() } }; impl Show for Str { show: fn(self) { self } }; impl<T: Show> Show for List<T> { show: fn(self) { var s = ""; for x in self.iter() { s := s + x.show() + ";" }; s } }; '
const eqList = 'impl<T: Eq> Eq for List<T> { equals: fn(self, o) { if self.len() != o.len() { return false }; for i in range(self.len()) { if self.get(i) != o.get(i) { return false } }; true } }; '

testGroup('Impls for built-in types', [
  [`${showBuiltins}1.show() + "a".twice()`, '#1aa', ArkStringTraitType],
  [`${showBuiltins}[[1, 2], [3]].show()`, '#1;#2;;#3;;', ArkStringTraitType],
  [`${showBuiltins}let f = fn<T: Show>(x: T): Str { x.show() }; f(1) + f("a") + f([1])`, '#1a#1;', ArkStringTraitType],
  // A type parameter bounded by a built-in type has the methods of its
  // impls.
  [`${showBuiltins}let f = fn<T: Num>(x: T): Str { x.show() }; f(1)`, '#1', ArkStringTraitType],
  // In a generator.
  [`${showBuiltins}let g = gen(l: List<Num>) { yield l.show() }; var s = ""; for x in g([1]) { s := x }; s`, '#1;', ArkStringTraitType],
  // Built-in enums and other types.
  ['trait A { a: fn(self): Num }; impl A for Void { a: fn(self) { 0 } }; impl A for Bool { a: fn(self) { 1 } }; impl<K, V> A for Map<K, V> { a: fn(self) { 2 } }; impl<T: A> A for Option<T> { a: fn(self) { match self { Some {value} => value.a() + 10; None => 3 } } }; [void.a(), true.a(), {1: 2}.a(), Option.Some {value = true}.a()]', [0, 1, 2, 11], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  // Equality.
  [`${eqList}[[1, 2] == [1, 2], [1] == [2], [[1]] == [[1]], [1] != [1]]`, [true, false, true, false], boolList],
  // Impls for built-in types belong to the program they are in.
  ['[1] == [1]', false, ArkBooleanTraitType],
])

testCompileError('Inherent impl for a built-in type', 'impl Num { f: fn(self) { 1 } }', `\
Line 1, col 6:
> 1 | impl Num { f: fn(self) { 1 } }
           ^~~

An impl for the built-in type Num must be of a trait`)

testCompileError('Impl for a built-in type that is not at top level', '{ trait A { a: fn(self): Num }; impl A for Num { a: fn(self) { 1 } } }', `\
Line 1, col 44:
> 1 | { trait A { a: fn(self): Num }; impl A for Num { a: fn(self) { 1 } } }
                                                 ^~~

An impl for the built-in type Num must be at the top level of the program`)

testCompileError('Impl for a built-in type in a function', 'trait A { a: fn(self): Num }; let f = fn(): Num { impl A for Num { a: fn(self) { 1 } }; 1.a() }', `\
Line 1, col 62:
> 1 | trait A { a: fn(self): Num }; let f = fn(): Num { impl A for Num { a: fn(self) { 1 } }; 1.a() }
                                                                   ^~~

An impl for the built-in type Num must be at the top level of the program`)

testCompileError('Impl for a built-in type in a method', 'trait A { a: fn(self): Num }; struct P { x: Num }; impl P { f: fn(self): Num { impl A for Num { a: fn(self) { 1 } }; 1.a() } }', `\
Line 1, col 91:
> 1 | trait A { a: fn(self): Num }; struct P { x: Num }; impl P { f: fn(self): Num { impl A for Num { a: fn(self) { 1 } }; 1.a() } }
                                                                                                ^~~

An impl for the built-in type Num must be at the top level of the program`)

testCompileError('Impl for a built-in type of a method that it has', 'trait A { len: fn(self): Num }; impl A for Str { len: fn(self) { 1 } }', `\
Line 1, col 38:
> 1 | trait A { len: fn(self): Num }; impl A for Str { len: fn(self) { 1 } }
                                           ^

Type Str already has a method \`len'`)

testCompileError('Impl of Eq for a type that has it', 'impl Eq for Num { equals: fn(self, o) { true } }', `\
Line 1, col 6:
> 1 | impl Eq for Num { equals: fn(self, o) { true } }
           ^~

Type Num already implements Eq`)

testCompileError('Impl for a type that may not have one', 'trait A { a: fn(self): Num }; impl A for Struct { a: fn(self) { 1 } }', `\
Line 1, col 42:
> 1 | trait A { a: fn(self): Num }; impl A for Struct { a: fn(self) { 1 } }
                                               ^~~~~~

Bad type \`Struct'`)

testCompileError('Impl for an instance of a built-in type', 'trait A { a: fn(self): Num }; impl A for List<Num> { a: fn(self) { 1 } }', `\
Line 1, col 42:
> 1 | trait A { a: fn(self): Num }; impl A for List<Num> { a: fn(self) { 1 } }
                                               ^~~~~~~~~

An impl for List must be for all its instances, as in impl<T> List<T>`)

testCompileError('Method of an impl for a built-in type before it', 'trait A { a: fn(self): Num }; let n = 1.a(); impl A for Num { a: fn(self) { 1 } }', `\
Line 1, col 39:
> 1 | trait A { a: fn(self): Num }; let n = 1.a(); impl A for Num { a: fn(self) { 1 } }
                                            ^~~~~

Method \`a' of Num is not available here: it can only be used after its impl, in the same block`)

testCompileError('Method of a conditional impl for a built-in type whose condition is not met', 'trait A { a: fn(self): Num }; impl A for Num { a: fn(self) { 1 } }; impl<T: A> A for List<T> { a: fn(self) { 1 } }; ["a"].a()', `\
Line 1, col 117:
> 1 | trait A { a: fn(self): Num }; impl A for Num { a: fn(self) { 1 } }; impl<T: A> A for List<T> { a: fn(self) { 1 } }; ["a"].a()
                                                                                                                          ^~~~~~~~~

Method \`a' of List<Str> is not available, as Str does not implement A, the bound of T`)

testCompileError('Built-in type that does not satisfy a bound', 'trait A { a: fn(self): Num }; impl A for Num { a: fn(self) { 1 } }; let f = fn<T: A>(x: T): Num { x.a() }; f("a")', `\
Line 1, col 110:
> 1 | trait A { a: fn(self): Num }; impl A for Num { a: fn(self) { 1 } }; let f = fn<T: A>(x: T): Num { x.a() }; f("a")
                                                                                                                   ^~~

Str does not implement A, the bound of T`)

testCompileError('Second impl of a trait for a built-in type', 'trait A { a: fn(self): Num }; impl A for Num { a: fn(self) { 1 } }; impl A for Num { a: fn(self) { 1 } }', `\
Line 1, col 74:
> 1 | trait A { a: fn(self): Num }; impl A for Num { a: fn(self) { 1 } }; impl A for Num { a: fn(self) { 1 } }
                                                                               ^

Type Num already implements A`)

const shapes = 'trait Shape { area: fn(self): Num; name: fn(self): Str { "shape" } }; struct Square { side: Num }; struct Rect { w: Num; h: Num }; impl Shape for Square { area: fn(self) { self.side * self.side }; name: fn(self) { "square" } }; impl Shape for Rect { area: fn(self) { self.w * self.h } }; impl Shape for Num { area: fn(self) { self } }; let total = fn(l: List<Shape>): Num { var t = 0; for s in l.iter() { t := t + s.area() }; t }; '

testGroup('Trait-typed values', [
  [`${shapes}total([Square {side = 2}, Rect {w = 2; h = 3}, 5]) + total([])`, 15, ArkNumberTraitType],
  [`${shapes}let f = fn(s: Shape) { s.name() }; f(Square {side = 1}) + f(1)`, 'squareshape', ArkStringTraitType],
  // Conversion in the branches of `if` and `match`, and by `return`.
  [`${shapes}let f = fn(b: Bool): Shape { if b { Square {side = 2} } else { 1 } }; f(true).area() + f(false).area()`, 5, ArkNumberTraitType],
  [`${shapes}let f = fn(o: Option<Num>): Shape { match o { Some { value } => value; None => Square {side = 3} } }; f(Option.Some {value = 1}).area() + f(Option.None).area()`, 10, ArkNumberTraitType],
  [`${shapes}let f = fn(n: Num): Shape { if n == 0 { return Square {side = 3} }; n }; f(0).area() + f(1).area()`, 10, ArkNumberTraitType],
  // A generator may yield values of different types.
  [`${shapes}let g = gen(): Shape { yield Square {side = 2}; yield Rect {w = 1; h = 2} }; var s = ""; for x in g() { s := s + x.name() }; s`, 'squareshape', ArkStringTraitType],
  // Members, defaults and assignments.
  [`${shapes}struct Scene { var main: Shape; all: List<Shape> = [Square {side = 1}] }; let s = Scene {main = 1}; s.main := Square {side = 3}; s.all.push(Rect {w = 2; h = 2}); s.main.area() + total(s.all)`, 14, ArkNumberTraitType],
  [`${shapes}let f = fn(o: Option<Shape>) { match o { Some { value } => value.area(); None => 0 } }; f(Option.Some {value = Square {side = 2}}) + f(None)`, 4, ArkNumberTraitType],
  [`${shapes}let f = fn(m: Map<Str, Shape>) { m.get("a").unwrapOr(Square {side = 1}).area() }; f({"a": Square {side = 4}, "b": 3})`, 16, ArkNumberTraitType],
  // A trait-typed value satisfies a bound, and may be compared.
  [`${shapes}let f = fn<T: Shape>(x: T) { x.area() }; let g = fn(s: Shape) { f(s) }; g(3)`, 3, ArkNumberTraitType],
  [`${shapes}let f = fn(a: Shape, b: Shape) { a == b }; let s = Square {side = 1}; [f(s, s), f(s, Square {side = 1}), f(1, 1)]`, [true, false, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  // A value of an instance of a generic trait.
  ['trait Seq<T> { first: fn(self): T }; struct L<T> { l: List<T> }; impl<T> Seq<T> for L<T> { first: fn(self) { self.l.get(0) } }; let f = fn(q: Seq<Num>) { q.first() + 1 }; f(L {l = [1]})', 2, ArkNumberTraitType],
])

testCompileError('Value that does not implement the trait wanted', 'trait Shape { area: fn(self): Num }; let f = fn(s: Shape) { s.area() }; f("a")', `\
Line 1, col 75:
> 1 | trait Shape { area: fn(self): Num }; let f = fn(s: Shape) { s.area() }; f("a")
                                                                                ^~~

Expecting Shape found Str`)

testCompileError('Element that does not implement the trait wanted', 'trait Shape { area: fn(self): Num }; struct S { }; impl Shape for S { area: fn(self) { 1 } }; let f = fn(l: List<Shape>) { l.len() }; f([S {}, 1])', `\
Line 1, col 144:
> 1 | trait Shape { area: fn(self): Num }; struct S { }; impl Shape for S { area: fn(self) { 1 } }; let f = fn(l: List<Shape>) { l.len() }; f([S {}, 1])
                                                                                                                                                     ^

Expecting Shape found Num`)

testCompileError('List of a struct used as a list of a trait', 'trait Shape { area: fn(self): Num }; struct S { }; impl Shape for S { area: fn(self) { 1 } }; let f = fn(l: List<Shape>) { l.len() }; let l = [S {}]; f(l)', `\
Line 1, col 153:
> 1 | trait Shape { area: fn(self): Num }; struct S { }; impl Shape for S { area: fn(self) { 1 } }; let f = fn(l: List<Shape>) { l.len() }; let l = [S {}]; f(l)
                                                                                                                                                              ^

Expecting List<Shape> found List<S>`)

testCompileError('Member of a trait-typed value', 'trait Shape { area: fn(self): Num }; let f = fn(s: Shape) { s.side }', `\
Line 1, col 61:
> 1 | trait Shape { area: fn(self): Num }; let f = fn(s: Shape) { s.side }
                                                                  ^~~~~~

Invalid property \`side': a value of trait Shape has only the trait's methods`)

testCompileError('Method not in the trait of a trait-typed value', 'trait Shape { area: fn(self): Num }; struct S { }; impl S { g: fn(self) { 1 } }; let f = fn(s: Shape) { s.g() }', `\
Line 1, col 105:
> 1 | trait Shape { area: fn(self): Num }; struct S { }; impl S { g: fn(self) { 1 } }; let f = fn(s: Shape) { s.g() }
                                                                                                              ^~~~~

Invalid method \`g'`)

testCompileError('Trait whose method uses Self as a type', 'trait A { f: fn(self, o: Self): Num }; let f = fn(x: A) { 1 }', `\
Line 1, col 54:
> 1 | trait A { f: fn(self, o: Self): Num }; let f = fn(x: A) { 1 }
                                                           ^

Trait A cannot be used as a type, as its method \`f' uses Self; use a type parameter bounded by it, as in fn<T: A>(x: T)`)

testCompileError('Trait with a generic method as a type', 'trait A { f: fn<T>(self, o: T): Num }; let f = fn(x: A) { 1 }', `\
Line 1, col 54:
> 1 | trait A { f: fn<T>(self, o: T): Num }; let f = fn(x: A) { 1 }
                                                           ^

Trait A cannot be used as a type, as its method \`f' has type parameters; use a type parameter bounded by it, as in fn<T: A>(x: T)`)

testCompileError('Trait whose super-trait uses Self as a type', 'trait A { f: fn(self): Self }; trait B: A { g: fn(self): Num }; let f = fn(x: List<B>) { 1 }', `\
Line 1, col 84:
> 1 | trait A { f: fn(self): Self }; trait B: A { g: fn(self): Num }; let f = fn(x: List<B>) { 1 }
                                                                                         ^

Trait B cannot be used as a type, as its method \`f' uses Self; use a type parameter bounded by it, as in fn<T: B>(x: T)`)

testCompileError('Eq used as a type', 'fn(x: Eq) { 1 }', `\
Line 1, col 7:
> 1 | fn(x: Eq) { 1 }
            ^~

Trait Eq cannot be used as a type, as its method \`equals' uses Self; use a type parameter bounded by it, as in fn<T: Eq>(x: T)`)

testCompileError('Value used as a trait before its impl', 'trait Shape { area: fn(self): Num }; struct S { }; let f = fn(s: Shape) { s.area() }; f(S {}); impl Shape for S { area: fn(self) { 1 } }', `\
Line 1, col 89:
> 1 | trait Shape { area: fn(self): Num }; struct S { }; let f = fn(s: Shape) { s.area() }; f(S {}); impl Shape for S { area: fn(self) { 1 } }
                                                                                              ^~~~

S does not implement Shape here: its impl can only be used after it, in the same block`)

testCompileError('Trait-typed value used as a struct', 'trait Shape { area: fn(self): Num }; struct S { }; impl Shape for S { area: fn(self) { 1 } }; let f = fn(s: Shape): S { s }', `\
Line 1, col 103:
> 1 | trait Shape { area: fn(self): Num }; struct S { }; impl Shape for S { area: fn(self) { 1 } }; let f = fn(s: Shape): S { s }
                                                                                                            ^~~~~~~~~~~~~~~~~~~~~

Type of function body does not match function return type`)

testCompileError('Returned value that does not implement the trait wanted', 'trait Shape { area: fn(self): Num }; let f = fn(): Shape { return 1 }', `\
Line 1, col 60:
> 1 | trait Shape { area: fn(self): Num }; let f = fn(): Shape { return 1 }
                                                                 ^~~~~~~~

Type of \`return' expression does not match function return type`)

const shape = 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; '
const area = 'let area = fn(s: Shape): Num { match s { Shape.Circle { radius } => 3 * radius * radius; Rect { w = width; height } => w * height; Empty => 0 } }; '

const defaults = 'trait Default { default: fn(): Self }; impl Default for Num { default: fn() { 7 } }; impl Default for Str { default: fn() { "s" } }; struct P { x: Num }; impl Default for P { default: fn() { P {x = 3} } }; struct Box<T> { v: T }; impl<T: Default> Default for Box<T> { default: fn() { Box {v = T.default()} } }; '

const make = 'let make = fn<T: Default>(): T { T.default() }; '

const named = 'trait Named { name: fn(): Str; hello: fn(self): Str { "hi " + Self.name() }; twice: fn(): Str { Self.name() + Self.name() } }; struct A {}; impl Named for A { name: fn() { "A" } }; enum E { X }; impl Named for E { name: fn() { "E" } }; '

testGroup('Associated functions in traits', [
  [`${defaults}P.default().x + Num.default() + Box<Num>.default().v`, 17, ArkNumberTraitType],
  [`${defaults}Box<Box<Str>>.default().v.v`, 's', ArkStringTraitType],
  // A default method may use the functions of Self.
  [`${named}[A {}.hello(), E.X.hello(), A.twice(), E.twice()]`, ['hi A', 'hi E', 'AA', 'EE'], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])],
  ['trait C { f: fn(): Num; g: fn(): Num { 4 } }; struct A {}; impl C for A { f: fn() { 2 } }; struct B<T> { v: T }; impl<T: C> C for B<T> { f: fn() { T.f() + T.g() } }; [B<B<A>>.f(), B<A>.g()]', [10, 4], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['trait Super { a: fn(): Num }; trait Sub: Super { b: fn(): Num { Self.a() + 1 } }; struct S {}; impl Super for S { a: fn() { 1 } }; impl Sub for S {}; let f = fn<T: Sub>(x: T): Num { T.a() + T.b() }; [f(S {}), S.b()]', [3, 2], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['trait Conv<T> { from: fn(x: T): Self }; struct A { n: Num }; impl Conv<Num> for A { from: fn(x) { A {n = x} } }; let conv = fn<U, T: Conv<U>>(x: U): T { T.from(x) }; [A.from(3).n, conv(4).n]', [3, 4], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  [`${defaults}impl<T> Default for List<T> { default: fn() { [] } }; let l = List<Num>.default(); l.push(1); l`, [1], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  [`${defaults}impl<T: Default> Box<T> { fresh: fn(): Self { Self.default() }; other: fn(): Box<T> { Box {v = T.default()} } }; Box<Num>.fresh().v + Box<Num>.other().v`, 14, ArkNumberTraitType],
])

testGroup('Associated functions of type parameters', [
  [`${defaults}${make}let f = fn(p: P) { p.x }; f(make()) + (make() + 1) + (make().v + 2)`, 20, ArkNumberTraitType],
  [`${defaults}${make}let f = fn(b: Box<Box<P>>) { b.v.v.x }; f(make())`, 3, ArkNumberTraitType],
  [`${defaults}let orElse = fn<T: Default>(o: Option<T>): T { match o { Some { value } => value; None => T.default() } }; let m = {"a": 1}; [orElse(m.get("a")), orElse(m.get("b"))]`, [1, 7], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  // One generic function may call another, or itself.
  [`${defaults}${make}let two = fn<U: Default>(): List<U> { [make(), make()] }; two().get(0) + 1`, 8, ArkNumberTraitType],
  [`${defaults}let rep = fn<T: Default>(n: Num): List<T> { if n == 0 { [] } else { rep(n - 1) + [T.default()] } }; rep(3).get(2) + 1`, 8, ArkNumberTraitType],
  [`${defaults}let a = fn<T: Default>(n: Num): List<T> { if n == 0 { [] } else { b(n - 1) + [T.default()] } } and let b = fn<U: Default>(n: Num): List<U> { if n == 0 { [] } else { a(n - 1) + [U.default()] } }; [a(3).get(2) + 1, b(2).get(1) + "a".len()]`, [8, 8], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  // A generic function may be used as a value.
  [`${defaults}${make}let two = fn(f: fn(): P) { f().x + f().x }; two(make)`, 6, ArkNumberTraitType],
  [`${defaults}fn<T: Default>(x: T): T { T.default() }(4)`, 7, ArkNumberTraitType],
  // A method may have such a type parameter of its own.
  [`${defaults}impl P { conv: fn<U: Default>(self, n: Num): U { U.default() } }; [P {x = 1}.conv(1) + "a", P.default().conv(2) + "b"]`, ['sa', 'sb'], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])],
  [`${defaults}impl P { conv: fn<U: Default>(n: Num): U { U.default() } }; P.conv(1) + 1`, 8, ArkNumberTraitType],
  [`${named}let f = fn<T: Named>(x: T): Str { T.twice() + x.hello() }; [f(A {}), f(E.X)]`, ['AAhi A', 'EEhi E'], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])],
  [`${defaults}let gs = gen<T: Default>(n: Num): T { for i in range(n) { yield T.default() } }; var t = 0; for v in gs(3) { t := t + v }; t`, 21, ArkNumberTraitType],
  [`${defaults}let f = fn(n: Num): Num { struct L { q: Num }; impl Default for L { default: fn() { L {q = n} } }; let make = fn<T: Default>(): T { T.default() }; make().q }; [f(5), f(6)]`, [5, 6], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
])

testCompileError('Trait function implemented with self', 'trait C { f: fn(): Num }; struct A {}; impl C for A { f: fn(self) { 1 } }', `\
Line 1, col 55:
> 1 | trait C { f: fn(): Num }; struct A {}; impl C for A { f: fn(self) { 1 } }
                                                            ^

\`f' must not have a \`self' parameter, as in trait C`)

testCompileError('Trait method implemented without self', 'trait C { f: fn(self): Num }; struct A {}; impl C for A { f: fn() { 1 } }', `\
Line 1, col 59:
> 1 | trait C { f: fn(self): Num }; struct A {}; impl C for A { f: fn() { 1 } }
                                                                ^

The first parameter of method \`f' must be \`self', as in trait C`)

testCompileError('Trait function implemented with the wrong type', 'trait C { f: fn(): Num }; struct A {}; impl C for A { f: fn(): Str { "" } }', `\
Line 1, col 55:
> 1 | trait C { f: fn(): Num }; struct A {}; impl C for A { f: fn(): Str { "" } }
                                                            ^~~~~~~~~~~~~~~~~~~

Method \`f' should have type fn(): Num, as in trait C, but has type fn(): Str`)

testCompileError('Missing trait function', 'trait C { f: fn(): Num }; struct A {}; impl C for A { }', `\
Line 1, col 40:
> 1 | trait C { f: fn(): Num }; struct A {}; impl C for A { }
                                             ^~~~~~~~~~~~~~~~

Missing method of trait C: \`f'`)

testCompileError('Trait function with the name of a function of the struct', 'trait C { f: fn(): Num }; struct A {}; impl A { f: fn() { 2 } }; impl C for A { f: fn() { 1 } }', `\
Line 1, col 71:
> 1 | trait C { f: fn(): Num }; struct A {}; impl A { f: fn() { 2 } }; impl C for A { f: fn() { 1 } }
                                                                            ^

Struct A already has a method \`f'`)

testCompileError('Trait function with the name of a variant', 'trait C { X: fn(): Num }; enum E { X }; impl C for E { X: fn() { 1 } }', `\
Line 1, col 46:
> 1 | trait C { X: fn(): Num }; enum E { X }; impl C for E { X: fn() { 1 } }
                                                   ^

Enum E already has a variant \`X'`)

testCompileError('Default that uses Self in an impl whose functions need type arguments', 'trait C { f: fn(): Num; g: fn(): Num { Self.f() } }; struct B<T> { v: T }; impl<T: C> C for B<T> { f: fn() { T.f() } }', `\
Line 1, col 87:
> 1 | trait C { f: fn(): Num; g: fn(): Num { Self.f() } }; struct B<T> { v: T }; impl<T: C> C for B<T> { f: fn() { T.f() } }
                                                                                            ^

This impl must give \`g', as its default uses functions of Self, which depend on the type parameters of B`)

testCompileError('Trait with a function as a type', 'trait C { f: fn(): Num }; let g = fn(c: C) { 1 }', `\
Line 1, col 41:
> 1 | trait C { f: fn(): Num }; let g = fn(c: C) { 1 }
                                              ^

Trait C cannot be used as a type, as its function \`f' has no \`self'; use a type parameter bounded by it, as in fn<T: C>(x: T)`)

testCompileError('Trait function called as a method', 'trait C { f: fn(): Num }; struct A {}; impl C for A { f: fn() { 1 } }; A {}.f()', `\
Line 1, col 72:
> 1 | trait C { f: fn(): Num }; struct A {}; impl C for A { f: fn() { 1 } }; A {}.f()
                                                                             ^~~~~~~~

Invalid method \`f': it is a function without \`self', so write A.f(…)`)

testCompileError('Type parameter whose type cannot be inferred', 'trait Default { default: fn(): Self }; let make = fn<T: Default>(): T { T.default() }; make(); 1', `\
Line 1, col 88:
> 1 | trait Default { default: fn(): Self }; let make = fn<T: Default>(): T { T.default() }; make(); 1
                                                                                             ^~~~

Cannot infer the type parameter T, whose functions are used: if it is meant to vary, the enclosing function needs a type parameter for it, with the same bound`)

testCompileError('Type parameter of an enclosing function that has none', 'trait Default { default: fn(): Self }; let make = fn<T: Default>(): T { T.default() }; let f = fn() { make() }; 1', `\
Line 1, col 103:
> 1 | trait Default { default: fn(): Self }; let make = fn<T: Default>(): T { T.default() }; let f = fn() { make() }; 1
                                                                                                            ^~~~

Cannot infer the type parameter T, whose functions are used: if it is meant to vary, the enclosing function needs a type parameter for it, with the same bound`)

testCompileError('Type argument that does not implement the trait', 'trait Default { default: fn(): Self }; let make = fn<T: Default>(): T { T.default() }; let f = fn(n: Num) { n }; f(make())', `\
Line 1, col 116:
> 1 | trait Default { default: fn(): Self }; let make = fn<T: Default>(): T { T.default() }; let f = fn(n: Num) { n }; f(make())
                                                                                                                         ^~~~~~

Num does not implement Default, the bound of T`)

testCompileError('Unknown function of a type parameter', 'trait C { f: fn(): Num }; let g = fn<T: C>(x: T): Num { T.h() }', `\
Line 1, col 59:
> 1 | trait C { f: fn(): Num }; let g = fn<T: C>(x: T): Num { T.h() }
                                                                ^

Type T has no function \`h': no trait that bounds it has one`)

testCompileError('Function of the type parameter of an impl in a method', 'trait C { f: fn(): Num }; struct B<T> { v: T }; impl<T: C> B<T> { g: fn(self): Num { T.f() } }', `\
Line 1, col 86:
> 1 | trait C { f: fn(): Num }; struct B<T> { v: T }; impl<T: C> B<T> { g: fn(self): Num { T.f() } }
                                                                                           ^~~

The functions of T cannot be used here: the type it stands for is known only in a function with that type parameter, or a function without \`self' in an impl with it`)

testGroup('Enums', [
  [`${shape}Shape.Circle {radius = 2}`, {radius: 2}, ArkAnyType],
  [`${shape}Shape.Rect {width = 2}`, {width: 2, height: 1}, ArkAnyType],
  [`${shape}let e = Shape.Empty; [e == Shape.Empty, e != Shape.Empty]`, [true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  [`${shape}let c = Shape.Circle {radius = 1}; [c == c, c == Shape.Circle {radius = 1}]`, [true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  // Enums are scoped like structs.
  [`${shape}let f = fn() { enum Shape { A; B }; Shape.A }; let _ = f(); Shape.Circle {radius = 1}`, {radius: 1}, ArkAnyType],
  // An enum name does not clash with a variable name.
  [`${shape}let Shape = 3; Shape.Circle {radius = Shape}`, {radius: 3}, ArkAnyType],
  // Recursive enums.
  ['enum L { Cons { head: Num; tail: L }; Nil }; let len = fn(l: L): Num { match l { Cons { tail } => 1 + len(tail); Nil => 0 } }; len(L.Cons {head = 1; tail = L.Cons {head = 2; tail = L.Nil}})', 2, ArkNumberTraitType],
  // Methods and traits.
  [`${shape}${area}impl Shape { area: fn(self): Num { area(self) } }; Shape.Rect {width = 2; height = 3}.area()`, 6, ArkNumberTraitType],
  [`${shape}trait Named { name: fn(self): Str }; impl Named for Shape { name: fn(self) { match self { Circle => "circle"; else => "other" } } }; let n = fn<T: Named>(x: T) { x.name() }; [n(Shape.Circle {radius = 1}), n(Shape.Empty)]`, ['circle', 'other'], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])],
])

testGroup('Match', [
  [`${shape}${area}[area(Shape.Circle {radius = 2}), area(Shape.Rect {width = 3; height = 2}), area(Shape.Empty)]`, [12, 6, 0], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  [`${shape}let f = fn(s: Shape) { match s { Empty => "empty"; else => "not empty" } }; [f(Shape.Empty), f(Shape.Rect {width = 1})]`, ['empty', 'not empty'], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])],
  // The type of the value matched is inferred from a qualified pattern.
  [`${shape}let f = fn(s) { match s { Shape.Circle { radius } => radius; else => 0 } }; f(Shape.Circle {radius = 5})`, 5, ArkNumberTraitType],
  // When the value of a `match' is not used, its arms may have different types.
  [`${shape}let f = fn(s: Shape) { var n = 0; match s { Circle => { n := 1 }; else => "x" }; n }; f(Shape.Circle {radius = 1})`, 1, ArkNumberTraitType],
  // An arm may return.
  [`${shape}let f = fn(s: Shape): Num { let r = match s { Circle { radius } => radius; else => { return -1 } }; r * 2 }; [f(Shape.Circle {radius = 2}), f(Shape.Empty)]`, [4, -1], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  // Nested matches.
  [`${shape}let f = fn(a: Shape, b: Shape) { match a { Empty => match b { Empty => 2; else => 1 }; else => 0 } }; f(Shape.Empty, Shape.Empty)`, 2, ArkNumberTraitType],
])

testGroup('Bare variant names', [
  [`${shape}${area}area(Circle {radius = 1})`, 3, ArkNumberTraitType],
  [`${shape}${area}area(Empty)`, 0, ArkNumberTraitType],
  [`${shape}let f = fn(): Shape { Rect {width = 4} }; f()`, {width: 4, height: 1}, ArkAnyType],
  // A variable takes precedence over a variant.
  [`${shape}let Empty = 5; Empty`, 5, ArkNumberTraitType],
])

testGroup('Generic enums, Option and Result', [
  ['enum Box<T> { Full { v: T }; Nothing }; let get = fn<T>(b: Box<T>, d: T): T { match b { Full { v } => v; Nothing => d } }; [get(Box.Full {v = 1}, 0), get(Box.Nothing, 2)]', [1, 2], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['let f = fn(x: Num): Option<Num> { if x > 0 { Some {value = x} } else { None } }; [f(1).isSome(), f(0).isNone(), f(1).isNone()]', [true, true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['let f = fn(x: Num): Option<Num> { if x > 0 { Some {value = x} } else { None } }; [f(2).unwrapOr(0), f(-1).unwrapOr(0)]', [2, 0], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['let f = fn(x: Num): Result<Num, Str> { if x > 0 { Ok {value = x} } else { Err {error = "bad"} } }; [match f(1) { Ok { value } => value.toString(); Err { error } => error }, match f(0) { Ok => "ok"; Err { error } => error }]', ['1', 'bad'], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])],
  ['let f = fn(x: Num): Result<Num, Str> { Ok {value = x} }; [f(1).isOk(), f(1).isErr()]', [true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['let f = fn(x: Num): Result<Num, Str> { Ok {value = x} }; f(3).unwrapOr(0)', 3, ArkNumberTraitType],
])

testGroup('Variant tests with is, and narrowing', [
  [`${shape}let f = fn(s: Shape) { [s is Circle, s is Shape.Rect, s is Empty] }; f(Shape.Empty)`, [false, false, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  [`${shape}[not Shape.Empty is Empty, Shape.Empty is Shape.Empty and true]`, [false, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  // A variable that is not \`var' is narrowed in the body of an \`if', and
  // after \`and', so the members of its variant can be read.
  [`${shape}let f = fn(s: Shape): Num { if s is Circle { s.radius } else if s is Rect { s.width * s.height } else { 0 } }; [f(Shape.Circle {radius = 2}), f(Shape.Rect {width = 3; height = 2}), f(Shape.Empty)]`, [2, 6, 0], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  [`${shape}let f = fn(s: Shape) { s is Circle and s.radius > 1 }; [f(Shape.Circle {radius = 2}), f(Shape.Circle {radius = 1}), f(Shape.Empty)]`, [true, false, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  [`${shape}let f = fn(a: Shape, b: Shape) { if a is Circle and b is Rect { a.radius + b.width } else { 0 } }; f(Shape.Circle {radius = 1}, Shape.Rect {width = 2})`, 3, ArkNumberTraitType],
  // A narrowed variable keeps its enum type.
  [`${shape}${area}let f = fn(s: Shape) { if s is Circle { area(s) } else { 0 } }; f(Shape.Circle {radius = 1})`, 3, ArkNumberTraitType],
  // Narrowing reaches closures.
  [`${shape}let f = fn(s: Shape) { if s is Circle { let g = fn() { s.radius }; g() } else { 0 } }; f(Shape.Circle {radius = 4})`, 4, ArkNumberTraitType],
  // Generic enums are narrowed with their type arguments.
  ['let f = fn(x: Num): Option<Num> { if x > 0 { Some {value = x} } else { None } }; let o = f(2); if o is Some { o.value + 1 } else { 0 }', 3, ArkNumberTraitType],
  // In a \`match', the variable matched is narrowed in each arm.
  [`${shape}let f = fn(s: Shape) { match s { Circle => s.radius; Rect => s.width; else => 0 } }; [f(Shape.Circle {radius = 5}), f(Shape.Rect {width = 6}), f(Shape.Empty)]`, [5, 6, 0], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  // A member bound by a pattern hides the narrowed variable.
  ['let f = fn(value: Option<Num>) { match value { Some { value } => value; None => 0 } }; f(Some {value = 7})', 7, ArkNumberTraitType],
])

testRelaxedGroup('Match in relaxed mode', [
  [`${shape}let f = fn(s: Shape) { match s { Empty => 0 } }; f(Shape.Empty)`, 0, ArkNumberTraitType],
])

test('A value that no arm matches is a run-time error in relaxed mode', async (t) => {
  const exp = compile(`${shape}let f = fn(s: Shape) { match s { Empty => 0 } }; f(Shape.Circle {radius = 1})`, undefined, undefined, {relaxed: true})
  await t.throwsAsync(runWasm(arkToWasm(exp)), {message: /No arm of `match' matches the value/})
})

testCompileError('Variant member type error', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Circle {radius = "x"}', `\
Line 1, col 108:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Circle {radius = "x"}
                                                                                                                 ^~~

Member \`radius' of variant Shape.Circle should be Num, but is Str`)

testCompileError('Variant literal with a missing member', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Rect {height = 2}', `\
Line 1, col 85:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Rect {height = 2}
                                                                                          ^~~~~~~~~~~~~~~~~~~~~~~

Missing member of variant Shape.Rect: \`width'`)

testCompileError('Variant literal with an unknown member', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Circle {radius = 1; r = 2}', `\
Line 1, col 115:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Circle {radius = 1; r = 2}
                                                                                                                        ^

Variant Shape.Circle has no member \`r'`)

testCompileError('Unknown variant', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Square', `\
Line 1, col 91:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Square
                                                                                                ^~~~~~

Enum Shape has no variant \`Square'`)

testCompileError('Unit variant given members', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Empty {}', `\
Line 1, col 85:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Empty {}
                                                                                          ^~~~~~~~~~~~~~

Variant Shape.Empty has no members: write Shape.Empty`)

testCompileError('Variant with members used without them', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Circle', `\
Line 1, col 85:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape.Circle
                                                                                          ^~~~~~~~~~~~

Variant Shape.Circle has members: write Shape.Circle {…}`)

testCompileError('Enum used as a struct', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape {radius = 1}', `\
Line 1, col 85:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; Shape {radius = 1}
                                                                                          ^~~~~

Shape is an enum: use one of its variants, as in Shape.Circle {…}`)

testCompileError('Duplicate variant', 'enum E { A; A }', `\
Line 1, col 13:
> 1 | enum E { A; A }
                  ^

Duplicate variant \`A' in enum E`)

testCompileError('Variant members are not var', 'enum E { A { var x: Num } }', `\
Line 1, col 14:
> 1 | enum E { A { var x: Num } }
                   ^~~~~~~~~~

Member \`x' of variant E.A cannot be 'var'`)

testCompileError('Enum values have no properties', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let c = Shape.Circle {radius = 1}; c.radius', `\
Line 1, col 120:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let c = Shape.Circle {radius = 1}; c.radius
                                                                                                                             ^~~~~~~~

Invalid property \`radius': only Shape.Circle has it, so use \`match', or test the value with \`is' first`)

testCompileError('Enum and struct are different types', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; struct P { a: Num }; let f = fn(s: Shape) { s }; f(P {a = 1})', `\
Line 1, col 136:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; struct P { a: Num }; let f = fn(s: Shape) { s }; f(P {a = 1})
                                                                                                                                             ^~~~~~~~~

Expecting Shape found P`)

testCompileError('Impl for an enum in another block', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; { impl Shape { f: fn(self) { 1 } } }', `\
Line 1, col 92:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; { impl Shape { f: fn(self) { 1 } } }
                                                                                                 ^~~~~

An impl for Shape must be in the same block as its declaration`)

testCompileError('Non-exhaustive match', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Circle => 1; Empty => 0 } }', `\
Line 1, col 108:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Circle => 1; Empty => 0 } }
                                                                                                                 ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

\`match' does not cover variant Shape.Rect: add an arm for it, or an \`else' arm`, true)

testCompileError('Arms of match with different types', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Circle => 1; else => "x" } }; f(Shape.Empty)', `\
Line 1, col 108:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Circle => 1; else => "x" } }; f(Shape.Empty)
                                                                                                                 ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Arms of \`match' have different types: Num and Str`)

testCompileError('Unreachable arm after else', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { else => 1; Empty => 0 } }', `\
Line 1, col 129:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { else => 1; Empty => 0 } }
                                                                                                                                      ^~~~~

Unreachable arm of \`match': it comes after an \`else' arm`)

testCompileError('Unreachable else', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Circle => 1; Rect => 2; Empty => 3; else => 0 } }', `\
Line 1, col 154:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Circle => 1; Rect => 2; Empty => 3; else => 0 } }
                                                                                                                                                               ^~~~

Unreachable \`else' arm: every variant of Shape is matched by an earlier arm`)

testCompileError('Variant matched twice', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Empty => 1; Empty => 0; else => 2 } }', `\
Line 1, col 130:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Empty => 1; Empty => 0; else => 2 } }
                                                                                                                                       ^~~~~

Unreachable arm of \`match': variant Shape.Empty is matched by an earlier arm`)

testCompileError('Pattern binds an unknown member', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Circle { r } => r; else => 0 } }', `\
Line 1, col 118:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Circle { r } => r; else => 0 } }
                                                                                                                           ^~~~~~~~~~~~

Variant Shape.Circle has no member \`r'`)

testCompileError('Pattern binds a member of a unit variant', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Empty { x } => 1; else => 0 } }', `\
Line 1, col 118:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Empty { x } => 1; else => 0 } }
                                                                                                                           ^~~~~~~~~~~

Variant Shape.Empty has no members`)

testCompileError('Pattern of another enum', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; enum E { A; B }; let f = fn(s: Shape) { match s { E.A => 1; else => 0 } }', `\
Line 1, col 135:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; enum E { A; B }; let f = fn(s: Shape) { match s { E.A => 1; else => 0 } }
                                                                                                                                            ^~~

Pattern is a variant of E, but the value matched is Shape`)

testCompileError('Pattern variant not in enum', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Square => 1; else => 0 } }', `\
Line 1, col 118:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Square => 1; else => 0 } }
                                                                                                                           ^~~~~~

Enum Shape has no variant \`Square'`)

testCompileError('Match on a value that is not an enum', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; match 3 { Shape.Empty => 1; else => 0 }', `\
Line 1, col 85:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; match 3 { Shape.Empty => 1; else => 0 }
                                                                                          ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

The value matched has type Num, which is not an enum`)

testCompileError('Match with only bare patterns on a value of unknown type', 'enum E { A; B }; let f = fn(e) { match e { A => 1; B => 0 } }', `\
Line 1, col 34:
> 1 | enum E { A; B }; let f = fn(e) { match e { A => 1; B => 0 } }
                                       ^~~~~~~~~~~~~~~~~~~~~~~~~~

Cannot tell which enum the value matched belongs to; qualify a variant name, as in Enum.A`)

testCompileError('Narrowed variable without the member', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { if s is Circle { s.width } }', `\
Line 1, col 125:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { if s is Circle { s.width } }
                                                                                                                                  ^~~~~~~

Variant Shape.Circle has no member \`width'`)

testGroup('Narrowing to the variants that are left', [
  ['struct Node { v: Num; next: Option<Node> = None }; let sum = fn(n: Option<Node>): Num { if n is None { return 0 }; n.value.v + sum(n.value.next) }; sum(Some {value = Node {v = 1; next = Some {value = Node {v = 2}}}})', 3, ArkNumberTraitType],
  ['let f = fn(o: Option<Num>) { if o is None { 0 } else { o.value } }; f(Some {value = 3}) + f(None)', 3, ArkNumberTraitType],
  ['let f = fn(o: Option<Num>) { if not o is Some { return 0 }; o.value }; f(Some {value = 3}) + f(None)', 3, ArkNumberTraitType],
  ['let f = fn(o: Option<Num>) { o is None or o.value > 1 }; [f(Some {value = 3}), f(Some {value = 0}), f(None)]', [true, false, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  [`${shape}let f = fn(s: Shape): Num { if s is Circle or s is Empty { return 0 }; s.width }; f(Shape.Rect {width = 4})`, 4, ArkNumberTraitType],
  [`${shape}let f = fn(s: Shape): Num { match s { Circle => s.radius; Empty => 0; else => s.width } }; f(Shape.Rect {width = 4})`, 4, ArkNumberTraitType],
  // An arm that leaves the function rules out its variant.
  [`${shape}let f = fn(s: Shape): Num { match s { Circle => { return s.radius }; Empty => { return 0 }; else => 1 }; s.width }; f(Shape.Rect {width = 4})`, 4, ArkNumberTraitType],
  ['var t = 0; for o in [Option<Num>.Some {value = 1}, None, Some {value = 3}].iter() { if o is None { continue }; t := t + o.value }; t', 4, ArkNumberTraitType],
  // Members that are not `var', and closures.
  ['struct Node { v: Num; next: Option<Node> = None }; let n = Node {v = 1; next = Some {value = Node {v = 2}}}; if n.next is Some and n.next.value.next is None { n.next.value.v } else { 0 }', 2, ArkNumberTraitType],
  ['struct P { o: Option<Num> }; let p = P {o = Some {value = 5}}; match p.o { Some => p.o.value; None => 0 }', 5, ArkNumberTraitType],
  ['let f = fn(o: Option<Num>): Num { if o is None { return 0 }; let g = fn() { o.value }; g() }; f(Some {value = 2})', 2, ArkNumberTraitType],
])

testCompileError('A var member is not narrowed', 'struct P { var o: Option<Num> }; let p = P {o = None}; if p.o is Some { p.o.value }', `\
Line 1, col 73:
> 1 | struct P { var o: Option<Num> }; let p = P {o = None}; if p.o is Some { p.o.value }
                                                                              ^~~~~~~~~

Invalid property \`value': only Option.Some has it, so use \`match', or test the value with \`is' first`)

testCompileError('Two variants left', 'enum E { A { a: Num }; B { b: Num }; C }; let f = fn(e: E): Num { if e is A { return 0 }; e.b }', `\
Line 1, col 91:
> 1 | enum E { A { a: Num }; B { b: Num }; C }; let f = fn(e: E): Num { if e is A { return 0 }; e.b }
                                                                                                ^~~

Invalid property \`b': only E.B has it, so use \`match', or test the value with \`is' first`)

testCompileError('Test in a loop that may have ended before it', 'let f = fn(o: Option<Num>) { loop { if o is None { break }; break }; o.value }', `\
Line 1, col 70:
> 1 | let f = fn(o: Option<Num>) { loop { if o is None { break }; break }; o.value }
                                                                           ^~~~~~~

Invalid property \`value': only Option.Some has it, so use \`match', or test the value with \`is' first`)

testCompileError('Assignment to a member of a narrowed variable', 'let f = fn(o: Option<Num>) { if o is Some { o.value := 4 } }', `\
Line 1, col 45:
> 1 | let f = fn(o: Option<Num>) { if o is Some { o.value := 4 } }
                                                  ^~~~~~~

Cannot assign to non-'var' member \`value'`)

testCompileError('Unit variant narrowed', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { if s is Empty { s.radius } }', `\
Line 1, col 124:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { if s is Empty { s.radius } }
                                                                                                                                 ^~~~~~~~

Variant Shape.Empty has no member \`radius'`)

testCompileError('A var is not narrowed', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; var v = Shape.Empty; if v is Circle { v.radius }', `\
Line 1, col 123:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; var v = Shape.Empty; if v is Circle { v.radius }
                                                                                                                                ^~~~~~~~

Invalid property \`radius': only Shape.Circle has it, so use \`match', or test the value with \`is' first`)

testCompileError('No narrowing through or', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { s is Circle or s.radius > 1 }', `\
Line 1, col 123:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { s is Circle or s.radius > 1 }
                                                                                                                                ^~~~~~~~

Invalid property \`radius': only Shape.Circle has it, so use \`match', or test the value with \`is' first`)

testCompileError('is with a variant not in the enum', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { s is Square }', `\
Line 1, col 113:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { s is Square }
                                                                                                                      ^~~~~~

Enum Shape has no variant \`Square'`)

testCompileError('is with a variant of another enum', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; enum E { A; B }; let f = fn(s: Shape) { s is E.A }', `\
Line 1, col 130:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; enum E { A; B }; let f = fn(s: Shape) { s is E.A }
                                                                                                                                       ^~~

Pattern is a variant of E, but the value tested is Shape`)

testCompileError('is on a value that is not an enum', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; 3 is Shape.Empty', `\
Line 1, col 85:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; 3 is Shape.Empty
                                                                                          ^

The value tested has type Num, which is not an enum`)

testCompileError('is with a bare name on a value of unknown type', 'enum E { A; B }; let f = fn(e) { e is A }', `\
Line 1, col 34:
> 1 | enum E { A; B }; let f = fn(e) { e is A }
                                       ^~~~~~

Cannot tell which enum the value tested belongs to; qualify a variant name, as in Enum.A`)

testCompileError('is with a qualified name that is not an enum', 'let f = fn(e) { e is Foo.A }', `\
Line 1, col 22:
> 1 | let f = fn(e) { e is Foo.A }
                           ^~~

Foo is not an enum`)

testCompileError('Duplicate binding in a pattern', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Rect { width; width = height } => 1; else => 0 } }', `\
Line 1, col 132:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { match s { Rect { width; width = height } => 1; else => 0 } }
                                                                                                                                         ^~~~~

Duplicate identifier in pattern: width`)

testCompileError('Bare variant of unknown enum', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let g = fn() { Empty }', `\
Line 1, col 100:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let g = fn() { Empty }
                                                                                                         ^~~~~

Cannot tell which enum \`Empty' belongs to; qualify it, as in Shape.Empty`)

testCompileError('Bare variant where another type is required', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(n: Num) { n }; f(Empty)', `\
Line 1, col 113:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(n: Num) { n }; f(Empty)
                                                                                                                      ^~~~~

\`Empty' is not a variant of Num`)

testCompileError('Bare variant given the wrong members', 'enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { s }; f(Circle {r = 1})', `\
Line 1, col 127:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { s }; f(Circle {r = 1})
                                                                                                                                    ^

Variant Shape.Circle has no member \`r'

Line 1, col 115:
> 1 | enum Shape { Circle { radius: Num }; Rect { width: Num; height: Num = 1 }; Empty }; let f = fn(s: Shape) { s }; f(Circle {r = 1})
                                                                                                                        ^~~~~~~~~~~~~~

Missing member of variant Shape.Circle: \`radius'`)

// Language features and error messages not covered above.

test('Undefined symbols are reported with their location', (t) => {
  const error = t.throws(() => compile('let a = 1; b'), {instanceOf: ArkCompilerError})
  t.is(error.message, `\
Line 1, col 12:
> 1 | let a = 1; b
                 ^

Undefined symbol b`)
})

testCompileError('Comparing with void', '1 == void', `\
Line 1, col 6:
> 1 | 1 == void
           ^~~~

Expecting Num found Void`)

testCompileError('Using the value of an if without else', 'let f = fn(b: Bool): Num { if b { 1 } }', `\
Line 1, col 9:
> 1 | let f = fn(b: Bool): Num { if b { 1 } }
              ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Type of function body does not match function return type`)

testCompileError('Using null', 'null', `\
Line 1, col 1:
> 1 | null
      ^~~~

Undefined symbol null`)

testCompileError('Assigning to void', 'void := 1', `\
Line 1, col 1:
> 1 | void := 1
      ^~~~

Bad lvalue`)

testGroup('void', [
  ['void', undefined, ArkVoidTraitType],
  ['let f = fn(): Void { }; f() == void', true, ArkBooleanTraitType],
  ['let null = 1; null', 1, ArkNumberTraitType],
])

testRelaxedGroup('JavaScript null and undefined', [
  ['[fromNullable(JSON.parse("null")) is None, fromNullable(void) is None, fromNullable(1) is Some]', [true, true, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['let m = fromNullable(RegExp("b+").exec("abbc")); if m is Some { m.value.get(0) } else { "" }', 'bb', ArkAnyType],
  ['toNullable(Option.Some {value = 3})', 3, ArkAnyType],
  ['toNullable(None)', null, ArkAnyType],
  ['JSON.stringify([toNullable(fromNullable(JSON.parse("null")))])', '[null]', ArkAnyType],
])

testRelaxedGroup('Equality of values of different types', [
  ['struct A { n: Num }; impl Eq for A { equals: fn(self, o) { self.n == o.n } }; let any = fn(x: Any): Any { x }; let a = A {n = 1}; [a == any(void), a != any(void), any(void) == a, a == any(A {n = 1})]', [false, true, false, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
])

testGroup('if without else', [
  // The value of an `if' without `else' is always `void'.
  ['let f = fn(b: Bool) { if b { 1 } }; f(true)', undefined, ArkVoidTraitType],
  ['let f = fn(b: Bool) { if b { 1 } }; f(false)', undefined, ArkVoidTraitType],
  ['if true { 1 }', undefined, ArkVoidTraitType],
  ['let f = fn(b: Bool) { if b { return 1 }; 2 }; f(false)', 2, ArkNumberTraitType],
])

testGroup('Evaluation order', [
  // Operands, receivers, functions and arguments are evaluated left to right.
  ['let l = [0]; let f = fn(n: Num): Num { l.push(n); n }; let _ = f(1) + f(2) * f(3); l', [0, 1, 2, 3], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['let l = [0]; let f = fn(n: Num): Num { l.push(n); n }; let _ = f(1) < f(2); let _ = f(3) == f(4); l', [0, 1, 2, 3, 4], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['let l = [0]; let f = fn(n: Num): Num { l.push(n); n }; let g = fn(n: Num): List<Num> { let _ = f(n); [n] }; g(1).push(f(2)); g(3).set(f(0), f(4)); l', [0, 1, 2, 3, 0, 4], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['let l = [0]; let f = fn(n: Num): Num { l.push(n); n }; let g = fn(n: Num): fn(a: Num, b: Num): Num { let _ = f(n); fn(a: Num, b: Num): Num { a } }; let _ = g(1)(f(2), f(3)); l', [0, 1, 2, 3], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['let l = [1, 2, 3]; l.pop().unwrapOr(0) - l.pop().unwrapOr(0)', 1, ArkNumberTraitType],
  ['var x = 1; x + { x := 5; x }', 6, ArkNumberTraitType],
  ['var x = 1; let f = fn() { x := 5; x }; x + f()', 6, ArkNumberTraitType],
])

testGroup('Built-in methods', [
  ['"abc".get(1)', 'b', ArkStringTraitType],
  ['"abc".len()', 3, ArkNumberTraitType],
  ['var l = [1, 2, 3]; let _ = l.pop(); l', [1, 2], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['[1, 2, 3].pop().unwrapOr(0)', 3, ArkNumberTraitType],
  ['let l = [1, 2, 3]; let a = l.pop().unwrapOr(0); let b = l.pop().unwrapOr(0); [a, b, l.len()]', [3, 2, 1], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['let l = [1]; let _ = l.pop(); l.pop() is None', true, ArkBooleanTraitType],
  ['let l = [1]; l.set(1, 3); l', [1, 3], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['let m = {"a": 1}; [m.get("a") is Some, m.get("b") is None]', [true, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['let m = {"a": 1}; let v = m.get("a"); if v is Some { v.value + 1 } else { 0 }', 2, ArkNumberTraitType],
  ['[1, 2, 3, 4].slice(1, 3)', [2, 3], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['[3, 1, 2].sorted()', [1, 2, 3], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['["a", "b"].join("-")', 'a-b', ArkStringTraitType],
  ['let m = {"a": 1, "b": 2}; m.delete("a"); [m.has("a"), m.has("b")]', [false, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['(12).toString()', '12', ArkStringTraitType],
  ['[(3.14159).toFixed(2), (-2).toFixed(3), (2.5).toFixed(0)]', ['3.14', '-2.000', '3'], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])],
  ['[1, 2, 3].slice(1)', [2, 3], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['[1, 2, 3].slice(-1)', [3], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['let l = [1, 2]; let m = l.slice(); m.push(3); [l.len(), m.len()]', [2, 3], new ArkInstantiatedType(ArkListTraitType, [ArkNumberTraitType])],
  ['b"abcd".slice(2)', new Uint8Array([99, 100]), ArkBytesTraitType],
  ['b"abcd".slice()', new Uint8Array([97, 98, 99, 100]), ArkBytesTraitType],
  ['["a".padStart(3), "a".padEnd(3), "7".padStart(3, "0"), "a".padEnd(4, "xy"), "abc".padStart(2)]', ['  a', 'a  ', '007', 'axyx', 'abc'], new ArkInstantiatedType(ArkListTraitType, [ArkStringTraitType])],
  // The type of a receiver can be found from a method with optional parameters.
  ['let f = fn(s) { s.padStart(2) }; f("a")', ' a', ArkStringTraitType],
])

testGroup('Comparison of strings', [
  ['["a" < "b", "b" < "a", "a" < "a", "" < "a", "a" < "ab", "Z" < "a"]', [true, false, false, true, true, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['["a" <= "b", "b" <= "a", "a" <= "a"]', [true, false, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['["a" > "b", "b" > "a", "a" > "a"]', [false, true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['["a" >= "b", "b" >= "a", "a" >= "a"]', [false, true, true], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['let f = fn(s) { s < "b" }; [f("a"), f("c")]', [true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  // Operands that could be either numbers or strings are taken to be numbers.
  ['let f = fn(a, b) { a < b }; [f(1, 2), f(10, 9)]', [true, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
])

testCompileError('Comparison of a string with a number', '"a" < 1', `\
Line 1, col 7:
> 1 | "a" < 1
            ^

Expecting Str found Num`)

testCompileError('Too many arguments for a method with optional parameters', '[1].slice(0, 1, 2)', `\
Line 1, col 1:
> 1 | [1].slice(0, 1, 2)
      ^~~~~~~~~~~~~~~~~~

Function with 3 parameters passed 4 arguments`)

testCompileError('Too few arguments for a method with an optional parameter', '"a".padStart()', `\
Line 1, col 1:
> 1 | "a".padStart()
      ^~~~~~~~~~~~~~

Function with 3 parameters passed 1 arguments`)

testGroup('Bytes', [
  ['b""', new Uint8Array(), ArkBytesTraitType],
  ['b"aZ"', new Uint8Array([97, 90]), ArkBytesTraitType],
  [String.raw`b"\x00\xfF\n\"\\\q\\u"`, new Uint8Array([0, 255, 10, 34, 92, 113, 92, 117]), ArkBytesTraitType],
  ['b"a\\\nb"', new Uint8Array([97, 98]), ArkBytesTraitType],
  ['bytes([0, 128, 255])', new Uint8Array([0, 128, 255]), ArkBytesTraitType],
  ['let f = fn(b: Bytes): Num { b.len() }; f(b"abc")', 3, ArkNumberTraitType],
  ['b"ab" + b"c"', new Uint8Array([97, 98, 99]), ArkBytesTraitType],
  [String.raw`b"\x80a".get(0)`, 128, ArkNumberTraitType],
  ['b"abcd".slice(1, 3)', new Uint8Array([98, 99]), ArkBytesTraitType],
  ['var t = 0; for x in bytes([1, 2, 3]).iter() { t := t + x }; t', 6, ArkNumberTraitType],
  ['[b"ab" == bytes([97, 98]), b"ab" == b"ac", b"ab" == b"a", b"ab" != b"ab"]', [true, false, false, false], new ArkInstantiatedType(ArkListTraitType, [ArkBooleanTraitType])],
  ['"hé".toBytes()', new Uint8Array([104, 195, 169]), ArkBytesTraitType],
  ['"hé".toBytes().toStr().unwrapOr("")', 'hé', ArkStringTraitType],
  [String.raw`b"\xff".toStr().isNone()`, true, ArkBooleanTraitType],
  ['let same = fn<T: Eq>(x: T, y: T): Bool { x == y }; same(b"a", b"a")', true, ArkBooleanTraitType],
  ['trait Size { size: fn(self): Num }; impl Size for Bytes { size: fn(self) { self.len() } }; b"abc".size()', 3, ArkNumberTraitType],
])

testRelaxedGroup('Bytes and JavaScript', [
  ['use jslib.buffer; let b = buffer.transcode(b"a", "latin1", "utf16le"); b == bytes([97, 0])', true, ArkBooleanTraitType],
])

testCompileError('Comparing Bytes with Str', 'b"a" == "a"', `\
Line 1, col 9:
> 1 | b"a" == "a"
              ^~~

Expecting Bytes found Str`)

testCompileError('Byte string with a character that is not ASCII', 'b"é"', `\
Line 1, col 1:
> 1 | b"é"
      ^~~~

A byte string may contain only ASCII characters and escapes other than \`\\u'; use \`\\xHH' for other bytes`)

testCompileError('Byte string with a Unicode escape', String.raw`b"\u0041"`, `\
Line 1, col 1:
> 1 | b"\\u0041"
      ^~~~~~~~~

A byte string may contain only ASCII characters and escapes other than \`\\u'; use \`\\xHH' for other bytes`)

testCompileError('Bytes stored in a directory of text', 'let f = fn(d: Dir<Str>) { d.set("a", File {contents = b"x"}) }', `\
Line 1, col 55:
> 1 | let f = fn(d: Dir<Str>) { d.set("a", File {contents = b"x"}) }
                                                            ^~~~

Member \`contents' of variant DirValue.File should be Str, but is Bytes`)

testCompileError('Text stored in a directory of bytes', 'let f = fn(d: Dir<Str>) { d.bytes().set("a", File {contents = "x"}) }', `\
Line 1, col 63:
> 1 | let f = fn(d: Dir<Str>) { d.bytes().set("a", File {contents = "x"}) }
                                                                    ^~~

Member \`contents' of variant DirValue.File should be Bytes, but is Str`)

testGroup('Prelude', [
  ['[sqrt(4), exp(0), log(1), sin(0), cos(0), tan(0)]', [2, 1, 0, 0, 1, 0], new ArkInstantiatedType(ArkListTraitType, [ArkFloatTraitType])],
  ['infinity > 1000000000', true, ArkBooleanTraitType],
  ['var t = 0; for i in range(4) { t := t + i }; t', 6, ArkNumberTraitType],
])

testGroup('pub methods', [
  ['struct P { x: Num }; impl P { pub get: fn(self): Num { self.x } }; P {x = 2}.get()', 2, ArkNumberTraitType],
  ['trait T { pub f: fn(self): Num }; struct P { x: Num }; impl T for P { pub f: fn(self): Num { self.x } }; P {x = 3}.f()', 3, ArkNumberTraitType],
])

testCompileError('Non-Boolean condition of if', 'if 1 { 2 } else { 3 }', `\
Line 1, col 1:
> 1 | if 1 { 2 } else { 3 }
      ^~~~~~~~~~

Condition of \`if' must be Bool`)

testCompileError('Breaks of different types', 'loop { if true { break 1 } else { break "a" } }', `\
Line 1, col 35:
> 1 | loop { if true { break 1 } else { break "a" } }
                                        ^~~~~~~~~

Type of \`break' expression Str does not match other \`break's (Num)`)

testCompileError('yield type mismatch', 'gen(): Num { yield "a" }', `\
Line 1, col 14:
> 1 | gen(): Num { yield "a" }
                   ^~~~~~~~~

Type of \`yield' expression Str does not match generator's yield type Num`)

testCompileError('Generator returning a value', 'gen(): Num { return 1 }', `\
Line 1, col 14:
> 1 | gen(): Num { return 1 }
                   ^~~~~~~~

A generator may not return a value`)

testCompileError('Function in a generator capturing its variable', 'gen(): Num { var i = 0; let f = fn() { i }; yield f() }', `\
Line 1, col 33:
> 1 | gen(): Num { var i = 0; let f = fn() { i }; yield f() }
                                      ^~~~~~~~~~

A function in a generator cannot capture the generator's variable \`i'`, true)

testCompileError('Gen with the wrong number of type arguments', 'let f = fn(g: Gen<Num>) { 1 }', `\
Line 1, col 18:
> 1 | let f = fn(g: Gen<Num>) { 1 }
                       ^~~~~

Gen takes 2 type arguments, but was given 1`)

testCompileError('Resuming a generator that is sent numbers without an argument', 'let g = gen(): Step<Num, Num> { let _ = yield 1 }; match g() { Done => 0; Yielded { next } => match next() { Done => 0; Yielded { value } => value } }', `\
Line 1, col 101:
> 1 | let g = gen(): Step<Num, Num> { let _ = yield 1 }; match g() { Done => 0; Yielded { next } => match next() { Done => 0; Yielded { value } => value } }
                                                                                                          ^~~~~~

Function with 1 parameters passed 0 arguments`)

testCompileError('Resuming a generator that is not sent values with an argument', 'let g = gen(): Num { yield 1 }; match g() { Done => 0; Yielded { next } => { next(5); 1 } }', `\
Line 1, col 83:
> 1 | let g = gen(): Num { yield 1 }; match g() { Done => 0; Yielded { next } => { next(5); 1 } }
                                                                                        ^

Expecting Void found Num`)

testCompileError('Resuming a generator with an argument of the wrong type', 'let g = gen(): Step<Num, Num> { let _ = yield 1 }; match g() { Done => 0; Yielded { next } => { next("a"); 1 } }', `\
Line 1, col 102:
> 1 | let g = gen(): Step<Num, Num> { let _ = yield 1 }; match g() { Done => 0; Yielded { next } => { next("a"); 1 } }
                                                                                                           ^~~

Expecting Num found Str`)

testCompileError('Passing an argument to a generator without parameters', 'let g = gen(): Num { yield 1 }; g(5)', `\
Line 1, col 33:
> 1 | let g = gen(): Num { yield 1 }; g(5)
                                      ^~~~

Function with 0 parameters passed 1 arguments`)

testCompileError('Function body type mismatch', 'fn(): Num { "a" }', `\
Line 1, col 1:
> 1 | fn(): Num { "a" }
      ^~~~~~~~~~~~~~~~~

Type of function body does not match function return type`)

testCompileError('Variant member default of the wrong type', 'enum E { A { x: Num = "a" } }', `\
Line 1, col 23:
> 1 | enum E { A { x: Num = "a" } }
                            ^~~

Default of member \`x' does not match its type`)

testCompileError('Super-trait that is not a user trait', 'trait T: Num { f: fn(self): Num }', `\
Line 1, col 10:
> 1 | trait T: Num { f: fn(self): Num }
               ^~~

Num is not a user-defined trait`)

testCompileError('Duplicate method in trait', 'trait T { f: fn(self): Num; f: fn(self): Num }', `\
Line 1, col 29:
> 1 | trait T { f: fn(self): Num; f: fn(self): Num }
                                  ^

Duplicate method \`f' in trait T`)

testCompileError('Impl for an unknown type', 'impl Foo { f: fn(self) { 1 } }', `\
Line 1, col 6:
> 1 | impl Foo { f: fn(self) { 1 } }
           ^~~

Bad type \`Foo'`)

testCompileError('Duplicate method in impl', 'struct P { x: Num }; impl P { f: fn(self) { 1 }; f: fn(self) { 2 } }', `\
Line 1, col 50:
> 1 | struct P { x: Num }; impl P { f: fn(self) { 1 }; f: fn(self) { 2 } }
                                                       ^

Duplicate method \`f' in impl`)

testCompileError('Duplicate method in two impls', 'struct P { x: Num }; impl P { f: fn(self) { 1 } }; impl P { f: fn(self) { 2 } }', `\
Line 1, col 61:
> 1 | struct P { x: Num }; impl P { f: fn(self) { 1 } }; impl P { f: fn(self) { 2 } }
                                                                  ^

Duplicate method \`f' for struct P`)

testCompileError('Trait implemented twice', 'trait T { f: fn(self): Num }; struct P { x: Num }; impl T for P { f: fn(self): Num { 1 } }; impl T for P { f: fn(self): Num { 1 } }', `\
Line 1, col 98:
> 1 | trait T { f: fn(self): Num }; struct P { x: Num }; impl T for P { f: fn(self): Num { 1 } }; impl T for P { f: fn(self): Num { 1 } }
                                                                                                       ^

Struct P already implements T`)

testCompileError('Variant literal of a type parameter', 'fn<T>(x: T) { T.A {} }', `\
Line 1, col 15:
> 1 | fn<T>(x: T) { T.A {} }
                    ^

T is not an enum`)

testCompileError('Variant literal of a struct', 'struct P { x: Num }; P.A {}', `\
Line 1, col 22:
> 1 | struct P { x: Num }; P.A {}
                           ^

P is not an enum`)

testCompileError('Variant literal of an unknown variant', 'enum E { A { x: Num } }; E.B { x = 1 }', `\
Line 1, col 28:
> 1 | enum E { A { x: Num } }; E.B { x = 1 }
                                 ^

Enum E has no variant \`B'`)

testCompileError('Qualified pattern of a struct', 'struct P { x: Num }; let f = fn(p: P) { match p { P.A => 1 } }', `\
Line 1, col 51:
> 1 | struct P { x: Num }; let f = fn(p: P) { match p { P.A => 1 } }
                                                        ^

P is not an enum`)

testCompileError('Qualified pattern of an unknown enum', 'enum E { A; B }; let f = fn(e: E) { match e { Foo.A => 1; else => 2 } }', `\
Line 1, col 47:
> 1 | enum E { A; B }; let f = fn(e: E) { match e { Foo.A => 1; else => 2 } }
                                                    ^~~

Foo is not an enum`)

test('A step of a generator can be resumed more than once', async (t) => {
  const exp = compile('let g = gen(): Num { var i = 0; loop { i := i + 1; yield i } }; match g() { Done => g(); Yielded { next } => { let _ = next(); next() } }')
  const step = await runWasm(arkToWasm(exp)) as ArkStruct
  t.is((step.get('value') as ArkNumberVal).val, 2n)
})

// Cases that nothing above covers.

testCompileError('Method of a function', 'let f = fn(x: Num) { x }; f.foo()', `\
Line 1, col 27:
> 1 | let f = fn(x: Num) { x }; f.foo()
                                ^~~~~~~

Invalid method invocation`)

testRelaxedCompileError('Bare variant given for Any, with several candidates', 'enum E { A; B }; enum F { A; C }; let f = fn(e: Any): Num { 3 }; f(A)', `\
Line 1, col 68:
> 1 | enum E { A; B }; enum F { A; C }; let f = fn(e: Any): Num { 3 }; f(A)
                                                                         ^

Cannot tell which enum \`A' belongs to; qualify it, as in E.A`)

testCompileError('Bare unit variant given members', 'enum E { A; B {x: Num} }; let f = fn(e: E): Num { 3 }; f(A {x = 1})', `\
Line 1, col 58:
> 1 | enum E { A; B {x: Num} }; let f = fn(e: E): Num { 3 }; f(A {x = 1})
                                                               ^~~~~~~~~

Variant E.A has no members: write A`)

testCompileError('Bare variant not given members', 'enum E { A; B {x: Num} }; let f = fn(e: E): Num { 3 }; f(B)', `\
Line 1, col 58:
> 1 | enum E { A; B {x: Num} }; let f = fn(e: E): Num { 3 }; f(B)
                                                               ^

Variant E.B has members: write B {…}`)

testCompileError('Bare variant with a member of the wrong type', 'enum E { A; B {x: Num} }; let f = fn(e: E): Num { 3 }; f(B {x = "a"})', `\
Line 1, col 65:
> 1 | enum E { A; B {x: Num} }; let f = fn(e: E): Num { 3 }; f(B {x = "a"})
                                                                      ^~~

Member \`x' of variant E.B should be Num, but is Str`)

testCompileError('Bare variant with a member that it does not have', 'enum E { A; B {x: Num} }; let f = fn(e: E): Num { 3 }; f(B {q = 1})', `\
Line 1, col 65:
> 1 | enum E { A; B {x: Num} }; let f = fn(e: E): Num { 3 }; f(B {q = 1})
                                                                      ^

Variant E.B has no member \`q'

Line 1, col 58:
> 1 | enum E { A; B {x: Num} }; let f = fn(e: E): Num { 3 }; f(B {q = 1})
                                                               ^~~~~~~~~

Missing member of variant E.B: \`x'`)

testCompileError('Argument that is an instance of the wrong generic type', 'let g = fn(o: Option<Num>): Num { 3 }; let h = fn(r: Result<Num, Str>): Num { g(r) }', `\
Line 1, col 81:
> 1 | let g = fn(o: Option<Num>): Num { 3 }; let h = fn(r: Result<Num, Str>): Num { g(r) }
                                                                                      ^

Expecting Option<Num> found Result<Num, Str>`)

testCompileError('Type parameter that cannot be inferred', 'trait T { f: fn(): Num }; let g = fn<U: T>(): Num { U.f() }; g()', `\
Line 1, col 62:
> 1 | trait T { f: fn(): Num }; let g = fn<U: T>(): Num { U.f() }; g()
                                                                   ^

Cannot infer the type parameter U, whose functions are used: if it is meant to vary, the enclosing function needs a type parameter for it, with the same bound`)

testRelaxedCompileError('Type parameter of Any whose functions are used', 'trait T { f: fn(): Num }; let g = fn<U: T>(x: U): Num { U.f() }; let h = fn(a: Any): Num { g(a) }', `\
Line 1, col 92:
> 1 | trait T { f: fn(): Num }; let g = fn<U: T>(x: U): Num { U.f() }; let h = fn(a: Any): Num { g(a) }
                                                                                                 ^

Cannot infer the type parameter U, whose functions are used: if it is meant to vary, the enclosing function needs a type parameter for it, with the same bound`)

testCompileError('Type parameter whose functions are not available', 'trait T { f: fn(): Num }; let g = fn<U: T>(x: U): Num { U.f() }; struct B<V: T> { x: V }; impl<V: T> B<V> { m: fn(self): Num { g(self.x) } }', `\
Line 1, col 128:
> 1 | trait T { f: fn(): Num }; let g = fn<U: T>(x: U): Num { U.f() }; struct B<V: T> { x: V }; impl<V: T> B<V> { m: fn(self): Num { g(self.x) } }
                                                                                                                                     ^

The functions of V are not available here, but are needed for the type parameter U`)

testCompileError('Variable with the name of a struct', 'struct S { a: Num }; let S = {"a": 1}; S.size()', `\
Line 1, col 40:
> 1 | struct S { a: Num }; let S = {"a": 1}; S.size()
                                             ^~~~~~~~

Invalid method \`size'`)

testCompileError('Variable with the name of an enum', 'enum E { A }; let E = {"a": 1}; E.size()', `\
Line 1, col 33:
> 1 | enum E { A }; let E = {"a": 1}; E.size()
                                      ^~~~~~~~

Invalid method \`size'`)

testCompileError('Property of a variable with the name of an enum', 'enum E { A }; let E = {"a": 1}; E.foo', `\
Line 1, col 33:
> 1 | enum E { A }; let E = {"a": 1}; E.foo
                                      ^~~~~

Expression has type Any, but Any is only allowed in relaxed mode`, true)

testCompileError('Property of a variable with the name of a type parameter', 'trait T { f: fn(): Num }; let h = fn<U: T>(x: U): Num { let U = {"a": 1}; U.foo }', `\
Line 1, col 75:
> 1 | trait T { f: fn(): Num }; let h = fn<U: T>(x: U): Num { let U = {"a": 1}; U.foo }
                                                                                ^~~~~

Expression has type Any, but Any is only allowed in relaxed mode`, true)

testCompileError('Property of a built-in type', 'Any.foo', `\
Line 1, col 1:
> 1 | Any.foo
      ^~~

Undefined symbol Any`)

testCompileError('Impl for Any', 'impl Any { foo: fn(self): Num { 3 } }', `\
Line 1, col 6:
> 1 | impl Any { foo: fn(self): Num { 3 } }
           ^~~

Only structs, enums and some built-in types may have impls, not Any`)

testCompileError('Missing methods', 'trait T { a: fn(self): Num; b: fn(self): Num }; struct S { x: Num }; impl T for S {}', `\
Line 1, col 70:
> 1 | trait T { a: fn(self): Num; b: fn(self): Num }; struct S { x: Num }; impl T for S {}
                                                                           ^~~~~~~~~~~~~~~

Missing methods of trait T: \`a', \`b'`)

testCompileError('Missing members', 'struct S { x: Num; y: Num }; S {}', `\
Line 1, col 30:
> 1 | struct S { x: Num; y: Num }; S {}
                                   ^~~~

Missing members of struct S: \`x', \`y'`)

testCompileError('Literal of an enum with no variants', 'enum E { }; E {x = 1}', `\
Line 1, col 13:
> 1 | enum E { }; E {x = 1}
                  ^

E is an enum: use one of its variants, as in E.V {…}`)

testCompileError('Uncovered variants', 'enum E { A; B; C }; let f = fn(e: E): Num { match e { A => 1 } }', `\
Line 1, col 45:
> 1 | enum E { A; B; C }; let f = fn(e: E): Num { match e { A => 1 } }
                                                  ^~~~~~~~~~~~~~~~~~

\`match' does not cover variants E.B, E.C: add arms for them, or an \`else' arm`, true)

testCompileError('Member that several variants have', 'enum E { A {x: Num}; B {x: Num}; C }; let f = fn(e: E): Num { e.x }', `\
Line 1, col 63:
> 1 | enum E { A {x: Num}; B {x: Num}; C }; let f = fn(e: E): Num { e.x }
                                                                    ^~~

Invalid property \`x': only E.A and E.B have it, so use \`match', or test the value with \`is' first`)

testCompileError('Wrong number of type arguments for Map', 'let f = fn(g: Map<Num>) { 3 }', `\
Line 1, col 18:
> 1 | let f = fn(g: Map<Num>) { 3 }
                       ^~~~~

Map takes 2 type arguments, but was given 1`)

testRelaxedCompileError('Function expected', 'let g = fn(h: Fn): Any { h(1) }; g(3)', `\
Line 1, col 36:
> 1 | let g = fn(h: Fn): Any { h(1) }; g(3)
                                         ^

Expecting fn(...): Any found Num`)

testCompileError('Property whose inferred type is wrong', 'struct S { g: Num }; let h = fn(a, b: Str): Str { b }; let f = fn(x) { h(x, x.g) }', `\
Line 1, col 77:
> 1 | struct S { g: Num }; let h = fn(a, b: Str): Str { b }; let f = fn(x) { h(x, x.g) }
                                                                                  ^~~

Expecting Str found Num`)

testCompileError('Name declared by a later use', 'struct S { a: Num }; impl S { f: fn(self): Num { Buffer; 3 } }; use js.Buffer', `\
Line 1, col 50:
> 1 | struct S { a: Num }; impl S { f: fn(self): Num { Buffer; 3 } }; use js.Buffer
                                                       ^~~~~~

\`Buffer' is not available here: it is declared later in the block`)

testCompileError('Function whose hidden argument has an impl that comes later', 'trait B { b: fn(): Num }; trait A: B { a: fn(): Num }; let g = fn<U: A>(x: U): Num { U.a() }; struct S { m: Num }; impl A for S { a: fn() { 3 } }; let r = g(S {m = 1}); impl B for S { b: fn() { 3 } }; r', `\
Line 1, col 156:
> 1 | trait B { b: fn(): Num }; trait A: B { a: fn(): Num }; let g = fn<U: A>(x: U): Num { U.a() }; struct S { m: Num }; impl A for S { a: fn() { 3 } }; let r = g(S {m = 1}); impl B for S { b: fn() { 3 } }; r
                                                                                                                                                                 ^

S does not implement B here: its impl can only be used after it, in the same block`)

testCompileError('Type parameter for an argument that never returns', 'trait A { a: fn(): Num }; let g = fn<U: A>(x: U): Num { U.a() }; impl A for Num { a: fn() { 3 } }; g(loop { })', `\
Line 1, col 100:
> 1 | trait A { a: fn(): Num }; let g = fn<U: A>(x: U): Num { U.a() }; impl A for Num { a: fn() { 3 } }; g(loop { })
                                                                                                         ^

Cannot infer the type parameter U, whose functions are used: if it is meant to vary, the enclosing function needs a type parameter for it, with the same bound`)

testCompileError('Trait used as a value', 'trait A { a: fn(): Num }; A.b', `\
Line 1, col 27:
> 1 | trait A { a: fn(): Num }; A.b
                                ^

Undefined symbol A`)

testCompileError('Built-in type used as a value', 'struct S { a: Num }; Any.foo', `\
Line 1, col 22:
> 1 | struct S { a: Num }; Any.foo
                           ^~~

Undefined symbol Any`)

testGroup('Less common programs', [
  ['let f = fn(o: Option<Num>): Num { match o { Some {value} => { return value }; None => { return 0 } } }; f(Some {value = 3})', 3, ArkNumberTraitType],
  ['trait T { f: fn(): Num }; impl T for Num { f: fn() { 3 } }; let g = (fn<U: T>(x: U): Num { U.f() }); g(3)', 3, ArkNumberTraitType],
  ['let f = fn<U>(): Num { 3 }; f()', 3, ArkNumberTraitType],
  ['let h = fn(x) { return x; x }; h(3)', 3, ArkNumberTraitType],
  ['let g = gen(): Num { let y = 3; let k = fn(): Num { let m = fn(): Num { y }; m() }; yield k() }; match g() { Yielded {value} => value; Done => 0 }', 3, ArkNumberTraitType],
  ['let r = fn(r: Result<Num, Str>): Num { r.unwrapOr(7) }; r(Ok {value = 1}) + r(Err {error = "a"})', 8, ArkNumberTraitType],
  ['let f = fn(g: Gen, u: Num) { u }; 1', 1, ArkNumberTraitType],
])

testRelaxedGroup('Less common programs in relaxed mode', [
  ['let f = fn(x) { x(x) }; 1', 1, ArkNumberTraitType],
  ['let f = fn(x) { [x, [x]] }; 1', 1, ArkNumberTraitType],
  ['enum E { A; B {x: Num} }; let f = fn(e: Any): Num { 3 }; f(A) + f(B {x = 2})', 6, ArkNumberTraitType],
  ['trait T { f: fn(self): Num }; impl T for Num { f: fn(self) { 3 } }; let g = fn<U: T>(x: U): Num { x.f() }; let h = fn(a: Any): Num { g(a) }; h(1)', 3, ArkNumberTraitType],
  ['let f = fn(a: Any) { [1, 2, 3].slice(a, a) }; f(void)', [1, 2, 3], ArkListTraitType],
  ['let f = fn(x: Unknown): Num { 3 }; 1', 1, ArkNumberTraitType],
  ['let f = fn(g: Any): Num { g(1, 2, 3) }; f(fn(a: Num): Num { a })', 1, ArkNumberTraitType],
])

const annotationShapes = 'trait Shape { area: fn(self): Num }; struct Sq { s: Num }; impl Shape for Sq { area: fn(self) { self.s * self.s } }; struct Rect { w: Num; h: Num }; impl Shape for Rect { area: fn(self) { self.w * self.h } }; '

testGroup('Type annotations', [
  ['let x: Num = 1; x', 1, ArkNumberTraitType],
  ['var x: Num = 1; x := 2; x', 2, ArkNumberTraitType],
  ['let a: Num = 1 and let b: Str = "x"; b', 'x', ArkStringTraitType],
  ['(1 + 2: Num) * 2', 6, ArkNumberTraitType],
  ['let f = fn(o: Option<Num>): Num { o.unwrapOr(4) }; f((None: Option<Num>))', 4, ArkNumberTraitType],
  ['let m = {(1: Num): ("a": Str)}; m.get(1).unwrapOr("b")', 'a', ArkStringTraitType],
  ['let xs: List<Num> = []; xs.len()', 0, ArkNumberTraitType],
  ['let xs = ([]: List<Num>); xs.len()', 0, ArkNumberTraitType],
  // Missing type arguments are inferred.
  ['let xs: List = [1, 2]; xs.get(1)', 2, ArkNumberTraitType],
  ['let o: Option<Num> = None; o.unwrapOr(5)', 5, ArkNumberTraitType],
  ['let o: Option<Num> = Some {value = 1}; if o is Some { o.value } else { 0 }', 1, ArkNumberTraitType],
  [`${annotationShapes}var s: Shape = Sq {s = 2}; let a = s.area(); s := Rect {w = 2; h = 3}; a + s.area()`, 10, ArkNumberTraitType],
  [`${annotationShapes}var s = (Sq {s = 2}: Shape); s := Rect {w = 2; h = 3}; s.area()`, 6, ArkNumberTraitType],
  [`${annotationShapes}let l: List<Shape> = [Sq {s = 2}, Rect {w = 2; h = 3}]; l.get(0).area() + l.get(1).area()`, 10, ArkNumberTraitType],
  // An annotation gives the types that a function leaves out.
  ['let add: fn(a: Num, b: Num): Num = fn(a, b) { a + b }; add(1, 2)', 3, ArkNumberTraitType],
  ['let fact: fn(n: Num): Num = fn(n) { if n == 0 {1} else {n * fact(n - 1)} }; fact(4)', 24, ArkNumberTraitType],
  [`${annotationShapes}let mk: fn(): Shape = fn() { Sq {s = 3} }; mk().area()`, 9, ArkNumberTraitType],
  ['let g: gen(n: Num): Num = gen(n) { yield n; yield n + 1 }; var t = 0; for i in g(1) { t := t + i }; t', 3, ArkNumberTraitType],
  // An annotated variable has one instance of a generic function's type.
  ['let id: fn(x: Num): Num = fn<T>(x: T): T { x }; id(3)', 3, ArkNumberTraitType],
  ['let a: fn(x: Num): Num = fn(x) { b(x) } and let b = fn<T>(x: T): T { x }; a(1)', 1, ArkNumberTraitType],
  ['trait New { new: fn(): Self }; struct S { n: Num }; impl New for S { new: fn() { S {n = 1} } }; let f: fn(x: S): S = fn<T: New>(x: T): T { T.new() }; f(S {n = 4}).n', 1, ArkNumberTraitType],
  ['let f = fn<T>(x: T): T { let y: T = x; y }; f("a")', 'a', ArkStringTraitType],
])

testRelaxedGroup('Type annotations in relaxed mode', [
  ['let x: Any = 1; x', 1, ArkAnyType],
])

testCompileError('Value that does not match its annotation', 'let x: Str = 1; x', `\
Line 1, col 14:
> 1 | let x: Str = 1; x
                   ^

Expecting Str found Num`)

testCompileError('Annotated expression of the wrong type', '(1: Str)', `\
Line 1, col 2:
> 1 | (1: Str)
       ^

Expecting Str found Num`)

testCompileError('Annotated function used at another type', 'let id: fn(x: Num): Num = fn<T>(x: T): T { x }; id("a")', `\
Line 1, col 52:
> 1 | let id: fn(x: Num): Num = fn<T>(x: T): T { x }; id("a")
                                                         ^~~

Expecting Num found Str`)

testCompileError('Annotation with an unknown type', 'let x: Bad = 1; x', `\
Line 1, col 8:
> 1 | let x: Bad = 1; x
             ^~~

Bad type \`Bad'`)

testCompileError('Assignment to an annotated expression', 'var x = 1; (x: Num) := 2', `\
Line 1, col 12:
> 1 | var x = 1; (x: Num) := 2
                 ^~~~~~~~

Bad lvalue`)

testCompileError('Annotation with type parameters', 'let id: fn<T>(x: T): T = fn(x) { x }; id(1)', `\
Line 1, col 9:
> 1 | let id: fn<T>(x: T): T = fn(x) { x }; id(1)
              ^~~~~~~~~~~~~~

The type of a variable or expression cannot have type parameters: give them to the function itself, as in \`fn<T>(x: T): T {…}'`)

testCompileError('Function type with an unnamed parameter', 'let f = fn(g: fn(Num): Num) { g(1) }; 1', `\
Line 1, col 18:
> 1 | let f = fn(g: fn(Num): Num) { g(1) }; 1
                       ^~~

A parameter in a function type must have a name and a type, as in \`x: Num'`)

testCompileError('Function type with unnamed parameters', 'let f = fn(g: fn(Num, Num): Num) { g(1, 2) }; 1', `\
Line 1, col 18:
> 1 | let f = fn(g: fn(Num, Num): Num) { g(1, 2) }; 1
                       ^~~

A parameter in a function type must have a name and a type, as in \`x: Num'

Line 1, col 23:
> 1 | let f = fn(g: fn(Num, Num): Num) { g(1, 2) }; 1
                            ^~~

A parameter in a function type must have a name and a type, as in \`x: Num'`)

testGroup('Type aliases', [
  ['typealias A = Num; let x: A = 1; x', 1, ArkNumberTraitType],
  // An alias can be used before it is declared, and may use another.
  ['let x: B = [1]; typealias B = List<A>; typealias A = Num; x.get(0)', 1, ArkNumberTraitType],
  ['typealias F = fn(x: Num): Num; let f: F = fn(x) { x + 1 }; let g: fn(x: Num): Num = f; g(1)', 2, ArkNumberTraitType],
  // Type arguments that are not given are inferred separately for each use.
  ['typealias T<V> = List<V>; let a: T = [1]; let b: T = ["a"]; a.get(0) + b.len()', 2, ArkNumberTraitType],
  ['typealias L = List; let a: L = [1]; let b: L = ["a"]; a.get(0) + b.len()', 2, ArkNumberTraitType],
  // An alias may stand for one of its type arguments.
  ['typealias I<T> = T; let x: I<List<Num>> = [1]; x.get(0)', 1, ArkNumberTraitType],
  // Aliases in inner blocks may use type parameters, and hide other types.
  ['let f = fn<T>(x: T): List<T> { typealias L = List<T>; let l: L = [x]; l }; f(1).get(0)', 1, ArkNumberTraitType],
  ['typealias A = Num; { typealias A = Str; let x: A = "a"; x.len() }', 1, ArkNumberTraitType],
  ['struct P { x: Num }; typealias Q = P; { typealias P = Num; let y: P = 1; Q {x = y}.x }', 1, ArkNumberTraitType],
  // `type' is not a keyword.
  ['struct S { type: Num }; let type = S {type = 1}; type.type', 1, ArkNumberTraitType],
  // A block that ends with an alias has no value.
  ['typealias A = Num', undefined, ArkVoidTraitType],
  ['let _ = 1; { typealias A = Num }', undefined, ArkVoidTraitType],
])

testGroup('Type aliases in expressions', [
  ['struct Point { x: Num }; impl Point { new: fn(x: Num): Point { Point {x = x} } }; typealias P = Point; P.new(1).x + P {x = 2}.x', 3, ArkNumberTraitType],
  ['struct Box<T> { v: T }; impl<T> Box<T> { new: fn(v: T): Box<T> { Box {v = v} } }; typealias NumBox = Box<Num>; typealias B<T> = Box<T>; NumBox.new(1).v + NumBox {v = 2}.v + B<Num>.new(3).v + B.new(4).v', 10, ArkNumberTraitType],
  ['typealias O = Option<Num>; let f = fn(o: O): Num { match o { O.Some {value} => value; O.None => 0 } }; f(O.Some {value = 1}) + f(O.None)', 1, ArkNumberTraitType],
  ['typealias O = Option<Num>; let o = O.None; o is O.None', true, ArkBooleanTraitType],
  ['typealias O = Option; let o: Option<Num> = O.None; (O.None: Option<Num>) == o', true, ArkBooleanTraitType],
])

testGroup('Type aliases of traits', [
  ['trait Shape { area: fn(self): Num }; typealias S = Shape; struct Sq { s: Num }; impl S for Sq { area: fn(self) { self.s * self.s } }; let f = fn<T: S>(x: T): Num { x.area() }; let v: S = Sq {s = 2}; f(Sq {s = 3}) + v.area()', 13, ArkNumberTraitType],
  // Associated functions of a type parameter whose bound is an alias.
  ['trait Named { name: fn(): Str }; typealias N = Named; struct P { x: Num }; impl Named for P { name: fn(): Str { "P" } }; let f = fn<T: N>(_x: T): Str { typealias U = T; U.name() }; f(P {x = 1})', 'P', ArkStringTraitType],
  // A trait that uses Self may be named by an alias in a bound.
  ['trait Less { less: fn(self, other: Self): Bool }; typealias L = Less; struct P { x: Num }; impl L for P { less: fn(self, other) { self.x < other.x } }; let f = fn<T: L>(x: T, y: T): Bool { x.less(y) }; f(P {x = 1}, P {x = 2})', true, ArkBooleanTraitType],
])

testGroup('Bound that is an instance of a trait declared later', [
  ['struct A<T: Get<Num>> { x: T }; trait Get<X> { get: fn(self): X }; struct B { n: Num }; impl Get<Num> for B { get: fn(self) { self.n } }; A {x = B {n = 1}}.x.n', 1, ArkNumberTraitType],
])

testCompileError('Value that does not match an alias', 'typealias Handler = fn(req: Str): Bool; let h: Handler = 3; h', `\
Line 1, col 58:
> 1 | typealias Handler = fn(req: Str): Bool; let h: Handler = 3; h
                                                               ^

Expecting Handler (fn(req: Str): Bool) found Num`)

testCompileError('Value that does not match an alias with type arguments', 'typealias Table<V> = Map<Str, List<V>>; let t: Table<Num> = {"a": ["x"]}; t', `\
Line 1, col 61:
> 1 | typealias Table<V> = Map<Str, List<V>>; let t: Table<Num> = {"a": ["x"]}; t
                                                                  ^~~~~~~~~~~~

Expecting Table<Num> (Map<Str, List<Num>>) found Map<Str, List<Str>>`)

testCompileError('Alias inside another type in an error message', 'typealias Handler = fn(req: Str): Bool; let l: List<Handler> = [3]; l', `\
Line 1, col 64:
> 1 | typealias Handler = fn(req: Str): Bool; let l: List<Handler> = [3]; l
                                                                     ^~~

Expecting List<Handler> found List<Num>`)

testCompileError('Type alias that refers to itself', 'typealias A = List<A>; 1', `\
Line 1, col 20:
> 1 | typealias A = List<A>; 1
                         ^

Type alias A refers to itself`)

testCompileError('Type aliases that refer to each other', 'typealias A = List<B>; typealias B = Option<A>; 1', `\
Line 1, col 45:
> 1 | typealias A = List<B>; typealias B = Option<A>; 1
                                                  ^

Type alias A refers to itself`)

testCompileError('Type alias of an unknown type', 'typealias A = Bad; 1', `\
Line 1, col 15:
> 1 | typealias A = Bad; 1
                    ^~~

Bad type \`Bad'`)

testCompileError('Type alias of Any', 'typealias A = List<Any>; 1', `\
Line 1, col 20:
> 1 | typealias A = List<Any>; 1
                         ^~~

Any is only allowed in relaxed mode`, true)

testCompileError('Duplicate type alias', 'struct A { x: Num }; typealias A = Num; 1', `\
Line 1, col 32:
> 1 | struct A { x: Num }; typealias A = Num; 1
                                     ^

Duplicate type alias A in block`)

testCompileError('Type alias with too many type arguments', 'typealias A<T> = List<T>; let x: A<Num, Str> = [1]; x', `\
Line 1, col 35:
> 1 | typealias A<T> = List<T>; let x: A<Num, Str> = [1]; x
                                        ^~~~~~~~~~

A takes 1 type argument, but was given 2`)

testCompileError('Type alias that takes no type arguments', 'typealias A = Num; let x: A<Num> = 1; x', `\
Line 1, col 28:
> 1 | typealias A = Num; let x: A<Num> = 1; x
                                 ^~~~~

A does not take type arguments`)

testGroup('Type aliases with bounds', [
  ['trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct Yes { x: Num }; impl Show for Yes { show: fn(self) { "yes" } }; typealias A<T: Show> = Box<T>; let f = fn<T: Show>(a: A<T>): Str { a.v.show() }; f(A<Yes> {v = Yes {x = 1}})', 'yes', ArkStringTraitType],
  // The type arguments may be left out.
  ['trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct Yes { x: Num }; impl Show for Yes { show: fn(self) { "yes" } }; typealias A<T: Show> = Box<T>; let a: A = Box {v = Yes {x = 1}}; a.v.show()', 'yes', ArkStringTraitType],
  // A bound that the type does not need.
  ['trait Show { show: fn(self): Str }; struct Yes { x: Num }; impl Show for Yes { show: fn(self) { "yes" } }; typealias A<T: Show> = List<T>; let l: A = [Yes {x = 1}]; l.get(0).show()', 'yes', ArkStringTraitType],
  // A bound may refer to an earlier type parameter.
  ['trait Get<T> { get: fn(self): T }; struct G { x: Num }; impl Get<Num> for G { get: fn(self) { self.x } }; typealias P<T, U: Get<T>> = Map<T, U>; let m: P<Num, G> = {1: G {x = 2}}; m.get(1).unwrapOr(G {x = 3}).get()', 2, ArkNumberTraitType],
])

testCompileError('Type alias of a type that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A = Box<Num>; 1', `\
Line 1, col 81:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A = Box<Num>; 1
                                                                                      ^~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type alias without the bound that its type needs', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A<T> = Box<T>; 1', `\
Line 1, col 84:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A<T> = Box<T>; 1
                                                                                         ^~~~~~

T does not implement Show, the bound of T`)

testCompileError('Type alias whose type argument does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A<T: Show> = Box<T>; fn(b: A<Num>): Num { 1 }', `\
Line 1, col 104:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A<T: Show> = Box<T>; fn(b: A<Num>): Num { 1 }
                                                                                                             ^~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type alias with a bound that its type does not need', 'trait Show { show: fn(self): Str }; typealias A<T: Show> = List<T>; let l: A<Num> = [1]; 1', `\
Line 1, col 76:
> 1 | trait Show { show: fn(self): Str }; typealias A<T: Show> = List<T>; let l: A<Num> = [1]; 1
                                                                                 ^~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type alias with a bound whose type argument is inferred', 'trait Show { show: fn(self): Str }; typealias A<T: Show> = List<T>; let l: A = [1]; 1', `\
Line 1, col 80:
> 1 | trait Show { show: fn(self): Str }; typealias A<T: Show> = List<T>; let l: A = [1]; 1
                                                                                     ^~~

Num does not implement Show, the bound of T`)

testCompileError('Type alias of a type alias with a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A<T: Show> = Box<T>; typealias C<T> = List<A<T>>; 1', `\
Line 1, col 120:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A<T: Show> = Box<T>; typealias C<T> = List<A<T>>; 1
                                                                                                                             ^~~~

T does not implement Show, the bound of T`)

testCompileError('Type alias in an expression that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A<T: Show> = Box<T>; A<Num> {v = 1}; 1', `\
Line 1, col 98:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; typealias A<T: Show> = Box<T>; A<Num> {v = 1}; 1
                                                                                                       ^~~~~~~~~~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Function of a type alias that does not satisfy a bound', 'trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct S<T> { l: List<T> }; impl<T> S<T> { new: fn(): Self { S {l = []} } }; typealias A<T: Show> = S<Box<T>>; A<Num>.new(); 1', `\
Line 1, col 178:
> 1 | trait Show { show: fn(self): Str }; struct Box<T: Show> { v: T }; struct S<T> { l: List<T> }; impl<T> S<T> { new: fn(): Self { S {l = []} } }; typealias A<T: Show> = S<Box<T>>; A<Num>.new(); 1
                                                                                                                                                                                       ^~~~~~

Num does not implement Show, the bound of T`)

testCompileError('Type alias of a generic function type', 'typealias Id = fn<T>(x: T): T; let id: Id = fn<T>(x: T): T { x }; id(1)', `\
Line 1, col 40:
> 1 | typealias Id = fn<T>(x: T): T; let id: Id = fn<T>(x: T): T { x }; id(1)
                                             ^~

The type of a variable or expression cannot have type parameters: give them to the function itself, as in \`fn<T>(x: T): T {…}'`)

testCompileError('Impl for a type alias', 'struct Point { x: Num }; typealias P = Point; impl P { get: fn(self): Num { self.x } }; 1', `\
Line 1, col 52:
> 1 | struct Point { x: Num }; typealias P = Point; impl P { get: fn(self): Num { self.x } }; 1
                                                         ^

An impl cannot be for a type alias: write it for the type that P stands for`)

testCompileError('Type alias used outside its block', '{ typealias A = Num; 1 }; let x: A = 1; x', `\
Line 1, col 34:
> 1 | { typealias A = Num; 1 }; let x: A = 1; x
                                       ^

Bad type \`A'`)

testCompileError('Type alias of a struct that is hidden', 'struct Point { x: Num }; typealias P = Point; { struct Point { x: Num }; P {x = 1}.x }', `\
Line 1, col 74:
> 1 | struct Point { x: Num }; typealias P = Point; { struct Point { x: Num }; P {x = 1}.x }
                                                                               ^

Struct Point cannot be used here: it is hidden by another type named Point`)

testCompileError('Function of a type alias of a struct that is hidden', 'struct Point { x: Num }; impl Point { new: fn(x: Num): Point { Point {x = x} } }; typealias P = Point; { struct Point { x: Num }; P.new(1).x }', `\
Line 1, col 131:
> 1 | struct Point { x: Num }; impl Point { new: fn(x: Num): Point { Point {x = x} } }; typealias P = Point; { struct Point { x: Num }; P.new(1).x }
                                                                                                                                        ^

Struct Point cannot be used here: it is hidden by another type named Point`)

testCompileError('Type alias of a trait that uses Self', 'trait Less { less: fn(self, other: Self): Bool }; typealias L = Less; let f = fn(x: L): Num { 1 }; 1', `\
Line 1, col 85:
> 1 | trait Less { less: fn(self, other: Self): Bool }; typealias L = Less; let f = fn(x: L): Num { 1 }; 1
                                                                                          ^

Trait Less cannot be used as a type, as its method \`less' uses Self; use a type parameter bounded by it, as in fn<T: Less>(x: T)`)

testCompileError('Function of a struct instance named by an alias', 'struct Box<T> { v: T }; impl<T> Box<T> { new: fn(v: T): Box<T> { Box {v = v} } }; typealias NumBox = Box<Num>; NumBox.new("a")', `\
Line 1, col 123:
> 1 | struct Box<T> { v: T }; impl<T> Box<T> { new: fn(v: T): Box<T> { Box {v = v} } }; typealias NumBox = Box<Num>; NumBox.new("a")
                                                                                                                                ^~~

Expecting Num found Str`)

test('typealias used as a name', (t) => {
  t.throws(() => compile('let typealias = 1; typealias'), {message: /Expected an identifier/v})
})

// Test that the statement `statement', whose last use in `source' is followed by
// `;' or ` }', is an error because it discards a value of type `type', but only
// in strict mode.
function testDiscarded(title: string, source: string, statement: string, type: string) {
  const index = Math.max(...[';', ' }'].map((end) => source.lastIndexOf(statement + end)))
  testCompileError(`Discarded value: ${title}`, source, `\
Line 1, col ${index + 1}:
> 1 | ${source}
      ${' '.repeat(index)}^${'~'.repeat(statement.length - 1)}

This statement discards a value of type ${type}: use \`let _ = ...' to discard it`, true)
}

testDiscarded('literal', '1; void', '1', 'Num')
testDiscarded('call', 'let f = fn(): Num { 1 }; f(); 2', 'f()', 'Num')
testDiscarded('end of a block', 'let g = fn(): Str { "a" }; { let x = 1; g() }; 2', 'g()', 'Str')
testDiscarded('body of loop', 'let l = [1]; loop { if l.len() == 0 { break }; l.pop() }', 'l.pop()', 'Option<Num>')
testDiscarded('body of for', 'let l = [1]; for i in range(1) { l.pop() }', 'l.pop()', 'Option<Num>')
testDiscarded('body of a generator', 'gen(): Num { yield 1; [1] }', '[1]', 'List<Num>')
testDiscarded('value sent to a generator', 'gen(): Step<Num, Num> { yield 1; void }', 'yield 1', 'Num')
testDiscarded('result of a loop', 'loop { break 1 }; 2', 'loop { break 1 }', 'Num')
testDiscarded('launch', 'launch { 1 }; 2', 'launch { 1 }', 'Operation<Num>')
testDiscarded('type parameter', 'fn<T>(x: T): Num { x; 1 }', 'x', 'T')
testDiscarded('and', 'true and false; 1', 'true and false', 'Bool')

testGroup('Statements', [
  // The value of an `if' or `match' used as a statement is dropped.
  ['let l = [1, 2]; if true { l.pop() }; l', [1], ArkListTraitType],
  ['let l = [1, 2]; if true { l.pop() } else { 3 }; l', [1], ArkListTraitType],
  ['let l = [1, 2]; for i in range(2) { if i == 0 { l.pop() } }; l', [1], ArkListTraitType],
  ['let l = [1, 2]; match l.pop() { Some { value } => value; None => "a" }; l', [1], ArkListTraitType],
  // Values that are discarded explicitly.
  ['let l = [1, 2, 3]; let _ = l.pop(); let _ = l.pop(); l', [1], ArkListTraitType],
  ['let l = [1, 2]; for i in range(1) { let _ = l.pop() }; l', [1], ArkListTraitType],
  // Statements that have no value.
  ['let l = [1]; l.push(2); l.set(0, 3); l', [3, 2], ArkListTraitType],
  ['let m = {1: 2}; m.set(3, 4); m.delete(1); [m.has(1), m.has(3)]', [false, true], ArkListTraitType],
  ['struct P { var x: Num }; let p = P {x = 1}; p.x := 2; p.x', 2, ArkNumberTraitType],
  ['{1: 2}.delete(1)', undefined, ArkVoidTraitType],
  // A function that never returns.
  ['let f = fn(n: Num) { if n == 0 { [1].get(n) }; f(n - 1) }; let g = fn() { f(0); 1 }; 2', 2, ArkNumberTraitType],
])

testCompileError('The value of an assignment is void', 'var x = 1; let y: Num = {x := 2}', `\
Line 1, col 26:
> 1 | var x = 1; let y: Num = {x := 2}
                               ^~~~~~

Expecting Num found Void`)

testRelaxedGroup('Discarded values in relaxed mode', [
  ['1; 2', 2, ArkNumberTraitType],
  ['let f = fn(l: Any): Any { l.push(1); l.set(0, 2) }; f([])', undefined, ArkVoidTraitType],
])
