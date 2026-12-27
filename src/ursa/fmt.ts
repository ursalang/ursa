// Ursa source code formatter.
// © Reuben Thomas 2023-2024
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import os from 'os'
import path from 'path'
import {fileURLToPath} from 'url'

import {execaSync} from 'execa'
import tmp from 'tmp'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

// The commit of tree-sitter-ursa that Topiary uses.
const grammarRev = '185a1f672d7382b7814e7d581b7e5648102f3fd5'

// Topiary compiles the grammar into its cache the first time it is used,
// writing the compiled grammar in place. Another Topiary process that starts
// meanwhile finds the file incomplete and fails ("file too short"), as when
// tests run in parallel. So until a process has formatted once, it holds a
// lock shared by all processes, and the grammar is compiled at most once.
let grammarReady = false
export const lockName = `ursa-topiary-${grammarRev}.lock`
const lockDir = path.join(os.tmpdir(), lockName)
// A lock older than this is left over from a process that died.
export const staleLockMs = 5 * 60 * 1000

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function withGrammarLock<T>(f: () => T): T {
  for (;;) {
    try {
      fs.mkdirSync(lockDir)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        /* c8 ignore next 2 */
        throw error
      }
      try {
        if (Date.now() - fs.statSync(lockDir).mtimeMs > staleLockMs) {
          fs.rmSync(lockDir, {recursive: true, force: true})
          continue
        }
      } catch {
        /* c8 ignore next 2 -- The lock was released meanwhile. */
        continue
      }
      sleep(50)
    }
  }
  try {
    return f()
  } finally {
    fs.rmSync(lockDir, {recursive: true, force: true})
  }
}

export function format(
  expr: string,
  indentString: string = '    ',
): string {
  const tmpConfigFile = tmp.fileSync()
  // Ursa is not one of Topiary's built-in languages, so define it here.
  fs.writeFileSync(tmpConfigFile.fd, `\
{
  languages = {
    ursa = {
      extensions = ["ursa"],
      indent = "${indentString}",
      grammar.source.git = {
        git = "https://github.com/ursalang/tree-sitter-ursa",
        rev = "${grammarRev}",
      },
    },
  },
}`)
  const queryFile = path.join(__dirname, '../../lib/topiary/ursa.scm')
  const runTopiary = () => execaSync(
    'topiary',
    ['format', '--language', 'ursa', '--configuration', tmpConfigFile.name, '--query', queryFile],
    {input: expr, stripFinalNewline: false},
  )
  try {
    const result = grammarReady ? runTopiary() : withGrammarLock(runTopiary)
    grammarReady = true
    return result.stdout
  } finally {
    tmpConfigFile.removeCallback()
  }
}
