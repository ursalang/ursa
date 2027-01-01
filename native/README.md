# Native programs

`ursa --target=native compile foo.ursa` makes an executable, which does not need
Node. So far, this works on Linux on x64, and not for all programs. If a program
needs something that is not yet supported, the error message says what.

There are three packages here:

- `compiler` is the program `ursa-native`, which uses
  [Wasmtime](https://wasmtime.dev)'s compiler to turn a program that Ursa has
  compiled to WebAssembly into machine code, and writes the executable.
- `host` is the program `ursa-host`, which runs the machine code. Each executable
  is a copy of it, followed by the program.
- `common` is what both must agree on, such as Wasmtime's settings.

A native program is the same WebAssembly module as Node runs, so it imports the same
functions. Some are in WebAssembly, in
[`src/ark/wasm/library.ts`](../src/ark/wasm/library.ts); the rest are in
[`host/src/imports.rs`](host/src/imports.rs).

## Building

With a [Rust](https://www.rust-lang.org/) toolchain, run in this directory:

```sh
cargo build --release
```

Optimizing everything together takes several minutes. For a quicker build, set `CARGO_PROFILE_RELEASE_LTO=false` and
`CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16`; but then each executable is about 11 MB
long rather than 1.5 MB.

Ursa looks for `ursa-native` and `ursa-host` in `native/target/release`, or in the
directory given by the environment variable `URSA_NATIVE_DIR`. They are not yet in
the npm package.

Rebuild them after changing anything here, as `npm` does not.

## Testing

`cargo test` tests the Rust code by itself. If `ursa-native` has been built, `npm
test` also compiles the programs in `test` and `rosettacode`, and checks that they
give the same output as on Node.
[`test/native-unsupported.txt`](../test/native-unsupported.txt) lists the programs
that need something that is not yet supported. The tests fail if a program on the
list compiles, so take it off when support is added.
