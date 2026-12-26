// Ursa command-line front-end and REPL.
// © Reuben Thomas 2023-2025
// Released under the GPL version 3, or (at your option) any later version.

import path from 'path'
import * as readline from 'readline'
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
  globals, jsGlobals, argvList, toJs, ArkVoid, type ArkList, type ArkVal, ArkString, ArkRef,
} from '../ark/data.js'
import {
  type ArkExp, ArkLet, ArkListLiteral, ArkLocal, ArkSequence,
} from '../ark/code.js'
import {type Environment} from '../ark/compiler-utils.js'
import {ArkState} from '../ark/interpreter.js'
import {compile as arkCompile} from '../ark/reader.js'
import {Session} from '../ark/session.js'
import {serializeVal} from '../ark/serialize.js'
import {runWithTraceback, compile as ursaCompile} from './compiler.js'
import {format} from './fmt.js'
import {
  arkToJs, evalArkJs, preludeJs, runtimeContext,
} from '../ark/compiler/index.js'
import {expToInst} from '../ark/flatten.js'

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
  default: 'ark', choices: ['ark', 'js'], help: 'compile target to use [default: ark]',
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

// Make a program that is run as JavaScript return, as well as its value,
// those of its top-level variables, for use in interactive mode.
function addReturnValues(exp: ArkExp, env: Environment): ArkExp {
  if (exp instanceof ArkLet && exp.keepVars) {
    exp.body = addReturnValues(exp.body, env)
    return exp
  }
  const last = exp instanceof ArkSequence ? exp.exps.at(-1) : undefined
  if (last instanceof ArkLet && last.keepVars) {
    addReturnValues(last, env)
    return exp
  }
  const vars = env.top().locals.map((location, i) => new ArkLocal(i, location!))
  return new ArkListLiteral([exp, new ArkListLiteral(vars)])
}

async function repl(args: Args, frame = new ArkState().frame, session = new Session()): Promise<ArkVal> {
  console.log(`Welcome to Ursa ${programVersion}.`)
  let history: string[] = []
  if (fs.existsSync(historyFile)) {
    history = fs.readFileSync(historyFile, {encoding: 'utf-8'}).split('\n').reverse()
  }
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: '> ',
    history,
    historySize: Infinity,
    removeHistoryDuplicates: true,
  })
  /* c8 ignore start -- readline has no history unless it is on a terminal. */
  rl.on('history', (history: string[]) => {
    const reversedHistory: string[] = history.toReversed()
    fs.ensureDirSync(path.dirname(historyFile))
    fs.writeFileSync(historyFile, `${reversedHistory.join('\n')}\n`)
  })
  /* c8 ignore stop */
  rl.on('SIGCONT', () => rl.resume())
  // readline throws if used after it is closed, which happens as soon as
  // input ends, even if lines are still being processed; so keep track of
  // whether it is closed.
  let rlClosed = false
  rl.on('close', () => {
    rlClosed = true
  })
  rl.prompt()
  let result: ArkVal = ArkVoid()
  /* c8 ignore start -- readline only sees Ctrl-C on a terminal. */
  const rlSigintHandler = () => {
    process.removeAllListeners('SIGINT')
    process.kill(process.pid, 'SIGINT')
  }
  /* c8 ignore stop */
  rl.on('SIGINT', rlSigintHandler)
  for await (const line of rl) {
    // Interrupting a line stops it, and returns to the prompt.
    const interrupt = new AbortController()
    const interruptHandler = () => {
      interrupt.abort()
    }
    const {env, types, builtinImpls} = session
    const undo = () => {
      session.env = env
      session.types = types
      session.builtinImpls = builtinImpls
      frame.locals.length = env.top().locals.length
    }
    try {
      // Interactive mode is relaxed unless --strict is given.
      const exp = compile({...args, relaxed: args.relaxed ?? true}, line, session)
      if (process.stdin.isTTY) {
        /* c8 ignore next 2 */
        process.stdin.setRawMode(false)
      }
      process.once('SIGINT', interruptHandler)
      result = await runWithTraceback(new ArkState(expToInst(exp, session.programImpls), frame), interrupt.signal)
      if (result !== ArkVoid()) {
        debug(toJs(result))
      }
    } catch (error) {
      undo()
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
    if (process.stdin.isTTY) {
      /* c8 ignore next 2 */
      process.stdin.setRawMode(true)
    }
    if (rlClosed) {
      // Still print the prompt after the last line has been processed.
      process.stdout.write(rl.getPrompt())
    } else {
      rl.prompt()
    }
  }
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
    let exp = compile(args, source, session)
    if (args.target === 'ark') {
      const flat = expToInst(exp, session?.programImpls)
      ark.inst = flat
      result = await runWithTraceback(ark)
    } else {
      if (session !== undefined) {
        exp = addReturnValues(exp, session.env)
      }
      result = await evalArkJs(arkToJs(exp, prog), prog)
      if (session !== undefined) {
        const [value, vars] = (result as ArkList).list
        result = value
        ark.push((vars as ArkList).list.map((val) => new ArkRef(val)))
      }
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
    output += serializeVal(exp)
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
