// Map a subset of JSON onto the file system.
// © Reuben Thomas 2023-2026
// Released under the MIT license.
//
// A directory is a map whose keys are file names. A string or byte array is
// stored as a file containing it, and a map with string keys as a directory
// whose entries are its keys, recursively. Reading a directory gives back an
// `FsMap`, and reading a file gives its contents as a string, or, if the
// `FsMap` is binary, as a byte array.

import fs from 'fs'
import path from 'path'

import {ArkNativeError} from './error.js'
import {decodeUtf8} from './util.js'

export type ValueTree =
  | string
  | Uint8Array
  | Map<string, ValueTree>

export class FsMapError extends ArkNativeError {}

// Throw an error unless `key` can be used as the name of an entry in a
// directory.
function checkKey(key: unknown): asserts key is string {
  if (typeof key !== 'string') {
    throw new FsMapError(`file name ${String(key)} is not a string`)
  }
  if (['', '.', '..'].includes(key)) {
    throw new FsMapError(`\`${key}' is not a valid file name`)
  }
  if (key.includes('/') || key.includes(path.sep) || key.includes('\0')) {
    throw new FsMapError(`file name \`${key}' contains an invalid character`)
  }
}

// Throw an error unless `value` can be stored in the file system.
function checkValue(value: unknown): asserts value is ValueTree {
  if (typeof value === 'string' || value instanceof Uint8Array) {
    return
  }
  if (value instanceof Map) {
    for (const [key, subval] of value) {
      checkKey(key)
      checkValue(subval)
    }
    return
  }
  throw new FsMapError('only strings, byte arrays, and maps whose keys are strings, can be stored in the file system')
}

function writeValue(fspath: string, value: ValueTree) {
  if (value instanceof Map) {
    fs.mkdirSync(fspath)
    for (const [key, subval] of value) {
      writeValue(path.join(fspath, key), subval)
    }
  } else {
    fs.writeFileSync(fspath, value)
  }
}

export class FsMap {
  directory: string

  constructor(fspath: string, private readonly isBinary = false) {
    this.directory = path.resolve(fspath)
    this.checkDirectory()
  }

  // Throw an error unless the directory exists. It may have been deleted since
  // the FsMap was made.
  private checkDirectory() {
    if (!fs.statSync(this.directory, {throwIfNoEntry: false})?.isDirectory()) {
      throw new FsMapError(`\`${this.directory}' does not exist or is not a directory`)
    }
  }

  private path(key: unknown): string {
    checkKey(key)
    this.checkDirectory()
    return path.join(this.directory, key)
  }

  get(key: string): FsMap | string | Uint8Array | undefined {
    const fspath = this.path(key)
    const stats = fs.statSync(fspath, {throwIfNoEntry: false})
    if (stats === undefined) {
      return undefined
    }
    if (stats.isFile()) {
      const bytes = fs.readFileSync(fspath)
      if (this.isBinary) {
        return new Uint8Array(bytes)
      }
      const contents = decodeUtf8(bytes)
      if (contents === undefined) {
        throw new FsMapError(`\`${fspath}' is not valid UTF-8`)
      }
      return contents
    }
    if (stats.isDirectory()) {
      return new FsMap(fspath, this.isBinary)
    }
    throw new FsMapError(`\`${fspath}' is not a file or directory`)
  }

  // Read a file; undefined if there is no such entry.
  getFile(key: string): string | Uint8Array | undefined {
    const value = this.get(key)
    if (value instanceof FsMap) {
      throw new FsMapError(`\`${key}' is a directory`)
    }
    return value
  }

  // Get a subdirectory, which must exist.
  getDir(key: string): FsMap {
    const value = this.get(key)
    if (!(value instanceof FsMap)) {
      throw new FsMapError(`\`${key}' is not a directory`)
    }
    return value
  }

  has(key: string): boolean {
    return fs.existsSync(this.path(key))
  }

  isDir(key: string): boolean {
    return fs.statSync(this.path(key), {throwIfNoEntry: false})?.isDirectory() ?? false
  }

  // Store `value` under `key`, replacing any existing file or directory.
  // Storing `null` deletes the entry.
  set(key: string, value: ValueTree | null): this {
    const fspath = this.path(key)
    if (value !== null) {
      checkValue(value)
    }
    fs.rmSync(fspath, {recursive: true, force: true})
    if (value !== null) {
      writeValue(fspath, value)
    }
    return this
  }

  delete(key: string): boolean {
    const fspath = this.path(key)
    // Don't follow links, so that a dangling link can be deleted.
    if (fs.lstatSync(fspath, {throwIfNoEntry: false}) === undefined) {
      return false
    }
    fs.rmSync(fspath, {recursive: true})
    return true
  }

  // The names of the entries in the directory, in sorted order.
  keys(): string[] {
    this.checkDirectory()
    return fs.readdirSync(this.directory).toSorted()
  }

  toStruct(): Map<string, ValueTree> {
    const res = new Map<string, ValueTree>()
    for (const key of this.keys()) {
      const subobj = this.get(key)
      if (subobj instanceof FsMap) {
        res.set(key, subobj.toStruct())
      } else if (subobj !== undefined) {
        res.set(key, subobj)
      }
    }
    return res
  }
}
