// The process in which a program runs, and its terminal. In a web browser, there
// is neither.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {ArkNativeError} from './error.js'
import {type Exact, Fraction} from './exact.js'

// A web browser may have no `process', or only a part of it.
type PartialProcess = Partial<Pick<typeof process, 'env' | 'exit' | 'stdin' | 'stdout' | 'stderr'>>

function currentProcess(): PartialProcess {
  return globalThis.process ?? {}
}

export function exit(status: number | Exact): never {
  if (status instanceof Fraction || status < 0 || status > 255) {
    throw new ArkNativeError(`exit: ${status} is not a whole number from 0 to 255`)
  }
  const {exit: exitProcess} = currentProcess()
  if (exitProcess === undefined) {
    throw new ArkNativeError('exit: a program cannot end the web browser')
  }
  return exitProcess(Number(status))
}

export function env(name: string): string | undefined {
  const {env: variables = {}} = currentProcess()
  return Object.hasOwn(variables, name) ? variables[name] : undefined
}

// Whether a file descriptor (0, 1 or 2) is a terminal.
export function isTerminal(descriptor: number | Exact): boolean {
  const {stdin, stdout, stderr} = currentProcess()
  switch (Number(descriptor)) {
    case 0:
      return stdin?.isTTY ?? false
    case 1:
      return stdout?.isTTY ?? false
    case 2:
      return stderr?.isTTY ?? false
    default:
      throw new ArkNativeError(`isTerminal: ${descriptor} is not 0, 1 or 2`)
  }
}

// The numbers of columns and rows of the terminal to which output goes.
export function terminalSize(): [number, number] | undefined {
  const {stdout} = currentProcess()
  return stdout?.isTTY ? [stdout.columns, stdout.rows] : undefined
}
