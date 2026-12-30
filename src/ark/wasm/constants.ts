// Things that both the compiler and the code that runs programs need to know.
// (Compiled programs only include the latter.)
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

// The integer that represents a boxed `void': see `Rep'.
export const boxedVoid = 2

// The kinds of value, as told to JavaScript by the exported function `kind'.
export const kinds = {
  Num: 0, Bytes: 1, List: 2, object: 3, closure: 4, descriptor: 5, Float: 6,
}

// The name given to the top level of a program, and to tasks that it launches.
export const topLevelName = '(top level)'
