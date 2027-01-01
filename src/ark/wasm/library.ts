// The part of the run-time library of native programs that is in WebAssembly.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

import {
  type Assembler, assembler, type Code, externref, type Func, i32, i8, ModuleBuilder, nonNullExtern, refNull, type ValType,
} from './encoder.js'

// Native programs are the same modules as Node runs, so they import the same
// functions. Those that work with values that the garbage collector must be able to
// look inside, or that are called so often that they must be fast, are in this
// module. Each is exported under the module and name from which programs import it,
// separated by a dot. The rest are in native/host/src/imports.rs.
class Library {
  private readonly module = new ModuleBuilder()

  private readonly exported: Func[] = []

  private readonly bytesType = this.module.arrayType(i8)

  private readonly bytesRef = refNull(this.bytesType)

  // A string: its UTF-8, and the number of its characters, or -1 if that is not yet
  // known. Programs must not use a type with the same fields, as it would be the same
  // type. Programs hold strings as externrefs, as they do JavaScript's.
  private readonly stringType = this.module.structType([{type: this.bytesRef}, {type: i32, isMutable: true}])

  // The number of characters in a string that has more than ASCII.
  private readonly graphemes = this.module.addFunction({
    name: 'graphemes', type: this.module.funcType([externref], [i32]), locals: [], code: [], importFrom: ['host', 'graphemes'],
  })

  constructor() {
    this.addStrings()
  }

  build(): Uint8Array {
    return this.module.build(this.exported).bytes
  }

  // As for `Runtime.func'.
  private func(
    name: string, params: Record<string, ValType>, results: ValType[], locals: Record<string, ValType>,
    makeCode: (a: Assembler) => Code,
  ): Func {
    return this.module.addFunction({
      name,
      type: this.module.funcType(Object.values(params), results),
      locals: Object.values(locals),
      code: makeCode(assembler([...Object.keys(params), ...Object.keys(locals)])),
    })
  }

  private export(...args: Parameters<Library['func']>) {
    this.exported.push(this.func(...args))
  }

  private addStrings() {
    const {bytesRef, bytesType, stringType} = this
    const strings = {s: externref, t: externref}
    const bytes = this.func('bytes of string', {s: externref}, [bytesRef], {}, (a) => a`
      local.get $s any.convert_extern ref.cast ${stringType} struct.get ${stringType} 0`)

    // WebAssembly's built-in functions for JavaScript strings.

    this.export('wasm:js-string.test', {s: externref}, [i32], {}, (a) => a`
      local.get $s any.convert_extern ref.test ${stringType}`)

    this.export('wasm:js-string.cast', {s: externref}, [nonNullExtern], {}, (a) => a`
      local.get $s any.convert_extern ref.cast ${stringType} extern.convert_any`)

    this.export('wasm:js-string.concat', strings, [nonNullExtern], {
      x: bytesRef, y: bytesRef, res: bytesRef,
    }, (a) => a`
      local.get $s call ${bytes} local.set $x
      local.get $t call ${bytes} local.set $y
      local.get $x array.len local.get $y array.len i32.add array.new_default ${bytesType} local.set $res
      local.get $res i32.const 0 local.get $x i32.const 0 local.get $x array.len
      array.copy ${bytesType} ${bytesType}
      local.get $res local.get $x array.len local.get $y i32.const 0 local.get $y array.len
      array.copy ${bytesType} ${bytesType}
      local.get $res i32.const -1 struct.new ${stringType} extern.convert_any`)

    // The index of the first byte that differs, or the length of the shorter string.
    const difference = this.func('first difference', {x: bytesRef, y: bytesRef}, [i32], {i: i32, len: i32}, (a) => a`
      local.get $x array.len local.get $y array.len local.get $x array.len local.get $y array.len i32.lt_u select
      local.set $len
      loop void
        local.get $i local.get $len i32.lt_u
        if void
          local.get $x local.get $i array.get_u ${bytesType} local.get $y local.get $i array.get_u ${bytesType} i32.eq
          if void local.get $i i32.const 1 i32.add local.set $i br 2 end
        end
      end
      local.get $i`)

    this.export('wasm:js-string.equals', strings, [i32], {x: bytesRef, y: bytesRef}, (a) => a`
      local.get $s ref.is_null local.get $t ref.is_null i32.or
      if void local.get $s ref.is_null local.get $t ref.is_null i32.and return end
      local.get $s call ${bytes} local.set $x
      local.get $t call ${bytes} local.set $y
      local.get $x array.len local.get $y array.len i32.eq
      if i32 local.get $x local.get $y call ${difference} local.get $x array.len i32.eq else i32.const 0 end`)

    // JavaScript compares UTF-16 code units. The order of UTF-8 is the same, except
    // that a character that needs four bytes, whose first is at least 0xF0, comes
    // before those from U+E000 to U+FFFF, whose first byte is 0xEE or 0xEF.
    const byteOrder = this.func('order of byte', {b: i32}, [i32], {}, (a) => a`
      local.get $b i32.const ${0xEE} i32.eq local.get $b i32.const ${0xEF} i32.eq i32.or
      if i32 local.get $b i32.const 16 i32.add else local.get $b end`)

    this.export('wasm:js-string.compare', strings, [i32], {
      x: bytesRef, y: bytesRef, i: i32, m: i32, n: i32,
    }, (a) => a`
      local.get $s call ${bytes} local.set $x
      local.get $t call ${bytes} local.set $y
      local.get $x array.len local.set $m
      local.get $y array.len local.set $n
      local.get $x local.get $y call ${difference} local.tee $i local.get $m i32.lt_u local.get $i local.get $n i32.lt_u i32.and
      if void
        local.get $x local.get $i array.get_u ${bytesType} call ${byteOrder} local.set $m
        local.get $y local.get $i array.get_u ${bytesType} call ${byteOrder} local.set $n
      end
      local.get $m local.get $n i32.gt_s local.get $m local.get $n i32.lt_s i32.sub`)

    // Operations that count in characters: see src/ark/strings.ts.

    // Whether each byte of a string is a character, that is, it is all ASCII, and does
    // not contain "\r\n", which is one character.
    const isSimple = this.func('is simple', {x: bytesRef}, [i32], {i: i32, b: i32, last: i32}, (a) => a`
      loop void
        local.get $i local.get $x array.len i32.lt_u
        if void
          local.get $x local.get $i array.get_u ${bytesType} local.tee $b i32.const ${0x80} i32.ge_u
          local.get $b i32.const 10 i32.eq local.get $last i32.const 13 i32.eq i32.and i32.or
          if void i32.const 0 return end
          local.get $b local.set $last
          local.get $i i32.const 1 i32.add local.set $i
          br 1
        end
      end
      i32.const 1`)

    this.export('str.length', {s: externref}, [i32], {n: i32}, (a) => a`
      local.get $s any.convert_extern ref.cast ${stringType} struct.get ${stringType} 1 local.tee $n i32.const 0 i32.ge_s
      if void local.get $n return end
      local.get $s call ${bytes} call ${isSimple}
      if i32 local.get $s call ${bytes} array.len else local.get $s call ${this.graphemes} end local.set $n
      local.get $s any.convert_extern ref.cast ${stringType} local.get $n struct.set ${stringType} 1
      local.get $n`)
  }
}

export function buildLibrary(): Uint8Array {
  return new Library().build()
}
