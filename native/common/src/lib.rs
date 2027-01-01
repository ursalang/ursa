// What the compiler of native programs and the host that runs them must agree on.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

use std::num::NonZeroUsize;

use wasmtime::{Collector, Config, Result, bail};

// The size of the stack for compiled code. It is the same as on Node: see
// `enlargeStacks' in src/ark/wasm/node.ts.
pub const STACK_SIZE: usize = 64_000 << 10;

// The most stack frames to show in a traceback, as on Node.
const MAX_STACK_FRAMES: usize = 100;

// Wasmtime's settings. Code only runs with the settings with which it was
// compiled.
pub fn config() -> Config {
    let mut config = Config::new();
    config
        .wasm_gc(true)
        .wasm_function_references(true)
        .wasm_tail_call(true)
        // The other collector cannot free cycles.
        .collector(Collector::Copying)
        .max_wasm_stack(STACK_SIZE)
        .async_stack_size(STACK_SIZE)
        .wasm_backtrace_max_frames(NonZeroUsize::new(MAX_STACK_FRAMES));
    config
}

// The functions that the host implements, by the module from which they are
// imported. `*' stands for any name. Modules whose names describe the program are
// dealt with in `is_supported'.
#[rustfmt::skip]
const HOST_FUNCTIONS: &[(&str, &[&str])] = &[
    ("string", &["*"]),
    ("string (JSON)", &["*"]),
    ("number", &["*"]),
    ("error", &["*"]),
    ("index", &["*"]),
    ("byte", &["invalid"]),
    (
        "num",
        &[
            "fromInt", "isInt", "toInt", "fromUnsigned", "toNumber", "toFloat32", "fromNumber", "compare", "add",
            "sub", "mul", "div", "mod", "exp", "bitwiseAnd", "bitwiseOr", "bitwiseXor", "shiftLeft", "shiftRight",
            "gcd", "floor", "ceil", "round", "trunc", "isWhole", "bitwiseNot", "toString", "toFixed", "toInt8",
            "toInt16", "toInt32", "toInt64", "toUInt8", "toUInt16", "toUInt32", "toUInt64",
        ],
    ),
    (
        "float",
        &[
            "mod", "toString", "toFixed", "toInt8", "toInt16", "toInt32", "toInt64", "toUInt8", "toUInt16",
            "toUInt32", "toUInt64",
        ],
    ),
    ("float32", &["toString"]),
    ("continuation", &["resumedTwice"]),
    ("map", &["test", "same"]),
    // No value is an object of the host, as nothing that makes one is supported.
    ("host", &["isObject", "isFunction", "isDir", "equals", "call", "result"]),
    ("task", &["current"]),
];

// Whether the host can provide an import that the library does not.
pub fn is_supported(module: &str, name: &str) -> bool {
    if module == "global" {
        return output_function(name).is_some();
    }
    HOST_FUNCTIONS.iter().any(|(m, names)| *m == module && names.iter().any(|n| *n == "*" || *n == name))
}

// How an argument of a function that writes output is represented: see `JsRep' in
// src/ark/wasm/compiler.ts.
#[derive(Clone, Copy)]
pub enum OutputRep {
    Num,
    Float,
    Bool,
    Str,
    Void,
}

// The name of a function that writes output, and the representations of its
// arguments, given the name under which it is imported, such as `print(Str,Num)'.
pub fn output_function(name: &str) -> Option<(&str, Vec<OutputRep>)> {
    let (function, reps) = name.strip_suffix(')')?.split_once('(')?;
    if !["print", "write"].contains(&function) {
        return None;
    }
    let reps = reps.split(',').filter(|rep| !rep.is_empty()).map(|rep| match rep {
        "Num" => Some(OutputRep::Num),
        "Float" => Some(OutputRep::Float),
        "Bool" => Some(OutputRep::Bool),
        "Str" => Some(OutputRep::Str),
        "Void" => Some(OutputRep::Void),
        _ => None,
    });
    Some((function, reps.collect::<Option<_>>()?))
}

// What the host needs to run a program.
pub struct Parts<'a> {
    // The machine code of the program, and of the library.
    pub program: &'a [u8],
    pub library: &'a [u8],
    // What `programToFile' in src/ark/wasm/file.ts says about the program, in JSON.
    pub info: &'a [u8],
}

// An executable is the host, followed by the parts, the length of each, and this.
const MAGIC: &[u8; 16] = b"Ursa native 0001";
const LENGTH_SIZE: usize = 8;

impl<'a> Parts<'a> {
    pub fn append_to(&self, executable: &mut Vec<u8>) {
        let parts = [self.program, self.library, self.info];
        for part in parts {
            executable.extend(part);
        }
        for part in parts {
            executable.extend((part.len() as u64).to_le_bytes());
        }
        executable.extend(MAGIC);
    }

    pub fn from_executable(executable: &'a [u8]) -> Result<Self> {
        let Some(mut rest) = executable.strip_suffix(MAGIC) else { bail!("This executable contains no program") };
        let mut take = |len: usize| {
            let Some((start, end)) = rest.len().checked_sub(len).map(|at| rest.split_at(at)) else {
                bail!("This executable is damaged")
            };
            rest = start;
            Ok(end)
        };
        let mut lengths = [0; 3];
        for len in lengths.iter_mut().rev() {
            *len = u64::from_le_bytes(take(LENGTH_SIZE)?.try_into()?) as usize;
        }
        let info = take(lengths[2])?;
        let library = take(lengths[1])?;
        let program = take(lengths[0])?;
        Ok(Parts { program, library, info })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executable() {
        let mut executable = b"host".to_vec();
        Parts { program: b"program", library: b"", info: b"{}" }.append_to(&mut executable);
        let parts = Parts::from_executable(&executable).unwrap();
        assert_eq!((parts.program, parts.library, parts.info), (&b"program"[..], &b""[..], &b"{}"[..]));
        assert!(Parts::from_executable(b"host").is_err());
        assert!(Parts::from_executable(&executable[20..]).is_err());
    }

    #[test]
    fn output_functions() {
        assert!(is_supported("global", "print(Str,Num)"));
        assert!(is_supported("global", "print()"));
        assert!(!is_supported("global", "print(Any)"));
        assert!(!is_supported("global", "debug(Num)"));
    }
}
