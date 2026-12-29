#!/usr/bin/env node
// Measure the speed of programs.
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

import { arkToWasm } from '../lib/ark/wasm/compiler.js'
import { runWasm } from '../lib/ark/wasm/run.js'
import { compile } from '../lib/ursa/compiler.js'

const runs = 5

const benchDir = fileURLToPath(new URL('../test/bench/', import.meta.url))
const files = process.argv.length > 2
  ? process.argv.slice(2)
  : fs.readdirSync(benchDir).map((file) => path.join(benchDir, file))

for (const file of files) {
  const program = arkToWasm(compile(fs.readFileSync(file, { encoding: 'utf8' })))
  const samples = []
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now()
    await runWasm(program)
    samples.push(performance.now() - start)
  }
  const median = samples.sort((a, b) => a - b)[Math.floor(runs / 2)]
  console.log([path.basename(file, '.ursa'), median.toFixed(1)].map((s) => s.padStart(12)).join(''))
}
