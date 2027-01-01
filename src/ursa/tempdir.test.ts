// Tests of temporary directories.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import fs from 'fs'
import path from 'path'
import {setTimeout} from 'timers/promises'
import test, {type ExecutionContext} from 'ava'
import tmp from 'tmp'

import {makeTempDir} from '../ark/tempdir.js'
import {run} from '../testutil.js'

// Make a directory for the program under test to make its own in.
function tempRoot(t: ExecutionContext): string {
  const dir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(dir.removeCallback)
  return fs.realpathSync(dir.name)
}

// If the program is killed, its directories are deleted soon afterwards.
async function waitUntilEmpty(dir: string) {
  while (fs.readdirSync(dir).length > 0) {
    await setTimeout(10)
  }
}

const eval_ = (root: string, source: string, options = {}) => run(['eval', source], {env: {TMPDIR: root}, ...options})

test('A temporary directory is deleted at the end of the program', async (t) => {
  const root = tempRoot(t)
  const {stdout, stderr} = await run(['test/temp-dir.ursa'], {env: {TMPDIR: root}, reject: false})
  t.is(stdout, 'hello\nsub\ntrue\nfalse\ntrue\ntrue')
  // The directory made by the task is deleted when it ends.
  t.regex(stderr as string, /Line 18, col 1:[\s\S]*ursa-\w+' does not exist or is not a directory/)
  t.deepEqual(fs.readdirSync(root), [])
})

test('A temporary directory is deleted after an error', async (t) => {
  const root = tempRoot(t)
  const {stderr, exitCode} = await eval_(root, 'let _ = tempDir(); let _ = launch {let _ = tempDir(); sleep(1000000)}; [1].get(3)', {reject: false})
  t.regex(stderr as string, /no element at index 3/)
  t.is(exitCode, 1)
  t.deepEqual(fs.readdirSync(root), [])
})

test('A temporary directory is deleted when its task is stopped', async (t) => {
  const root = tempRoot(t)
  // The inner task is stopped when the outer one ends.
  const {stdout} = await eval_(root, `let count = fn(): Num {
    var n = 0
    for name in fs("${root}").keys() {n := n + 1}
    n
  }
  let task = launch {
    let _ = launch {let _ = tempDir(); sleep(1000000)}
    print(count())
  }
  await task
  print(count())`)
  t.is(stdout, '1\n0')
  t.deepEqual(fs.readdirSync(root), [])
})

test('It is an error to use a temporary directory after it is deleted', async (t) => {
  for (const use of ['d.keys()', 'd.toMap()', 'd.get("a")', 'd.set("a", DirValue.File {contents = "b"})', 'd.has("a")', 'd.delete("a")', 'd.mkdir("a")']) {
    const root = tempRoot(t)
    const {stderr} = await eval_(root, `let d = await launch {tempDir()}; ${use}`, {reject: false})
    t.regex(stderr as string, /does not exist or is not a directory/, use)
    t.deepEqual(fs.readdirSync(root), [])
  }
})

test('Deleting a temporary directory does not follow links', async (t) => {
  const root = tempRoot(t)
  const other = tempRoot(t)
  fs.writeFileSync(path.join(other, 'keep'), 'a')
  await run(['--relaxed', 'eval', `use jslib.fs; fs.symlinkSync("${other}", tempDir().path() + "/link")`], {env: {TMPDIR: root}})
  t.deepEqual(fs.readdirSync(root), [])
  t.deepEqual(fs.readdirSync(other), ['keep'])
})

test('It is an error if a temporary directory cannot be made', async (t) => {
  const {stderr} = await eval_(path.join(tempRoot(t), 'missing'), 'tempDir()', {reject: false})
  t.regex(stderr as string, /Line 1, col 1:[\s\S]*cannot make a temporary directory: ENOENT/)
})

test('It is not an error if a temporary directory cannot be deleted', (t) => {
  const task = new AbortController()
  const dir = makeTempDir(task.signal)
  const {rmSync} = fs
  fs.rmSync = () => {
    throw new Error('Permission denied')
  }
  try {
    t.notThrows(() => {
      task.abort()
    })
  } finally {
    fs.rmSync = rmSync
  }
  t.true(fs.existsSync(dir))
  fs.rmSync(dir, {recursive: true})
})

for (const [when, source] of [['waits', 'sleep(1000000)'], ['computes', 'loop {}']]) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGKILL'] as const) {
    test(`Temporary directories are deleted when ${signal} stops a program while it ${when}`, async (t) => {
      const root = tempRoot(t)
      const proc = eval_(root, `let _ = tempDir().mkdir("a"); let _ = launch {let _ = tempDir(); sleep(1000000)}; print("ready"); ${source}`, {reject: false})
      proc.stdout!.once('data', () => {
        t.is(fs.readdirSync(root).length, 2)
        proc.kill(signal)
      })
      const result = await proc
      t.is(result.signal, signal)
      await waitUntilEmpty(root)
    })
  }
}

test('Temporary directories are deleted when the program calls process.exit', async (t) => {
  const root = tempRoot(t)
  const {exitCode} = await run(['--relaxed', 'eval', 'use js.process; tempDir(); process.exit(3)'], {env: {TMPDIR: root}, reject: false})
  t.is(exitCode, 3)
  await waitUntilEmpty(root)
})

test('REPL: A temporary directory lasts until the end of the session', async (t) => {
  const root = tempRoot(t)
  const {stdout, stderr} = await run(['--strict', 'interact'], {
    env: {TMPDIR: root},
    input: [
      'let d = tempDir(); d.mkdir("a")',
      'let e = await launch {tempDir()}',
      '[1].get(3)',
      'print(d.has("a"))',
      `for name in fs("${root}").keys() {print("one")}`,
      '',
    ].join('\n'),
  })
  t.is((stdout as string).match(/true/g)?.length, 1)
  t.is((stdout as string).match(/one/g)?.length, 1)
  t.regex(stderr as string, /no element at index 3/)
  t.deepEqual(fs.readdirSync(root), [])
})
