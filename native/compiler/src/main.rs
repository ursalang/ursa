// Make executables from programs compiled to WebAssembly.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.
//
// Usage: ursa-native HOST LIBRARY PROGRAM OUTPUT
//
// HOST is the host's own executable; LIBRARY and PROGRAM are WebAssembly modules;
// and PROGRAM was written by `programToFile' in src/ark/wasm/file.ts.

use std::collections::BTreeSet;
use std::process::ExitCode;
use std::{env, fs};

use ursa_native_common::{Parts, config, is_supported};
use wasmtime::error::Context;
use wasmtime::{Engine, Result, bail};

// Reads a module in WebAssembly's binary format.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn bytes(&mut self, len: usize) -> Result<&'a [u8]> {
        let Some((bytes, rest)) = self.0.split_at_checked(len) else { bail!("The module is damaged") };
        self.0 = rest;
        Ok(bytes)
    }

    fn byte(&mut self) -> Result<u8> {
        Ok(self.bytes(1)?[0])
    }

    // An unsigned number, in LEB128.
    fn unsigned(&mut self) -> Result<usize> {
        let mut res = 0;
        for shift in (0..35).step_by(7) {
            let byte = self.byte()?;
            res |= usize::from(byte & 0x7F) << shift;
            if byte & 0x80 == 0 {
                return Ok(res);
            }
        }
        bail!("The module is damaged")
    }

    fn sized(&mut self) -> Result<Reader<'a>> {
        let len = self.unsigned()?;
        Ok(Reader(self.bytes(len)?))
    }

    fn name(&mut self) -> Result<&'a str> {
        Ok(str::from_utf8(self.sized()?.0)?)
    }

    fn skip_value_type(&mut self) -> Result<()> {
        // References to types that are not abbreviated have a heap type.
        if [0x63, 0x64].contains(&self.byte()?) {
            self.unsigned()?;
        }
        Ok(())
    }
}

// The sections of a module: the number and contents of each.
fn sections(module: &[u8]) -> Result<Vec<(u8, Reader<'_>)>> {
    let mut reader = Reader(module);
    if reader.bytes(8)? != b"\0asm\x01\0\0\0" {
        bail!("This is not a WebAssembly module");
    }
    let mut res = vec![];
    while !reader.0.is_empty() {
        res.push((reader.byte()?, reader.sized()?));
    }
    Ok(res)
}

const IMPORT_SECTION: u8 = 2;
const EXPORT_SECTION: u8 = 7;

// The functions and globals that a module imports: the module and name of each.
fn imports(module: &[u8]) -> Result<Vec<(&str, &str)>> {
    let mut res = vec![];
    for (_, mut section) in sections(module)?.into_iter().filter(|(id, _)| *id == IMPORT_SECTION) {
        for _ in 0..section.unsigned()? {
            res.push((section.name()?, section.name()?));
            match section.byte()? {
                0 => {
                    section.unsigned()?;
                }
                3 => {
                    section.skip_value_type()?;
                    section.byte()?;
                }
                _ => bail!("Ursa does not import this kind of thing"),
            }
        }
    }
    Ok(res)
}

fn exports(module: &[u8]) -> Result<BTreeSet<&str>> {
    let mut res = BTreeSet::new();
    for (_, mut section) in sections(module)?.into_iter().filter(|(id, _)| *id == EXPORT_SECTION) {
        for _ in 0..section.unsigned()? {
            res.insert(section.name()?);
            section.byte()?;
            section.unsigned()?;
        }
    }
    Ok(res)
}

// The contents of the custom section that Ursa adds.
fn info(module: &[u8]) -> Result<&[u8]> {
    for (_, mut section) in sections(module)?.into_iter().filter(|(id, _)| *id == 0) {
        if section.name()? == "ursa" {
            return Ok(section.0);
        }
    }
    bail!("This WebAssembly file was not made by Ursa")
}

fn compile(host: &str, library: &str, program: &str, output: &str) -> Result<()> {
    let read = |file: &str| fs::read(file).with_context(|| format!("Cannot read {file}"));
    let (mut executable, library, program) = (read(host)?, read(library)?, read(program)?);
    let in_library = exports(&library)?;
    let missing: BTreeSet<String> = imports(&program)?
        .into_iter()
        .filter(|(module, name)| !is_supported(module, name) && !in_library.contains(&*format!("{module}.{name}")))
        .map(|(module, name)| format!("{module}.{name}"))
        .collect();
    if !missing.is_empty() {
        let names: Vec<_> = missing.into_iter().collect();
        bail!("Native programs do not yet support: {}", names.join(", "));
    }
    let engine = Engine::new(&config())?;
    Parts {
        program: &engine.precompile_module(&program)?,
        library: &engine.precompile_module(&library)?,
        info: info(&program)?,
    }
    .append_to(&mut executable);
    fs::write(output, executable).with_context(|| format!("Cannot write {output}"))
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let [host, library, program, output] = &args[..] else {
        eprintln!("Usage: ursa-native HOST LIBRARY PROGRAM OUTPUT");
        return ExitCode::FAILURE;
    };
    match compile(host, library, program, output) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::FAILURE
        }
    }
}
