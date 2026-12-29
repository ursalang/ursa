// Ursa command-line front-end and REPL.
// © Reuben Thomas 2023-2025
// Released under the GPL version 3, or (at your option) any later version.

import {once} from 'events'
import path from 'path'
import v8 from 'v8'
import * as readline from 'readline'
// eslint-disable-next-line n/no-deprecated-api -- Recoverable is only deprecated without `new'.
import {Recoverable, start as startRepl, type ReplOptions} from 'repl'
import {Readable} from 'stream'
import {setImmediate} from 'timers/promises'
import {fileURLToPath} from 'url'

import {ArgumentParser, RawDescriptionHelpFormatter} from 'argparse'
import envPaths from 'env-paths'
import fs, {type PathOrFileDescriptor} from 'fs-extra'
import tildify from 'tildify'
import {rollup} from 'rollup'
import {nodeResolve} from '@rollup/plugin-node-resolve'
import tmp from 'tmp'

import programVersion from '../version.js'
import {debug} from '../ark/util.js'
import {
  globals, jsGlobals, argvList, toJs, ArkVoid, type ArkVal, ArkString, type ArkRef,
} from '../ark/data.js'
import {type ArkExp} from '../ark/code.js'
import {ArkState} from '../ark/interpreter.js'
import {compile as arkCompile} from '../ark/reader.js'
import {Session} from '../ark/session.js'
import {serializeProgram, serializeVal} from '../ark/serialize.js'
import {runWithTraceback, compile as ursaCompile, isIncomplete} from './compiler.js'
import {format} from './fmt.js'
import {
  arkToJs, evalArkJs, preludeJs, runtimeContext,
} from '../ark/compiler/index.js'
import {expToInst} from '../ark/flatten.js'
import {arkToWasm} from '../ark/wasm/compiler.js'
import {runWasm} from '../ark/wasm/run.js'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

if (process.env.DEBUG) {
  Error.stackTraceLimit = Infinity
}

const historyFile = process.env.URSA_HISTORY
  ?? path.join(envPaths('ursa', {suffix: ''}).config, 'history')

// Read and process arguments
const parser = new ArgumentParser({
  description: 'The Ursa language.',
  formatter_class: RawDescriptionHelpFormatter,
  epilog: `\`-' given as a file name means standard input or output.

If just one non-option argument is given, Ursa treats it as a FILE to be \`run'.

Command line history is saved to the file given by the environment variable
URSA_HISTORY (default: ${tildify(historyFile)})`,
})
parser.add_argument('--version', {
  action: 'version',
  version: `%(prog)s ${programVersion}
© 2023-2025 Reuben Thomas <rrt@sc3d.org>
https://github.com/ursalang/ursa
Distributed under the GNU General Public License version 3, or (at
your option) any later version. There is no warranty.`,
})
parser.add_argument('--syntax', {
  default: 'ursa', choices: ['ursa', 'json'], help: 'syntax to use [default: ursa]',
})
const strictness = parser.add_mutually_exclusive_group()
strictness.add_argument('--relaxed', {
  action: 'store_true', default: undefined, help: 'allow the type Any [default in interactive mode]',
})
strictness.add_argument('--strict', {
  action: 'store_false', dest: 'relaxed', help: 'forbid the type Any [default otherwise]',
})
parser.add_argument('--target', {
  default: 'ark', choices: ['ark', 'js', 'wasm'], help: 'compile target to use [default: ark]',
})

const subparsers = parser.add_subparsers({description: 'action to take'})

function addExecArgs(parser: ArgumentParser) {
  parser.add_argument('argument', {metavar: 'ARGUMENT', help: 'arguments to the Ursa program', nargs: '*'})
  parser.add_argument('--output', '-o', {metavar: 'FILE', help: 'JSON output file [default: standard output]'})
  parser.add_argument('--interactive', '-i', {action: 'store_true', help: 'enter interactive mode after running given code'})
}

const runParser = subparsers.add_parser('run', {aliases: ['r'], description: 'Run Ursa program'})
runParser.set_defaults({func: runCommand})
runParser.add_argument('source', {metavar: 'FILE', help: 'Ursa program to run'})
addExecArgs(runParser)

const evalParser = subparsers.add_parser('eval', {aliases: ['e'], description: 'Evaluate Ursa expression'})
evalParser.set_defaults({func: evalCommand})
evalParser.add_argument('source', {metavar: 'CODE', help: 'Ursa code to evaluate'})
addExecArgs(evalParser)

const interactParser = subparsers.add_parser('interact', {aliases: ['i', 'repl', 'interactive'], description: 'Run in interactive mode'})
interactParser.set_defaults({func: interactCommand})

const compileParser = subparsers.add_parser('compile', {aliases: ['c'], description: 'Compile source code to JSON'})
compileParser.set_defaults({func: compileCommand})
compileParser.add_argument('source', {metavar: 'FILE', help: 'Ursa program to compile'})
compileParser.add_argument('--output', '-o', {metavar: 'FILE', help: "JSON output file [`-' for standard output]"})
compileParser.add_argument('--executable', '-x', {action: 'store_true', help: 'Output a complete executable'})

const fmtParser = subparsers.add_parser('fmt', {aliases: ['f', 'format'], description: 'Format source code'})
fmtParser.set_defaults({func: fmtCommand})
fmtParser.add_argument('source', {metavar: 'FILE', help: 'source code to format'})
fmtParser.add_argument('--output', '-o', {metavar: 'FILE', help: 'output file [default: standard output]'})
fmtParser.add_argument('--indent', {metavar: 'STRING', help: 'indent string'})

interface Args {
  // Global arguments
  syntax: string
  relaxed: boolean | undefined
  func: (args: Args) => Promise<void>

  // Run/compile/eval arguments
  source: string
  argument: string[]
  output: string | undefined
  interactive: boolean
  target: string
  executable: boolean

  // Format arguments
  width: number
  indent: string
  onelineFactor: number
}

// Utility routines.

// Get output filename, if any
type OutputFileResult<T extends boolean> =
  T extends true ? PathOrFileDescriptor : (PathOrFileDescriptor | undefined)
function getOutputFile<T extends boolean>(args: Args, useStdoutIfUndefined: T): OutputFileResult<T>
function getOutputFile(
  args: Args,
  useStdoutIfUndefined: boolean,
): OutputFileResult<typeof useStdoutIfUndefined> {
  let outputFile: PathOrFileDescriptor | undefined = args.output
  if (outputFile === '-' || (useStdoutIfUndefined && outputFile === undefined)) {
    outputFile = process.stdout.fd
  }
  return outputFile
}

// Program name for argv[0]
let prog: string

// Use standard input if requested
function getInputFile(args: Args): PathOrFileDescriptor {
  let inputFile: PathOrFileDescriptor = args.source
  if (args.source !== '-') {
    prog = inputFile
  } else {
    inputFile = process.stdin.fd
    prog = '(stdin)'
  }
  return inputFile
}

function readSourceFile(inputFile: PathOrFileDescriptor) {
  const source = fs.readFileSync(inputFile, {encoding: 'utf-8'})
  if (source.startsWith('#!')) {
    return source.substring(source.indexOf('\n'))
  }
  return source
}

function compile(
  args: Args,
  exp: string,
  session?: Session,
): ArkExp {
  let compiled: ArkExp
  if (args.syntax === 'json') {
    compiled = arkCompile(JSON.parse(exp), session)
  } else {
    compiled = ursaCompile(exp, undefined, undefined, {relaxed: args.relaxed, session})
  }
  if (process.env.DEBUG) {
    console.log('Compiled Ark')
    debug(compiled, null)
  }
  return compiled
}

const prompt = '> '
const continuationPrompt = '| '

// Read entries from a terminal with Node's REPL, which provides editing of
// multi-line entries, and history.
async function readTerminal(isIncomplete: (source: string) => boolean, evaluate: (source: string) => Promise<void>) {
  const evaluated: string[] = []
  let evaluation: Promise<void> | undefined
  // Node's REPL does not wait for one entry to be evaluated before reading
  // more, so hold back the input that follows each line until it has been.
  async function* readLines() {
    process.stdin.setEncoding('utf-8')
    try {
      for await (const chunk of process.stdin) {
        for (const line of (chunk as string).split(/(?<=\n|\r(?!\n))/)) {
          yield line
          await setImmediate() // Let the REPL act on the line.
          await evaluation
        }
      }
    } catch {} // Standard input is destroyed below.
  }
  const input = Object.assign(Readable.from(readLines()), {
    setRawMode(mode: boolean) {
      process.stdin.setRawMode(mode)
    },
  })
  const errors: unknown[] = []
  // The types lack `historySize'.
  const options: ReplOptions & {historySize: number} = {
    prompt,
    input,
    output: process.stdout,
    terminal: true,
    historySize: Infinity,
    // Node's colors and completion are for JavaScript; make Tab indent instead.
    useColors: false,
    preview: false,
    completer: () => [['    '], ''],
    // This is only used for errors in entries made with `.editor' or `.load'.
    writer: (error: Error) => error.message,
    eval(line, _context, _file, callback) {
      // Node separates the lines of an entry with `\r', and ends it with `\n'.
      const source = line.replace(/\n$/, '').replaceAll('\r', '\n')
      if (isIncomplete(source)) {
        callback(new Recoverable(new SyntaxError('Incomplete input')), undefined)
        return
      }
      evaluated.push(source)
      const evaluateEntry = async () => {
        // Make Ctrl-C send a signal, to interrupt the evaluation.
        process.stdin.setRawMode(false)
        await evaluate(source)
        process.stdin.setRawMode(true);
        (callback as (error: Error | null) => void)(null)
      }
      evaluation = evaluateEntry().catch((error: unknown) => {
        errors.push(error)
        server.close()
      })
    },
  }
  const server = startRepl(options)
  server.defineCommand('clear', {help: 'Alias for .break', action: server.commands.break!.action})
  server.defineCommand('load', {help: 'Load Ursa code from a file into the REPL session', action: server.commands.load!.action})
  // Node's `.save' does not save multi-line entries correctly.
  server.defineCommand('save', {
    help: server.commands.save!.help,
    action(file) {
      try {
        fs.writeFileSync(file, `${evaluated.join('\n')}\n`)
        console.log(`Session saved to: ${file}`)
      } catch (error) {
        console.error((error as Error).message)
      }
      server.displayPrompt()
    },
  })
  if (fs.existsSync(historyFile)) {
    const entries = fs.readFileSync(historyFile, {encoding: 'utf-8'}).split('\n').filter((entry) => entry !== '');
    (server as unknown as {history: string[]}).history = entries.reverse()
  }
  server.on('history', (history: string[]) => {
    // Remove any older duplicate of the new entry.
    const duplicate = history.indexOf(history[0], 1)
    if (duplicate !== -1) {
      history.splice(duplicate, 1)
    }
    fs.ensureDirSync(path.dirname(historyFile))
    fs.writeFileSync(historyFile, `${history.toReversed().join('\n')}\n`)
  })
  await once(server, 'exit')
  process.stdin.destroy()
  if (errors.length > 0) {
    throw errors[0]
  }
}

// Read entries from standard input when it or the output is not a terminal.
async function readStdin(isIncomplete: (source: string) => boolean, evaluate: (source: string) => Promise<void>) {
  let entry = ''
  process.stdout.write(prompt)
  for await (const line of readline.createInterface({input: process.stdin})) {
    entry += line
    if (isIncomplete(entry)) {
      entry += '\n'
      process.stdout.write(continuationPrompt)
    } else {
      await evaluate(entry)
      entry = ''
      process.stdout.write(prompt)
    }
  }
  if (entry !== '') {
    // Report the error in the unfinished entry.
    await evaluate(entry.trimEnd())
    process.stdout.write(prompt)
  }
}

async function repl(args: Args, frame = new ArkState().frame, session = new Session()): Promise<ArkVal> {
  console.log(`Welcome to Ursa ${programVersion}.`)
  let result: ArkVal = ArkVoid()
  const evaluate = async (source: string) => {
    // Interrupting an entry stops it, and returns to the prompt.
    const interrupt = new AbortController()
    const interruptHandler = () => {
      interrupt.abort()
    }
    process.once('SIGINT', interruptHandler)
    const undoDeclarations = session.checkpoint()
    try {
      // Interactive mode is relaxed unless --strict is given.
      const exp = compile({...args, relaxed: args.relaxed ?? true}, source, session)
      result = await runWithTraceback(new ArkState(expToInst(exp, session.programImpls), frame), interrupt.signal)
      if (result !== ArkVoid()) {
        debug(toJs(result))
      }
    } catch (error) {
      undoDeclarations()
      frame.locals.length = session.env.top().locals.length
      if (interrupt.signal.aborted) {
        console.log('interrupted!')
      } else if (process.env.DEBUG) {
        throw error
      } else {
        console.error(error instanceof Error ? error.message : error)
      }
    } finally {
      process.removeListener('SIGINT', interruptHandler)
    }
  }
  const read = process.stdin.isTTY && process.stdout.isTTY ? readTerminal : readStdin
  await read((source) => args.syntax === 'ursa' && isIncomplete(source), evaluate)
  return result
}

// Sub-command action routines.

async function runCode(source: string, args: Args) {
  const outputFile = getOutputFile(args, false)
  // Any otherwise uncaught exception is reported as an error.
  const ark = new ArkState()
  // Add command-line arguments.
  const ursaArgv = argvList([prog, ...args.argument])
  globals.set('argv', ursaArgv)
  jsGlobals.set('argv', ursaArgv)
  // Run the program
  let result: ArkVal | undefined
  const session = args.interactive ? new Session() : undefined
  if (source !== undefined) {
    const exp = compile(args, source, session)
    if (args.target === 'ark') {
      const flat = expToInst(exp, session?.programImpls)
      ark.inst = flat
      result = await runWithTraceback(ark)
    } else if (args.target === 'wasm') {
      if (args.interactive) {
        throw new Error('The WASM target does not support interactive mode yet')
      }
      // Allow deep recursion. Compiled programs run on their own stacks, whose size
      // is the smaller of these numbers of kilobytes; the main stack is not
      // affected, as its size has already been set.
      v8.setFlagsFromString('--stack-size=64000')
      v8.setFlagsFromString('--wasm-stack-switching-stack-size=64000')
      result = await runWasm(arkToWasm(exp))
    } else {
      const refs: ArkRef[] = []
      result = await evalArkJs(arkToJs(exp, prog), prog, session?.programImpls, refs)
      ark.push(refs)
    }
  }
  if (source === undefined || args.interactive) {
    result = await repl(args, ark.frame, session)
  }
  if (outputFile !== undefined) {
    const output = serializeVal(result ?? ArkVoid()) ?? 'null'
    fs.writeFileSync(outputFile, output)
  }
}

async function evalCommand(args: Args) {
  prog = '(eval)'
  await runCode(args.source, args)
}

async function runCommand(args: Args) {
  const inputFile = getInputFile(args)
  await runCode(readSourceFile(inputFile), args)
}

async function interactCommand(args: Args) {
  await repl(args)
}

async function buildRuntime(inputFile: string) {
  const bundle = await rollup({
    input: inputFile,
    /* c8 ignore next */
    onwarn: () => {}, // Discard warnings from rollup
    plugins: [nodeResolve()],
  })
  const result = await bundle.generate({})
  await bundle.close()
  return result.output[0].code
}

function recordKeys<K extends PropertyKey, T>(object: Record<K, T>) {
  return Object.keys(object) as (K)[]
}

async function compileCommand(args: Args) {
  const outputFile = getOutputFile(args, true)
  // Any otherwise uncaught exception is reported as an error.
  // Read input
  const inputFile = getInputFile(args)
  const source = readSourceFile(inputFile)
  const exp = compile(args, source)
  let output = ''
  if (args.target === 'ark') {
    if (args.executable) {
      if (path.basename(process.argv[1]) === 'cli.ts') {
        /* c8 ignore next 2 -- Only when run from the source code. */
        throw new Error('Cannot create executable from test-run.sh')
      }
      output += `#!/usr/bin/env -S ${process.argv0} --no-warnings ${process.argv[1]} --syntax=json run\n`
    }
    output += serializeProgram(exp)
  } else if (args.target === 'wasm') {
    if (args.executable) {
      throw new Error('The WASM target does not support executables yet')
    }
    fs.writeFileSync(outputFile, arkToWasm(exp).bytes)
    return
  } else if (args.executable) {
    // Read prelude but elide the "use strict" line.
    const prelude = preludeJs.slice(preludeJs.indexOf('\n') + 1)
    const names = []
    for (const k of recordKeys<string, unknown>(runtimeContext)) {
      names.push(k)
    }
    output += `import {${names.join(', ')}} from '${path.join(__dirname, '../../lib/ark/data.js')}'\n`
    output += `import {run, spawn} from '${path.join(__dirname, '../../node_modules/effection/esm/mod.js')}'\nlet prelude = ${prelude};
(await (run(prelude))).members.forEach((val, sym) => jsGlobals.set(sym, val))\n`
    output += `jsGlobals.set('argv', new ArkList(
  [ArkString(process.argv[1]), ...process.argv.slice(2).map((s) => ArkString(s))],
));\n`
    const code = arkToJs(exp, prog).code
    const codeTail = code.slice(code.indexOf('\n') + 1)
    output += `await run${codeTail}\n`
    const tmpFile = tmp.fileSync()
    fs.writeFileSync(tmpFile.name, output)
    output = await buildRuntime(tmpFile.name)
    tmpFile.removeCallback()
    output = `#!/usr/bin/env -S node --\n${output}`
  } else {
    output += arkToJs(exp, prog).code
  }
  fs.writeFileSync(outputFile, output)
  if (args.executable && typeof outputFile !== 'number') {
    fs.chmodSync(outputFile, 0o775)
  }
}

function fmtCommand(args: Args) {
  const inputFile = getInputFile(args)
  const input = fs.readFileSync(inputFile, {encoding: 'utf-8'})
  const output = format(input, args.indent)
  const outputFile = getOutputFile(args, true)
  fs.writeFileSync(outputFile, output)
  return Promise.resolve()
}

// Execute given commands and options.
// If our first argument after any global options is not a command, assume
// it's a file to run.
let firstArg = 2
while (firstArg < process.argv.length && process.argv[firstArg].startsWith('-')) {
  // Skip the value of a global option given as a separate argument.
  if (['--syntax', '--target'].includes(process.argv[firstArg])) {
    firstArg += 1
  }
  firstArg += 1
}
if (firstArg < process.argv.length) {
  const filename = process.argv[firstArg]
  // The next line accesses a private field of subparsers to get the command names.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access
  if (!new Set(Object.keys((subparsers as any).choices)).has(filename)) {
    process.argv.splice(firstArg, 0, 'run')
  }
}

// Any otherwise uncaught exception is reported as an error.
try {
  const args = parser.parse_args<Args>()
  if (args.func) {
    await args.func(args)
  } else {
    // If we have no sub-command, enter REPL.
    await repl(args)
  }
} catch (error) {
  if (process.env.DEBUG) {
    console.error(error)
  } else {
    console.error(`${path.basename(process.argv[1])}: ${error}`)
  }
  process.exitCode = 1
}
