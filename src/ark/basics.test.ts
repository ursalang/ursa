// Ark tests of basics using inline source snippets.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import test from 'ava'

import {
  debug,
} from './util.js'
import {
  ArkBooleanTraitType, ArkNumberTraitType, ArkStringTraitType,
  ArkListTraitType, ArkMapTraitType,
} from './data.js'
import {ArkState} from './interpreter.js'
import {compile} from './reader.js'

import {testArkGroup as testGroup} from '../testutil.js'
import {expToInst} from './flatten.js'
import {
  ArkAnyType, ArkFnType, ArkMethodType, ArkTraitType, ArkStructType, ArkMemberType,
} from './type.js'
import {typeEquals} from './type-check.js'

test('Undefined symbol', (t) => {
  const error = t.throws(() => new ArkState(expToInst(compile(['f']))))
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
  [['fn', [], 'Num', ['yield', 1]], 'yield may only be used in a generator'],
])

testGroup('Concrete values', [
  ['4', 4, ArkNumberTraitType],
  ['["str","hello é"]', 'hello é', ArkStringTraitType],
])

testGroup('Intrinsics', [
  ['["invoke",3,"add",4]', 7, ArkNumberTraitType],
  ['["invoke",["invoke",3,"add",4],"mul",5]', 35, ArkNumberTraitType],
  ['"pi"', Math.PI, ArkNumberTraitType],
  ['["seq","pi",["invoke",3,"add",5]]', 8, ArkNumberTraitType],
  ['["invoke",["invoke",3,"add",4],"equals",7]', true, ArkBooleanTraitType],
  ['["invoke",true,"not"]', false, ArkBooleanTraitType],
  ['["invoke",2,"bitwiseNot"]', -3, ArkNumberTraitType],
  ['["invoke",34,"bitwiseAnd",48]', 32, ArkNumberTraitType],
  ['["invoke",34,"bitwiseOr",48]', 50, ArkNumberTraitType],
  ['["invoke",34,"bitwiseXor",48]', 18, ArkNumberTraitType],
  ['["invoke",34,"shiftLeft",4]', 544, ArkNumberTraitType],
  ['["invoke",-34,"shiftRight",4]', -3, ArkNumberTraitType],
  ['["invoke",34,"shiftRightArith",4]', 2, ArkNumberTraitType],
])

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
  const error = t.throws(() => new ArkState(expToInst(compile(['break']))).run())
  t.not(error, undefined)
  t.is(error.message, 'break used outside a loop')
})

testGroup('loop and break', [
  ['["loop",["break",3]]', 3, ArkNumberTraitType],
])

testGroup('let', [
  ['["let",[["const","a","Num",3]],"a"]', 3, ArkNumberTraitType],
])

testGroup('Structs', [
  ['{"a":1,"=":2,"!=":3}', {a: 1, '=': 2, '!=': 3}, ArkAnyType],
  ['{"a":1,"b":["str","x"]}', {a: 1, b: 'x'}, ArkAnyType],
  ['["let",[["const","$P","Struct",["struct","P",["x","y"],{}]]],["new","$P",{"x":1,"y":2}]]', {x: 1, y: 2}, ArkAnyType],
  ['["let",[["const","$P","Struct",["struct","P",["x","y"],{"y":["fn",[],"Num",3]}]]],["prop","y",["new","$P",{"x":1,"y":[["prop","y","$P"]]}]]]', 3, ArkAnyType],
  ['["let",[["const","$P","Struct",["struct","P",["x"],{}]]],["seq",["impl","$P",{"twice":["fn",[["self","Any"]],"Num",["invoke",["prop","x","self"],"mul",2]]}],["invoke",["new","$P",{"x":4}],"twice"]]]', 8, ArkAnyType],
])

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

test('Trait method lookup through several supertraits', (t) => {
  const method = new ArkMethodType(new ArkFnType([], ArkNumberTraitType))
  const grandparent = new ArkTraitType('Grandparent', new Map([['m', method]]))
  const parent = new ArkTraitType('Parent', new Map(), new Set([grandparent]))
  const child = new ArkTraitType('Child', new Map(), new Set([parent]))
  t.is(child.getMethod('m'), method)
  t.is(child.getMethod('n'), undefined)
})

test('Invalid struct forms', (t) => {
  t.throws(() => compile(['struct', 'P', ['x', 'x'], {}]))
  t.throws(() => compile(['struct', 'P', ['x'], {y: ['fn', [], 'Num', 3]}]))
  t.throws(() => compile(['new', 'P']))
  t.throws(() => compile(['impl', 'P']))
})

test('Structs are nominal', (t) => {
  const members = () => new Map([['a', new ArkMemberType(ArkNumberTraitType)]])
  t.false(typeEquals(new ArkStructType('P', members()), new ArkStructType('P', members()), undefined))
})
