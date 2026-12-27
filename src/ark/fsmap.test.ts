import fs from 'fs'
import path from 'path'
import test from 'ava'
import {run} from 'effection'
import tmp from 'tmp'

import {dirTest} from '../testutil.js'
import {FsMap, FsMapError, type ValueTree} from './fsmap.js'
import {
  ArkDir, ArkMap, ArkNumber, ArkString, type ArkVal, type NativeFn, toJs,
  ArkStruct, ArkDirValueDescriptor,
} from './data.js'

function objTest(title: string, dir: string, value: ValueTree) {
  test(title, (t) => {
    const dirAsObj = new FsMap(dir).toStruct()
    t.deepEqual(dirAsObj, value)
  })
}

test(
  'Bind an empty directory',
  dirTest,
  'test/fsmap/empty',
  (_t, _dir) => {},
)

test(
  'Create one file',
  dirTest,
  'test/fsmap/one-file',
  (_t, dir) => {
    const dirMap = new FsMap(dir)
    dirMap.set('a', 'xyz')
  },
)

test(
  'Create a directory',
  dirTest,
  'test/fsmap/one-subdir',
  (_t, dir) => {
    const dirMap = new FsMap(dir)
    dirMap.set('a', new Map())
  },
)

test(
  'Create a directory with some contents',
  dirTest,
  'test/fsmap/subdir-with-contents',
  (_t, dir) => {
    const dirMap = new FsMap(dir)
    dirMap.set('a', new Map([['x', 'abc'], ['y', 'xyz']]))
  },
)

objTest(
  'Bind a directory with some contents',
  'test/fsmap/subdir-with-contents',
  new Map<string, ValueTree>([['a', new Map([['x', 'abc'], ['y', 'xyz']])]]),
)

test(
  'Replace a directory with a file, and a file with a directory',
  dirTest,
  'test/fsmap/one-file',
  (_t, dir) => {
    const dirMap = new FsMap(dir)
    dirMap.set('a', new Map([['x', new Map([['y', 'z']])]]))
    dirMap.set('a', 'abc')
    dirMap.set('a', new Map())
    dirMap.set('a', 'xyz')
  },
)

test(
  'Delete directories with contents, with delete or by setting null',
  dirTest,
  'test/fsmap/one-file',
  (t, dir) => {
    const dirMap = new FsMap(dir)
    dirMap.set('a', 'xyz')
    dirMap.set('b', new Map([['x', new Map([['y', 'z']])]]))
    t.true(dirMap.delete('b'))
    t.false(dirMap.delete('b'))
    dirMap.set('c', new Map([['x', 'y']]))
    dirMap.set('c', null)
    dirMap.set('c', null)
  },
)

test('Read a missing entry, and test for entries', (t) => {
  const dirMap = new FsMap('test/fsmap/subdir-with-contents')
  t.is(dirMap.get('b'), undefined)
  t.true(dirMap.has('a'))
  t.false(dirMap.has('b'))
  const sub = dirMap.get('a')
  t.true(sub instanceof FsMap)
  t.is((sub as FsMap).get('x'), 'abc')
  t.deepEqual((sub as FsMap).keys(), ['x', 'y'])
})

test('Read files and subdirectories by kind', (t) => {
  const dirMap = new FsMap('test/fsmap/subdir-with-contents')
  t.true(dirMap.isDir('a'))
  t.false(dirMap.isDir('b'))
  const sub = dirMap.getDir('a')
  t.false(sub.isDir('x'))
  t.is(sub.getFile('x'), 'abc')
  t.is(sub.getFile('nonexistent'), undefined)
  t.throws(() => dirMap.getFile('a'), {instanceOf: FsMapError, message: /is a directory/})
  t.throws(() => sub.getDir('x'), {instanceOf: FsMapError, message: /is not a directory/})
  t.throws(() => sub.getDir('nonexistent'), {instanceOf: FsMapError, message: /is not a directory/})
})

test('Read and write files as bytes', (t) => {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(tmpDir.removeCallback)
  const bytes = Uint8Array.of(0, 255, 128)
  const dirMap = new FsMap(tmpDir.name, true)
  const value = new Map<string, ValueTree>([['x', bytes], ['y', new Map([['z', bytes]])]])
  dirMap.set('a', value)
  t.deepEqual(new Uint8Array(fs.readFileSync(path.join(tmpDir.name, 'a', 'x'))), bytes)
  t.deepEqual(dirMap.toStruct(), new Map([['a', value]]))
  const textMap = new FsMap(tmpDir.name)
  t.throws(() => textMap.getDir('a').get('x'), {instanceOf: FsMapError, message: /x' is not valid UTF-8$/})
  t.throws(() => textMap.toStruct(), {instanceOf: FsMapError, message: /is not valid UTF-8$/})
})

test('A byte order mark is kept', (t) => {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(tmpDir.removeCallback)
  const dirMap = new FsMap(tmpDir.name)
  dirMap.set('a', '\u{FEFF}abc')
  t.is(dirMap.get('a'), '\u{FEFF}abc')
})

test('Delete symbolic links, but not what they point to', (t) => {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(tmpDir.removeCallback)
  const dirMap = new FsMap(tmpDir.name)
  dirMap.set('dir', new Map([['x', 'abc']]))
  fs.symlinkSync('nonexistent', path.join(tmpDir.name, 'dangling'))
  fs.symlinkSync('dir', path.join(tmpDir.name, 'link'))
  t.true(dirMap.delete('dangling'))
  t.false(dirMap.delete('dangling'))
  t.true(dirMap.delete('link'))
  t.deepEqual(dirMap.toStruct(), new Map([['dir', new Map([['x', 'abc']])]]))
})

test('Invalid file names are errors', (t) => {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(tmpDir.removeCallback)
  const dirMap = new FsMap(tmpDir.name)
  for (const key of ['', '.', '..', 'a/b', `a${path.sep}b`, 'a\0b']) {
    t.throws(() => dirMap.set(key, 'x'), {instanceOf: FsMapError}, key)
    t.throws(() => dirMap.get(key), {instanceOf: FsMapError}, key)
    t.throws(() => dirMap.delete(key), {instanceOf: FsMapError}, key)
  }
  t.throws(() => dirMap.set('a', new Map([['b/c', 'x']])), {instanceOf: FsMapError})
  // Nothing is written if any part of the value is invalid.
  t.deepEqual(fs.readdirSync(tmpDir.name), [])
})

test('Only strings, byte arrays and maps with string keys can be stored', (t) => {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(tmpDir.removeCallback)
  const dirMap = new FsMap(tmpDir.name)
  for (const value of [1, true, ['a'], {a: 'b'}, new Map([[1, 'x']]), new Map([['a', 1]])]) {
    t.throws(() => dirMap.set('a', value as unknown as ValueTree), {instanceOf: FsMapError})
  }
  t.deepEqual(fs.readdirSync(tmpDir.name), [])
})

test('Binding a missing directory or a file is an error', (t) => {
  t.throws(() => new FsMap('test/fsmap/no-such-directory'), {instanceOf: FsMapError})
  t.throws(() => new FsMap('test/fs.ursa'), {instanceOf: FsMapError})
})

// Call a method of a Dir, as Ursa code would.
async function callDirMethod(dir: ArkDir, name: string, ...args: ArkVal[]): Promise<ArkVal> {
  const method = dir.getMethod(name) as NativeFn<ArkVal[]>
  return run(() => method.body(dir, ...args))
}

function arkMap(entries: [ArkVal, ArkVal][]) {
  return new ArkMap(new Map(entries))
}

// DirValues, as Ursa code makes them.
function file(contents: string) {
  return new ArkStruct(
    ArkDirValueDescriptor.variantDescriptors.get('File')!,
    new Map([['contents', ArkString(contents)]]),
  )
}

function subdir(entries: [ArkVal, ArkVal][]) {
  return new ArkStruct(
    ArkDirValueDescriptor.variantDescriptors.get('Subdir')!,
    new Map([['entries', arkMap(entries)]]),
  )
}

// A DirValue as a JavaScript value: a string or a map.
function dirValueToJs(val: unknown): unknown {
  if (val instanceof Map) {
    return new Map([...val].map(([k, v]) => [k, dirValueToJs(v)]))
  }
  const obj = val as {contents?: string, entries?: Map<unknown, unknown>}
  return obj.contents ?? dirValueToJs(obj.entries)
}

test('Dir.set stores nested DirValues, and Dir.toMap reads them back', async (t) => {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(tmpDir.removeCallback)
  const dir = new ArkDir(new FsMap(tmpDir.name))
  await callDirMethod(dir, 'set', ArkString('foo'), subdir([
    [ArkString('a'), file('abc')],
    [ArkString('b'), subdir([[ArkString('c'), file('xyz')]])],
  ]))
  await callDirMethod(dir, 'set', ArkString('hello'), file('Hello'))
  t.deepEqual(new FsMap(tmpDir.name).toStruct(), new Map<string, ValueTree>([
    ['foo', new Map<string, ValueTree>([['a', 'abc'], ['b', new Map([['c', 'xyz']])]])],
    ['hello', 'Hello'],
  ]))
  const map = await callDirMethod(dir, 'toMap')
  t.true(map instanceof ArkMap)
  t.deepEqual(dirValueToJs(toJs(map)), new Map<unknown, unknown>([
    ['foo', new Map<unknown, unknown>([['a', 'abc'], ['b', new Map([['c', 'xyz']])]])],
    ['hello', 'Hello'],
  ]))
})

test('Dir.set of a DirValue with an invalid name or value is an error', async (t) => {
  const tmpDir = tmp.dirSync({unsafeCleanup: true})
  t.teardown(tmpDir.removeCallback)
  const dir = new ArkDir(new FsMap(tmpDir.name))
  const invalidValues = [
    // Invalid file name.
    subdir([[ArkString('a'), file('abc')], [ArkString('b/c'), file('xyz')]]),
    // Invalid file name in a subdirectory.
    subdir([[ArkString('a'), subdir([[ArkString('..'), file('xyz')]])]]),
    // Key that is not a string.
    subdir([[ArkNumber(1), file('xyz')]]),
    // Value that is not a DirValue.
    subdir([[ArkString('a'), subdir([[ArkString('b'), ArkString('xyz')]])]]),
    ArkString('xyz'),
    ArkNumber(1),
  ]
  for (const value of invalidValues) {
    await t.throwsAsync(callDirMethod(dir, 'set', ArkString('foo'), value), {instanceOf: FsMapError})
  }
  // Nothing is written if any part of the value is invalid.
  t.deepEqual(fs.readdirSync(tmpDir.name), [])
})
