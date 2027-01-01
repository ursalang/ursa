// Run programs compiled to machine code. The executable of a program is this one,
// followed by the program: see `Parts'.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

mod error;
mod imports;
mod numbers;
mod strings;
mod traceback;

use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::{env, fs, thread};

use ursa_native_common::{Parts, STACK_SIZE, config};
use wasmtime::{
    Engine, Extern, Func, GcHeapOutOfMemory, Instance, Module, Result, Store, Trap, Val, WasmBacktrace, bail,
};

use crate::error::UrsaError;
use crate::strings::{StringTypes, count_characters, string_arg};

// What the host's functions need to know.
pub struct State {
    // Set as soon as there is a store, which is needed to make it.
    string_types: Option<Arc<StringTypes>>,
}

impl State {
    fn string_types(&self) -> Arc<StringTypes> {
        Arc::clone(self.string_types.as_ref().expect("the types of strings are not set"))
    }
}

// The message for an error that is reported to the user of the program, or None for
// any other error.
fn error_message(error: &wasmtime::Error) -> Option<String> {
    if let Some(error) = error.downcast_ref::<UrsaError>() {
        return Some(error.to_string());
    }
    if error.is::<GcHeapOutOfMemory<()>>() {
        return Some("Out of memory".into());
    }
    match error.downcast_ref::<Trap>()? {
        Trap::StackOverflow => Some("Stack overflow".into()),
        Trap::AllocationTooLarge => Some("Out of memory".into()),
        // The only other instructions that can fail are casts from Any.
        _ => Some("Value has the wrong type".into()),
    }
}

// Run a program. If it fails, return the message to show.
fn run(parts: &Parts) -> Result<std::result::Result<(), String>> {
    let engine = Engine::new(&config())?;
    // SAFETY: both were made by Wasmtime's compiler, as part of this executable.
    let (library, program) =
        unsafe { (Module::deserialize(&engine, parts.library)?, Module::deserialize(&engine, parts.program)?) };
    let mut store = Store::new(&engine, State { string_types: None });
    store.data_mut().string_types = Some(Arc::new(StringTypes::new(&mut store)?));
    let graphemes = Func::wrap(&mut store, |mut host: wasmtime::Caller<'_, State>, s| -> Result<i32> {
        Ok(count_characters(&string_arg(&mut host, s)?) as i32)
    });
    let library_instance = Instance::new(&mut store, &library, &[graphemes.into()])?;
    let mut imports: Vec<Extern> = vec![];
    for import in program.imports() {
        let in_library = library_instance.get_export(&mut store, &format!("{}.{}", import.module(), import.name()));
        imports.push(match in_library {
            Some(found) => found,
            None => imports::make_import(&mut store, &import)?,
        });
    }
    let instance = Instance::new(&mut store, &program, &imports)?;
    let Some(main) = instance.get_func(&mut store, "main") else { bail!("The program has no main function") };
    let mut results = vec![Val::I32(0); main.ty(&store).results().len()];
    let Err(error) = main.call(&mut store, &[], &mut results) else { return Ok(Ok(())) };
    let Some(message) = error_message(&error) else { return Err(error) };
    let Some(backtrace) = error.downcast_ref::<WasmBacktrace>() else { return Ok(Err(message)) };
    let code = program.image_range();
    let frames = backtrace
        .frames()
        .iter()
        .filter(|frame| frame.module().image_range() == code)
        .filter_map(|frame| Some((frame.func_index() as usize, frame.module_offset()?)));
    Ok(Err(traceback::locate_error(serde_json::from_slice(parts.info)?, &message, frames)))
}

fn run_executable() -> Result<std::result::Result<(), String>> {
    let executable = fs::read(env::current_exe()?)?;
    run(&Parts::from_executable(&executable)?)
}

fn main() -> ExitCode {
    // Compiled code runs on the stack of the thread, and host functions need some too.
    let thread = thread::Builder::new().stack_size(STACK_SIZE + (8 << 20)).spawn(run_executable);
    let message = match thread.expect("cannot start a thread").join() {
        Ok(Ok(Ok(()))) => return ExitCode::SUCCESS,
        Ok(Ok(Err(message))) => message,
        Ok(Err(error)) => format!("{error:?}"),
        Err(_) => return ExitCode::FAILURE,
    };
    let path = env::args_os().next().unwrap_or_default();
    let name = Path::new(&path).file_name().unwrap_or_default();
    eprintln!("{}: Error: {message}", name.display());
    ExitCode::FAILURE
}
