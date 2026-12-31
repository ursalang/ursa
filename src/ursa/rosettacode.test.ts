// Ursa tests using the Rosetta Code examples.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import path from 'path'

import test from 'ava'

import {compile} from './compiler.js'
import {ursaTest, ursaRelaxedTest} from '../testutil.js'

const dir = 'rosettacode'

// Programs that use Any, so need relaxed mode.
const relaxed = new Set(['Anagrams', 'Averages-Mode', 'Loops-Break'])

// The arguments of programs that need them.
const programArgs = new Map([
  ['Anagrams', [`${dir}/unixdict.txt`]],
  ['Arithmetic-Integer', ['17', '-5']],
  ['Command-line arguments', ['one', 'two three']],
  ['Letter frequency', [dir]],
  ['Ordered words', [dir]],
  ['Sleep', ['50']],
])

// Programs that cannot be compiled, because they have an unbound variable.
const incomplete = new Set(['Conditional structures'])

// Every program in the directory is tested. In file names, `-' stands for the `/'
// in the name of a task.
const programs = fs.readdirSync(dir).filter((name) => name.endsWith('.ursa'))
for (const file of programs) {
  const name = path.basename(file, '.ursa')
  const program = path.join(dir, name)
  if (fs.existsSync(`${program}.stdout`)) {
    (relaxed.has(name) ? ursaRelaxedTest : ursaTest)(name, program, programArgs.get(name))
  } else if (!incomplete.has(name)) {
    // The program does not end, or its output varies.
    test(`${name} (only compiled)`, (t) => {
      t.notThrows(() => compile(fs.readFileSync(`${program}.ursa`, {encoding: 'utf-8'}), undefined, undefined, {relaxed: relaxed.has(name)}))
    })
  }
}
