# Ark JSON

Ark is the language that Ursa is compiled to, and Ark JSON is the form in which
a compiled program is stored and exchanged. This document specifies version 3.

**This version is not frozen.** It may change until Ursa 0.5 is released. From
then on, the rules in [Versions](#versions) apply.

To make Ark JSON from an Ursa program, and to run it:

```sh
ursa --target=ark compile --output=program.json program.ursa
ursa --syntax=json run program.json
```

[ark-json.schema.json](ark-json.schema.json) is a [JSON
Schema](https://json-schema.org) for the format. It does not cover all the rules
given here.

The document describes the parts of a program as a tree, and says how each is
written in JSON. The meaning of a program is that of the tree, so another way of
writing the same tree would have the same meaning.

## Programs

A program is an object with these fields, and no others:

| Field | Contents |
| --- | --- |
| `ark` | The version of the format: 3 |
| `source` | The text of the Ursa program that was compiled. It may be left out |
| `types` | A list of the types that the program uses, other than built-in ones: see [Types](#types) |
| `exps` | For each expression in the program, its type and position: see [Types and positions of expressions](#types-and-positions-of-expressions) |
| `code` | An [expression](#expressions): the program itself |

For example, `print(1 + 2)` is:

```json
{
  "ark": 3,
  "source": "print(1 + 2)",
  "types": [{"fn": null, "returns": "Void"}],
  "exps": [["Void", 0, 12], [0, 0, 5], ["Num", 6, 11], ["Num", 6, 7], ["Num", 10, 11]],
  "code": ["call", "print", ["invoke", 1, "add", 2]]
}
```

The order of the fields of an object never matters. Everything whose order
matters is in a list.

A reader must reject a program that breaks the rules in this document, except
that it takes the types as given: it does not have to check that they are
right. A program with wrong types may give an error when it is loaded or run, or
a wrong result.

## Expressions

These expressions are not lists:

| JSON | Meaning |
| --- | --- |
| `null` | `void` |
| `true`, `false` | A `Bool` |
| A whole number from −(2⁵³ − 1) to 2⁵³ − 1 | A `Num` |
| A string | The variable with that name |

All others are lists, whose first item is a keyword. An unknown keyword is an
error. Below, *e*, *f* and so on are expressions, *t* is a [type](#types), and
*name* is a string. Parts in brackets may be left out.

Unless stated otherwise, the parts of an expression are evaluated once each, in
the order in which they are written.

### Literals

| Form | Value |
| --- | --- |
| `["str", text]` | A `Str` |
| `["num", "Num", text]` | A `Num`, which is exact. The text is a whole number, a decimal, or a fraction, such as `"-12"`, `"0.5"` or `"1/3"` |
| `["num", "Float", text]` | The `Float` nearest to the number given. The text is a decimal, with an optional exponent, such as `"2.5"` or `"1e-7"`; or `"infinity"`, `"-infinity"` or `"nan"` |
| `["num", "Float32", text]` | A `Float32`, written like a `Float`. The number is rounded first to a `Float`, and then to a `Float32` |
| `["num", t, text]` | A sized whole number. The type is one of `"Int8"`, `"Int16"`, `"Int32"`, `"Int64"`, `"UInt8"`, `"UInt16"`, `"UInt32"` and `"UInt64"`. The text is a whole number, such as `"-12"`, which must be in the range of the type |
| `["byte-string", byte, …]` | A `Bytes`. Each byte is a number from 0 to 255 |
| `["list", e, …]` | A new `List` |
| `["map", [key, value], …]` | A new `Map` |

### Variables

| Form | Meaning |
| --- | --- |
| `["let", [[kind, name, t, e], …], body]` | Declare variables, then evaluate `body`, whose value is that of the `let`. The kind is `"const"` or `"var"`. |
| `["set", target, e]` | Assign the value of *e*, which is also the value of the `set`. The target is the name of a `"var"`, or a `prop` |

A variable can be used in all the initial values of its `let`, so that functions
can call each other, as well as in the body. The initial values are evaluated in
order, and a program must not read a variable before it has its value.

No two variables of one `let` may have the same name. A name refers to the
innermost variable of that name, or, if there is none, to a
[built-in one](#built-in-names). It is an error if there is neither.

Any string can be a name. The Ursa compiler makes some that cannot be written in
Ursa, such as `$P` for the descriptor of a struct `P`, but they have no special
meaning in Ark.

### Functions

| Form | Meaning |
| --- | --- |
| `["fn", [[name, t], …], result, body]` | A function, with its parameters, the type of its result, and its body. It captures the variables, not their values |
| `["gen", [[name, t], …], yielded, body[, sent]]` | A generator, with the types of the values that it yields and is sent. The latter is `Void` if it is left out |
| `["call", f, e, …]` | Call a function |
| `["invoke", e, name, argument, …]` | Call the method of *e* with the given name |
| `["return"[, e]]` | Return from the innermost function or generator, with the value `void` if none is given |
| `["yield"[, e]]` | Suspend the innermost generator, giving the value *e*, or `void`. Its own value is the one that the generator is sent when it is resumed |

The value of a function is that of its body, if it does not `return`.

Calling a generator runs it until it yields or ends, and gives a `Step`:
`Step.Yielded`, whose member `value` is the value yielded, and whose member
`next` is a function that takes the value to send, and gives the next `Step`; or
`Step.Done`. A step can be resumed more than once: each time, the generator
carries on with the variables as they were when it yielded.

Operators are methods: `a + b` is `["invoke", "a", "add", "b"]`. A method is
found from the value itself, not from its type. It is an error to load a program
that uses a method that a built-in type does not have, if the type of the
object is known to be that type.

### Control

| Form | Meaning |
| --- | --- |
| `["seq", e, …]` | Evaluate the expressions. The value is that of the last, or `void` if there are none |
| `["if", condition, e[, f]]` | If the condition is true, evaluate *e*, otherwise *f*. If *f* is left out, it is `void` |
| `["and", e, f]` | Evaluate *f* only if *e* is true |
| `["or", e, f]` | Evaluate *f* only if *e* is false |
| `["loop", body]` | Evaluate the body repeatedly |
| `["break"[, e]]` | Leave the innermost loop, whose value is that of *e*, or `void` |
| `["continue"]` | Go back to the start of the innermost loop |
| `["launch", e]` | Start a task that evaluates *e*. The value is an `Operation` |
| `["await", e]` | Wait for an `Operation` to finish, and give its value |
| `["error", message]` | Stop with an error that has the given message |

A `break`, `continue`, `return` or `yield` must be inside a loop, function or
generator that it applies to, and may not leave a `launch`.

### Structs, enums and traits

A declaration makes a *descriptor*: a value that stands for a type when the
program runs. The Ursa compiler binds each to a variable.

| Form | Meaning |
| --- | --- |
| `["struct", t, [[member, f], …]]` | The descriptor of a struct type. For each member that has a default value, there is a function of no arguments that computes it |
| `["enum", t, [[variant, [[member, f], …]], …]]` | The descriptor of an enum type. For each variant whose members have default values, there are functions as for a struct |
| `["trait", [[name, f], …]]` | The descriptor of a trait, which holds functions |
| `["impl", descriptor, [[name, f], …]]` | Add methods to the type with the given descriptor. The value is `void` |
| `["new", descriptor, [[member, e], …]]` | A new struct, or value of a variant of an enum. All the members are given, in any order; they are evaluated in the order given |
| `["prop", name, e]` | The member of *e* with the given name |
| `["isvariant", e, t, variant]` | Whether the value of *e* is the given variant of the enum type *t*. It is false if *e* is a value of any other type |

In each list of pairs, no name may appear twice.

A method is a function whose first parameter is the object. The members of a
descriptor, obtained with `prop`, are:

- for a struct, or a variant with members, the functions that compute its
  default values;
- for an enum, its variants: the value of a variant without members, or the
  descriptor of one with members;
- for a trait, its functions;
- for any of them, the methods added by `impl`.

The Ursa compiler gives a function in an `impl` that has no `self` a name that
starts with `Self.`.

## Types

Where a type is needed, it is either a string, the name of a built-in type, or a
number, the index of an entry in `types`. Counting starts at 0.

An entry is an object, with the fields of one of these kinds, and no others.
`params` and `bounds` may be left out if they are empty.

| Entry | Type |
| --- | --- |
| `{"struct": name, "params": [t, …], "members": [[kind, name, t], …]}` | A struct. The kind of a member is `"const"` or `"var"` |
| `{"enum": name, "params": [t, …], "variants": [[name, members], …]}` | An enum. The members of a variant are written as for a struct, or are `null` for a variant without members |
| `{"trait": name, "params": [t, …]}` | A trait |
| `{"param": name, "bounds": [t, …]}` | A type parameter, and the traits that it must implement |
| `{"generic": t, "args": [t, …]}` | A generic type with its arguments, such as `List<Num>` |
| `{"fn": [[name, t], …], "returns": t, "params": [t, …]}` | A function. In place of the parameters, `null` means any arguments |

`params` are the type parameters of a generic type or function, each of which is
the index of a `param` entry.

Each `struct`, `enum`, `trait` and `param` entry is a different type, even if it
looks the same as another. `generic` and `fn` entries that are written the same
are the same type. A `struct` or `enum` may refer to itself through its members,
and a `param` through its bounds, but no other type may contain itself.

### Types and positions of expressions

`exps` has one item for each expression in `code`, in the order in which the
expressions start in the JSON text. So an expression comes before its parts, and
the parts are in the order in which they are written.

An item is `[t]` or `[t, start, end]`. The positions say where the expression is
in `source`, for use in error messages. The end is the position after the last
character. Positions count UTF-16 code units from 0, as JavaScript does.

These are expressions, and have items: variables that are used or assigned to,
functions that are called, descriptors, and the functions in declarations. Names
of methods, members, parameters and declared variables are not.

### Expressions without a program

For convenience in tests and in interactive use, Ursa also accepts an expression
in place of a program. The types of its parts are then inferred. A stored
program should always be in the full form.

## Built-in names

The built-in types are `Any`, `Arith`, `Bool`, `Bytes`, `Dir`, `DirValue`, `Eq`,
`Float`, `Float32`, `Fn`, `Int8`, `Int16`, `Int32`, `Int64`, `List`, `Map`,
`Num`, `Operation`, `Option`, `Prompt`, `Result`, `Step`, `Str`, `UInt8`,
`UInt16`, `UInt32`, `UInt64` and `Void`, and these, which cannot be written in
Ursa, or not as the type of a value:

| Name | Meaning |
| --- | --- |
| `Unknown` | A type that is not known |
| `Nonterminating` | The type of an expression that never gives a value, such as a `return` |
| `Self` | In a trait, the type that implements it |
| `Struct` | The type of descriptors |

The built-in variables are the functions and values described in the [Ursa
reference](https://ursalang.github.io/reference/), and the descriptors of the
built-in types, such as `$Num` and `$Option`.

`Complex` is not built in. The Ursa compiler adds its declaration to each
program that uses it, where it is an ordinary struct. Its methods use the
built-in function `complexToString`.

Delimited continuations have no form of their own: they use the built-in
function `reset`, and the method `shift` of `Prompt`.

Those that let a program use JavaScript (`js`, `jslib`, `JSON`, `RegExp`,
`process`, `document` and `setTimeout`) exist only where Ursa runs on
JavaScript.

## Versions

These rules apply once a version is frozen:

- A later version of Ursa reads every frozen version, up to its own, and gives
  programs the same meaning.
- The version number goes up whenever anything is added to the format. Nothing
  is removed, or given a new meaning.
- A reader rejects a program whose version is later than the ones it knows.

This promise covers everything in this document, and the methods of built-in
types that the language itself uses: those that operators stand for, those of
`Option`, `Result`, `Step` and `Prompt`, and iteration. It also covers the
functions `reset` and `complexToString`. Until Ursa 1.0, other built-in
functions and methods may change. A program that uses one that has gone fails when
it is loaded, unless the object of a method has type `Any`.

Versions 1 and 2, used by Ursa 0.4, are no longer read.
