// Operations on strings that count in characters.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {ArkNativeError} from './error.js'
import {type Exact, Fraction} from './exact.js'

// A character is what a reader sees as one: an extended grapheme cluster, as
// defined by Unicode, which may consist of several code points.
const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'})

// The characters of a string, or, if each is one UTF-16 code unit, the string
// itself.
type Characters = string | string[]

// The strings that were used most recently, so that a loop over the indices of a
// string need not find its characters each time.
const cache = new Map<string, Characters>()
const cacheSize = 8

function characters(s: string): Characters {
  let chars = cache.get(s)
  if (chars === undefined) {
    chars = /^\p{ASCII}*$/u.test(s) && !s.includes('\r\n')
      ? s
      : Array.from(segmenter.segment(s), ({segment}) => segment)
    if (cache.size === cacheSize) {
      cache.delete(cache.keys().next().value!)
    }
    cache.set(s, chars)
  }
  return chars
}

function join(chars: Characters): string {
  return typeof chars === 'string' ? chars : chars.join('')
}

// Whether the characters of `part' are at `index' in those of `s'.
function isAt(s: Characters, part: Characters, index: number): boolean {
  for (let i = 0; i < part.length; i += 1) {
    if (s[index + i] !== part[i]) {
      return false
    }
  }
  return true
}

export function length(s: string): number {
  return characters(s).length
}

export function get(s: string, index: number): string {
  return characters(s)[index]
}

export function slice(s: string, start: number, count: number): string {
  return join(characters(s).slice(start, start + count))
}

// A list of the characters of a string.
export function iter(s: string): string[] {
  return [...characters(s)]
}

export function split(s: string, sep: string): string[] {
  return sep === '' ? iter(s) : s.split(sep)
}

// The index of the first place where a string contains another, or -1.
export function find(s: string, part: string): number {
  const [chars, partChars] = [characters(s), characters(part)]
  if (typeof chars === 'string') {
    return chars.indexOf(part)
  }
  for (let i = 0; i <= chars.length - partChars.length; i += 1) {
    if (isAt(chars, partChars, i)) {
      return i
    }
  }
  return -1
}

export function startsWith(s: string, part: string): boolean {
  return isAt(characters(s), characters(part), 0)
}

export function endsWith(s: string, part: string): boolean {
  const [chars, partChars] = [characters(s), characters(part)]
  return chars.length >= partChars.length && isAt(chars, partChars, chars.length - partChars.length)
}

export function reverse(s: string): string {
  return iter(s).toReversed().join('')
}

// Characters made from copies of `pad' that make a string `width' long.
export function padding(s: string, width: number, pad: string): string {
  const chars = characters(pad)
  const count = width - length(s)
  if (count <= 0 || chars.length === 0) {
    return ''
  }
  return pad.repeat(Math.floor(count / chars.length)) + join(chars.slice(0, count % chars.length))
}

// The code point with which a string starts.
export function code(s: string): number {
  const res = s.codePointAt(0)
  if (res === undefined) {
    throw new ArkNativeError('code: the string is empty')
  }
  return res
}

export function char(code: number | Exact): string {
  if (code instanceof Fraction || code < 0 || code > 0x10_FF_FF || (code >= 0xD8_00 && code <= 0xDF_FF)) {
    throw new ArkNativeError(`Str.char: ${code} is not the code of a character`)
  }
  return String.fromCodePoint(Number(code))
}
