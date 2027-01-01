// Show where in a program's source an error occurred.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

use std::collections::HashMap;

use serde::Deserialize;

// The parts that are needed here of what `programToFile' in src/ark/wasm/file.ts
// writes.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    // The names of functions, by index, or null for those that are not part of the
    // program.
    function_names: Vec<Option<String>>,
    main_index: usize,
    // Missing if there is no such function.
    #[serde(default = "no_function")]
    run_index: i64,
    sources: Vec<String>,
    // The offset of each instruction that has a source location, the index of its
    // source, and the start and end of its location.
    positions: Vec<(usize, usize, usize, usize)>,
}

fn no_function() -> i64 {
    -1
}

// This is `topLevelName' in src/ark/wasm/constants.ts.
const TOP_LEVEL_NAME: &str = "(top level)";

// A source file, and the positions of its lines. As in JavaScript, positions count
// UTF-16 code units.
struct Source {
    text: Vec<u16>,
}

// A range of positions in a source file.
struct Location<'a> {
    source: &'a Source,
    start: usize,
    end: usize,
}

struct Place {
    line_number: usize,
    // From 0.
    column: usize,
    line: Vec<u16>,
    previous: Option<Vec<u16>>,
    next: Option<Vec<u16>>,
}

const NEWLINE: u16 = b'\n' as u16;
const RETURN: u16 = b'\r' as u16;

fn without_return(line: &[u16]) -> Vec<u16> {
    line.strip_suffix(&[RETURN]).unwrap_or(line).to_vec()
}

impl Source {
    fn place(&self, offset: usize) -> Place {
        let before = &self.text[..offset.min(self.text.len())];
        let line_index = before.iter().filter(|c| **c == NEWLINE).count();
        let column = before.iter().rev().take_while(|c| **c != NEWLINE).filter(|c| **c != RETURN).count();
        let mut lines = self.text.split(|c| *c == NEWLINE).skip(line_index.saturating_sub(1)).map(without_return);
        let previous = if line_index > 0 { lines.next() } else { None };
        Place {
            line_number: line_index + 1,
            column,
            line: lines.next().unwrap_or_default(),
            previous,
            next: lines.next(),
        }
    }
}

// Write `text' over part of a line, without making it longer.
fn overwrite(line: &mut [u8], char: u8, start: usize, end: usize) {
    let end = end.min(line.len());
    if start < end {
        line[start..end].fill(char);
    }
}

impl Location<'_> {
    // This gives the same text as Ohm's `getLineAndColumnMessage'.
    fn message(&self) -> String {
        let Place { line_number, column, line, previous, next } = self.source.place(self.start);
        let width = if next.is_some() { line_number + 1 } else { line_number }.to_string().len();
        let show = |prefix: &str, number: usize, line: &[u16]| {
            format!("{prefix}{number:>width$} | {}\n", String::from_utf16_lossy(line))
        };
        let mut res = format!("Line {line_number}, col {}:\n", column + 1);
        if let Some(previous) = previous {
            res += &show("  ", line_number - 1, &previous);
        }
        res += &show("> ", line_number, &line);
        let mut marks = vec![b' '; line.len() + 1];
        overwrite(&mut marks, b'~', column, (column + self.end - self.start).min(line.len()));
        overwrite(&mut marks, b'^', column, column + 1);
        let marks = " ".repeat(2 + width + 3) + str::from_utf8(&marks).unwrap();
        res += marks.trim_end_matches(' ');
        res.push('\n');
        if let Some(next) = next {
            res += &show("  ", line_number + 1, &next);
        }
        res
    }
}

// Add the location of an error, and a traceback, to its message. `frames' has the
// function index and offset of each frame on the stack that is in the program, from the most
// recent. This corresponds to `WasmRunner.locateError' in src/ark/wasm/run.ts.
pub fn locate_error(info: Info, message: &str, frames: impl Iterator<Item = (usize, usize)>) -> String {
    let sources: Vec<_> = info.sources.iter().map(|s| Source { text: s.encode_utf16().collect() }).collect();
    let positions: HashMap<_, _> = info
        .positions
        .into_iter()
        .map(|(offset, source, start, end)| (offset, Location { source: &sources[source], start, end }))
        .collect();
    let calls: Vec<_> = frames
        .take_while(|(index, _)| *index as i64 != info.run_index)
        .filter_map(|(index, offset)| {
            let name = info.function_names[index].as_ref()?;
            let is_top_level = index == info.main_index || name == TOP_LEVEL_NAME;
            Some((positions.get(&offset)?, if is_top_level { None } else { Some(name) }))
        })
        .collect();
    let Some(((location, _), callers)) = calls.split_first() else { return message.to_string() };
    let mut res = format!("{}\n{message}", location.message());
    if !callers.is_empty() {
        res += "\n\nTraceback (most recent call last)";
    }
    for (location, name) in callers {
        let Place { line_number, line, .. } = location.source.place(location.start);
        let place = name.map_or_else(|| "at top level".to_string(), |name| format!("in {name}"));
        res += &format!("\n  line {line_number}\n    {}, {place}", String::from_utf16_lossy(&line));
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(text: &str, start: usize, end: usize) -> String {
        Location { source: &Source { text: text.encode_utf16().collect() }, start, end }.message()
    }

    #[test]
    fn messages() {
        assert_eq!(message("f(x)", 2, 3), "Line 1, col 3:\n> 1 | f(x)\n        ^\n");
        assert_eq!(
            message("one\r\ntwo three\nfour", 9, 18),
            "Line 2, col 5:\n  1 | one\n> 2 | two three\n          ^~~~~\n  3 | four\n"
        );
        // An emoji is two code units.
        assert_eq!(message("\"😀\" + 1\n", 5, 6), "Line 1, col 6:\n> 1 | \"😀\" + 1\n           ^\n  2 | \n");
    }
}
