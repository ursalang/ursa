// The representation of sized whole numbers in WebAssembly, and their methods.
// © Reuben Thomas 2026
// Released under the GPL version 3, or (at your option) any later version.

import {type IntName, intNames, intRanges} from '../sized.js'
import {firstIntKind} from './constants.js'
import {
  anyref, type Assembler, assembler, type Code, f64, type Func, i32, i64,
} from './encoder.js'
import {type BuiltinMethod, type Rep, type Runtime} from './runtime.js'

const asm = assembler([])

// Whether the i64 on the stack is in the range of a type of whole numbers. For a
// UInt64, the i64 must be signed.
export function inRange(name: IntName): Code {
  const {bits, min} = intRanges[name]
  if (bits === 64) {
    return min === 0n ? asm`i64.const 0 i64.ge_s` : asm`drop i32.const 1`
  }
  return asm`i64.const ${-min} i64.add i64.const ${1n << BigInt(bits)} i64.lt_u`
}

// A sized whole number is an i64 with its value; for a UInt64, that is an unsigned
// i64. So, arithmetic on types of 32 bits or fewer cannot overflow an i64, and its
// result need only be checked at the end.
export class Ints {
  // A boxed sized whole number: its kind (see `firstIntKind'), and its value.
  readonly boxType: number

  constructor(private readonly runtime: Runtime) {
    this.boxType = runtime.module.structType([{type: i32}, {type: i64}])
  }

  // Boxed values.

  private kindOf(name: IntName): number {
    return firstIntKind + intNames.indexOf(name)
  }

  box(name: IntName): Code {
    return asm`call ${this.runtime.func(`box ${name}`, {n: i64}, [anyref], {}, (a) => a`
      i32.const ${this.kindOf(name)} local.get $n struct.new ${this.boxType}`)}`
  }

  kind(): Func {
    return this.runtime.func('kind of whole number', {v: anyref}, [i32], {}, (a) => a`
      local.get $v ref.cast ${this.boxType} struct.get ${this.boxType} 0`)
  }

  value(): Func {
    return this.runtime.func('value of whole number', {v: anyref}, [i64], {}, (a) => a`
      local.get $v ref.cast ${this.boxType} struct.get ${this.boxType} 1`)
  }

  isInt(name: IntName): Func {
    return this.runtime.func(`is ${name}`, {v: anyref}, [i32], {}, (a) => a`
      local.get $v ref.test ${this.boxType}
      if i32 local.get $v call ${this.kind()} i32.const ${this.kindOf(name)} i32.eq else i32.const 0 end`)
  }

  unbox(name: IntName): Func {
    return this.runtime.func(`to ${name}`, {v: anyref}, [i64], {}, (a) => a`
      local.get $v call ${this.isInt(name)} i32.eqz
      if void unreachable end
      local.get $v call ${this.value()}`)
  }

  boxedEquals(): Func {
    return this.runtime.func('equals (whole numbers)', {x: anyref, y: anyref}, [i32], {}, (a) => a`
      local.get $x call ${this.kind()} local.get $y call ${this.kind()} i32.eq
      local.get $x call ${this.value()} local.get $y call ${this.value()} i64.eq i32.and`)
  }

  // Conversions.

  fromFloat(name: IntName): Func {
    return this.runtime.func(`Float.to${name}`, {x: f64}, [i64], {n: i64}, (a) => a`
      local.get $x f64.trunc local.get $x f64.eq local.get $x f64.abs f64.const ${2 ** 63} f64.lt i32.and
      if void
        local.get $x i64.trunc_sat_f64_s local.tee $n ${inRange(name)}
        if void local.get $n return end
      end
      local.get $x call ${this.runtime.imported('float', `to${name}`, [f64], [i64])}`)
  }

  private toNum(name: IntName): Func {
    const {numbers} = this.runtime
    return name === 'UInt64' ? numbers.fromUnsigned() : numbers.fromInt()
  }

  private convert(from: IntName, to: IntName): Func {
    return this.runtime.func(`${from}.to${to}`, {n: i64}, [i64], {}, (a) => a`
      ${from === 'UInt64' ? a`local.get $n i64.const 0 i64.ge_s` : a`i32.const 1`}
      local.get $n ${inRange(to)} i32.and
      if void local.get $n return end
      local.get $n call ${this.toNum(from)} call ${this.runtime.numbers.toSized(to)}`)
  }

  // Methods.

  private overflow(name: IntName): Code {
    return this.runtime.error(`Overflow: the result does not fit in ${name}`)
  }

  // Keep only as many of the low bits of the i64 on the stack as the type has.
  private wrap(name: IntName): Code {
    const {bits, isSigned, max} = intRanges[name]
    if (bits === 64) {
      return []
    }
    const unused = asm`i64.const ${BigInt(64 - bits)}`
    return isSigned ? asm`${unused} i64.shl ${unused} i64.shr_s` : asm`i64.const ${max} i64.and`
  }

  // A function of the whole numbers $m and $n, with a local variable $r.
  private func(name: IntName, method: string, makeCode: (a: Assembler) => Code): Func {
    return this.runtime.func(`${name}.${method}`, {m: i64, n: i64}, [i64], {r: i64}, makeCode)
  }

  // Leave $r, after checking that it did not overflow, given a test for whether it
  // did if the type has 64 bits.
  private checked(a: Assembler, name: IntName, overflowed64: Code): Code {
    return a`
      ${intRanges[name].bits === 64 ? overflowed64 : a`local.get $r ${inRange(name)} i32.eqz`}
      if void ${this.overflow(name)} end
      local.get $r`
  }

  private add(name: IntName): Func {
    return this.func(name, 'add', (a) => a`
      local.get $m local.get $n i64.add local.set $r
      ${this.checked(a, name, intRanges[name].isSigned
        ? a`local.get $m local.get $r i64.xor local.get $n local.get $r i64.xor i64.and i64.const 0 i64.lt_s`
        : a`local.get $r local.get $m i64.lt_u`)}`)
  }

  private sub(name: IntName): Func {
    return this.func(name, 'sub', (a) => a`
      local.get $m local.get $n i64.sub local.set $r
      ${this.checked(a, name, intRanges[name].isSigned
        ? a`local.get $m local.get $n i64.xor local.get $m local.get $r i64.xor i64.and i64.const 0 i64.lt_s`
        : a`local.get $m local.get $n i64.lt_u`)}`)
  }

  private mul(name: IntName): Func {
    const {isSigned, min} = intRanges[name]
    // Whether dividing the product by $m does not give $n.
    const isWrong = (a: Assembler) => (isSigned
      ? a`
        local.get $m i64.const -1 i64.eq
        if i32 local.get $n i64.const ${min} i64.eq
        else local.get $r local.get $m i64.div_s local.get $n i64.ne end`
      : a`local.get $r local.get $m i64.div_u local.get $n i64.ne`)
    return this.func(name, 'mul', (a) => a`
      local.get $m local.get $n i64.mul local.set $r
      ${this.checked(a, name, a`local.get $m i64.eqz if i32 i32.const 0 else ${isWrong(a)} end`)}`)
  }

  private neg(name: IntName): Func {
    return this.runtime.func(`${name}.neg`, {n: i64}, [i64], {}, (a) => a`
      i64.const 0 local.get $n call ${this.sub(name)}`)
  }

  private abs(name: IntName): Func {
    return this.runtime.func(`${name}.abs`, {n: i64}, [i64], {}, (a) => a`
      local.get $n i64.const 0 i64.lt_s
      if i64 local.get $n call ${this.neg(name)} else local.get $n end`)
  }

  private checkDivisor(a: Assembler): Code {
    return a`local.get $n i64.eqz if void ${this.runtime.error('Division by zero')} end`
  }

  private exp(name: IntName): Func {
    const {isSigned} = intRanges[name]
    // Square $m only when its square is needed, as it might overflow.
    return this.func(name, 'exp', (a) => a`
      ${isSigned
        ? a`local.get $n i64.const 0 i64.lt_s if void ${this.runtime.error('**: the exponent is less than 0')} end`
        : []}
      i64.const 1 local.set $r
      loop void
        local.get $n i64.const 1 i64.and i64.eqz i32.eqz
        if void local.get $r local.get $m call ${this.mul(name)} local.set $r end
        local.get $n i64.const 1 i64.shr_u local.tee $n i64.eqz i32.eqz
        if void local.get $m local.get $m call ${this.mul(name)} local.set $m br 1 end
      end
      local.get $r`)
  }

  private checkDistance(a: Assembler, name: IntName, op: string): Code {
    return intRanges[name].isSigned
      ? a`local.get $n i64.const 0 i64.lt_s if void ${this.runtime.error(`${op}: the distance is less than 0`)} end`
      : []
  }

  private isFar(a: Assembler, name: IntName): Code {
    return a`local.get $n i64.const ${BigInt(intRanges[name].bits)} i64.ge_u`
  }

  private shiftLeft(name: IntName): Func {
    const {isSigned} = intRanges[name]
    return this.func(name, 'shiftLeft', (a) => a`
      ${this.checkDistance(a, name, '<<')}
      local.get $m i64.eqz if void i64.const 0 return end
      ${this.isFar(a, name)} if void ${this.overflow(name)} end
      local.get $m local.get $n i64.shl local.set $r
      ${this.checked(a, name, a`
        local.get $r local.get $n ${isSigned ? a`i64.shr_s` : a`i64.shr_u`} local.get $m i64.ne`)}`)
  }

  private comparison(name: IntName, signed: Code, unsigned: Code): BuiltinMethod {
    return {params: [name], result: 'Bool', code: intRanges[name].isSigned ? signed : unsigned}
  }

  method(name: IntName, method: string): BuiltinMethod | undefined {
    const {isSigned, max, min} = intRanges[name]
    const unary = (func: Func | Code, result: Rep = name): BuiltinMethod => (
      {params: [], result, code: func instanceof Array ? func : asm`call ${func}`}
    )
    const binary = (func: Func | Code): BuiltinMethod => (
      {params: [name], result: name, code: func instanceof Array ? func : asm`call ${func}`}
    )
    const func = (makeCode: (a: Assembler) => Code) => binary(this.func(name, method, makeCode))
    switch (method) {
      case 'equals':
        return this.comparison(name, asm`i64.eq`, asm`i64.eq`)
      case 'lt':
        return this.comparison(name, asm`i64.lt_s`, asm`i64.lt_u`)
      case 'leq':
        return this.comparison(name, asm`i64.le_s`, asm`i64.le_u`)
      case 'gt':
        return this.comparison(name, asm`i64.gt_s`, asm`i64.gt_u`)
      case 'geq':
        return this.comparison(name, asm`i64.ge_s`, asm`i64.ge_u`)
      case 'min':
      case 'max':
        return func((a) => a`
          local.get $m local.get $n
          local.get $m local.get $n ${this.method(name, method === 'min' ? 'lt' : 'gt')!.code} select`)
      case 'pos':
        return unary([])
      case 'neg':
        return unary(this.neg(name))
      case 'abs':
        return unary(isSigned ? this.abs(name) : [])
      case 'add':
        return binary(this.add(name))
      case 'sub':
        return binary(this.sub(name))
      case 'mul':
        return binary(this.mul(name))
      case 'div':
        // Dividing the least number by -1 overflows.
        return func((a) => a`
          ${this.checkDivisor(a)}
          ${isSigned
            ? a`
              local.get $n i64.const -1 i64.eq
              if void local.get $m call ${this.neg(name)} return end
              local.get $m local.get $n i64.div_s`
            : a`local.get $m local.get $n i64.div_u`}`)
      case 'mod':
        return func((a) => a`
          ${this.checkDivisor(a)} local.get $m local.get $n ${isSigned ? a`i64.rem_s` : a`i64.rem_u`}`)
      case 'exp':
        return binary(this.exp(name))
      case 'gcd':
        return func((a) => a`
          loop void
            local.get $n i64.eqz i32.eqz
            if void
              local.get $m local.get $n ${isSigned ? a`i64.rem_s` : a`i64.rem_u`} local.set $r
              local.get $n local.set $m
              local.get $r local.set $n
              br 1
            end
          end
          local.get $m ${isSigned ? a`call ${this.abs(name)}` : []}`)
      case 'bitwiseNot':
        return unary(asm`i64.const ${isSigned ? -1n : BigInt.asIntN(64, max)} i64.xor`)
      case 'bitwiseAnd':
        return binary(asm`i64.and`)
      case 'bitwiseOr':
        return binary(asm`i64.or`)
      case 'bitwiseXor':
        return binary(asm`i64.xor`)
      case 'shiftLeft':
        return binary(this.shiftLeft(name))
      case 'shiftRight':
        return func((a) => a`
          ${this.checkDistance(a, name, '>>')}
          ${this.isFar(a, name)}
          if void ${isSigned ? a`i64.const 63 local.set $n` : a`i64.const 0 return`} end
          local.get $m local.get $n ${isSigned ? a`i64.shr_s` : a`i64.shr_u`}`)
      case 'shiftRightLogical':
        // Shift the bits of the number as if it were unsigned.
        return func((a) => a`
          ${this.checkDistance(a, name, '>>>')}
          ${this.isFar(a, name)} if void i64.const 0 return end
          local.get $m i64.const ${BigInt.asIntN(64, max - min)} i64.and local.get $n i64.shr_u ${this.wrap(name)}`)
      case 'wrappingNeg':
        return unary(asm`i64.const -1 i64.mul ${this.wrap(name)}`)
      case 'wrappingAdd':
        return binary(asm`i64.add ${this.wrap(name)}`)
      case 'wrappingSub':
        return binary(asm`i64.sub ${this.wrap(name)}`)
      case 'wrappingMul':
        return binary(asm`i64.mul ${this.wrap(name)}`)
      case 'wrappingShiftLeft':
        return func((a) => a`
          ${this.checkDistance(a, name, 'wrappingShiftLeft')}
          ${this.isFar(a, name)} if void i64.const 0 return end
          local.get $m local.get $n i64.shl ${this.wrap(name)}`)
      case 'toNum':
        return unary(this.toNum(name), 'Num')
      case 'toFloat':
        return unary(isSigned ? asm`f64.convert_i64_s` : asm`f64.convert_i64_u`, 'Float')
      case 'toFloat32':
        return unary(isSigned ? asm`f32.convert_i64_s` : asm`f32.convert_i64_u`, 'Float32')
      case 'toString': {
        const {params, result, code} = this.runtime.numbers.method(method)!
        // The number is below the argument on the stack.
        const func = this.runtime.func(`${name}.toString`, {n: i64, base: anyref}, this.runtime.results(result), {}, (a) => a`
          local.get $n call ${this.toNum(name)} local.get $base ${code}`)
        return {params, result, code: asm`call ${func}`}
      }
      default: {
        const type = intNames.find((ty) => method === `to${ty}` && ty !== name)
        return type && unary(this.convert(name, type), type)
      }
    }
  }
}
