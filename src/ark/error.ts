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
