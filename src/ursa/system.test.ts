// Tests of the library functions for the system, the clock and files.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import path from 'path'
import test from 'ava'
import {execa} from 'execa'
import tmp from 'tmp'

import {run, ursaCommand, testUrsaGroup as testGroup} from '../testutil.js'
import {
  ArkBooleanTraitType, ArkFloatTraitType, ArkListTraitType, ArkNumberTraitType, ArkStringTraitType,
} from '../ark/data.js'
import {
  env, exit, isTerminal, terminalSize,
} from '../ark/system.js'
import {ArkInstantiatedType} from '../ark/type.js'

const Bool = ArkBooleanTraitType
const Float = ArkFloatTraitType
const Num = ArkNumberTraitType
const Str = ArkStringTraitType

testGroup('Trigonometry', [
  ['[asin(1), acos(-1), atan(1), atan2(1, -1)]', [Math.PI / 2, Math.PI, Math.PI / 4, 3 * Math.PI / 4], new ArkInstantiatedType(ArkListTraitType, [Float])],
  ['[sinh(1), cosh(1), tanh(1)]', [Math.sinh(1), Math.cosh(1), Math.tanh(1)], new ArkInstantiatedType(ArkListTraitType, [Float])],
  ['let f = atan2; let g = tanh; f(0, -1) + g(0)', Math.PI, Float],
])

testGroup('Clock', [
  ['now() > 1.7e12 and now().isWhole()', true, Bool],
  ['let t = clock(); sleep(5); let u = clock(); u - t > 4 and u - t < 5000', true, Bool],
])

testGroup('System', [
  ['env("URSA_NO_SUCH_VARIABLE").isNone() and env("toString").isNone()', true, Bool],
  ['hostname().len() > 0', true, Bool],
  // `exit' never returns, so its type fits anywhere.
  ['let f = fn(n: Num): Str { if n > 0 { "positive" } else { exit(1) } }; f(1)', 'positive', Str],
])

test('Exit, and write to standard error', async (t) => {
  const {stdout, stderr, exitCode} = await run(
    ['eval', String.raw`write("out"); writeError("a"); writeError(env("LETTER").unwrapOr("") + "\n"); exit(3); print("not reached")`],
    {env: {LETTER: 'b'}, reject: false},
  )
  t.deepEqual([stdout, stderr, exitCode], ['out', 'ab', 3])
})

for (const [source, message] of [
  ['exit(256)', 'exit: 256 is not a whole number from 0 to 255'],
  ['exit(-1)', 'exit: -1 is not a whole number from 0 to 255'],
  ['exit(1/2)', 'exit: 0.5 is not a whole number from 0 to 255'],
  ['isTerminal(3)', 'isTerminal: 3 is not 0, 1 or 2'],
]) {
  test(`System error: ${source}`, async (t) => {
    const {stderr} = await run(['eval', source], {reject: false})
    t.true((stderr as string).endsWith(`\n\n${message}`))
  })
}

const terminalProgram = 'for i in range(3) { print(isTerminal(i).toString()) }; print(match terminalSize() { Some { value } => value.join("x"); None => "none" })'

test('Not a terminal', async (t) => {
  const {stdout} = await run(['eval', terminalProgram], {input: ''})
  t.is(stdout, 'false\nfalse\nfalse\nnone')
})

// `script' runs a program in a terminal.
const terminalTest = process.platform === 'linux' ? test : test.skip
terminalTest('A terminal', async (t) => {
  const {stdout} = await execa('script', ['-qec', 'stty columns 90 rows 30; "$URSA" eval "$PROGRAM"', '/dev/null'], {
    env: {URSA: ursaCommand, PROGRAM: terminalProgram, SHELL: '/bin/sh'},
  })
  t.is(stdout.replaceAll('\r', ''), 'true\ntrue\ntrue\n90x30')
})

test.serial('In a web browser there is no process', (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'process')!
  Object.defineProperty(globalThis, 'process', {value: undefined, configurable: true})
  let results
  let error
  try {
    results = [env('HOME'), isTerminal(0), isTerminal(1), isTerminal(2), terminalSize()]
    exit(0)
  } catch (error_) {
    error = error_
  } finally {
    Object.defineProperty(globalThis, 'process', descriptor)
  }
  t.deepEqual(results, [undefined, false, false, false, undefined])
  t.is((error as Error).message, 'exit: a program cannot end the web browser')
})

const inTempDir = async (source: string, options = {}) => run(['eval', `let d = tempDir(); ${source}`], options)

test('Dir.lines', async (t) => {
  const {stdout} = await inTempDir(String.raw`
    let show = fn(s: Str) {
      d.set("a", File { contents = s })
      let l: List<Str> = []
      for line in d.lines("a") { l.push(line) }
      print(l.len().toString() + ":" + l.join("|"))
    }
    show("")
    show("\n")
    show("one\r\ntwo\n\nlast é")
    show("one\n")
    // Lines that are longer than the parts in which the file is read.
    let long = repeat(100000, "é").join("")
    d.set("b", File { contents = long + "\n" + long + "\nend" })
    for line in d.lines("b") { print(line.len()) }
    for line in d.bytes().lines("a") { print(line.toStr().unwrapOr("?")) }
  `)
  t.is(stdout, '0:\n1:\n4:one|two||last é\n1:one\n100000\n100000\n3\none')
})

test('Dir.lines: a step can be used again', async (t) => {
  const {stdout} = await inTempDir(String.raw`
    d.set("a", File { contents = "1\n2\n3" })
    match d.lines("a") {
      Yielded { value; next } => {
        for line in next() { print(value + line) }
        for line in next() { print(value + line) }
      }
      Done => { print("done") }
    }
  `)
  t.is(stdout, '12\n13\n12\n13')
})

test('Dir.modified', async (t) => {
  const dir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(dir.removeCallback)
  const file = path.join(dir.name, 'a')
  fs.writeFileSync(file, '')
  fs.utimesSync(file, 1000, 2000)
  const {stdout} = await run(['eval', 'let d = fs(env("DIR").unwrapOr("")); print(d.modified("a").unwrapOr(0)); print(d.modified("b").isNone())'], {env: {DIR: dir.name}})
  t.is(stdout, '2000000\ntrue')
})

test('Dir.rename', async (t) => {
  const {stdout} = await inTempDir(`
    let show = fn() {
      for name in d.keys() { write(name + " ") }
      print("")
    }
    d.set("a", File { contents = "1" })
    d.rename("a", "b"); show()
    d.rename("b", "b"); show()
    d.set("a", File { contents = "2" })
    d.rename("a", "b"); show()
    print(d.get("b").unwrapOr(""))
    d.mkdir("sub").set("x", File { contents = "3" })
    d.rename("sub", "b"); show()
    print(d.dir("b").get("x").unwrapOr(""))
    d.set("a", File { contents = "4" })
    d.rename("a", "b"); show()
    print(d.get("b").unwrapOr(""))
  `)
  t.is(stdout, 'b \nb \nb \n2\nb \n3\nb \n4')
})

for (const [source, message] of [
  ['d.lines("a")', /a' does not exist$/],
  ['let _ = d.mkdir("a"); d.lines("a")', /a' is not a file$/],
  ['d.rename("a", "b")', /a' does not exist$/],
  ['let _ = d.mkdir("a"); d.rename("a", "../b")', /file name `..\/b' contains an invalid character$/],
] as Array<[string, RegExp]>) {
  test(`Dir error: ${source}`, async (t) => {
    const {stderr} = await inTempDir(source, {reject: false})
    t.regex(stderr as string, message)
  })
}

test('Dir.lines: not UTF-8', async (t) => {
  const {stderr} = await inTempDir('d.bytes().set("a", File { contents = bytes([255]) }); d.lines("a")', {reject: false})
  t.regex(stderr as string, /a' is not valid UTF-8$/)
})
