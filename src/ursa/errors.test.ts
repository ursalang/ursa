// Ursa tests of run-time errors.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {testRuntimeError} from '../testutil.js'

testRuntimeError('Calling a value that is not a function', `\
let apply = fn(func: Any): Any { func(4) }
apply(3)`, `\
Line 1, col 34:
> 1 | let apply = fn(func: Any): Any { func(4) }
                                       ^~~~
  2 | apply(3)

Invalid call

Traceback (most recent call last)
  line 2
    apply(3), at top level`)

testRuntimeError('Getting a property that does not exist', `\
let get = fn(x: Any): Any { x.foo }
get(3)`, `\
Line 1, col 29:
> 1 | let get = fn(x: Any): Any { x.foo }
                                  ^~~~~
  2 | get(3)

Invalid property

Traceback (most recent call last)
  line 2
    get(3), at top level`)

testRuntimeError('Setting a property that does not exist', `\
let set = fn(x: Any): Any { x.foo := 4 }
set(3)`, `\
Line 1, col 29:
> 1 | let set = fn(x: Any): Any { x.foo := 4 }
                                  ^~~~~
  2 | set(3)

Invalid property

Traceback (most recent call last)
  line 2
    set(3), at top level`)

testRuntimeError('Calling a method of a JavaScript function', `\
use js.Promise
Promise.resolve(3)`, `\
Line 2, col 1:
  1 | use js.Promise
> 2 | Promise.resolve(3)
      ^~~~~~~~~~~~~~~~~~

Invalid object`)

testRuntimeError('Calling a method that a JavaScript object does not have', `\
use js.Math
Math.nope(3)`, `\
Line 2, col 1:
  1 | use js.Math
> 2 | Math.nope(3)
      ^~~~~~~~~~~~

Invalid method`)

testRuntimeError('JavaScript code throws', `\
use js.JSON
JSON.parse("{")`, `\
Line 2, col 1:
  1 | use js.JSON
> 2 | JSON.parse("{")
      ^~~~~~~~~~~~~~~

SyntaxError: Expected property name or '}' in JSON at position 1 (line 1 column 2)`)

testRuntimeError('A JavaScript promise is rejected', `\
use jslib.fs
fs.promises.readFile("/nonexistent")`, `\
Line 2, col 1:
  1 | use jslib.fs
> 2 | fs.promises.readFile("/nonexistent")
      ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Error: ENOENT: no such file or directory, open '/nonexistent'`)

testRuntimeError('A JavaScript value cannot be converted', `\
use js.Symbol
Symbol("s")`, `\
Line 2, col 1:
  1 | use js.Symbol
> 2 | Symbol("s")
      ^~~~~~

Cannot convert JavaScript value Symbol(s)`)

testRuntimeError('An error in a function called from JavaScript', `\
use js.navigator
let callback = fn(lock: Any): Any { lock.foo.bar }
navigator.locks.request("lock", callback)`, `\
Line 2, col 37:
  1 | use js.navigator
> 2 | let callback = fn(lock: Any): Any { lock.foo.bar }
                                          ^~~~~~~~~~~~
  3 | navigator.locks.request("lock", callback)

Invalid property`)

testRuntimeError('Reading something that is neither a file nor a directory', 'fs("/dev").get("null")', `\
Line 1, col 1:
> 1 | fs("/dev").get("null")
      ^~~~~~~~~~~~~~~~~~~~~~

\`/dev/null' is not a file or directory`)

testRuntimeError('Bad number of digits', '(1).toFixed(101)', `\
Line 1, col 1:
> 1 | (1).toFixed(101)
      ^~~~~~~~~~~~~~~~

toFixed: 101 is not a whole number from 0 to 100`)

testRuntimeError('Bad width', '"a".padEnd(2 ** 40)', `\
Line 1, col 1:
> 1 | "a".padEnd(2 ** 40)
      ^~~~~~~~~~~~~~~~~~~

padEnd: 1099511627776 is not a possible width`)
