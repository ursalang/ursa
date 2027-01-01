// Compile programs to executables.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import path from 'path'

import {execa} from 'execa'
import tmp from 'tmp'

import {ArkError} from '../ark/error.js'
import {type WasmProgram} from '../ark/wasm/compiler.js'
import {programToFile} from '../ark/wasm/file.js'
import {buildLibrary} from '../ark/wasm/library.js'

// The directory that contains the programs `ursa-native', which makes executables,
// and `ursa-host', which each executable contains. See native/README.md.
const nativeDir = process.env.URSA_NATIVE_DIR
  ?? path.join(import.meta.dirname, '../../native/target/release')

export function hasNative(): boolean {
  return fs.existsSync(path.join(nativeDir, 'ursa-native'))
}

// Returns the contents of the executable.
export async function compileNative(program: WasmProgram): Promise<Uint8Array> {
  if (!hasNative()) {
    throw new ArkError(`Cannot make native programs: \`ursa-native' is not in ${nativeDir}`)
  }
  const dir = tmp.dirSync({unsafeCleanup: true})
  try {
    const [programFile, libraryFile, outputFile] = ['program.wasm', 'library.wasm', 'output'].map((name) => path.join(dir.name, name))
    fs.writeFileSync(programFile, programToFile(program))
    fs.writeFileSync(libraryFile, buildLibrary())
    const {stderr, failed} = await execa(
      path.join(nativeDir, 'ursa-native'),
      [path.join(nativeDir, 'ursa-host'), libraryFile, programFile, outputFile],
      {reject: false},
    )
    if (failed) {
      throw new ArkError(stderr)
    }
    return fs.readFileSync(outputFile)
  } finally {
    dir.removeCallback()
  }
}
