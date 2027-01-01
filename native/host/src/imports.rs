// The functions that programs import from the host. Those that the library has are
// not here. `HOST_FUNCTIONS' in ../../common/src/lib.rs lists these functions, which
// correspond to `hostFunctions' in src/ark/wasm/run.ts.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

use std::cmp::Ordering;
use std::io::{self, Write};

use num_bigint::BigInt;
use ursa_native_common::{OutputRep, output_function};
use wasmtime::{
    AnyRef, Caller, Extern, ExternRef, ExternType, Func, Global, ImportType, Result, Rooted, Store, Val, bail,
};

use crate::State;
use crate::error::{self, UrsaError};
use crate::numbers::{Exact, IntType, float_to_fixed, float_to_string, float32_to_string};
use crate::strings::{new_string, string_arg, to_string};

type Host<'a> = Caller<'a, State>;
type Extern_ = Option<Rooted<ExternRef>>;

// Numbers. See `Numbers' in src/ark/wasm/numbers.ts for how they are passed: here, a
// small one is an i31, and any other an `Exact'.

fn number(host: &mut Host, val: Extern_) -> Result<Exact> {
    let Some(val) = val else { bail!("Missing number") };
    let any = AnyRef::convert_extern(&mut *host, val)?;
    if let Some(n) = any.as_i31(&*host)? {
        return Ok(BigInt::from(n.get_i32()).into());
    }
    match val.data(&*host)?.and_then(|data| data.downcast_ref::<Exact>()) {
        Some(n) => Ok(n.clone()),
        None => bail!("Invalid number"),
    }
}

fn new_number(host: &mut Host, n: impl Into<Exact>) -> Result<Extern_> {
    Ok(Some(ExternRef::new(host, n.into())?))
}

// An argument that must be a whole number in a given range.
fn check_range(method: &str, n: &Exact, min: i64, max: i64) -> Result<u32> {
    match n.to_i64() {
        Some(n) if min <= n && n <= max => Ok(n as u32),
        _ => Err(UrsaError::new(format!("{method}: {n} is not a whole number from {min} to {max}")).into()),
    }
}

fn base_arg(host: &mut Host, base: Extern_) -> Result<u32> {
    let base = number(host, base)?;
    check_range("toString", &base, 2, 36)
}

fn digits_arg(host: &mut Host, digits: Extern_) -> Result<u32> {
    let digits = number(host, digits)?;
    check_range("toFixed", &digits, 0, 100)
}

type Binary = fn(&Exact, &Exact) -> error::Result<Exact>;

fn binary_op(name: &str) -> Option<Binary> {
    Some(match name {
        "add" => Exact::add,
        "sub" => Exact::sub,
        "mul" => Exact::mul,
        "div" => Exact::div,
        "mod" => Exact::modulo,
        "exp" => Exact::power,
        "bitwiseAnd" => Exact::and,
        "bitwiseOr" => Exact::or,
        "bitwiseXor" => Exact::xor,
        "shiftLeft" => Exact::shift_left,
        "shiftRight" => Exact::shift_right,
        "gcd" => Exact::gcd,
        _ => return None,
    })
}

fn rounding_op(name: &str) -> Option<fn(&Exact) -> Exact> {
    Some(match name {
        "floor" => Exact::floor,
        "ceil" => Exact::ceil,
        "round" => Exact::round,
        "trunc" => Exact::trunc,
        _ => return None,
    })
}

fn int_type(name: &str) -> Option<IntType> {
    IntType::parse(name.strip_prefix("to")?)
}

fn num_function(store: &mut Store<State>, name: &str) -> Option<Func> {
    if let Some(op) = binary_op(name) {
        return Some(Func::wrap(store, move |mut host: Host, x: Extern_, y: Extern_| {
            let (x, y) = (number(&mut host, x)?, number(&mut host, y)?);
            new_number(&mut host, op(&x, &y)?)
        }));
    }
    if let Some(op) = rounding_op(name) {
        return Some(Func::wrap(store, move |mut host: Host, x: Extern_| {
            let x = number(&mut host, x)?;
            new_number(&mut host, op(&x))
        }));
    }
    // This is before the conversions, whose names are similar.
    if let Some(ty) = int_type(name) {
        return Some(Func::wrap(store, move |mut host: Host, x: Extern_| -> Result<i64> {
            Ok(ty.convert_exact(&number(&mut host, x)?)?)
        }));
    }
    Some(match name {
        "fromInt" => Func::wrap(store, |mut host: Host, n: i64| new_number(&mut host, BigInt::from(n))),
        "fromUnsigned" => Func::wrap(store, |mut host: Host, n: i64| new_number(&mut host, BigInt::from(n as u64))),
        "isInt" => Func::wrap(store, |mut host: Host, x: Extern_| -> Result<i32> {
            Ok(number(&mut host, x)?.to_i64().is_some().into())
        }),
        "toInt" => Func::wrap(store, |mut host: Host, x: Extern_| -> Result<i64> {
            match number(&mut host, x)?.to_i64() {
                Some(n) => Ok(n),
                None => bail!("The number is not an i64"),
            }
        }),
        "toNumber" => {
            Func::wrap(store, |mut host: Host, x: Extern_| -> Result<f64> { Ok(number(&mut host, x)?.to_f64()) })
        }
        "toFloat32" => {
            Func::wrap(store, |mut host: Host, x: Extern_| -> Result<f32> { Ok(number(&mut host, x)?.to_f32()) })
        }
        "fromNumber" => Func::wrap(store, |mut host: Host, x: f64| new_number(&mut host, Exact::from_f64(x))),
        "compare" => Func::wrap(store, |mut host: Host, x: Extern_, y: Extern_| -> Result<i32> {
            let (x, y) = (number(&mut host, x)?, number(&mut host, y)?);
            Ok(match x.compare(&y) {
                Ordering::Less => -1,
                Ordering::Equal => 0,
                Ordering::Greater => 1,
            })
        }),
        "isWhole" => Func::wrap(store, |mut host: Host, x: Extern_| -> Result<i32> {
            Ok(number(&mut host, x)?.is_whole().into())
        }),
        "bitwiseNot" => Func::wrap(store, |mut host: Host, x: Extern_| {
            let x = number(&mut host, x)?.not()?;
            new_number(&mut host, x)
        }),
        "toString" => Func::wrap(store, |mut host: Host, x: Extern_, base: Extern_| {
            let (x, base) = (number(&mut host, x)?, base_arg(&mut host, base)?);
            new_string(host, &x.to_base(base)).map(Some)
        }),
        "toFixed" => Func::wrap(store, |mut host: Host, x: Extern_, digits: Extern_| {
            let (x, digits) = (number(&mut host, x)?, digits_arg(&mut host, digits)?);
            new_string(host, &x.to_fixed(digits)).map(Some)
        }),
        _ => return None,
    })
}

fn float_function(store: &mut Store<State>, name: &str) -> Option<Func> {
    if let Some(ty) = int_type(name) {
        return Some(Func::wrap(store, move |x: f64| -> Result<i64> { Ok(ty.convert_f64(x)?) }));
    }
    Some(match name {
        // For floats, Rust's operator does the same as JavaScript's.
        "mod" => Func::wrap(store, |x: f64, y: f64| x % y),
        "toString" => Func::wrap(store, |host: Host, x: f64| new_string(host, &float_to_string(x)).map(Some)),
        "toFixed" => Func::wrap(store, |mut host: Host, x: f64, digits: Extern_| {
            let digits = digits_arg(&mut host, digits)?;
            new_string(host, &float_to_fixed(x, digits)).map(Some)
        }),
        _ => return None,
    })
}

// Functions that do not return.

fn error_function(store: &mut Store<State>, message: String) -> Func {
    Func::wrap(store, move || -> Result<()> { Err(UrsaError::new(message.clone()).into()) })
}

fn index_function(store: &mut Store<State>, method: String) -> Func {
    Func::wrap(store, move |mut host: Host, index: Extern_| -> Result<()> {
        let index = number(&mut host, index)?;
        Err(UrsaError::new(format!("{method}: no element at index {index}")).into())
    })
}

// The integers that represent a boxed Bool or `void': see src/ark/wasm/constants.ts.
const BOXED_FALSE: i32 = -(1 << 30);
const BOXED_TRUE: i32 = BOXED_FALSE + 1;
const BOXED_VOID: i32 = BOXED_FALSE + 2;

// The values of `kinds' in the same file.
const KIND_NUM: i32 = 0;
const KIND_FLOAT: i32 = 6;

// Show a value of type Any.
// FIXME: show the values of other types.
fn show(host: &mut Host, val: Option<Rooted<AnyRef>>) -> Result<String> {
    let Some(any) = val else { bail!("Missing value") };
    match any.as_i31(&*host)?.map(|n| n.get_i32()) {
        Some(BOXED_FALSE) => return Ok("false".into()),
        Some(BOXED_TRUE) => return Ok("true".into()),
        Some(BOXED_VOID) => return Ok("undefined".into()),
        Some(n) => return Ok(n.to_string()),
        None => {}
    }
    if let Some(s) = to_string(&mut *host, any)? {
        return Ok(s);
    }
    // The program exports functions that look inside values: see
    // `Runtime.inspectors' in src/ark/wasm/runtime.ts.
    let mut inspector = |name| {
        let func = host.get_export(name).and_then(Extern::into_func);
        func.ok_or_else(|| wasmtime::format_err!("The program does not export `{name}'"))
    };
    let (kind, to_num, to_float) = (inspector("kind")?, inspector("toNum")?, inspector("toFloat")?);
    match kind.typed::<Option<Rooted<AnyRef>>, i32>(&*host)?.call(&mut *host, val)? {
        KIND_NUM => {
            let n = to_num.typed::<Option<Rooted<AnyRef>>, Extern_>(&*host)?.call(&mut *host, val)?;
            Ok(number(host, n)?.to_string())
        }
        KIND_FLOAT => {
            Ok(float_to_string(to_float.typed::<Option<Rooted<AnyRef>>, f64>(&*host)?.call(&mut *host, val)?))
        }
        _ => Ok("the value".into()),
    }
}

// Output.

// A Float as the function `print' shows it, which is not quite the same as `toString'.
fn show_float(x: f64) -> String {
    if x == 0. && x.is_sign_negative() { "-0".into() } else { float_to_string(x) }
}

fn output(import: &ImportType, store: &mut Store<State>) -> Option<Func> {
    let (name, reps) = output_function(import.name())?;
    let is_print = name == "print";
    let ExternType::Func(ty) = import.ty() else { return None };
    Some(Func::new(store, ty, move |mut host, args, _| {
        // A `void' argument is not passed.
        let mut args = args.iter();
        let mut next = || args.next().expect("missing argument");
        let mut shown = vec![];
        for rep in &reps {
            shown.push(match rep {
                OutputRep::Num => number(&mut host, next().unwrap_externref().copied())?.to_string(),
                OutputRep::Float => show_float(next().unwrap_f64()),
                OutputRep::Bool => (next().unwrap_i32() != 0).to_string(),
                OutputRep::Str => string_arg(&mut host, next().unwrap_externref().copied())?,
                OutputRep::Void => "void".into(),
            });
        }
        let text = shown.join(" ") + if is_print { "\n" } else { "" };
        let mut stdout = io::stdout().lock();
        stdout.write_all(text.as_bytes()).and_then(|()| stdout.flush()).map_err(|e| UrsaError::new(e.to_string()))?;
        Ok(())
    }))
}

// Functions that deal with objects of the host, of which there are none yet.
fn object_function(store: &mut Store<State>, import: &ImportType) -> Option<Func> {
    let ExternType::Func(ty) = import.ty() else { return None };
    let is_test = import.name().starts_with("is");
    Some(Func::new(store, ty, move |_, _, results| {
        if !is_test {
            bail!("There are no objects of the host");
        }
        results[0] = Val::I32(0);
        Ok(())
    }))
}

// Make what a program imports.
pub fn make_import(store: &mut Store<State>, import: &ImportType) -> Result<Extern> {
    let name = import.name();
    let func = match import.module() {
        module @ ("string" | "string (JSON)") => {
            let ExternType::Global(ty) = import.ty() else { bail!("A string should be a global") };
            // A string that is not valid UTF-16, which is given as JSON, cannot be
            // represented. Replace its invalid parts, as is done when it is output.
            let s = if module == "string" { name.to_string() } else { parse_json_string(name) };
            let val = new_string(&mut *store, &s)?;
            return Ok(Global::new(store, ty, Val::ExternRef(Some(val)))?.into());
        }
        "number" => {
            let n = Exact::parse(name)?;
            Some(Func::wrap(store, move |mut host: Host| new_number(&mut host, n.clone())))
        }
        "error" => Some(error_function(store, name.into())),
        "index" => Some(index_function(store, name.into())),
        "byte" => Some(Func::wrap(store, |mut host: Host, val: Option<Rooted<AnyRef>>| -> Result<()> {
            let shown = show(&mut host, val)?;
            Err(UrsaError::new(format!("bytes: {shown} is not a whole number from 0 to 255")).into())
        })),
        "num" => num_function(store, name),
        "float" => float_function(store, name),
        "float32" => Some(Func::wrap(store, |host: Host, x: f32| new_string(host, &float32_to_string(x)).map(Some))),
        "continuation" => Some(Func::wrap(store, |mut host: Host, variable: Extern_| -> Result<()> {
            let variable = string_arg(&mut host, variable)?;
            Err(UrsaError::new(format!(
                "A continuation cannot be resumed twice if a function has captured one of its variables: `{variable}'"
            ))
            .into())
        })),
        // There are no maps yet.
        "map" => Some(match name {
            "test" => Func::wrap(store, |_: Extern_| 0),
            _ => Func::wrap(store, |_: Extern_, _: Extern_| 0),
        }),
        "host" => object_function(store, import),
        "task" => Some(Func::wrap(store, || -> Extern_ { None })),
        "global" => output(import, store),
        _ => None,
    };
    match func {
        Some(func) => Ok(func.into()),
        None => bail!("The program needs {}.{name}, which this host does not have", import.module()),
    }
}

// The value of a string in JSON, with U+FFFD for each surrogate that is not in a pair.
fn parse_json_string(json: &str) -> String {
    let mut units = vec![];
    let mut chars = json.trim_matches('"').chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            units.extend(c.encode_utf16(&mut [0; 2]).iter());
            continue;
        }
        units.push(match chars.next() {
            Some('u') => {
                let digits: String = chars.by_ref().take(4).collect();
                u16::from_str_radix(&digits, 16).unwrap_or(0xFFFD)
            }
            Some('b') => 8,
            Some('t') => 9,
            Some('n') => 10,
            Some('f') => 12,
            Some('r') => 13,
            Some(c) => c as u16,
            None => break,
        });
    }
    String::from_utf16_lossy(&units)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json() {
        assert_eq!(parse_json_string(r#""a\ud800\n\"\\é😀""#), "a\u{FFFD}\n\"\\é😀");
    }
}
