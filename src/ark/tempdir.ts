// Temporary directories that are deleted automatically.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import childProcess from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import {FsMapError} from './fsmap.js'

// The program of the cleaner, a process that deletes the directories that are
// left when this one ends. Each line of its input is the JSON of a path, which is
// given again when the directory has been deleted.
const cleanerProgram = `
const fs = require('fs')
const dirs = new Set()
require('readline').createInterface({input: process.stdin})
  .on('line', (line) => {
    const dir = JSON.parse(line)
    if (!dirs.delete(dir)) {
      dirs.add(dir)
    }
  })
  .on('close', () => {
    for (const dir of dirs) {
      try {
        fs.rmSync(dir, {recursive: true, force: true})
      } catch {}
    }
  })
`

// Start the cleaner, and return a function that writes to it. This process can't
// always do the job itself: while a program is computing, it can't handle a
// signal, and if it had a handler, Ctrl-C would not stop the program.
function startCleaner(): (dir: string) => void {
  const cleaner = childProcess.spawn(process.execPath, ['--eval', cleanerProgram], {
    cwd: os.tmpdir(),
    // Ctrl-C should not stop the cleaner too.
    detached: true,
    env: {...process.env, NODE_OPTIONS: ''},
    stdio: ['pipe', 'ignore', 'ignore'],
    windowsHide: true,
  })
  // If the cleaner fails, directories may be left for the system to delete.
  cleaner.on('error', () => {})
  cleaner.stdin.on('error', () => {})
  // Don't wait for the cleaner before exiting.
  cleaner.unref();
  (cleaner.stdin as unknown as {unref: () => void}).unref()
  return (dir) => {
    cleaner.stdin.write(`${JSON.stringify(dir)}\n`)
  }
}

let tellCleaner: ((dir: string) => void) | undefined

// Make a directory, and return its path. It is deleted when `lifetime' is
// aborted, or this process ends.
export function makeTempDir(lifetime: AbortSignal): string {
  let dir: string
  try {
    dir = fs.mkdtempSync(path.resolve(os.tmpdir(), 'ursa-'))
  } catch (error) {
    throw new FsMapError(`cannot make a temporary directory: ${(error as Error).message}`)
  }
  tellCleaner ??= startCleaner()
  tellCleaner(dir)
  lifetime.addEventListener('abort', () => {
    try {
      fs.rmSync(dir, {recursive: true, force: true})
      tellCleaner!(dir)
    } catch {
      // The program may be using the directory in some other way. The cleaner
      // tries again later.
    }
  }, {once: true})
  return dir
}
