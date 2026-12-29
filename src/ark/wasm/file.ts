// Write compiled programs to files, and read them back.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import programVersion from '../../version.js'
import {ArkError} from '../error.js'
import {IntervalClass} from '../interval.js'
import {type WasmProgram} from './compiler.js'
import {name, sized} from './encoder.js'

// A file is the program's WebAssembly module, with everything else that is
// needed to run it, as JSON, in a custom section with this name. The section
// is the last, so does not change the positions of instructions.
const sectionName = 'ursa'

type Info = Omit<WasmProgram, 'bytes' | 'positions'> & {
  // The version of Ursa that made the file. Others may import different
  // functions.
  version: string
  // The program's source, and that of the prelude, if it uses that.
  sources: string[]
  // The offset of each instruction that has a source location, the index of
  // its source, and the start and end of its location.
  positions: [offset: number, source: number, start: number, end: number][]
}

export function programToFile({bytes, positions, ...rest}: WasmProgram): Uint8Array {
  const sources = [...new Set([...positions.values()].map(({sourceString}) => sourceString))]
  const info: Info = {
    ...rest,
    version: programVersion,
    sources,
    positions: [...positions].map(([offset, {sourceString, startIdx, endIdx}]) => (
      [offset, sources.indexOf(sourceString), startIdx, endIdx]
    )),
  }
  const json = new TextEncoder().encode(JSON.stringify(info))
  return Uint8Array.from([...bytes, 0, ...sized([...name(sectionName), ...json])])
}

// Whether a file is a WebAssembly module.
export function isWasm(file: Uint8Array): boolean {
  return new TextDecoder().decode(file.subarray(0, 4)) === '\0asm'
}

export function programFromFile(file: Uint8Array): WasmProgram {
  const bytes = Uint8Array.from(file)
  const [json] = WebAssembly.Module.customSections(
    new WebAssembly.Module(bytes, {builtins: ['js-string']}),
    sectionName,
  )
  if (json === undefined) {
    throw new ArkError('This WebAssembly file was not made by Ursa')
  }
  const {version, sources, positions, ...rest} = JSON.parse(new TextDecoder().decode(json)) as Info
  if (version !== programVersion) {
    throw new ArkError(`This program was compiled by version ${version} of Ursa, but this is version ${programVersion}`)
  }
  return {
    ...rest,
    bytes,
    positions: new Map(positions.map(([offset, source, start, end]) => (
      [offset, new IntervalClass(sources[source], start, end)]
    ))),
  }
}
