// Ursa source code formatter.
// © Reuben Thomas 2023-2024
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import path from 'path'
import {fileURLToPath} from 'url'

import {execaSync} from 'execa'
import tmp from 'tmp'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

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
        rev = "507d80a47a2491165f103ea39d31ff88853464ac",
      },
    },
  },
}`)
  const queryFile = path.join(__dirname, '../../lib/topiary/ursa.scm')
  const result = execaSync(
    'topiary',
    ['format', '--language', 'ursa', '--configuration', tmpConfigFile.name, '--query', queryFile],
    {input: expr, stripFinalNewline: false},
  )
  tmpConfigFile.removeCallback()
  return result.stdout
}
