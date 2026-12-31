// Tests of Ark JSON made from the example programs, and of its schema.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import test from 'ava'
import {Ajv2020} from 'ajv/dist/2020.js'

import {compile as ursaCompile} from '../ursa/compiler.js'
import {checkSameWasm, testUrsaRelaxedGroup} from '../testutil.js'
import {ArkBooleanTraitType, ArkFloatTraitType, globalTypes} from './data.js'
import {compile} from './reader.js'
import {type ArkProgram, programToJs} from './serialize.js'
import {intNames} from './sized.js'

type Schema = {$defs: {exp: {anyOf: {prefixItems?: {const?: string, enum?: string[]}[]}[]}}}
const schema = JSON.parse(fs.readFileSync('doc/ark-json.schema.json', {encoding: 'utf-8'})) as Schema
const validate = new Ajv2020({strictTuples: false, allowUnionTypes: true}).compile(schema)

// The example programs that can be compiled, and one with each type of number.
const sources = fs.readdirSync('test').filter((file) => file.endsWith('.ursa')).map((file) => (
  [file, fs.readFileSync(`test/${file}`, {encoding: 'utf-8'}).replace(/^#!.*/, '')]
))
sources.push(['numbers', ['Num', 'Float', 'Float32', ...intNames].map((name) => `let x${name}: ${name} = 1`).join('\n')])
const programs = sources.flatMap(([file, source]) => {
  try {
    return [{file, exp: ursaCompile(source, undefined, undefined, {relaxed: true})}]
  } catch {
    return []
  }
})

test('Example programs are the same after being written and read', (t) => {
  t.true(programs.length > 50)
  for (const {file, exp} of programs) {
    const json = JSON.stringify(programToJs(exp))
    const program = JSON.parse(json) as ArkProgram
    t.true(validate(program), `${file}: ${JSON.stringify(validate.errors)}`)
    const fromJson = compile(program)
    t.is(JSON.stringify(programToJs(fromJson)), json, file)
    checkSameWasm(t, exp, fromJson)
  }
})

// Sort the fields of all the objects in some JSON.
function sortFields(value: unknown): unknown {
  if (value instanceof Array) {
    return value.map(sortFields)
  }
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value).toSorted().map(([name, field]) => [name, sortFields(field)]))
    : value
}

test('The order of fields does not matter', (t) => {
  for (const {exp} of programs) {
    checkSameWasm(t, exp, compile(sortFields(programToJs(exp))))
  }
})

test('The specification, schema and example programs have the same keywords', (t) => {
  const used = new Set<string>()
  const findKeywords = (code: unknown) => {
    if (code instanceof Array) {
      if (typeof code[0] === 'string') {
        used.add(code[0])
      }
      code.forEach(findKeywords)
    }
  }
  programs.forEach(({exp}) => findKeywords(programToJs(exp).code))
  const inSchema = schema.$defs.exp.anyOf.flatMap(({prefixItems}) => prefixItems?.[0].enum ?? prefixItems?.[0].const ?? [])
  const spec = fs.readFileSync('doc/ark-json.md', {encoding: 'utf-8'})
  const inSpec = [...spec.matchAll(/^\| `\["([^"]+)"/gm)].map(([, keyword]) => keyword)
  t.deepEqual([...new Set(inSpec)].toSorted(), [...new Set(inSchema)].toSorted())
  t.deepEqual(inSchema.filter((keyword) => !used.has(keyword)), [])
})

test('The specification gives all the built-in types', (t) => {
  const spec = fs.readFileSync('doc/ark-json.md', {encoding: 'utf-8'})
  const [, names] = /The built-in types are ([^|]*)/.exec(spec)!
  const inSpec = new Set([...names.matchAll(/`(\w+)`/g), ...spec.matchAll(/^\| `(\w+)` \| /gm)].map(([, name]) => name))
  t.deepEqual([...globalTypes.keys()].filter((name) => !inSpec.has(name)), [])
})

test('The example in the specification', (t) => {
  const [, example] = /```json\n([^`]*)```/.exec(fs.readFileSync('doc/ark-json.md', {encoding: 'utf-8'}))!
  const program = JSON.parse(example) as ArkProgram
  t.deepEqual(programToJs(ursaCompile(program.source!)), program)
})

test('The schema rejects invalid programs', (t) => {
  const program = {
    ark: 3, types: [], exps: [['Num']], code: 1,
  }
  t.true(validate(program))
  t.false(validate({...program, extra: 1}))
  t.false(validate({...program, code: ['nope']}))
  t.false(validate({...program, code: ['num', 'Float', 'Infinity']}))
  t.false(validate({...program, types: [{}]}))
})

testUrsaRelaxedGroup('A Float that is too big', [
  ['let x: Float = 1e400; x', Infinity, ArkFloatTraitType],
])

testUrsaRelaxedGroup('Enums with the same name', [
  ['enum E { A; B }; let v: Any = E.A; { enum E { A; C }; v is E.A }', false, ArkBooleanTraitType],
  ['enum E { A; B }; let v: Any = E.A; v is E.A', true, ArkBooleanTraitType],
  ['enum E { A; B }; let v: Any = 3; v is E.A', false, ArkBooleanTraitType],
])
