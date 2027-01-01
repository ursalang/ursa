# Ursa

![logo](mascot/ursula.svg)

© 2023–2027 Reuben Thomas <rrt@sc3d.org>  
https://ursalang.github.io

Ursa is intended to be a friendly, stable general-purpose programming
language and runtime: the sort of language you can easily start writing code
in, where the code and runtime will still work decades later. For more
details, see the [rationale](https://ursalang.github.io/rationale.html).

Currently, Ursa is under development, as reflected in the version number.
The intention is that once it reaches version 1, the language will not
change or evolve further.

Ursa is free software. The Ohm grammar and the run-time (Ark, and the Ursa
prelude) are licensed under the MIT license. All other files are licensed
under the GNU GPL version 3 (or, at your option, any later version), unless
explicitly mentioned otherwise. See the file COPYING.

Please [ask questions, make comments](https://ursalang.github.io/discussions.html);
you can [open bug reports](https://github.com/ursalang/ursa/issues) on our
GitHub issue tracker. If none of the other methods work for you, do email
the author; see above for address.

## Installation

Install Ursa with npm (part of [Node](https://nodejs.org/)):

```sh
npm install -g @ursalang/ursa
```

Install [Topiary](https://topiary.tweag.io/) (code formatter; you will need a [Rust](https://www.rust-lang.org/) toolchain). The first time Ursa code is formatted, Topiary downloads and builds the Ursa grammar, which needs `git` and a C compiler.

```sh
cargo install topiary-cli
```

## Use

For the Ursa front-end:

```sh
ursa --help
```

For the language and editor support, see the [Ursalang web site](https://ursalang.github.io).

Code-counting support is available for [cloc](https://github.com/AlDanial/cloc) in the file `ursa.def`. Use as follows:

```sh
cloc --read-lang-def=/path/to/ursa.def FILE-OR-DIRECTORY
```

## Development

Check out the git repository and download dependencies with:

```sh
git clone https://github.com/ursalang/ursa
npm install
```

To run the tests:

```sh
npm test
```

The tests of the REPL need Python 3, to run it in a terminal.

Programs compiled to WebAssembly are also tested on [Wasmtime](https://wasmtime.dev),
if it is installed.

Programs can also be compiled to executables, with `--target=native`. This is not
finished: see [native/README.md](native/README.md).

The format of programs compiled with `--target=ark` is specified in
[doc/ark-json.md](doc/ark-json.md).

To check that programs do the same in a browser as in Node, give the name of a
[WebDriver](https://www.w3.org/TR/webdriver/) server; CI does this with Safari:

```sh
npm run test-browser safaridriver
```

To check that the tests cover all the code, as CI does, first build the native
compiler, as described in [native/README.md](native/README.md), then run:

```sh
npm run coverage
```

Mark code that the tests cannot reach, such as internal errors, with `c8 ignore`.

To measure the speed of the programs in `test/bench`:

```sh
npm run bench
```

### Releasing

With a clean checkout of `main`, run:

```sh
npm version patch # or minor, or major
git push --follow-tags
```

Pushing the tag runs the workflow `release.yml`, which tests the package,
publishes it to npm using [trusted
publishing](https://docs.npmjs.com/trusted-publishers), and makes a draft
GitHub release. Add release notes to the draft, and publish it.
