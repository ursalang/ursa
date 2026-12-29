// Run compiled programs from the command line.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import path from 'path'
import v8 from 'v8'

import {argvList, globals} from '../data.js'
import {programFromFile} from './file.js'
import {WasmRunner} from './run.js'

// Set the program's name and its arguments.
export function setArgv(args: string[]) {
  globals.set('argv', argvList(args))
}

// Allow deep recursion. Compiled programs run on their own stacks, whose size
// is the smaller of these numbers of kilobytes; the main stack is not affected,
// as its size has already been set.
export function enlargeStacks() {
  v8.setFlagsFromString('--stack-size=64000')
  v8.setFlagsFromString('--wasm-stack-switching-stack-size=64000')
}

// Report an error that stops a command.
export function reportError(error: unknown) {
  if (process.env.DEBUG) {
    console.error(error)
  } else {
    console.error(`${path.basename(process.argv[1])}: ${error}`)
  }
  process.exitCode = 1
}

// Run the program in an executable, given its file in base 64.
// ts-unused-exports:disable-next-line
export async function runExecutable(file: string) {
  setArgv(process.argv.slice(1))
  enlargeStacks()
  try {
    await new WasmRunner().run(programFromFile(Buffer.from(file, 'base64')))
  } catch (error) {
    reportError(error)
  }
}
