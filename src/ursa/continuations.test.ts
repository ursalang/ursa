// Tests of delimited continuations.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import test from 'ava'

import {run, testUrsaGroup as testGroup, testUrsaRelaxedGroup as testRelaxedGroup} from '../testutil.js'
import {
  ArkBooleanTraitType, ArkFloatTraitType, ArkListTraitType, ArkNumberTraitType, ArkStringTraitType,
} from '../ark/data.js'
import {type ArkType, ArkAnyType, ArkInstantiatedType} from '../ark/type.js'

const Bool = ArkBooleanTraitType
const Num = ArkNumberTraitType
const Str = ArkStringTraitType
const listOf = (ty: ArkType) => new ArkInstantiatedType(ArkListTraitType, [ty])

// Resume the continuation once for each item of a list, and join the results.
const choose = `let choose = fn<T, A>(p: Prompt<List<T>>, choices: List<A>): A {
  p.shift(fn(k) {
    let results: List<T> = []
    for c in choices.iter() { for r in k(c).iter() { results.push(r) } }
    results
  })
}; `

// The rest of the computation, given as a list of the values that `ask' was
// passed, and its result.
const log = 'let log: List<Num> = []; let ask = fn(p: Prompt<Num>, n: Num): Num { p.shift(fn(k) { log.push(n); k(n * 10) }) }; '

testGroup('Continuations: reset and shift', [
  ['reset(fn(p) { 1 })', 1, Num],
  ['reset(fn(p) { 1 + p.shift(fn(k) { k(k(10)) }) })', 12, Num],
  ['reset(fn(p) { 1 + p.shift(fn(k: fn(x: Num): Num) { 5 }) })', 5, Num],
  ['1 + reset(fn(p: Prompt<Str>) { p.shift(fn(k) { k(1) + k(2) }).toString() }).len()', 3, Num],
  // The value given to the continuation is of any type.
  ['reset(fn(p) { p.shift(fn(k) { k("a") + k("b") }) + "c" })', 'acbc', Str],
  ['reset(fn(p) { if p.shift(fn(k) { k(true) + k(false) }) { 1 } else { 20 } })', 21, Num],
  ['reset(fn(p) { p.shift(fn(k) { k(1.5.toFloat()) }) + 0.5 })', 2, ArkFloatTraitType],
  ['reset(fn(p) { p.shift(fn(k) { let _ = k(void); k(void) }); 3 })', 3, Num],
  ['reset(fn(p) { p.shift(fn(k) { k([1, 2]) }).len() })', 2, Num],
  ['let r = reset; r(fn(p) { p.shift(fn(k) { k(1) + 1 }) })', 2, Num],
  ['var n = 0; reset(fn(p: Prompt<Void>) { let _ = p.shift(fn(k: fn(x: Num): Void) { n := 1; void }); n := 2; void }); n', 1, Num],
  // The body of a `shift' can call `shift' again.
  ['reset(fn(p) { 1 + p.shift(fn(k) { 10 * p.shift(fn(j) { j(k(1)) + 5 }) }) })', 25, Num],
  // The continuation has its own `reset'.
  ['reset(fn(p) { 1 + reset(fn(q) { 10 + q.shift(fn(k) { p.shift(fn(j) { j(k(2)) * 2 }) }) }) })', 26, Num],
  // It can be called after the `reset' has finished, and by another one.
  [`var saved = fn(x: Num): Num { x }
    let first = reset(fn(p) { 1 + p.shift(fn(k) { saved := k; 100 }) })
    [first, saved(1), saved(5), reset(fn(p) { 3 * saved(p.shift(fn(k) { k(1) + k(2) })) })]`, [100, 2, 6, 15], listOf(Num)],
])

testGroup('Continuations: types of number', [
  // Variables with each representation are kept.
  [`let f = fn(p: Prompt<List<Num>>): List<Num> {
      let a: Int8 = 100; let b: UInt64 = 18446744073709551615; let c: Float32 = 0.5; let z = 1 + 2i
      let x = a + p.shift(fn(k: fn(x: Int8): List<Num>) { let _ = k(1); k(2) })
      let y = c * p.shift(fn(k: fn(x: Float32): List<Num>) { k(2) })
      let w = z * p.shift(fn(k: fn(x: Complex<Num>): List<Num>) { k(1i) })
      [x.toNum(), y.toNum(), w.re, w.im, if b == 18446744073709551615 { 1 } else { 0 }]
    }
    reset(f)`, [102, 1, -2, 1, 1], listOf(Num)],
  ['let f = fn(p: Prompt<Int8>): Int8 { p.shift(fn(k: fn(x: Int8): Int8) { k(100) + k(1) }) - 50 }; reset(f).toNum()', 1, Num],
  // An operator may call a function that is suspended.
  [`struct V { p: Prompt<Num>; n: Num }
    let join = fn(a: V, b: V): V { V { p = a.p; n = a.n + b.n + a.p.shift(fn(k) { k(10) * 2 }) } }
    impl Eq for V { equals: fn(self, o: Self): Bool { self.n == o.n } }
    impl Arith for V {
      neg: fn(self): Self { join(self, self) }; add: fn(self, right: Self): Self { join(self, right) }
      sub: fn(self, right: Self): Self { self }; mul: fn(self, right: Self): Self { join(self, right) }
      div: fn(self, right: Self): Self { self }
    }
    let f = fn<T: Arith>(x: T, y: T): T { x + -y * x }
    reset(fn(p) { f(V { p = p; n = 1 }, V { p = p; n = 2 }).n })`, 288, Num],
])

testGroup('Continuations: order of evaluation', [
  [`${log}let f = fn(a: Num, b: Num, c: Num): Num { a * 10000 + b * 100 + c }
    let r = reset(fn(p) { f(ask(p, 1), 2 + ask(p, 2), ask(p, 3)) }); [r, log.len(), log.get(0), log.get(2)]`, [102_230, 3, 1, 3], listOf(Num)],
  [`${log}let r = reset(fn(p) { let l = [ask(p, 1), 5, ask(p, 2)]; l.get(0) + l.get(1) + l.get(2) }); r`, 35, Num],
  [`${log}reset(fn(p) { let m = {ask(p, 1): ask(p, 2), 3: ask(p, 4)}; m.get(10).unwrapOr(0) + m.get(3).unwrapOr(0) })`, 60, Num],
  [`${log}struct P { var x: Num; y: Num }; reset(fn(p) { let v = P { x = ask(p, 1); y = ask(p, 2) }; v.x := v.x + ask(p, 3); v.x + v.y })`, 60, Num],
  [`${log}reset(fn(p) { if ask(p, 1) == 10 and ask(p, 2) == 0 or ask(p, 3) == 30 { ask(p, 4) } else { 0 } })`, 40, Num],
  [`${log}reset(fn(p) { let o = if ask(p, 1) > 5 { Option.Some { value = ask(p, 2) } } else { Option.None }
    match o { Some { value } => { value + ask(p, 1) }; None => { 0 } } })`, 30, Num],
  [`${log}enum E { A { x: Num }; B }; reset(fn(p) { if E.A { x = ask(p, 1) } is A { ask(p, 2) } else { 0 } })`, 20, Num],
])

testGroup('Continuations: loops and variables', [
  [`${log}reset(fn(p) { var t = 0; for i in range(4) { if i == 2 { continue }; t := t + ask(p, i) }; t })`, 40, Num],
  [`${log}reset(fn(p) { var i = 0; loop { i := i + 1; if ask(p, i) == 30 { break i }; let _ = ask(p, 0) } })`, 3, Num],
  [`${log}let f = fn(p: Prompt<Num>): Num { loop { loop { if ask(p, 1) == 10 { return 7 } } } }; reset(fn(p) { f(p) + 1 })`, 8, Num],
  // Each resumption has its own copy of the variables.
  [`${choose}reset(fn(p) { var n = 0; for i in range(3) { n := n * 10 + choose(p, [1, 2]) }; [n] })`, [111, 112, 121, 122, 211, 212, 221, 222], listOf(Num)],
  [`${choose}let f = fn(p: Prompt<List<Num>>, n: Num): Num { var a = n; a := a + choose(p, [1, 2]); a := a * choose(p, [1, 10]); a }
    reset(fn(p) { [f(p, 5)] })`, [6, 60, 7, 70], listOf(Num)],
  // A variable outside the `reset' is not part of the continuation.
  [`${choose}var n = 0; reset(fn(p) { let _ = choose(p, [1, 2, 3]); n := n + 1; [n] })`, [1, 2, 3], listOf(Num)],
  // A `shift' whose function ends by resuming the continuation does not need more stack.
  ['reset(fn(p) { var t = 0; for i in range(100000) { t := t + p.shift(fn(k) { k(1) }) }; t })', 100_000, Num],
  // The same, when it is in a function called by that function, or goes past another `reset'.
  ['let two = fn(k: fn(x: Num): Num): Num { k(2) }; reset(fn(p) { p.shift(fn(k) { two(k) + 1 }) * p.shift(fn(k) { two(k) + 1 }) })', 6, Num],
  ['reset(fn(p) { reset(fn(q) { p.shift(fn(k) { k(1) }) + q.shift(fn(k) { k(2) + p.shift(fn(j) { j(3) }) }) }) + p.shift(fn(k) { k(4) }) })', 10, Num],
  // A captured variable matters only if it is in scope, and the function is resumed twice.
  ['reset(fn(p) { var n = 1; let f = fn() { n := n + 1 }; f(); p.shift(fn(k) { k(void) }); f(); n })', 3, Num],
  [`${choose}reset(fn(p) { let a = { var n = 1; let f = fn() { n := n + 1 }; f(); n }; [a + choose(p, [1, 2])] })`, [3, 4], listOf(Num)],
  [`${choose}reset(fn(p) { let n = choose(p, [1, 2]); let f = fn(): Num { n }; let _ = choose(p, [0, 0]); [f()] })`, [1, 1, 2, 2], listOf(Num)],
])

testGroup('Continuations: functions', [
  // Closures, recursion, and functions that are passed as values.
  [`${log}let twice = fn(f: fn(x: Num): Num, x: Num): Num { f(f(x)) }; reset(fn(p) { twice(fn(x) { x + ask(p, 1) }, 5) })`, 25, Num],
  [`let depth = fn(p: Prompt<Num>, n: Num): Num { if n == 0 { p.shift(fn(k) { k(0) + k(1) }) } else { 1 + depth(p, n - 1) } }
    reset(fn(p) { depth(p, 1000) })`, 2001, Num],
  [`let even = fn(p: Prompt<Num>, n: Num): Num { if n == 0 { p.shift(fn(k) { k(1) + 1 }) } else { odd(p, n - 1) } }
    and let odd = fn(p: Prompt<Num>, n: Num): Num { if n == 0 { 0 } else { even(p, n - 1) } }
    reset(fn(p) { even(p, 100000) })`, 2, Num],
  // A tail call with an argument that suspends the function.
  [`let f = fn(p: Prompt<Num>, n: Num, m: Num): Num { if n == 0 { m } else { f(p, n - 1, m + p.shift(fn(k) { k(1) })) } }
    reset(fn(p) { f(p, 100, 0) })`, 100, Num],
  // Methods, including those looked up when the program runs.
  [`${log}struct S { x: Num }; impl S { get: fn(self: Self, p: Prompt<Num>): Num { self.x + ask(p, 1) } }
    reset(fn(p) { S { x = 1 }.get(p) + S { x = 2 }.get(p) })`, 23, Num],
  [`${log}trait T { get: fn(self: Self, p: Prompt<Num>): Num }; struct A {}; struct B {}
    impl T for A { get: fn(self: Self, p: Prompt<Num>): Num { ask(p, 1) } }
    impl T for B { get: fn(self: Self, p: Prompt<Num>): Num { 5 } }
    let f = fn<X: T>(x: X, p: Prompt<Num>): Num { x.get(p) }
    reset(fn(p) { f(A {}, p) + f(B {}, p) })`, 15, Num],
  // Methods with type parameters.
  [`${log}trait D { d: fn(): Num }; struct A {}; impl D for A { d: fn(): Num { 1 } }; struct B<T> { v: T }; impl<T: D> D for B<T> { d: fn(): Num { T.d() + 1 } }
    reset(fn(p) { struct C<T> { v: T }; impl<T: D> D for C<T> { d: fn(): Num { T.d() + ask(p, 1) } }; C<B<A>>.d() })`, 12, Num],
  // A function that never returns.
  ['let f = fn(p: Prompt<Num>, n: Num) { loop { if n > 5 { p.shift(fn(k: fn(x: Void): Num) { n }) }; f(p, n + 1) } }; reset(fn(p) { f(p, 0); 1 })', 6, Num],
  // A `let' whose functions refer to each other.
  [`${log}reset(fn(p) { let a = ask(p, 1) and let f = fn(): Num { a + 1 }; f() + ask(p, 1) })`, 21, Num],
])

testGroup('Continuations: several prompts', [
  // Go past the inner `reset', and come back.
  [`reset(fn(p: Prompt<Num>) {
      1 + reset(fn(q) {
        let a = p.shift(fn(k) { k(10) + k(20) })
        a + q.shift(fn(k) { k(1) * k(2) })
      })
    })`, 596, Num],
  // An exception raised in a generator is caught outside it.
  [`let items = fn(p: Prompt<Str>): Step<Void, Num> {
      reset(fn(q) { for i in range(5) {
        if i == 3 { p.shift(fn(k: fn(x: Void): Str) { "stopped" }) }
        q.shift(fn(next) { Step.Yielded { value = i; next = next } })
      }; Step.Done })
    }
    var t = 0
    let r = reset(fn(p) { for i in items(p) { t := t + i }; "finished" })
    r + t.toString()`, 'stopped3', Str],
])

const steps = 'let list = fn(s: Step<Void, Num>): List<Num> { let l: List<Num> = []; for i in s { l.push(i) }; l }; '

testGroup('Continuations: generators', [
  [`${steps}${log}reset(fn(p) { let g = gen(n: Num): Num { yield ask(p, n); let a = ask(p, 2); yield a + ask(p, 3) }
    let l = list(g(1)); l.get(0) * 100 + l.get(1) })`, 1050, Num],
  // The generator's `yield' and the program's `shift' can be mixed in any order.
  [`${steps}${choose}reset(fn(p) { let g = gen(): Num { var n = 0; loop { if n > 2 { return }; n := n + choose(p, [1, 2]); yield n } }
    var s = ""; for i in g() { s := s + i.toString() }; [s] })`, ['123', '124', '13', '23', '24'], listOf(Str)],
  // A generator that is restarted.
  [`${steps}let g = reset(fn(p) { for i in range(3) { p.shift(fn(next) { Step.Yielded { value = i; next = next } }) }; Step.Done })
    match g { Yielded { value; next } => { [list(next(void)), list(next(void))].map(fn(l) { l.len() }) }; Done => { [] } }`, [2, 2], listOf(Num)],
  ['let g = gen(): Num { yield 1; let f = fn(): Num { reset(fn(p) { p.shift(fn(k) { k(2) }) }) }; yield f() }; var t = 0; for i in g() { t := t * 10 + i }; t', 12, Num],
])

testGroup('Continuations: lists', [
  [`${choose}reset(fn(p) { [[1, 2].map(fn(n) { (n * choose(p, [1, 5])).toString() }).join(" ")] })`, ['1 2', '1 10', '5 2', '5 10'], listOf(Str)],
  [`${choose}reset(fn(p) { [[1, 2].filter(fn(n) { choose(p, [true, false]) }).len()] })`, [2, 1, 1, 0], listOf(Num)],
  [`${choose}let l: List<Num> = []; reset(fn(p) { [l.map(fn(n) { choose(p, [n]) }).len(), l.filter(fn(n) { choose(p, [true]) }).len()] })`, [0, 0], listOf(Num)],
  [`${log}reset(fn(p) { let l = [1.5.toFloat(), 2.toFloat()].map(fn(x) { let _ = ask(p, 1); x + x }); (l.get(0) + l.get(1)).floor().toString().len() })`, 1, Num],
])

testGroup('Continuations: tasks', [
  [`${log}reset(fn(p) { let o = launch { sleep(1); 3 }; let a = ask(p, 1); sleep(1); a + (await o) + ask(p, 2) })`, 33, Num],
  ['let o = launch { sleep(1); reset(fn(p) { sleep(1); p.shift(fn(k) { k(1) + k(2) }) }) }; let n = reset(fn(p) { sleep(2); p.shift(fn(k) { sleep(1); k(3) }) }); n * 10 + (await o)', 33, Num],
  // The other task has none of the `reset's that this one is inside.
  ['reset(fn(p) { let o = launch reset(fn(q) { sleep(2); q.shift(fn(k) { k(1) }) }); sleep(1); p.shift(fn(k) { k(await o) }) + 1 })', 2, Num],
])

testRelaxedGroup('Continuations: relaxed mode', [
  ['let p = reset(fn(p: Prompt<Any>): Any { p }); let q = reset(fn(p: Prompt<Any>): Any { p }); [p == p, p == q]', [true, false], listOf(Bool)],
  ['let f = fn(p: Any): Any { p.shift(fn(k: Any): Any { k(1) + k(2) }) }; reset(fn(p: Any): Any { f(p) * 2 })', 6, ArkAnyType],
  // Functions called with the wrong number of arguments.
  ['let f = fn(p: Any, x: Any): Any { p.shift(fn(k: Any): Any { k(1) }); x }; let fs: Any = [f]; reset(fn(p: Any): Any { fs.get(0)(p); fs.get(0)(p, 3, 4) })', 3, ArkAnyType],
  ['let l: Any = [1, 2]; reset(fn(p: Any): Any { l.map(fn(x: Any): Any { p.shift(fn(k: Any): Any { k(x) }) }).len() + l.filter(fn(x: Any): Any { p.shift(fn(k: Any): Any { k(x == 1) }) }).len() })', 3, ArkAnyType],
  // Functions of JavaScript.
  ['use js.Math; reset(fn(p: Any): Any { Math.max(p.shift(fn(k: Any): Any { k(4.toFloat()) }), 2.toFloat()) })', 4, ArkAnyType],
])

const errors: [string, string, RegExp][] = [
  ['finished', 'let p = reset(fn(p: Prompt<Any>): Any { p }); let f = fn(q: Any): Any { q.shift(fn(k: Any): Any { 1 }) }; f(p)', /This prompt's `reset' has finished, or cannot be reached from here/],
  ['finished, in another reset', 'let p = reset(fn(p: Prompt<Any>): Any { p }); reset(fn(q: Any): Any { p.shift(fn(k: Any): Any { 1 }) })', /This prompt's `reset' has finished/],
  ['in another task', 'reset(fn(p) { let o = launch { p.shift(fn(k) { k(1) }) }; await o })', /This prompt's `reset' has finished/],
  ['in the function given to sortedBy', 'reset(fn(p) { [1, 2].sortedBy(fn(a, b) { p.shift(fn(k) { k(true) }) }).len() })', /This prompt's `reset' has finished/],
  ['in a generator', 'reset(fn(p) { let g = gen(): Num { yield p.shift(fn(k) { k(1) }) }; let o = launch { match g() { Yielded { value; next } => { value }; Done => { 0 } } }; await o })', /This prompt's `reset' has finished/],
  ['captured variable', 'reset(fn(p) { var n = 1; let f = fn() { n := n + 1 }; p.shift(fn(k) { k(void) + k(void) }); f(); n })', /A continuation cannot be resumed twice if a function has captured one of its variables: `n'/],
  ['captured variable while it is set', 'reset(fn(p) { let f = fn(): Num { a } and let a = p.shift(fn(k) { k(1) + k(2) }); f() })', /cannot be resumed twice[\s\S]*`a'/],
  ['wrong type', 'reset(fn(p: Any): Any { let n: Num = p.shift(fn(k: Any): Any { k("a") }); n + 1 })', /Value has the wrong type/],
]
for (const [title, source, message] of errors) {
  test(`Continuations: error: ${title}`, async (t) => {
    const {stderr, exitCode} = await run(['--relaxed', 'eval', source], {reject: false})
    t.regex(stderr as string, message)
    t.regex(stderr as string, /Line 1, col \d+/)
    t.is(exitCode, 1)
  })
}

test('Continuations: a prompt can be shown', async (t) => {
  const {stdout} = await run(['eval', 'reset(fn(p: Prompt<Void>) { print(p); print(reset); print([p, p].len()) })'], {})
  t.regex(stdout as string, /ArkPrompt[\s\S]*Function[\s\S]*\n2$/)
})

test('Continuations: many steps, from deep recursion', async (t) => {
  const {stdout} = await run(['eval', `let walk = fn(p: Prompt<Step<Void, Num>>, n: Num) {
    if n > 0 { walk(p, n - 1); p.shift(fn(next) { Step.Yielded { value = n; next = next } }); walk(p, n - 1) }
  }
  var t = 0
  for i in reset(fn(p) { walk(p, 15); Step.Done }) { t := t + i }
  print(t)`], {})
  t.is(stdout, '65519')
})
