// Tests of sized numbers.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import test from 'ava'
import tmp from 'tmp'

import {
  run, testRuntimeError, testUrsaGroup as testGroup, testUrsaRelaxedGroup as testRelaxedGroup, toExpected,
} from '../testutil.js'
import {
  ArkBooleanTraitType, ArkFloat32TraitType, ArkFloat32Val, ArkFloatTraitType, ArkIntVal, type ArkList, ArkListTraitType, ArkMap, ArkMapTraitType,
  ArkNumber, ArkNumberTraitType, ArkStringTraitType, type ArkVal, intTypes, type NativeFn,
} from '../ark/data.js'
import {compile as compileArk} from '../ark/reader.js'
import {programToJs} from '../ark/serialize.js'
import {type IntName, intNames, intRanges} from '../ark/sized.js'
import {ArkAnyType, type ArkType, ArkInstantiatedType} from '../ark/type.js'
import {arkToWasm} from '../ark/wasm/compiler.js'
import {runWasm} from '../ark/wasm/run.js'
import {compile} from './compiler.js'

const Bool = ArkBooleanTraitType
const Float = ArkFloatTraitType
const Float32 = ArkFloat32TraitType
const Num = ArkNumberTraitType
const Str = ArkStringTraitType
const {Int8, Int32, Int64, UInt8, UInt64} = intTypes
const listOf = (ty: ArkType) => new ArkInstantiatedType(ArkListTraitType, [ty])

// Whether an error was raised, or a result.
type Outcome = 'error' | string

// Compile a list of functions, and return functions that give the outcome of
// calling each.
async function functions(sources: string[]): Promise<((...args: ArkVal[]) => Promise<Outcome>)[]> {
  // Looking up a JavaScript value lets JavaScript call the program's functions.
  const exp = compile(`use js.Math; let fns: List<Any> = [${sources.join(', ')}]; fns`, undefined, undefined, {relaxed: true})
  const list = await runWasm(arkToWasm(exp)) as ArkList
  return list.list.map((fn) => async (...args) => {
    try {
      return String(toExpected(await (fn as NativeFn<ArkVal[]>).body(...args)))
    } catch (error) {
      if (!/does not fit in|Division by zero|less than 0/.test((error as Error).message)) {
        throw error
      }
      return 'error'
    }
  })
}

const abs = (x: bigint) => (x < 0n ? -x : x)

function gcd(x: bigint, y: bigint): bigint {
  return y === 0n ? abs(x) : gcd(y, x % y)
}

// Test every method of each type of whole number around its limits, against
// JavaScript's BigInts.
for (const name of intNames) {
  test(`${name}: all methods`, async (t) => {
    const {bits, isSigned, min, max} = intRanges[name]
    const wrap = (n: bigint) => (isSigned ? BigInt.asIntN(bits, n) : BigInt.asUintN(bits, n))
    const unsigned = (n: bigint) => BigInt.asUintN(bits, n)
    const root = 1n << BigInt(bits / 2)
    const vals = [...new Set([
      min, min + 1n, min / 2n, -root, -2n, -1n, 0n, 1n, 2n, 3n, 7n, BigInt(bits - 1), BigInt(bits), root - 1n, root, max / 2n, (max / 2n) + 1n, max - 1n, max,
    ])].filter((n) => n >= min && n <= max)
    // The result, or an error if it does not fit.
    const checked = (n: bigint | undefined): Outcome => (n === undefined || n < min || n > max ? 'error' : String(n))
    // For a large power or distance, the result is too large anyway, except for 0, 1 and -1.
    const power = (x: bigint, y: bigint) => {
      if (y < 0n) {
        return undefined
      }
      return x ** (y > 64n ? 64n + (y % 2n) : y)
    }
    const distance = (n: bigint) => (n > 64n ? 64n : n)
    const binary: [string, (x: bigint, y: bigint) => Outcome][] = [
      ['x + y', (x, y) => checked(x + y)],
      ['x - y', (x, y) => checked(x - y)],
      ['x * y', (x, y) => checked(x * y)],
      ['x / y', (x, y) => checked(y === 0n ? undefined : x / y)],
      ['x % y', (x, y) => checked(y === 0n ? undefined : x % y)],
      ['x ** y', (x, y) => checked(power(x, y))],
      ['x & y', (x, y) => checked(x & y)],
      ['x | y', (x, y) => checked(x | y)],
      ['x ^ y', (x, y) => checked(x ^ y)],
      ['x << y', (x, y) => checked(y < 0n ? undefined : x << distance(y))],
      ['x >> y', (x, y) => checked(y < 0n ? undefined : x >> distance(y))],
      ['x >>> y', (x, y) => checked(y < 0n ? undefined : wrap(unsigned(x) >> distance(y)))],
      ['x.gcd(y)', (x, y) => checked(gcd(x, y))],
      ['x.min(y)', (x, y) => String([x, y][Number(y < x)])],
      ['x.max(y)', (x, y) => String([x, y][Number(y > x)])],
      ['x.wrappingAdd(y)', (x, y) => String(wrap(x + y))],
      ['x.wrappingSub(y)', (x, y) => String(wrap(x - y))],
      ['x.wrappingMul(y)', (x, y) => String(wrap(x * y))],
      ['x.wrappingShiftLeft(y)', (x, y) => (y < 0n ? 'error' : String(wrap(x << distance(y))))],
      ['[x == y, x != y, x < y, x <= y, x > y, x >= y]', (x, y) => [x === y, x !== y, x < y, x <= y, x > y, x >= y].join(',')],
    ]
    const unary: [string, (x: bigint) => Outcome][] = [
      ['-x', (x) => checked(-x)],
      ['+x', String],
      ['~x', (x) => String(wrap(~x))],
      ['x.abs()', (x) => checked(abs(x))],
      ['x.wrappingNeg()', (x) => String(wrap(-x))],
      ['x.toString()', String],
      ['x.toString(16)', (x) => x.toString(16)],
      ['x.toNum()', String],
      ['x.toFloat().toNum()', (x) => String(BigInt(Number(x)))],
      ['x.toFloat32().toFloat()', (x) => String(Math.fround(Number(x)))],
      // Convert to each other type, both directly and from other types of number.
      ...intNames.flatMap((to): [string, (x: bigint) => Outcome][] => {
        const convert = (x: bigint) => (x < intRanges[to].min || x > intRanges[to].max ? 'error' : String(x))
        return [
          ...to === name ? [] : [[`x.to${to}()`, convert]] as [string, (x: bigint) => Outcome][],
          [`x.toNum().to${to}()`, convert],
          [`x.toFloat().to${to}()`, (x) => convert(BigInt(Number(x)))],
        ]
      }),
    ]
    const arg = (n: bigint) => new ArkIntVal(name, n)
    const check = async (body: string, args: bigint[], found: Promise<Outcome>, expected: Outcome) => {
      t.is(await found, expected, `${body}, ${args.join(', ')}`)
    }
    const unaryFns = await functions(unary.map(([body]) => `fn(x: ${name}): Any { ${body} }`))
    const binaryFns = await functions(binary.map(([body]) => `fn(x: ${name}, y: ${name}): Any { ${body} }`))
    await Promise.all(unary.flatMap(([body, fn], i) => vals.map((x) => (
      check(body, [x], unaryFns[i](arg(x)), fn(x))
    ))))
    await Promise.all(binary.flatMap(([body, fn], i) => vals.flatMap((x) => vals.map((y) => (
      check(body, [x, y], binaryFns[i](arg(x), arg(y)), fn(x, y))
    )))))
  })
}

testGroup('Float32: arithmetic', [
  // The results are rounded to 32 bits.
  ['let x: Float32 = 0.1; x', Math.fround(0.1), Float32],
  ['let x: Float32 = 0.1; x + 0.2', Math.fround(Math.fround(0.1) + Math.fround(0.2)), Float32],
  ['let x: Float32 = 0.1; x - 1', Math.fround(Math.fround(0.1) - 1), Float32],
  ['let x: Float32 = 0.1; x * 3', Math.fround(Math.fround(0.1) * 3), Float32],
  ['let x: Float32 = 1; x / 3', Math.fround(1 / 3), Float32],
  ['let x: Float32 = 7.5; x % 2', 1.5, Float32],
  ['let x: Float32 = 2; x ** 0.5', Math.fround(Math.SQRT2), Float32],
  ['let x: Float32 = 2.5; [-x, +x, (-x).abs(), x.min(1), x.max(1)]', [-2.5, 2.5, 2.5, 1, 2.5], listOf(Float32)],
  ['let x: Float32 = -2.5; [x.floor(), x.ceil(), x.round(), x.trunc()]', [-3, -2, -3, -2], listOf(Float32)],
  ['let x: Float32 = 2; [x < 3, x <= 1, x > 1, x >= 3, x == 2, x != 2]', [true, false, true, false, true, false], listOf(Bool)],
  ['let x: Float32 = 1; let inf = x / 0; [inf.isFinite(), x.isFinite(), (inf - inf).isNan(), inf.isNan()]', [false, true, true, false], listOf(Bool)],
])

testGroup('Float32: conversions', [
  ['0.1.toFloat32()', Math.fround(0.1), Float32],
  ['(2 ** 100 + 0.5).toFloat32()', 2 ** 100, Float32],
  ['1e39.toFloat32()', Infinity, Float32],
  // This is rounded only once: it is just more than halfway between two Float32s, but
  // the nearest Float is halfway.
  ['(1 + 2 ** -24 + 2 ** -80).toFloat32()', 1 + (2 ** -23), Float32],
  ['pi.toFloat32()', Math.fround(Math.PI), Float32],
  ['let x: Float32 = 0.1; x.toFloat()', Math.fround(0.1), Float],
  ['let x: Float32 = 0.5; x.toNum()', '0.5', Num],
  ['let x: Float32 = 3; x.toInt8()', 3, Int8],
  ['let x: Float32 = 0.1; x.toString() + " " + (x * 0).toString() + " " + (x / 0).toString() + " " + x.toFixed(3)', '0.1 0 Infinity 0.100', Str],
  ['16777217.toInt32().toFloat32().toString() + " " + pi.toFloat32().toString()', '16777216 3.1415927', Str],
])

testGroup('Sized numbers: a literal has the type wanted', [
  ['let x: Int8 = 5; x', 5, Int8],
  ['let x: Int8 = -128; x', -128, Int8],
  ['let x: Int8 = 1; [1 + x, x + 1, 1 - x, 1 << x]', [2, 2, 0, 2], listOf(Int8)],
  ['let x: Int8 = 1; [1 == x, x == 1, 1 < x]', [true, true, false], listOf(Bool)],
  ['let x: Int32 = (1 + 2) * 3 ** 2; x', 27, Int32],
  ['let x: Float32 = -(1 / 4); x', -0.25, Float32],
  ['let x: UInt8 = 0xff; x', 255, UInt8],
  // Only the result must fit.
  ['let x: Int8 = 2 ** 7 - 1; x', 127, Int8],
  ['let x: Int8 = -(2 ** 7); x', -128, Int8],
  ['let x: Int8 = +100 + 100 - 100; x', 100, Int8],
  // If the numbers are not all literals themselves, each must fit.
  ['var n = 0; let x: Int8 = { n := 1; 3 } * 2; x + 1', 7, Int8],
  ['let x: UInt64 = 2; [1, x, 3]', [1, 2, 3], listOf(UInt64)],
  ['let f = fn(n: Int64): Int64 { if n < 2 { 1 } else { n * f(n - 1) } }; f(20)', '2432902008176640000', Int64],
  ['struct P { a: Int8; b: UInt8 = 3 }; let p = P {a = -1}; p.b + p.a.wrappingNeg().toUInt8()', 4, UInt8],
  ['let f = fn<T: Int8>(a: T): T { a }; f(1)', 1, Int8],
])

testGroup('Sized numbers: inferred types', [
  ['let f = fn(y) { y + 1.toInt8() }; f(3)', 4, Int8],
  ['let f = fn(y) { let z = y * 7; z + 1.toInt8() }; f(9)', 64, Int8],
  // Num and Float are preferred.
  ['let f = fn(y) { y & 1 }; f(3)', 1, Num],
  ['let f = fn(y, z) { y * z }; f(3, 4)', 12, Num],
  ['let f = fn(y) { y.isFinite() }; f(3)', true, Bool],
  ['let f = fn(y) { y.toInt8() }; f(3)', 3, Int8],
])

testGroup('Sized numbers: variables, lists and maps', [
  ['var i: Int32 = 0; let f = fn() { i := i + 1 }; f(); f(); i', 2, Int32],
  ['let g = gen(n: Int8, x: Float32): Float32 { var i: Int8 = 0; var y: Float32 = 0; loop { if i == n { return }; yield y; y := y + x; i := i + 1 } }; var t: Float32 = 0; for x in g(4, 0.5) { t := t + x }; t', 3, Float32],
  ['let l: List<UInt64> = [2 ** 64 - 1, 3, 2 ** 40]; l.sorted()', [3, 2 ** 40, '18446744073709551615'], listOf(UInt64)],
  ['let l: List<Float32> = [2.5, 0.5]; l.sorted()', [0.5, 2.5], listOf(Float32)],
  ['let l: List<Float32> = [2.5, 0.1]; l.push(3); l.join(" ")', '2.5 0.1 3', Str],
  ['let m: Map<UInt64, Int8> = {2 ** 64 - 1: 1, 5: 2}; m.set(5, 3); m', new Map<unknown, number>([['18446744073709551615', 1], [5, 3]]), new ArkInstantiatedType(ArkMapTraitType, [UInt64, Int8])],
  ['let m: Map<UInt64, Int8> = {2 ** 64 - 1: 1}; let ks: List<UInt64> = []; for k in m.keys() { ks.push(k) }; ks', ['18446744073709551615'], listOf(UInt64)],
  ['let m: Map<Float32, Int8> = {0.1: 1}; let ks: List<Float32> = []; for k in m.keys() { ks.push(k) }; ks', [Math.fround(0.1)], listOf(Float32)],
  ['trait Show { show: fn(self): Str }; impl Show for Int8 { show: fn(self) { "i" } }; let x: Int8 = 1; let s: Show = x; s.show() + x.show()', 'ii', Str],
])

const anyOf = (values: string) => `let f = fn(a: Any): Any { ${values} }; `
testRelaxedGroup('Sized numbers: values whose type is not known', [
  [`${anyOf('[a + 1, 1 - a, a == 2, 2 == a, -a, a * a]')}[f(2.toInt8()), f(2.toInt64()), f(2.toFloat32())]`, Array.from({length: 3}, () => [3, -1, true, true, -2, 4]), listOf(ArkAnyType)],
  [`${anyOf('a.toInt8().toInt16() + 300')}f(2)`, 302, ArkAnyType],
  // Values of different types are not equal.
  ['let f = fn(a: Any, b: Any): Bool { a == b }; let i = 1.toInt8(); [f(i, 1), f(i, 1.toInt16()), f(i, i), f(i, 2.toInt8()), f(1.toFloat32(), 1.toFloat32()), f(1.toFloat32(), 1.toFloat())]', [false, false, true, false, true, false], listOf(Bool)],
  ['let m: Map<Any, Str> = {}; m.set(1, "n"); m.set(1.toFloat(), "f"); m.set(1.toFloat32(), "g"); m.set(1.toInt8(), "i"); m.set(1.toInt16(), "j"); [m.get(1).unwrapOr(""), m.get(1.toFloat()).unwrapOr(""), m.get(1.toFloat32()).unwrapOr(""), m.get(1.toInt8()).unwrapOr(""), m.get(1.toInt16()).unwrapOr("")]', ['n', 'f', 'g', 'i', 'j'], listOf(Str)],
  // They can be passed to JavaScript, and be given back.
  ['use js.structuredClone; structuredClone([5.toInt8(), 0.5.toFloat32(), 7.toUInt64()])', [5, 0.5, 7], ArkAnyType],
  ['let g = fn(a: Any): Any { toNullable(fromNullable(a)) }; let r: List<Any> = [g(2 ** 64 - 1), g((2 ** 64 - 1).toUInt64()) == (2 ** 64 - 1).toUInt64(), g(0.5.toFloat32()) == 0.5.toFloat32()]; r', ['18446744073709551615', true, true], listOf(ArkAnyType)],
  ['let l: List<Any> = [{1.toInt8(): 2.toInt8()}, {0.5.toFloat32(): 1}]; fromNullable(l).unwrapOr(0).len()', 2, ArkAnyType],
  // Passing a map to a function of the host, and back, keeps the types of its keys.
  ['let m: Any = {1.toInt8(): 1, 0.5.toFloat32(): 2}; let n = toNullable(fromNullable(m)); [n.has(1.toInt8()), n.has(1), n.has(0.5.toFloat32())]', [true, false, true], listOf(ArkAnyType)],
])

test('Sized numbers: keys of a map from the host', async (t) => {
  const [get] = await functions(['fn(m: Any): Any { [m.get(1.toInt8()).unwrapOr(0), m.get(1.toFloat32()).unwrapOr(0)] }'])
  const map = new ArkMap(new Map<ArkVal, ArkVal>([[new ArkIntVal('Int8', 1n), ArkNumber(2)], [new ArkFloat32Val(1), ArkNumber(3)]]))
  t.is(await get(map), '2,3')
})

test('Sized numbers: errors found by the compiler', (t) => {
  for (const [source, message] of [
    ['let x: Int8 = 128; x', /128 does not fit in Int8/],
    ['let x: Int8 = -129; x', /-129 does not fit in Int8/],
    ['let x: UInt8 = 1; x + -1', /-1 does not fit in UInt8/],
    ['let x: Int32 = 1.5; x', /1.5 is not a whole number/],
    ['let x: Int32 = 1 / 3; x', /1\/3 is not a whole number/],
    ['let x: Int32 = 1 / 0; x', /Division by zero/],
    ['let x: Float32 = 1e39; x', /does not fit in Float32/],
    ['let x: Int8 = 1; let n = 1; x + n', /Expecting Int8 found Num/],
    ['let x: Int8 = 1; x + 1.toInt16()', /Expecting Int8 found Int16/],
    ['let x: Int8 = 1; x.floor()', /Invalid method `floor'/],
    ['let x: Int8 = 1; x.toInt8()', /Invalid method `toInt8'/],
    ['let f = fn(y) { y & "a" }; f(1)', /Expecting Num found Str/],
    ['sqrt(1.toFloat32())', /Expecting Float found Float32/],
  ] as const) {
    t.throws(() => compile(source), {message}, source)
  }
})

for (const [source, message] of [
  ['127.toInt8() + 1', 'Overflow: the result does not fit in Int8'],
  ['1.toInt8() / 0', 'Division by zero'],
  ['2.toInt8() ** -1', '**: the exponent is less than 0'],
  ['2.toInt8() << -1', '<<: the distance is less than 0'],
  ['300.toInt8()', '300 does not fit in Int8'],
  ['0.5.toInt8()', '0.5 is not a whole number'],
  ['0.1.toFloat().toInt8()', '0.1 is not a whole number'],
  ['infinity.toInt64()', 'Infinity is not a whole number'],
  ['1.toFloat32() < (infinity - infinity).toFloat32()', 'A NaN cannot be compared: use `isNan\' to test for one'],
]) {
  testRuntimeError(`Sized numbers: ${source}`, source, `Line 1, col 1:
> 1 | ${source}
      ^${'~'.repeat(source.length - 1)}

${message}`)
}

test('Sized numbers: a value of unknown type has the wrong type', async (t) => {
  for (const source of ['f(1)', 'f(1.toInt16())']) {
    const exp = compile(`let f = fn(a: Any): Int8 { a }; ${source}`, undefined, undefined, {relaxed: true})
    await t.throwsAsync(runWasm(arkToWasm(exp)), {message: /Value has the wrong type/})
  }
})

test('Sized numbers: Ark JSON', async (t) => {
  for (const [val, type, text] of [
    [new ArkIntVal('Int8', -5n), 'Int8', '-5'],
    [new ArkIntVal('UInt64', (2n ** 64n) - 1n), 'UInt64', '18446744073709551615'],
    [new ArkFloat32Val(Math.fround(0.1)), 'Float32', '0.1'],
    [new ArkFloat32Val(Infinity), 'Float32', 'infinity'],
    [new ArkFloat32Val(-0), 'Float32', '-0'],
  ] as const) {
    const code = ['num', type, text]
    t.deepEqual(await runWasm(arkToWasm(compileArk(code))), val)
    t.deepEqual(programToJs(compileArk(code)).code, code)
  }
  for (const [type, text] of [['Int8', '128'], ['UInt8', '-1'], ['Int8', '1.5'], ['Int8', 1], ['Float32', 'x'], ['Int7', '1']]) {
    t.throws(() => compileArk(['num', type, text]), {message: `Invalid 'num' num,${type},${text}`})
  }
})

test('Sized numbers: printing', async (t) => {
  const tempFile = tmp.fileSync({postfix: '.ursa'})
  t.teardown(() => tempFile.removeCallback())
  fs.writeFileSync(tempFile.name, 'let x: Float32 = 0.1; let n: UInt64 = 2 ** 64 - 1; print(x, n, [x], [n], 5.toInt8(), {n: x}, x * -0)')
  const {stdout} = await run(['run', tempFile.name], {})
  t.is(stdout, '0.1 18446744073709551615 [ 0.1 ] [ 18446744073709551615 ] 5 Map(1) { 18446744073709551615 => 0.1 } -0')
})
