// Tests of the standard library.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {setTimeout} from 'timers/promises'
import test from 'ava'
import {execa} from 'execa'
import tmp from 'tmp'

import {
  run, ursaCommand, testUrsaGroup as testGroup, testUrsaRelaxedGroup as testRelaxedGroup,
} from '../testutil.js'
import {
  ArkBooleanTraitType, ArkFloatTraitType, ArkListTraitType, ArkNumberTraitType, ArkStringTraitType,
} from '../ark/data.js'
import {ArkAnyType, type ArkType, ArkInstantiatedType} from '../ark/type.js'
import {compile} from './compiler.js'

const Bool = ArkBooleanTraitType
const Float = ArkFloatTraitType
const Num = ArkNumberTraitType
const Str = ArkStringTraitType
const listOf = (ty: ArkType) => new ArkInstantiatedType(ArkListTraitType, [ty])

// Its characters are a family, of 5 code points; an e with a separate accent; and a
// flag, of 2 code points.
const text = 'let s = "👨‍👩‍👧e\\u0301🇬🇧z"; '

testGroup('Strings: characters', [
  [`${text}[s.len(), "".len(), "a\\r\\nb".len()]`, [4, 0, 3], listOf(Num)],
  [`${text}[s.get(0), s.get(1), s.get(3)]`, ['👨‍👩‍👧', 'e\u{301}', 'z'], listOf(Str)],
  [`${text}let l: List<Str> = []; for c in s.iter() { l.push(c) }; l`, ['👨‍👩‍👧', 'e\u{301}', '🇬🇧', 'z'], listOf(Str)],
  [`${text}[s.slice(1, 3), s.slice(2), s.slice(-1), s.slice(), s.slice(3, 1), "abc".slice(1, 9)]`, ['e\u{301}🇬🇧', '🇬🇧z', 'z', '👨‍👩‍👧e\u{301}🇬🇧z', '', 'bc'], listOf(Str)],
  [`${text}[s.reverse(), "abc".reverse()]`, ['z🇬🇧e\u{301}👨‍👩‍👧', 'cba'], listOf(Str)],
  ['["ñb".split("").len(), "".split("").len()]', [2, 0], listOf(Num)],
  ['["é".padStart(3, "🇬🇧"), "é".padEnd(4, "🇬🇧b"), "a".padEnd(3, ""), "ab".padEnd(2, "c")]', ['🇬🇧🇬🇧é', 'é🇬🇧b🇬🇧', 'a', 'ab'], listOf(Str)],
  // More strings than are remembered.
  ['var n = 0; for i in range(20) { n := n + ("é" + i.toString()).len() }; n', 50, Num],
])

testGroup('Strings: searching', [
  [`${text}[s.find("🇬🇧z"), s.find("👨‍👩‍👧"), "abcbc".find("bc"), "abc".find(""), "é".find("")].map(fn(o) { o.unwrapOr(-1) })`, [2, 0, 1, 0, 0], listOf(Num)],
  // Part of a character is not found.
  [`${text}[s.find("👩"), s.find("e"), "abc".find("d")].map(fn(o) { o is Option.None })`, [true, true, true], listOf(Bool)],
  [`${text}[s.contains("z"), s.contains("👩"), "abc".contains("bc")]`, [true, false, true], listOf(Bool)],
  [`${text}[s.startsWith("👨‍👩‍👧"), s.startsWith("👨"), "ab".startsWith("abc"), "ab".startsWith("")]`, [true, false, false, true], listOf(Bool)],
  [`${text}[s.endsWith("🇬🇧z"), "abc".endsWith("b"), "ab".endsWith("cab"), "ab".endsWith("")]`, [true, false, false, true], listOf(Bool)],
])

testGroup('Strings: conversions', [
  ['["ÀbÇ".lower(), "straße".upper()]', ['àbç', 'STRASSE'], listOf(Str)],
  ['["a".code(), "🐻".code(), "e\\u0301".code()]', [97, 0x1_F4_3B, 101], listOf(Num)],
  ['[Str.char(97), Str.char(128059)]', ['a', '🐻'], listOf(Str)],
  ['[97, 98].map(Str.char)', ['a', 'b'], listOf(Str)],
  ['["12", "-1.5", "+.25", "1e3", "2E-1", "-7/2", "4/2"].map(fn(s) { s.toNum().unwrapOr(0) })', [12, '-1.5', '0.25', 1000, '0.2', '-3.5', 2], listOf(Num)],
  ['["", "-", "1.", "a", " 1", "1 ", "1\\n", "1/0", "1/", "0x10", "--1", "1e", "١"].map(fn(s) { s.toNum() is Option.None })', Array.from({length: 13}, () => true), listOf(Bool)],
  ['["ff", "-FF", "1/a"].map(fn(s) { s.toNum(16).unwrapOr(0) })', [255, -255, '0.1'], listOf(Num)],
  ['["12".toNum(2), "1.1".toNum(2), "+1/101".toNum(2)].map(fn(o) { o.unwrapOr(-1) })', [-1, -1, '0.2'], listOf(Num)],
  ['[255.toString(16), (-7/3).toString(2), 5.toString(10), 35.toString(36)]', ['ff', '-111/11', '5', 'z'], listOf(Str)],
  ['[true.toString(), false.toString()]', ['true', 'false'], listOf(Str)],
])

testGroup('Numbers', [
  ['[(-3).abs(), 3.abs(), (-1/2).abs(), (-(2 ** 70)).abs() - 2 ** 70]', [3, 3, '0.5', 0], listOf(Num)],
  ['[2.min(3), 3.min(2), 2.max(5/2), (-1).max(-2), (2 ** 70).min(1)]', [2, 2, '2.5', -1, 1], listOf(Num)],
  ['[12.gcd(-18), 0.gcd(0), 0.gcd(-5), 7.gcd(3), (2 ** 80).gcd(2 ** 70 * 3) / 2 ** 70, (-(2 ** 30)).gcd(0)]', [6, 0, 5, 1, 1, 2 ** 30], listOf(Num)],
  ['[(-pi).abs().floor(), pi.min(3), pi.max(4)]', [3, 3, 4], listOf(Float)],
])

testGroup('Lists', [
  ['let l = [1, 2]; let m = l + [3]; [l.len(), m.len(), l.concat(l).len()]', [2, 3, 4], listOf(Num)],
  ['[1, 2] + [3]', [1, 2, 3], listOf(Num)],
  ['[pi.floor()] + [1, 2]', [3, 1, 2], listOf(Float)],
  ['let l = [1, 2, 3]; l.reverse() + l', [3, 2, 1, 1, 2, 3], listOf(Num)],
  ['[pi.floor(), 1].reverse()', [1, 3], listOf(Float)],
  ['[1, 2, 3].map(fn(x) { x.toString() + "!" })', ['1!', '2!', '3!'], listOf(Str)],
  ['[4, 9].map(fn(x) { x.toFloat() }).map(sqrt)', [2, 3], listOf(Float)],
  ['let l: List<Num> = []; l.map(fn(x) { x + 1 })', [], listOf(Num)],
  ['[1, 2, 3, 4].filter(fn(x) { x % 2 == 0 })', [2, 4], listOf(Num)],
  ['[3, 1, 2, 5, 4].sortedBy(fn(x, y) { x > y })', [5, 4, 3, 2, 1], listOf(Num)],
  ['let l: List<Num> = []; [l.sortedBy(fn(x, y) { x > y }).len(), [1].sortedBy(fn(x, y) { x > y }).len()]', [0, 1], listOf(Num)],
  // Items that are equal keep their order.
  ['["dd", "a", "cc", "b", "eee", "aa", "c"].sortedBy(fn(s, t) { s.len() < t.len() })', ['a', 'b', 'c', 'dd', 'cc', 'aa', 'eee'], listOf(Str)],
  ['[2.5.toFloat(), 0.5].sortedBy(fn(x, y) { x < y })', [0.5, 2.5], listOf(Float)],
  // The function may wait.
  ['[1, 2].map(fn(x) { sleep(1); x + 1 })', [2, 3], listOf(Num)],
  ['let l: List<Str> = []; for x in repeat(3, "a").iter() { l.push(x) }; l', ['a', 'a', 'a'], listOf(Str)],
  ['[repeat(2, true).len(), repeat(3, 1).len(), repeat(0, "").len(), repeat(-1, "").len()]', [2, 3, 0, 0], listOf(Num)],
])

testRelaxedGroup('Methods of values whose type is not known', [
  ['let f = fn(x: Any): Any { [x.reverse(), x.len(), x.slice(1)] }; [f("añ"), f([1, 2])]', [['ña', 2, 'ñ'], [[2, 1], 2, [2]]], listOf(ArkAnyType)],
  ['let f = fn(l: Any): Any { [l + l, l.map(fn(x: Any): Any { x + 1 }), l.sortedBy(fn(x: Any, y: Any): Any { x > y }), l.filter(fn(x: Any): Any { x > 1 })] }; f([1, 2])', [[1, 2, 1, 2], [2, 3], [2, 1], [2]], ArkAnyType],
  ['let f = fn(x: Any): Any { x.toString() }; [f(3), f(true), f(1.5.toFloat())]', ['3', 'true', '1.5'], listOf(ArkAnyType)],
  // The function may be one of JavaScript's.
  ['use js.String; ["1", "2"].map(String)', ['1', '2'], listOf(ArkAnyType)],
])

testGroup('Random numbers', [
  // The same seed always gives the same numbers.
  ['randomSeed(1); random()', 0.568_605_995_462_126_1, Float],
  ['randomSeed(1); let _ = random(); [randomInt(6), randomInt(2 ** 70)]', [4, '51733854305630886509'], listOf(Num)],
  ['randomSeed(-1); let x = random(); randomSeed(-1); x == random()', true, Bool],
  ['randomSeed(1); [1, 2, 3, 4, 5, 6].shuffle()', [2, 4, 6, 5, 1, 3], listOf(Num)],
  ['let l = [1, 2, 3, 4, 5]; let m = l.shuffle(); l + m.sorted()', [1, 2, 3, 4, 5, 1, 2, 3, 4, 5], listOf(Num)],
  ['let counts = repeat(3, 0); for i in range(3000) { let n = randomInt(3); counts.set(n, counts.get(n) + 1) }; counts.filter(fn(n) { n > 800 }).len()', 3, Num],
  ['[randomInt(1), randomInt(2 ** 32) / 2 ** 32, randomInt(2 ** 64) / 2 ** 64].filter(fn(x) { x >= 0 and x < 1 }).len()', 3, Num],
  ['let f = random; let g = randomInt; let h = randomSeed; h(1); let _ = f(); g(6)', 4, Num],
])

for (const [source, message] of [
  ['"".code()', 'code: the string is empty'],
  ['Str.char(-1)', 'Str.char: -1 is not the code of a character'],
  ['Str.char(1/2)', 'Str.char: 0.5 is not the code of a character'],
  ['Str.char(55296)', 'Str.char: 55296 is not the code of a character'],
  ['Str.char(1114112)', 'Str.char: 1114112 is not the code of a character'],
  ['1.toString(1)', 'toString: 1 is not a whole number from 2 to 36'],
  ['"1".toNum(37)', 'toNum: 37 is not a whole number from 2 to 36'],
  ['1.5.gcd(2)', 'gcd: 1.5 is not a whole number'],
  ['"é".get(1)', 'get: no element at index 1'],
  ['randomInt(0)', 'randomInt: 0 is not a whole number greater than 0'],
  ['randomInt(1.5)', 'randomInt: 1.5 is not a whole number greater than 0'],
  ['randomSeed(1.5)', 'randomSeed: 1.5 is not a whole number'],
]) {
  test(`Library error: ${source}`, async (t) => {
    const isFunction = source.startsWith('random') || source.startsWith('Str.char')
    const underlined = isFunction ? source.indexOf('(') : source.length
    const {stderr} = await run(['eval', source], {reject: false})
    t.is(stderr, `run.js: Error: Line 1, col 1:\n> 1 | ${source}\n      ^${'~'.repeat(underlined - 1)}\n\n${message}`)
  })
}

test('Each use of a generic function in the library has its own type', (t) => {
  t.notThrows(() => compile('let _ = repeat(1, true); let _ = repeat(1, "a"); let f = fn(g: fn(n: Num, x: Num): List<Num>): List<Num> { g(1, 2) }; f(repeat)'))
})

test('The type of a built-in type has no other functions', (t) => {
  t.throws(() => compile('Str.chr(1)'))
})

const show = 'for l in lines() { print("[" + l + "]") }; print(readLine() is None)'

test('Standard input: read lines', async (t) => {
  const {stdout} = await run(['eval', `print(readLine().unwrapOr("")); ${show}`], {input: 'Zoë\r\n\nb\nlast'})
  t.is(stdout, 'Zoë\n[]\n[b]\n[last]\ntrue')
})

test('Standard input: read everything', async (t) => {
  const input = 'a\n'.repeat(100_000)
  const {stdout} = await run(['eval', 'let _ = readLine(); print(readAll().len()); print(readAll().len(), readLine() is None)'], {input})
  t.is(stdout, '199998\n0 true')
})

test('Standard input: from a file', async (t) => {
  const {stdout} = await run(['eval', 'print(readLine().unwrapOr(""))'], {inputFile: 'package.json'})
  t.is(stdout, '{')
})

test('Standard input: a line that comes in parts, while other tasks run', async (t) => {
  const program = run(['eval', 'let t = launch { readLine().unwrapOr("") }; let u = launch { sleep(1); readLine().unwrapOr("") }; print("ready"); print(await t); print(await u)'], {})
  const output: string[] = []
  for await (const line of program) {
    output.push(String(line))
    if (line === 'ready') {
      program.stdin!.write('ab')
      await setTimeout(100)
      program.stdin!.write('c\nde')
    } else if (line === 'abc') {
      program.stdin!.write('f\n')
    }
  }

  t.deepEqual(output, ['ready', 'abc', 'def'])
})

test('Standard input: the program ends although a task is waiting for more', async (t) => {
  const program = run(['eval', 'let _ = launch { readLine() }; print(readLine().unwrapOr("")); let _ = launch { readLine() }; sleep(10); print("end")'], {})
  program.stdin!.write('a\nb\n')
  // Standard input is still open.
  const {stdout} = await program
  t.regex(stdout as string, /^[ab]\nend$/)
})

test('Standard input: the program ends although a task is reading the rest', async (t) => {
  const program = run(['eval', 'let _ = launch { readAll() }; sleep(10); print("end")'], {})
  program.stdin!.write('a')
  // Standard input is still open.
  const {stdout} = await program
  t.is(stdout, 'end')
})

test('Standard input: not UTF-8', async (t) => {
  const {stderr} = await run(['eval', 'readLine()'], {input: new Uint8Array([255, 10]), reject: false})
  t.regex(stderr as string, /readLine: the input is not valid UTF-8/)
})

test('Standard input: cannot be read', async (t) => {
  const file = tmp.fileSync()
  t.teardown(file.removeCallback)
  // The file is only open for writing.
  const {stderr} = await execa('sh', ['-c', '"$0" eval "readLine()" 0>"$1"', ursaCommand, file.name], {reject: false})
  t.regex(stderr, /Standard input: EBADF/)
})
