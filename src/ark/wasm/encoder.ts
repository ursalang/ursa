// Write WebAssembly modules in the binary format.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

/* eslint-disable @stylistic/array-element-newline -- code is easier to read with one instruction on each line. */

import {type Interval} from 'ohm-js'

type Bytes = number[]

// An unsigned number, in LEB128.
export function unsigned(n: number): Bytes {
  const res = []
  do {
    const byte = n % 128
    n = Math.floor(n / 128)
    res.push(n > 0 ? byte + 128 : byte)
  } while (n > 0)
  return res
}

// A signed number, in LEB128.
export function signed(n: number): Bytes {
  const res = []
  for (;;) {
    const byte = n & 127
    n >>= 7
    if ((n === 0 && byte < 64) || (n === -1 && byte >= 64)) {
      return [...res, byte]
    }
    res.push(byte + 128)
  }
}

// The same, for a BigInt.
function signed64(n: bigint): Bytes {
  const res = []
  for (;;) {
    const byte = Number(BigInt.asUintN(7, n))
    n >>= 7n
    if ((n === 0n && byte < 64) || (n === -1n && byte >= 64)) {
      return [...res, byte]
    }
    res.push(byte + 128)
  }
}

function float32(x: number): Bytes {
  const view = new DataView(new ArrayBuffer(4))
  view.setFloat32(0, x, true)
  return Array.from({length: 4}, (_, i) => view.getUint8(i))
}

function float64(x: number): Bytes {
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, x, true)
  return Array.from({length: 8}, (_, i) => view.getUint8(i))
}

export function sized(bytes: Bytes): Bytes {
  return [...unsigned(bytes.length), ...bytes]
}

export function name(s: string): Bytes {
  return sized([...new TextEncoder().encode(s)])
}

function vector(items: Bytes[]): Bytes {
  return [...unsigned(items.length), ...items.flat()]
}

function section(id: number, items: Bytes[]): Bytes {
  return items.length === 0 ? [] : [id, ...sized(vector(items))]
}

// Value types.
export type ValType = Bytes
export const i32: ValType = [0x7F]
export const i64: ValType = [0x7E]
export const f32: ValType = [0x7D]
export const f64: ValType = [0x7C]
export const anyref: ValType = [0x6E]
export const funcref: ValType = [0x70]
export const externref: ValType = [0x6F]
// A reference to a value of the host that is not null.
export const nonNullExtern: ValType = [0x64, 0x6F]
export const arrayref: ValType = [0x6A]
// A type that is only used in arrays.
export const i8: ValType = [0x78]

// A reference, which may be null, to a value of the type with the given index.
export function refNull(type: number): ValType {
  return [0x63, ...signed(type)]
}

// The type of a block that has no result.
export const emptyBlock: Bytes = [0x40]

// Instructions, with their immediate operands where those are fixed.
const op = {
  unreachable: [0x00],
  block: [0x02],
  loop: [0x03],
  if: [0x04],
  else: [0x05],
  end: [0x0B],
  br: [0x0C],
  brIf: [0x0D],
  return: [0x0F],
  call: [0x10],
  returnCall: [0x12],
  callRef: [0x14],
  returnCallRef: [0x15],
  drop: [0x1A],
  select: [0x1B],
  localGet: [0x20],
  localSet: [0x21],
  localTee: [0x22],
  globalGet: [0x23],
  globalSet: [0x24],
  i32Const: [0x41],
  i64Const: [0x42],
  f32Const: [0x43],
  f64Const: [0x44],
  i32Eqz: [0x45],
  i32Eq: [0x46],
  i32Ne: [0x47],
  i32LtS: [0x48],
  i32LtU: [0x49],
  i32GtS: [0x4A],
  i32GtU: [0x4B],
  i32LeS: [0x4C],
  i32GeS: [0x4E],
  i32GeU: [0x4F],
  i64Eqz: [0x50],
  i64Eq: [0x51],
  i64Ne: [0x52],
  i64LtS: [0x53],
  i64LtU: [0x54],
  i64GtS: [0x55],
  i64GtU: [0x56],
  i64LeS: [0x57],
  i64LeU: [0x58],
  i64GeS: [0x59],
  i64GeU: [0x5A],
  f64Eq: [0x61],
  f64Ne: [0x62],
  f64Lt: [0x63],
  f64Gt: [0x64],
  f64Le: [0x65],
  f64Ge: [0x66],
  i32Add: [0x6A],
  i32Sub: [0x6B],
  i32Mul: [0x6C],
  i32DivS: [0x6D],
  i32RemS: [0x6F],
  i32And: [0x71],
  i32Or: [0x72],
  i32Xor: [0x73],
  i32ShrS: [0x75],
  i64Add: [0x7C],
  i64Sub: [0x7D],
  i64Mul: [0x7E],
  i64DivS: [0x7F],
  i64DivU: [0x80],
  i64RemS: [0x81],
  i64RemU: [0x82],
  i64And: [0x83],
  i64Or: [0x84],
  i64Xor: [0x85],
  i64Shl: [0x86],
  i64ShrS: [0x87],
  i64ShrU: [0x88],
  f32Neg: [0x8C],
  f32Add: [0x92],
  f32Sub: [0x93],
  f32Mul: [0x94],
  f32Div: [0x95],
  f64Abs: [0x99],
  f64Neg: [0x9A],
  f64Ceil: [0x9B],
  f64Floor: [0x9C],
  f64Trunc: [0x9D],
  f64Sqrt: [0x9F],
  f64Add: [0xA0],
  f64Sub: [0xA1],
  f64Mul: [0xA2],
  f64Div: [0xA3],
  f64Min: [0xA4],
  f64Max: [0xA5],
  f64Copysign: [0xA6],
  i32WrapI64: [0xA7],
  i64ExtendI32S: [0xAC],
  f32ConvertI64S: [0xB4],
  f32ConvertI64U: [0xB5],
  f32DemoteF64: [0xB6],
  f64ConvertI32S: [0xB7],
  f64ConvertI64S: [0xB9],
  f64ConvertI64U: [0xBA],
  f64PromoteF32: [0xBB],
  refNull: [0xD0],
  refIsNull: [0xD1],
  refFunc: [0xD2],
  refEq: [0xD3],
  structNew: [0xFB, 0x00],
  structNewDefault: [0xFB, 0x01],
  structGet: [0xFB, 0x02],
  structSet: [0xFB, 0x05],
  arrayNewDefault: [0xFB, 0x07],
  arrayNewFixed: [0xFB, 0x08],
  arrayGet: [0xFB, 0x0B],
  arrayGetU: [0xFB, 0x0D],
  arraySet: [0xFB, 0x0E],
  arrayLen: [0xFB, 0x0F],
  arrayCopy: [0xFB, 0x11],
  refTest: [0xFB, 0x14],
  refCast: [0xFB, 0x16],
  refCastNull: [0xFB, 0x17],
  anyConvertExtern: [0xFB, 0x1A],
  externConvertAny: [0xFB, 0x1B],
  refI31: [0xFB, 0x1C],
  i31GetS: [0xFB, 0x1D],
  i32TruncSatF64S: [0xFC, 0x02],
  i64TruncSatF64S: [0xFC, 0x06],
}

// The heap type of small integers.
const i31Heap: Bytes = [0x6C]

// A function, which may be imported.
export type Func = {
  name: string
  // The index of the function's type.
  type: number
  // The types of its local variables, other than its parameters.
  locals: ValType[]
  code: Code
  // For an imported function, the module and name that it is imported from.
  importFrom?: [string, string]
}

// The operand of a branch: how many blocks out from it is its target, and the
// number of `Levels' (see there) between them.
export type Branch = {
  depth: number
  levels: number
}

// A place in the code of a level at which a function can be resumed, at any of
// the resumption points with the numbers given. See `Levels'.
type Resumption = {
  first: number
  last: number
}

// Code consists of bytes; functions and globals, which stand for their
// indices, as they are not known until every import is; the operands of
// branches; and source locations, which are those of the instructions that they
// precede. Until it is finished, code may also have Resumptions.
export type Code = (number | Func | Global | Branch | Resumption | Interval)[]

function isFunc(item: object): item is Func {
  return 'code' in item
}

function isGlobal(item: object): item is Global {
  return 'init' in item
}

function isBranch(item: object): item is Branch {
  return 'depth' in item
}

function isResumption(item: object): item is Resumption {
  return 'last' in item
}

export type Global = {
  type: ValType
  isMutable: boolean
  // For an imported global, this is empty.
  init: Code
  importFrom?: [string, string]
}

// Where instructions are in a module, by their offset from its start.
export type SourcePositions = Map<number, Interval>

export class ModuleBuilder {
  private readonly types: Bytes[] = []

  private readonly typeIndices = new Map<string, number>()

  private readonly params = new Map<number, ValType[]>()

  private readonly functions: Func[] = []

  private readonly globals: Global[] = []

  // The index of a type, which is added if it is new.
  private addType(type: Bytes): number {
    const key = type.join(',')
    let index = this.typeIndices.get(key)
    if (index === undefined) {
      index = this.types.length
      this.types.push(type)
      this.typeIndices.set(key, index)
    }
    return index
  }

  funcType(params: ValType[], results: ValType[]): number {
    const index = this.addType([0x60, ...vector(params), ...vector(results)])
    this.params.set(index, params)
    return index
  }

  // The types of the parameters of a type of function.
  paramTypes(type: number): ValType[] {
    return this.params.get(type)!
  }

  // A struct type that may have subtypes, and may be a subtype of another.
  structType(fields: {type: ValType, isMutable?: boolean}[], superType?: number): number {
    return this.addType([
      0x50,
      ...vector(superType === undefined ? [] : [unsigned(superType)]),
      0x5F,
      ...vector(fields.map(({type, isMutable}) => [...type, isMutable ? 1 : 0])),
    ])
  }

  arrayType(type: ValType): number {
    return this.addType([0x5E, ...type, 1])
  }

  addFunction(func: Func): Func {
    this.functions.push(func)
    return func
  }

  addGlobal(global: Global): Global {
    this.globals.push(global)
    return global
  }

  // Write the module, which exports the given functions under their names, and
  // the given globals. `prefix' is added to the names of functions that engines
  // show. `functionNames' has null for functions without source locations.
  build(exported: Func[], exportedGlobals = new Map<string, Global>(), prefix = ''): {bytes: Uint8Array<ArrayBuffer>, functions: Func[], functionNames: (string | null)[], positions: SourcePositions} {
    const imports = this.functions.filter((f) => f.importFrom !== undefined)
    const defined = this.functions.filter((f) => f.importFrom === undefined)
    const functions = [...imports, ...defined]
    const indices = new Map(functions.map((f, i) => [f, i]))
    const importedGlobals = this.globals.filter((g) => g.importFrom !== undefined)
    const definedGlobals = this.globals.filter((g) => g.importFrom === undefined)
    const globalIndices = new Map([...importedGlobals, ...definedGlobals].map((g, i) => [g, i]))
    const importName = ({importFrom}: Func | Global) => importFrom!.flatMap((s) => name(s))
    const referenced = new Set<Func>()

    // Returns the source locations in the code by their offsets from its start.
    const assemble = (code: Code): {bytes: Bytes, locs: [number, Interval][]} => {
      const bytes: Bytes = []
      const locs: [number, Interval][] = []
      for (const item of code) {
        if (typeof item === 'number') {
          bytes.push(item)
        } else if (isFunc(item)) {
          if (bytes.at(-1) === op.refFunc[0]) {
            referenced.add(item)
          }
          bytes.push(...unsigned(indices.get(item)!))
        } else if (isGlobal(item)) {
          bytes.push(...unsigned(globalIndices.get(item)!))
        } else if (isBranch(item)) {
          bytes.push(...unsigned(item.depth))
        } else {
          locs.push([bytes.length, item as Interval])
        }
      }
      return {bytes, locs}
    }

    const bodies = defined.map((f) => {
      const {bytes, locs} = assemble(f.code)
      const locals = vector(f.locals.map((type) => [1, ...type]))
      const body = [...locals, ...bytes, ...op.end]
      const start = unsigned(body.length).length + locals.length
      return {
        bytes: sized(body),
        locs: locs.map(([offset, loc]): [number, Interval] => [start + offset, loc]),
      }
    })
    const globals = definedGlobals.map(({type, isMutable, init}) => [
      ...type, isMutable ? 1 : 0, ...assemble(init).bytes, ...op.end,
    ])
    const start = [
      0x00, 0x61, 0x73, 0x6D, 1, 0, 0, 0,
      ...section(1, this.types),
      ...section(2, [
        ...imports.map((f) => [...importName(f), 0, ...unsigned(f.type)]),
        ...importedGlobals.map((g) => [...importName(g), 3, ...g.type, g.isMutable ? 1 : 0]),
      ]),
      ...section(3, defined.map((f) => unsigned(f.type))),
      ...section(6, globals),
      ...section(7, [
        ...exported.map((f) => [...name(f.name), 0, ...unsigned(indices.get(f)!)]),
        ...[...exportedGlobals].map(([globalName, g]) => [...name(globalName), 3, ...unsigned(globalIndices.get(g)!)]),
      ]),
      // Functions used by `ref.func' must be declared.
      ...referenced.size === 0
        ? []
        : section(9, [[3, 0, ...vector([...referenced].map((f) => unsigned(indices.get(f)!)))]]),
    ]
    const code = section(10, bodies.map(({bytes}) => bytes))
    const names = [
      ...name('name'),
      1, ...sized(vector(functions.map((f, i) => [...unsigned(i), ...name(`${prefix}${f.name}`)]))),
    ]
    const positions: SourcePositions = new Map()
    let offset = start.length + code.length
    for (const {bytes, locs} of bodies.toReversed()) {
      offset -= bytes.length
      for (const [locOffset, loc] of locs) {
        positions.set(offset + locOffset, loc)
      }
    }
    return {
      bytes: Uint8Array.from([...start, ...code, 0, ...sized(names)]),
      functions,
      functionNames: [...imports.map(() => null), ...defined.map((f, i) => (bodies[i].locs.length > 0 ? f.name : null))],
      positions,
    }
  }
}

// The words that can follow instructions in `assembler' code: block types, and
// heap types.
const typeWords = new Map<string, ValType>(Object.entries({
  void: emptyBlock, i32, i64, f32, f64, anyref, externref, funcref, any: anyref, i31: i31Heap, eq: [0x6D],
}))

const signedOperandOps = new Set(['i32.const', 'i64.const', 'ref.test', 'ref.cast', 'ref.cast_null', 'ref.null'])

export type Assembler = (text: TemplateStringsArray, ...values: (number | bigint | Func | Global | Branch | Resumption | Code)[]) => Code

// Returns a function for template literals that contain code as text, with an
// instruction or operand in each word. The names given stand for the indices
// of local variables. Values may be used for operands, or for code.
export function assembler(locals: string[]): Assembler {
  return (text, ...values) => {
    const code: Code = []
    let lastOp = ''
    const operand = (n: number) => {
      if (lastOp === 'f64.const') {
        code.push(...float64(n))
      } else if (lastOp === 'f32.const') {
        code.push(...float32(n))
      } else {
        code.push(...(signedOperandOps.has(lastOp) ? signed : unsigned)(n))
      }
    }
    for (const [i, part] of text.entries()) {
      const words = part.split(/\s+/).filter((w) => w !== '')
      for (const word of words) {
        if (/^-?\d/.test(word)) {
          operand(Number(word))
        } else if (word.startsWith('$')) {
          code.push(...unsigned(locals.indexOf(word.slice(1))))
        } else if (typeWords.has(word)) {
          code.push(...typeWords.get(word)!)
        } else {
          lastOp = word
          code.push(...op[word.replaceAll(/[._](.)/g, (_, c: string) => c.toUpperCase()) as keyof typeof op])
        }
      }
      const value = values[i]
      if (typeof value === 'number') {
        operand(value)
      } else if (typeof value === 'bigint') {
        code.push(...signed64(value))
      } else if (value instanceof Array) {
        // There may be too many items to be the arguments of one call.
        for (const item of value) {
          code.push(item)
        }
      } else if (value !== undefined) {
        code.push(value)
      }
    }
    return code
  }
}

// A function that can be suspended, and later resumed where it left off, is
// a state machine. When it is resumed, it is called from its start, with a
// local variable, the target, that holds the number of the resumption point at
// which to continue; the target is 0 when it is first called.
//
// WebAssembly has no jumps into a block. So, each piece of code that is directly
// inside a block, and may contain a resumption point, is a level. A level
// starts by checking the target. If the resumption point is in the level,
// it branches to it; if it is in a block in the level, it branches to the start
// of that block, whose own level does the same.
//
// Values on the operand stack are lost when the function is suspended, so the
// stack must be empty, other than for blocks outside the level, both at each
// resumption point and at the start of each block that contains one.
export class Levels {
  private depth = 0

  private count = 0

  constructor(private readonly target: number) {}

  // The number of resumption points so far.
  get resumptionCount(): number {
    return this.count
  }

  // The number of levels around the current code.
  get current(): number {
    return this.depth
  }

  // Code to mark a new resumption point, given code that suspends the function,
  // after setting the target to the number of the resumption point.
  suspend(suspend: Code): Code {
    this.count += 1
    return asm`
      i32.const ${this.count} local.set ${this.target} ${suspend} ${{first: this.count, last: this.count}}
      i32.const 0 local.set ${this.target}`
  }

  // Code to mark a new resumption point, at which the function may be suspended or
  // not, given code for whether it is; code that suspends it, to go in a block, after setting the
  // target; and code to run only when it is resumed.
  suspendIf(condition: Code, suspend: Code, resume: Code): Code {
    this.count += 1
    return asm`
      ${condition} if void i32.const ${this.count} local.set ${this.target} ${suspend} end
      ${{first: this.count, last: this.count}}
      local.get ${this.target} if void i32.const 0 local.set ${this.target} ${resume} end`
  }

  // Code to go before a block, if it contains any resumption points, given the
  // number that there were before it.
  enterBlock(countBefore: number): Code {
    return countBefore === this.count ? [] : [{first: countBefore + 1, last: this.count}]
  }

  // Make the code of a level.
  level(makeCode: () => Code): Code {
    this.depth += 1
    const code = makeCode()
    this.depth -= 1
    const resumptions = code.filter((item) => typeof item === 'object' && isResumption(item))
    const checks = resumptions.flatMap(({last}, i) => (
      asm`local.get ${this.target} i32.const ${last} i32.le_s br_if ${i + 1}`
    ))
    const res = resumptions.length === 0
      ? []
      : asm`
        ${resumptions.flatMap(() => asm`block void`)}
        local.get ${this.target} if void ${checks} end`
    // Each resumption is at the end of a block.
    let blocks = resumptions.length
    for (const item of code) {
      if (typeof item === 'object' && isResumption(item)) {
        blocks -= 1
        res.push(...op.end)
      } else {
        if (typeof item === 'object' && isBranch(item) && item.levels > 0) {
          item.levels -= 1
          item.depth += blocks
        }
        res.push(item)
      }
    }
    return res
  }
}

const asm = assembler([])
