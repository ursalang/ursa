// Ark tests of basics using inline source snippets.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import test from 'ava'

import {
  debug,
} from './util.js'
import {
  ArkBooleanTraitType, ArkFloatTraitType, ArkNumberTraitType, ArkStringTraitType,
  ArkListTraitType, ArkMapTraitType, ArkVoidTraitType, ArkTypedId, toJs,
} from './data.js'
import {compile} from './reader.js'

import {testArkGroup as testGroup} from '../testutil.js'
import {arkToWasm} from './wasm/compiler.js'
import {runWasm} from './wasm/run.js'
import {
  ArkAnyType, ArkFnType, ArkInstantiatedType, ArkMethodType, ArkSelfType, type ArkType, ArkTypeVar, ArkUnknownType, ArkTraitType, ArkStructType, ArkMemberType,
} from './type.js'
import {typeEquals} from './type-check.js'

test('Undefined symbol', (t) => {
  const error = t.throws(() => compile(['f']))
  t.not(error, undefined)
  t.is(error.message, 'Undefined symbol f')
})

// Test that malformed programs give the right errors.
function testErrors(title: string, tests: [unknown, string][]) {
  test(title, (t) => {
    for (const [source, message] of tests) {
      t.throws(() => compile(source), {message}, JSON.stringify(source))
    }
  })
}

testErrors('Expressions used in the wrong place', [
  [['break'], 'break used outside a loop'],
  [['continue'], 'continue used outside a loop'],
  [['return', 1], 'return used outside a function'],
  [['yield', 1], 'yield used outside a function'],
  [['loop', ['launch', ['break']]], 'break used outside a loop'],
  [['fn', [], 'Num', ['launch', ['return', 1]]], 'return used outside a function'],
  [['fn', [], 'Num', ['yield', 1]], 'yield may only be used in a generator'],
])

testErrors('Malformed expressions', [
  [['str', 1], "Invalid 'str' str,1"],
  [['float', 'a'], "Invalid 'float' float,a"],
  [['num', '1.'], "Invalid 'num' num,1."],
  [['num', '1/0'], "Invalid 'num' num,1/0"],
  [0.5, "Invalid number 0.5: use 'num' or 'float'"],
  [['byte-string', 1, 256], "Invalid 'byte-string' byte-string,1,256"],
  [['byte-string', 'a'], "Invalid 'byte-string' byte-string,a"],
  [['let', 1], "Invalid 'let'"],
  [['let', [['let', 'a', 'Num', 1]], 'a'], 'Invalid let variable binding let,a,Num,1'],
  [['let', [['const', 'a', 'Nope', 1]], 'a'], 'Unknown type Nope'],
  [['fn', []], "Invalid 'fn'"],
  [['gen', [], 'Num', 1, true], "Invalid 'gen'"],
  [['fn', [['x']], 'Num', 1], 'Invalid function parameter'],
  [['prop', 'a'], "Invalid 'prop'"],
  [['set', 1], "Invalid 'set'"],
  [['set', 1, 2], 'Invalid lvalue'],
  [['let', [['const', 'a', 'Num', 1]], ['set', 'a', 2]], "Cannot assign to non-'var'"],
  [['map', [1]], 'Invalid map element'],
  [['if', true], "Invalid 'if'"],
  [['and', true], "Invalid 'and'"],
  [['or', true], "Invalid 'or'"],
  [['loop'], "Invalid 'loop'"],
  [['loop', ['break', 1, 2]], "Invalid 'break'"],
  [['loop', ['continue', 1]], "Invalid 'continue'"],
  [['launch'], "Invalid 'launch'"],
  [['await'], "Invalid 'await'"],
  [['fn', [], 'Num', ['return', 1, 2]], "Invalid 'return'"],
  [['gen', [], 'Num', ['yield', 1, 2]], "Invalid 'yield'"],
  [['struct', 'Num'], "Invalid 'struct'"],
  [['struct', 'Num', {}], "Invalid 'struct'"],
  [['enum', 'Num'], "Invalid 'enum'"],
  [['enum', 'Num', {}], "Invalid 'enum'"],
  [['isvariant', 1], "Invalid 'isvariant'"],
  [['error', 1], "Invalid 'error'"],
  [['new', 1], "Invalid 'new'"],
  [['impl', 1], "Invalid 'impl'"],
  [['invoke', 1], "Invalid 'invoke'"],
  [['call'], "Invalid 'call'"],
  [undefined, 'Invalid value undefined'],
])

// A program with a struct S and an enum E.
const program = (code: unknown, expCount = 20) => ({
  ark: 2,
  types: [
    {struct: 'S', members: [['const', 'a', 'Num']]},
    {enum: 'E', variants: {A: [['const', 'a', 'Num']]}},
    {},
  ],
  exps: Array.from({length: expCount}, () => ['Any']),
  code,
})

testErrors('Malformed programs', [
  [program(['struct', 1, {}]), "Invalid 'struct'"],
  [program(['struct', 0, {b: ['fn', [], 'Num', 1]}]), 'Invalid default for member b of S'],
  [program(['struct', 0, {a: 1}]), 'Invalid default for member a of S'],
  [program(['enum', 0, {}]), "Invalid 'enum'"],
  [program(['enum', 1, {B: {}}]), "Invalid variant B in 'enum'"],
  [program(['enum', 1, {A: 1}]), "Invalid variant A in 'enum'"],
  [program(['enum', 1, {A: {a: 1}}]), 'Invalid default for member a of E.A'],
  [program(['fn', [], 2, 1]), 'Invalid type {}'],
  [program(['fn', [], 3, 1]), 'Unknown type 3'],
  [program(1, 0), 'An expression has no type'],
  [{...program(1), ark: 99}, 'This program is in version 99 of Ark JSON, but only version 2 is supported'],
])

testGroup('Functions with less common types', [
  ['[["fn",[["s","Struct"],["d","Dir"],["u","Unknown"]],"Num",["return",4]],1,2,3]', 4, ArkNumberTraitType],
  ['[["fn",[],"Void",["return"]]]', undefined, ArkVoidTraitType],
])

testGroup('Concrete values', [
  ['4', 4, ArkNumberTraitType],
  ['["num","0.5"]', '0.5', ArkNumberTraitType],
  ['["num","-2/6"]', '-1/3', ArkNumberTraitType],
  ['["num","1267650600228229401496703205376"]', '1267650600228229401496703205376', ArkNumberTraitType],
  ['["str","hello é"]', 'hello é', ArkStringTraitType],
])

testGroup('Intrinsics', [
  ['["invoke",3,"add",4]', 7, ArkNumberTraitType],
  ['["invoke",["invoke",3,"add",4],"mul",5]', 35, ArkNumberTraitType],
  ['"pi"', Math.PI, ArkFloatTraitType],
  ['["seq","pi",["invoke",3,"add",5]]', 8, ArkNumberTraitType],
  ['["invoke",["invoke",3,"add",4],"equals",7]', true, ArkBooleanTraitType],
  ['["invoke",true,"not"]', false, ArkBooleanTraitType],
  ['["invoke",2,"bitwiseNot"]', -3, ArkNumberTraitType],
  ['["invoke",34,"bitwiseAnd",48]', 32, ArkNumberTraitType],
  ['["invoke",34,"bitwiseOr",48]', 50, ArkNumberTraitType],
  ['["invoke",34,"bitwiseXor",48]', 18, ArkNumberTraitType],
  ['["invoke",34,"shiftLeft",4]', 544, ArkNumberTraitType],
  ['["invoke",-34,"shiftRight",4]', -3, ArkNumberTraitType],
])

testGroup('Expressions with no static type', [
  // A function with the name of a keyword.
  ['["let",[["const","set","Fn",["fn",[["x","Num"]],"Num","x"]]],["call","set",3]]', 3, ArkNumberTraitType],
  ['["isvariant",3,"Option.Some"]', false, ArkBooleanTraitType],
  ['[["fn",[["l","List"]],"Num",["invoke","l","len"]],["list",1,2]]', 2, ArkNumberTraitType],
  ['["if",true,1,["error","no"]]', 1, ArkNumberTraitType],
])

// The types of a bare expression are only checked to find those that are not
// given.
test('A variable of the wrong type', (t) => {
  t.notThrows(() => compile(['let', [['const', 'a', 'Str', 1]], 'a']))
})

testGroup('Sequences', [
  ['["seq","pi",["invoke",3,"add",4]]', 7, ArkNumberTraitType],
])

testGroup('Conditionals', [
  ['["if",false,3,4]', 4, ArkNumberTraitType],
  ['["if",true,3,4]', 3, ArkNumberTraitType],
  ['["if",["invoke",["invoke",3,"add",4],"equals",7],1,0]', 1, ArkNumberTraitType],
  ['["or",false,true]', true, ArkBooleanTraitType],
  ['["and",true,true]', true, ArkBooleanTraitType],
])

test('Bare break', (t) => {
  const error = t.throws(() => compile(['break']))
  t.not(error, undefined)
  t.is(error.message, 'break used outside a loop')
})

testGroup('loop and break', [
  ['["loop",["break",3]]', 3, ArkNumberTraitType],
  ['["loop",["break"]]', undefined, ArkVoidTraitType],
])

testGroup('let', [
  ['["let",[["const","a","Num",3]],"a"]', 3, ArkNumberTraitType],
])

testGroup('Structs', [
  ['{"a":1,"=":2,"!=":3}', {a: 1, '=': 2, '!=': 3}, ArkAnyType],
  ['{"a":1,"b":["str","x"]}', {a: 1, b: 'x'}, ArkAnyType],
])

test('A program with a struct', async (t) => {
  const code = [
    'let',
    [['const', '$S', 'Struct', ['struct', 0, {a: ['fn', [], 'Num', 3]}]]],
    ['prop', 'a', ['new', '$S', {a: [['prop', 'a', '$S']]}]],
  ]
  t.is(toJs(await runWasm(arkToWasm(compile(program(code))))), 3)
})

testGroup('Lists', [
  ['["list",1,2,3]', [1, 2, 3], ArkListTraitType],
  ['["invoke",["list",1,2,3],"len"]', 3, ArkNumberTraitType],
  ['["invoke",["list",4,5,6],"get",1]', 5, ArkNumberTraitType],
  ['["invoke",["list",4,5,6],"set",1,2]', [4, 2, 6], ArkListTraitType],
])

testGroup('Maps', [
  ['["seq",["map",[["str","a"],1],[["str","b"],["invoke",2,"add",0]],[3,4]]]', new Map<unknown, unknown>([['a', 1], ['b', 2], [3, 4]]), ArkMapTraitType],
])

test('Unequal types of different kinds', (t) => {
  const fnType = new ArkFnType([], ArkNumberTraitType)
  t.false(typeEquals(ArkNumberTraitType, ArkStringTraitType, undefined))
  t.false(typeEquals(ArkNumberTraitType, fnType, undefined))
})

test('Equality of function types', (t) => {
  const fnType = (params: ArkType[], returnType: ArkType) => (
    new ArkFnType(params.map((ty) => new ArkTypedId('x', ty)), returnType)
  )
  const numToNum = fnType([ArkNumberTraitType], ArkNumberTraitType)
  t.true(typeEquals(numToNum, fnType([ArkNumberTraitType], ArkNumberTraitType), undefined))
  t.true(typeEquals(numToNum, new ArkFnType(undefined, ArkNumberTraitType), undefined))
  t.false(typeEquals(numToNum, fnType([ArkNumberTraitType], ArkStringTraitType), undefined))
  t.false(typeEquals(numToNum, fnType([ArkStringTraitType], ArkNumberTraitType), undefined))
  t.false(typeEquals(numToNum, fnType([], ArkNumberTraitType), undefined))
})

test('Equality of generic, unknown and Self types', (t) => {
  const listOf = (ty: ArkType) => new ArkInstantiatedType(ArkListTraitType, [ty])
  t.true(typeEquals(ArkListTraitType, listOf(ArkNumberTraitType), undefined))
  t.true(typeEquals(listOf(ArkNumberTraitType), ArkListTraitType, undefined))
  t.false(typeEquals(listOf(ArkNumberTraitType), new ArkInstantiatedType(new ArkStructType('Box', new Map(), [new ArkTypeVar()]), [ArkNumberTraitType]), undefined))
  t.false(typeEquals(ArkUnknownType, ArkUnknownType, undefined))
  t.true(typeEquals(ArkSelfType, ArkNumberTraitType, undefined, ArkNumberTraitType))
  t.true(typeEquals(ArkNumberTraitType, ArkSelfType, undefined, ArkNumberTraitType))
  t.throws(
    () => typeEquals(ArkSelfType, ArkNumberTraitType, undefined),
    {message: 'Self does not exist in this context'},
  )
})

// Where there is no process.stdout or process.stderr, as in a web browser, `write'
// and `writeError' send complete lines to the console.
for (const [fn, stream, method] of [['write', 'stdout', 'log'], ['writeError', 'stderr', 'error']] as const) {
  test.serial(`${fn} without ${stream}`, async (t) => {
    const descriptor = Object.getOwnPropertyDescriptor(process, stream)!
    const log = console[method]
    const lines: unknown[] = []
    const write = async (s: string) => runWasm(arkToWasm(compile([fn, ['str', s]])))
    Object.defineProperty(process, stream, {value: undefined, configurable: true})
    console[method] = (line) => {
      lines.push(line)
    }
    try {
      await write('a')
      await write('b\nc\nd')
      await write('\n')
    } finally {
      Object.defineProperty(process, stream, descriptor)
      console[method] = log
    }
    t.deepEqual(lines, ['ab\nc', 'd'])
  })
}

test('Trait method lookup through several supertraits', (t) => {
  const method = new ArkMethodType(new ArkFnType([], ArkNumberTraitType))
  const grandparent = new ArkTraitType('Grandparent', new Map([['m', method]]))
  const parent = new ArkTraitType('Parent', new Map(), new Set([grandparent]))
  const child = new ArkTraitType('Child', new Map(), new Set([parent]))
  t.is(child.getMethod('m'), method)
  t.is(child.getMethod('n'), undefined)
})

test('Invalid struct forms', (t) => {
  t.throws(() => compile(['new', 'P']))
  t.throws(() => compile(['impl', 'P']))
})

test('Structs are nominal', (t) => {
  const members = () => new Map([['a', new ArkMemberType(ArkNumberTraitType)]])
  t.false(typeEquals(new ArkStructType('P', members()), new ArkStructType('P', members()), undefined))
})
