// Things that both the compiler and the code that runs programs need to know.
// (Compiled programs only include the latter.)
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

// The integers that represent a boxed Bool or `void': see `Rep'.
export const boxedFalse = -(2 ** 30)
export const boxedTrue = boxedFalse + 1
export const boxedVoid = boxedFalse + 2

// The least and greatest Nums that are represented by integers of 31 bits.
export const minSmall = boxedVoid + 1
export const maxSmall = (2 ** 30) - 1

// The kinds of value, as told to JavaScript by the exported function `kind'.
export const kinds = {
  Num: 0, Bytes: 1, List: 2, object: 3, closure: 4, descriptor: 5, Float: 6, Float32: 7, prompt: 8,
}

// The kinds that follow are those of `intNames', in order. They are also held by the
// values themselves: see `Ints'.
export const firstIntKind = 9

// The name given to the top level of a program, and to tasks that it launches.
export const topLevelName = '(top level)'
