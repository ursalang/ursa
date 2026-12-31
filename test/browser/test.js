#!/usr/bin/env node
// Test that programs do the same in a browser as in Node.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.
//
// Usage: test.js DRIVER [CAPABILITIES]
//
// DRIVER is a WebDriver server, such as safaridriver or geckodriver, and
// CAPABILITIES is JSON that describes the browser to use, if the driver needs it.
import { spawn } from 'child_process'
import fs from 'fs'
import http from 'http'
import path from 'path'
import { setTimeout } from 'timers/promises'
import { fileURLToPath } from 'url'
import { nodeResolve } from '@rollup/plugin-node-resolve'
import { rollup } from 'rollup'

import { runProgram } from './program.js'

const [driver, capabilities = '{}'] = process.argv.slice(2)
const driverPort = 4567
const dir = fileURLToPath(new URL('.', import.meta.url))

// Leave out programs that use Node's facilities, or are for interactive mode, and
// Rosetta Code programs whose output is not tested, because they never end (or
// only by running out of stack), or it varies.
const nodeOnly = /\bjslib\b|\b(?:fs|tempDir)\(|\bargv\b|\bprocess\b|\b(?:readLine|readAll|lines)\(/
const programFiles = [path.join(dir, '..'), path.join(dir, '../../rosettacode')].flatMap((d) => (
  fs.readdirSync(d).filter((file) => /^(?!repl-).*\.ursa$/.test(file)).map((file) => path.join(d, file))
)).filter((file) => path.basename(path.dirname(file)) !== 'rosettacode' || fs.existsSync(file.replace(/ursa$/, 'stdout')))

const tests = [
  ...programFiles
    .map((file) => ({ name: path.basename(file), source: fs.readFileSync(file, 'utf-8').replace(/^#!.*/, '') }))
    .filter(({ source }) => !nodeOnly.test(source)),
  {
    name: 'error after waiting, in a function called by a task',
    source: `\
let f = fn(l: List<Num>): Num { sleep(1); l.get(3) }
let g = fn(): Num { let t = launch { f([1]) + 1 }; await t }
g() + 1`,
  },
  { name: 'value of the wrong type', source: 'let f = fn(x: Any): Num { x }\nf("a")' },
  // The number of calls that are possible depends on the browser.
  { name: 'stack overflow', source: 'let f = fn(n: Num): Num { f(n + 1) + 1 }\nf(1)', lines: 9 },
  { name: 'interrupted loop', source: 'print("start"); loop {}', timeout: 500 },
]

// Replace what the compiler uses of Node, none of which is needed to run
// programs in a browser.
const stubs = {
  name: 'stubs',
  resolveId: (id) => (['child_process', 'fs', 'os', 'path', 'util'].includes(id) ? `\0${id}` : null),
  load: (id) => (id.startsWith('\0') ? 'export default {}' : null),
  transform: (code, id) => (id.endsWith('.json') ? `export default ${code}` : null),
}

async function bundle() {
  const build = await rollup({
    input: path.join(dir, 'program.js'), onwarn() {}, plugins: [stubs, nodeResolve({ browser: true })],
  })
  const { output } = await build.generate({
    format: 'iife', name: 'ursa', inlineDynamicImports: true, banner: 'globalThis.process = {env: {}}',
  })
  return output[0].code
}

// Send a command to the driver.
async function command(method, url, body) {
  const response = await fetch(`http://127.0.0.1:${driverPort}/session${url}`, {
    method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  })
  const { value } = await response.json()
  if (!response.ok) {
    throw new Error(`${method} ${url}: ${value.error}: ${value.message}`)
  }
  return value
}

// Try until the driver is ready, and the browser starts: on a slow machine,
// Safari can take longer to start than its driver waits.
async function startSession() {
  const deadline = Date.now() + 180_000
  for (;;) {
    try {
      return await command('POST', '', { capabilities: { alwaysMatch: JSON.parse(capabilities) } })
    } catch (error) {
      if (Date.now() > deadline) {
        throw error
      }
      await setTimeout(500)
    }
  }
}

// Safari's stacks don't say where in a function each call is, so its errors
// have no location, and their tracebacks have only the names of functions.
function withoutLocations(error) {
  return error
    ?.replace(/^Error: Line .*?\n\n/s, 'Error: ')
    .replaceAll(/^ {2}line \d+\n {4}.*, (in .*|at top level)$/gm, '  $1')
}

const script = await bundle()
const server = http.createServer((request, response) => {
  const isScript = request.url === '/ursa.js'
  response.setHeader('Content-Type', `${isScript ? 'text/javascript' : 'text/html'}; charset=utf-8`)
  response.end(isScript ? script : '<!DOCTYPE html><title>Ursa</title><script src="ursa.js"></script>')
})
await new Promise((resolve) => {
  server.listen(0, '127.0.0.1', resolve)
})
const driverProcess = spawn(driver, ['--port', driverPort], { stdio: 'inherit' })
let session
let failures = 0
try {
  const { sessionId, capabilities: { browserName, browserVersion } } = await startSession()
  session = `/${sessionId}`
  console.log(`${browserName} ${browserVersion}`)
  await command('POST', `${session}/timeouts`, { script: 60000 })
  await command('POST', `${session}/url`, { url: `http://127.0.0.1:${server.address().port}/` })
  for (const { name, source, timeout, lines } of tests) {
    const summary = ({ output, result, error }) => (
      `${output}${error === undefined ? `Result: ${result}` : error.split('\n').slice(0, lines).join('\n')}`
    )
    const expected = await runProgram(source, timeout)
    const actual = await command('POST', `${session}/execute/async`, {
      script: 'const done = arguments[2]; ursa.runProgram(arguments[0], arguments[1] ?? undefined).then(done, (e) => done({error: `failed: ${e}`}))',
      args: [source, timeout ?? null],
    })
    const { stack } = actual
    if (/wasm-function\[\d+\]$/m.test(stack)) {
      expected.error = withoutLocations(expected.error)
      // The traceback also has the function in which the error occurred.
      actual.error = actual.error.replace(/(\n\nTraceback .*)\n.*/, '$1').replace(/\n\nTraceback .*$/, '')
    }
    if (summary(actual) === summary(expected)) {
      console.log(`✔ ${name}`)
    } else {
      failures += 1
      console.log(`✘ ${name}\nExpected:\n${summary(expected)}\nActual:\n${summary(actual)}`)
      if (stack) {
        console.log(`Browser's stack:\n${stack.split('\n').slice(0, 10).join('\n')}`)
      }
    }
  }
} finally {
  if (session !== undefined) {
    await command('DELETE', session)
  }
  driverProcess.kill()
  server.close()
}
console.log(failures === 0 ? `All ${tests.length} programs passed` : `${failures} of ${tests.length} programs failed`)
process.exitCode = failures === 0 ? 0 : 1
