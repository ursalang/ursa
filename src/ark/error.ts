// Ark errors.
// © Reuben Thomas 2023-2025
// Released under the MIT license.

import {type Interval} from 'ohm-js'

export class ArkError extends Error {
  constructor(message: string, public source?: Interval, options: ErrorOptions = {}) {
    super(`${source ? `${source.getLineAndColumnMessage()}\n` : ''}${message}`, options)
  }
}

export class ArkCompilerError extends ArkError {}

export class ArkCompilerErrors extends ArkCompilerError {
  constructor(messages: string[], options: ErrorOptions = {}) {
    super(messages.join('\n\n'), undefined, options)
  }
}

// An error that a native function reports to the user of a program, such
// as an invalid argument, as opposed to an internal error. It is reported
// at the place in the program where the native function was called.
export class ArkNativeError extends Error {}

// A call that was in progress when an error occurred: its location, if known, and the name of the function that it is in, or undefined for the top level.
export type TracedCall = {sourceLoc?: Interval, fnName?: string}

// Format a traceback, to follow an error message. The calls are in order from
// the most recent.
export function formatTraceback(calls: TracedCall[]): string {
  if (calls.length === 0) {
    return ''
  }
  const lines = calls.map(({sourceLoc, fnName}) => {
    const place = fnName === undefined ? 'at top level' : `in ${fnName}`
    if (sourceLoc === undefined) {
      return `  ${place}`
    }
    const {lineNum, line} = sourceLoc.getLineAndColumn()
    return `  line ${lineNum}\n    ${line}, ${place}`
  })
  return `\n\nTraceback (most recent call last)\n${lines.join('\n')}`
}
