#!/usr/bin/env node
// Compare the speed of the targets.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.
//
// Usage: bench.js [FILE.ursa...]
//
// Prints the median time in milliseconds to run each program, not counting
// its compilation, except that from WebAssembly to machine code.
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

import { evalArkJs, flatToJs } from '../lib/ark/compiler/index.js'
import { toJs } from '../lib/ark/data.js'
import { expToInsts } from '../lib/ark/flatten.js'
import { ArkState } from '../lib/ark/interpreter.js'
import { arkToWasm } from '../lib/ark/wasm/compiler.js'
import { runWasm } from '../lib/ark/wasm/run.js'
import { compile } from '../lib/ursa/compiler.js'

const runs = 5

const targets = {
  ark(exp) {
    const { first } = expToInsts(exp)
    return () => new ArkState(first).run()
  },
  js(exp) {
    const source = flatToJs(expToInsts(exp))
    return () => evalArkJs(source)
  },
  wasm(exp) {
    const program = arkToWasm(exp)
    return () => runWasm(program)
  },
}

const benchDir = fileURLToPath(new URL('../test/bench/', import.meta.url))
const files = process.argv.length > 2
  ? process.argv.slice(2)
  : fs.readdirSync(benchDir).map((file) => path.join(benchDir, file))

console.log(['program', ...Object.keys(targets)].map((s) => s.padStart(12)).join(''))
for (const file of files) {
  const exp = compile(fs.readFileSync(file, { encoding: 'utf8' }))
  const results = new Set()
  const times = []
  for (const prepare of Object.values(targets)) {
    const run = prepare(exp)
    const samples = []
    for (let i = 0; i < runs; i += 1) {
      const start = performance.now()
      results.add(toJs(await run()))
      samples.push(performance.now() - start)
    }
    times.push(samples.sort((a, b) => a - b)[Math.floor(runs / 2)])
  }
  if (results.size > 1) {
    throw new Error(`${file}: the targets give different results: ${[...results].join(', ')}`)
  }
  console.log([path.basename(file, '.ursa'), ...times.map((t) => t.toFixed(1))].map((s) => s.padStart(12)).join(''))
}
