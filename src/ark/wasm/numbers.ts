// The representation of Num in WebAssembly, and its methods.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {type Exact, exactToString} from '../exact.js'
import {type IntName, isIntName} from '../sized.js'
import {maxSmall, minSmall} from './constants.js'
import {
  anyref, type Assembler, assembler, type Code, externref, f32, f64, type Func, i32, i64, type ValType,
} from './encoder.js'
import {inRange} from './ints.js'
import {type BuiltinMethod, type Rep, type Runtime} from './runtime.js'

const asm = assembler([])

const smallCount = maxSmall - minSmall + 1

// Whether the integer on the stack can be an i31.
const isSmall32 = asm`i32.const ${-minSmall} i32.add i32.const ${smallCount} i32.lt_u`
const isSmall64 = asm`i64.const ${-minSmall} i64.add i64.const ${smallCount} i64.lt_u`

const small = asm`ref.cast i31 i31.get_s`

const args = {x: anyref, y: anyref}

// A Num is an anyref to the first of the following that can hold it, so that each
// Num has only one representation:
// - an i31, other than the least three, which represent other values;
// - a struct that holds an i64;
// - a struct that holds an externref to a value of the host: a BigInt, or, for a
//   number that is not whole, a Fraction.
//
// Programs do arithmetic on the first two themselves, and leave the rest to the
// host. In arguments given to the host, each of the first is a JavaScript number,
// and the second a BigInt. Its results are always BigInts or Fractions.
export class Numbers {
  private readonly intType: number

  private readonly bigType: number

  constructor(private readonly runtime: Runtime) {
    this.intType = runtime.module.structType([{type: i64}])
    this.bigType = runtime.module.structType([{type: externref}])
  }

  literal(val: Exact): Code {
    if (typeof val === 'bigint') {
      if (val >= minSmall && val <= maxSmall) {
        return asm`i32.const ${Number(val)} ref.i31`
      }
      if (BigInt.asIntN(64, val) === val) {
        return asm`global.get ${this.runtime.constant(`number ${val}`, anyref, () => asm`
          i64.const ${val} struct.new ${this.intType}`)}`
      }
    }
    return asm`global.get ${this.runtime.lateConstant(
      `number ${val}`,
      asm`call ${this.runtime.imported('number', exactToString(val), [], [externref])} struct.new ${this.bigType}`,
    )}`
  }

  // Whether an anyref is a Num.
  isNum(): Func {
    return this.runtime.func('is Num', {v: anyref}, [i32], {}, (a) => a`
      local.get $v ref.test i31
      if void local.get $v ${small} i32.const ${minSmall} i32.ge_s return end
      local.get $v ref.test ${this.intType} local.get $v ref.test ${this.bigType} i32.or`)
  }

  // Check that an anyref is a Num.
  toNum(): Func {
    return this.runtime.func('to Num', {v: anyref}, [anyref], {}, (a) => a`
      local.get $v call ${this.isNum()} i32.eqz
      if void unreachable end
      local.get $v`)
  }

  // Conversions of an i64.

  fromInt(): Func {
    return this.runtime.func('Num from i64', {n: i64}, [anyref], {}, (a) => a`
      local.get $n ${isSmall64}
      if anyref local.get $n i32.wrap_i64 ref.i31 else local.get $n struct.new ${this.intType} end`)
  }

  // For a UInt64, whose value may be more than an i64 can hold.
  fromUnsigned(): Func {
    return this.runtime.func('Num from UInt64', {n: i64}, [anyref], {}, (a) => a`
      local.get $n i64.const 0 i64.ge_s
      if anyref local.get $n call ${this.fromInt()}
      else local.get $n call ${this.host('fromUnsigned', [i64], [externref])} struct.new ${this.bigType} end`)
  }

  // For a Num that is one of the first two representations.
  private toInt(): Func {
    return this.runtime.func('Num to i64', {x: anyref}, [i64], {}, (a) => a`
      local.get $x ref.test i31
      if i64 local.get $x ${small} i64.extend_i32_s
      else local.get $x ref.cast ${this.intType} struct.get ${this.intType} 0 end`)
  }

  // Conversions for the host.

  private host(name: string, params: ValType[], results: ValType[]): Func {
    return this.runtime.imported('num', name, params, results)
  }

  toHost(): Func {
    return this.runtime.func('Num to host', {x: anyref}, [externref], {}, (a) => a`
      local.get $x ref.test i31
      if void local.get $x extern.convert_any return end
      local.get $x ref.test ${this.intType}
      if externref local.get $x call ${this.toInt()} call ${this.host('fromInt', [i64], [externref])}
      else local.get $x ref.cast ${this.bigType} struct.get ${this.bigType} 0 end`)
  }

  fromHost(): Func {
    return this.runtime.func('Num from host', {x: externref}, [anyref], {}, (a) => a`
      local.get $x call ${this.host('isInt', [externref], [i32])}
      if anyref local.get $x call ${this.host('toInt', [externref], [i64])} call ${this.fromInt()}
      else local.get $x struct.new ${this.bigType} end`)
  }

  // Convert an argument that gives a base, or, if it is not a Num, 10.
  baseToHost(): Func {
    return this.runtime.func('base to host', {base: anyref}, [externref], {}, (a) => a`
      local.get $base call ${this.isNum()}
      if anyref local.get $base else i32.const 10 ref.i31 end
      call ${this.toHost()}`)
  }

  private hostUnary(a: Assembler, name: string): Code {
    return a`local.get $x call ${this.toHost()} call ${this.host(name, [externref], [externref])} call ${this.fromHost()}`
  }

  private hostBinary(a: Assembler, name: string, result = externref): Code {
    return a`
      local.get $x call ${this.toHost()} local.get $y call ${this.toHost()}
      call ${this.host(name, [externref, externref], [result])}`
  }

  // Whether a Num is one of the first two representations.
  private isInt(a: Assembler, x: Code): Code {
    return a`${x} ref.test i31 ${x} ref.test ${this.intType} i32.or`
  }

  // Methods.

  // A method with a Num as its argument, as well as the object. `smallCode', which
  // is directly inside a block, computes the result for two i31s, given as the i32s
  // $m and $n, and returns it. If it does not, or they are not both i31s,
  // `intCode' does the same for the i64s $m and $n, where the Nums are whole numbers
  // that fit. If it does not return either, call the host.
  private binary(
    name: string,
    smallCode: (a: Assembler) => Code,
    intCode: (a: Assembler) => Code,
  ): BuiltinMethod {
    const large = this.runtime.func(`Num.${name} (large)`, args, [anyref], {m: i64, n: i64, r: i64}, (a) => a`
      ${this.isInt(a, a`local.get $x`)} ${this.isInt(a, a`local.get $y`)} i32.and
      if void
        local.get $x call ${this.toInt()} local.set $m
        local.get $y call ${this.toInt()} local.set $n
        ${intCode(a)}
      end
      ${this.hostBinary(a, name)} call ${this.fromHost()}`)
    const func = this.runtime.func(`Num.${name}`, args, [anyref], {m: i32, n: i32, r: i32}, (a) => a`
      local.get $x ref.test i31 local.get $y ref.test i31 i32.and
      if void
        local.get $x ${small} local.set $m
        local.get $y ${small} local.set $n
        ${smallCode(a)}
      end
      local.get $x local.get $y call ${large}`)
    return {params: ['Num'], result: 'Num', code: asm`call ${func}`}
  }

  // Return the i32 $r, if it can be an i31.
  private returnSmall(a: Assembler): Code {
    return a`local.get $r ${isSmall32} if void local.get $r ref.i31 return end`
  }

  // Return the i64 on the stack.
  private returnInt(): Code {
    return asm`call ${this.fromInt()} return`
  }

  // Less than, equal to, or greater than 0, as $x is to $y.
  private compare(): Func {
    return this.runtime.func('Num.compare', args, [i32], {m: i64, n: i64}, (a) => a`
      ${this.isInt(a, a`local.get $x`)} ${this.isInt(a, a`local.get $y`)} i32.and
      if void
        local.get $x call ${this.toInt()} local.set $m
        local.get $y call ${this.toInt()} local.set $n
        local.get $m local.get $n i64.gt_s local.get $m local.get $n i64.lt_s i32.sub return
      end
      ${this.hostBinary(a, 'compare', i32)}`)
  }

  private comparison(name: string, test: Code): BuiltinMethod {
    const func = this.runtime.func(`Num.${name}`, args, [i32], {}, (a) => a`
      local.get $x ref.test i31 local.get $y ref.test i31 i32.and
      if void local.get $x ${small} local.get $y ${small} ${test} return end
      local.get $x local.get $y call ${this.compare()} i32.const 0 ${test}`)
    return {params: ['Num'], result: 'Bool', code: asm`call ${func}`}
  }

  // Round a Num. Whole numbers do not change.
  private rounding(name: string): BuiltinMethod {
    return {
      params: [],
      result: 'Num',
      code: asm`call ${this.runtime.func(`Num.${name}`, {x: anyref}, [anyref], {}, (a) => a`
        ${this.isInt(a, a`local.get $x`)}
        if anyref local.get $x else ${this.hostUnary(a, name)} end`)}`,
    }
  }

  // The nearest f64 to a Num.
  toFloat(): Func {
    return this.runtime.func('Num.toFloat', {x: anyref}, [f64], {}, (a) => a`
      ${this.isInt(a, a`local.get $x`)}
      if f64 local.get $x call ${this.toInt()} f64.convert_i64_s
      else local.get $x call ${this.toHost()} call ${this.host('toNumber', [externref], [f64])} end`)
  }

  // The nearest f32 to a Num.
  private toFloat32(): Func {
    return this.runtime.func('Num.toFloat32', {x: anyref}, [f32], {}, (a) => a`
      ${this.isInt(a, a`local.get $x`)}
      if f32 local.get $x call ${this.toInt()} f32.convert_i64_s
      else local.get $x call ${this.toHost()} call ${this.host('toFloat32', [externref], [f32])} end`)
  }

  // Convert a Num to a sized whole number, or raise an error.
  toSized(name: IntName): Func {
    return this.runtime.func(`Num.to${name}`, {x: anyref}, [i64], {n: i64}, (a) => a`
      ${this.isInt(a, a`local.get $x`)}
      if void
        local.get $x call ${this.toInt()} local.tee $n ${inRange(name)}
        if void local.get $n return end
      end
      local.get $x call ${this.toHost()} call ${this.host(`to${name}`, [externref], [i64])}`)
  }

  // The Num with the value of a finite f64.
  fromFloat(): Func {
    return this.runtime.func('Num from f64', {x: f64}, [anyref], {}, (a) => a`
      local.get $x f64.trunc local.get $x f64.eq local.get $x f64.abs f64.const ${2 ** 63} f64.lt i32.and
      if anyref local.get $x i64.trunc_sat_f64_s call ${this.fromInt()}
      else local.get $x call ${this.host('fromNumber', [f64], [externref])} call ${this.fromHost()} end`)
  }

  method(name: string): BuiltinMethod | undefined {
    const unary = (result: Rep, func: Func): BuiltinMethod => ({params: [], result, code: asm`call ${func}`})
    // An operator that works on all i31s and i64s.
    const operator = (code: Code, code64: Code) => this.binary(name, (a) => a`
      local.get $m local.get $n ${code} local.set $r ${this.returnSmall(a)}`, (a) => a`
      local.get $m local.get $n ${code64} ${this.returnInt()}`)
    // A sum or difference, given which i64s have the same sign if it is too large.
    const sum = (code: Code, code64: Code, signs: (a: Assembler) => Code) => this.binary(name, (a) => a`
      local.get $m local.get $n ${code} local.set $r ${this.returnSmall(a)}`, (a) => a`
      local.get $m local.get $n ${code64} local.set $r
      ${signs(a)} i64.and i64.const 0 i64.ge_s
      if void local.get $r ${this.returnInt()} end`)
    switch (name) {
      case 'equals':
        return this.comparison(name, asm`i32.eq`)
      case 'lt':
        return this.comparison(name, asm`i32.lt_s`)
      case 'min':
      case 'max': {
        const {code} = this.method(name === 'min' ? 'lt' : 'gt')!
        return {
          params: ['Num'],
          result: 'Num',
          code: asm`call ${this.runtime.func(`Num.${name}`, args, [anyref], {}, (a) => a`
            local.get $x local.get $y ${code}
            if anyref local.get $x else local.get $y end`)}`,
        }
      }
      case 'abs':
        return unary('Num', this.runtime.func('Num.abs', {x: anyref}, [anyref], {}, (a) => a`
          local.get $x i32.const 0 ref.i31 ${this.method('lt')!.code}
          if anyref local.get $x ${this.method('neg')!.code} else local.get $x end`))
      case 'gcd':
        return this.binary(name, (a) => a`
          loop void
            local.get $n
            if void
              local.get $m local.get $n i32.rem_s local.set $r
              local.get $n local.set $m
              local.get $r local.set $n
              br 1
            end
          end
          i32.const 0 local.get $m i32.sub local.get $m local.get $m i32.const 0 i32.lt_s select
          local.set $r ${this.returnSmall(a)}`, () => [])
      case 'leq':
        return this.comparison(name, asm`i32.le_s`)
      case 'gt':
        return this.comparison(name, asm`i32.gt_s`)
      case 'geq':
        return this.comparison(name, asm`i32.ge_s`)
      case 'pos':
        return {params: [], result: 'Num', code: []}
      case 'neg':
        return unary('Num', this.runtime.func('Num.neg', {x: anyref}, [anyref], {}, (a) => a`
          i32.const 0 ref.i31 local.get $x ${this.method('sub')!.code}`))
      case 'add':
        return sum(asm`i32.add`, asm`i64.add`, (a) => a`
          local.get $m local.get $r i64.xor local.get $n local.get $r i64.xor`)
      case 'sub':
        return sum(asm`i32.sub`, asm`i64.sub`, (a) => a`
          local.get $m local.get $n i64.xor local.get $m local.get $r i64.xor`)
      case 'mul':
        // The product of two i31s always fits in an i64.
        return this.binary(name, (a) => a`
          local.get $m i64.extend_i32_s local.get $n i64.extend_i32_s i64.mul ${this.returnInt()}`, (a) => a`
          local.get $m local.get $n i64.mul local.set $r
          local.get $m i64.const 0 i64.eq
          if void i64.const 0 ${this.returnInt()} end
          local.get $m i64.const -1 i64.ne
          if void
            local.get $r local.get $m i64.div_s local.get $n i64.eq
            if void local.get $r ${this.returnInt()} end
          end`)
      // Leave division by 0, for which the host raises an error, and by -1, whose
      // result may be too large, to the host.
      case 'div':
        return this.binary(name, (a) => a`
          local.get $n i32.eqz br_if 0
          local.get $m local.get $n i32.rem_s br_if 0
          local.get $m local.get $n i32.div_s local.set $r ${this.returnSmall(a)}`, (a) => a`
          ${this.canDivide(a)} if void
            local.get $m local.get $n i64.rem_s i64.const 0 i64.eq
            if void local.get $m local.get $n i64.div_s ${this.returnInt()} end
          end`)
      case 'mod':
        return this.binary(name, (a) => a`
          local.get $n i32.eqz br_if 0
          local.get $m local.get $n i32.rem_s ref.i31 return`, (a) => a`
          ${this.canDivide(a)} if void local.get $m local.get $n i64.rem_s ${this.returnInt()} end`)
      case 'exp':
        return {
          params: ['Num'], result: 'Num', code: asm`call ${this.runtime.func('Num.exp', args, [anyref], {}, (a) => a`
          ${this.hostBinary(a, name)} call ${this.fromHost()}`)}`,
        }
      case 'bitwiseNot':
        return unary('Num', this.runtime.func('Num.bitwiseNot', {x: anyref}, [anyref], {}, (a) => a`
          ${this.isInt(a, a`local.get $x`)}
          if anyref i32.const -1 ref.i31 local.get $x ${this.method('sub')!.code}
          else ${this.hostUnary(a, name)} end`))
      case 'bitwiseAnd':
        return operator(asm`i32.and`, asm`i64.and`)
      case 'bitwiseOr':
        return operator(asm`i32.or`, asm`i64.or`)
      case 'bitwiseXor':
        return operator(asm`i32.xor`, asm`i64.xor`)
      case 'shiftLeft':
        return this.binary(name, (a) => a`
          local.get $n i32.const 32 i32.gt_u br_if 0
          local.get $m i64.extend_i32_s local.get $n i64.extend_i32_s i64.shl ${this.returnInt()}`, (a) => a`
          local.get $n i64.const 64 i64.lt_u
          if void
            local.get $m local.get $n i64.shl local.tee $r
            local.get $n i64.shr_s local.get $m i64.eq
            if void local.get $r ${this.returnInt()} end
          end`)
      case 'shiftRight':
        return this.binary(name, (a) => a`
          local.get $n i32.const 32 i32.ge_u br_if 0
          local.get $m local.get $n i32.shr_s ref.i31 return`, (a) => a`
          local.get $n i64.const 0 i64.ge_s
          if void
            local.get $m
            local.get $n i64.const 64 i64.lt_s if i64 local.get $n else i64.const 63 end
            i64.shr_s ${this.returnInt()}
          end`)
      case 'floor':
      case 'ceil':
      case 'round':
      case 'trunc':
        return this.rounding(name)
      case 'isWhole':
        return unary('Bool', this.runtime.func('Num.isWhole', {x: anyref}, [i32], {}, (a) => a`
          ${this.isInt(a, a`local.get $x`)}
          if i32 i32.const 1 else local.get $x call ${this.toHost()} call ${this.host(name, [externref], [i32])} end`))
      case 'toFloat':
        return unary('Float', this.toFloat())
      case 'toFloat32':
        return unary('Float32', this.toFloat32())
      case 'toString':
        return {
          params: ['Any'],
          result: 'Str',
          code: asm`call ${this.runtime.func('Num.toString', {x: anyref, base: anyref}, [externref], {}, (a) => a`
            local.get $x call ${this.toHost()} local.get $base call ${this.baseToHost()}
            call ${this.host(name, [externref, externref], [externref])}`)}`,
        }
      case 'toFixed':
        return {
          params: ['Num'], result: 'Str', code: asm`call ${this.runtime.func('Num.toFixed', args, [externref], {}, (a) => (
            this.hostBinary(a, name)
          ))}`,
        }
      default: {
        const type = name.slice(2)
        return name === `to${type}` && isIntName(type) ? unary(type, this.toSized(type)) : undefined
      }
    }
  }

  // Whether $m can be divided by $n without calling the host.
  private canDivide(a: Assembler): Code {
    return a`local.get $n i64.const 0 i64.ne local.get $n i64.const -1 i64.ne i32.and`
  }
}
