// Exact numbers, and how numbers are written. This does the same as
// src/ark/exact.ts and src/ark/sized.ts.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

use std::cmp::Ordering;
use std::fmt;

use num_bigint::{BigInt, Sign};
use num_integer::Integer;
use num_traits::{One, Signed, ToPrimitive, Zero};

use crate::error::{Result, UrsaError, fail};

// A number: a fraction in its lowest terms, whose denominator is positive, and is 1
// if the number is whole.
#[derive(Clone, Debug, PartialEq)]
pub struct Exact {
    num: BigInt,
    den: BigInt,
}

// The greatest number of bits in a number. This is V8's limit.
const MAX_BITS: u64 = 1 << 30;

// Divide whole numbers, rounding to the nearest, or, halfway between two, to the
// one further from 0. The divisor must be positive.
fn round_div(x: &BigInt, y: &BigInt) -> BigInt {
    let q: BigInt = (x.abs() * 2 + y) / (y * 2);
    if x.is_negative() { -q } else { q }
}

fn check_bits(bits: u64) -> Result<()> {
    if bits > MAX_BITS { fail("Number too large") } else { Ok(()) }
}

fn power_of_10(power: u64) -> Result<BigInt> {
    check_bits(power.saturating_mul(10) / 3)?;
    Ok(BigInt::from(10).pow(power as u32))
}

fn decimal(n: &BigInt, places: usize) -> String {
    let digits = format!("{:0>width$}", n.abs().to_string(), width = places + 1);
    let (whole, fraction) = digits.split_at(digits.len() - places);
    let sign = if n.is_negative() { "-" } else { "" };
    if places == 0 { format!("{sign}{whole}") } else { format!("{sign}{whole}.{fraction}") }
}

impl From<BigInt> for Exact {
    fn from(num: BigInt) -> Self {
        Exact { num, den: BigInt::one() }
    }
}

// As a decimal if that is exact, and otherwise as a fraction.
impl fmt::Display for Exact {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.is_whole() {
            return write!(f, "{}", self.num);
        }
        // It is a decimal if the only prime factors of the denominator are 2 and 5.
        let twos = self.den.trailing_zeros().unwrap_or(0);
        let mut rest: BigInt = &self.den >> twos;
        let mut fives = 0;
        let five = BigInt::from(5);
        loop {
            let (q, r) = rest.div_rem(&five);
            if !r.is_zero() {
                break;
            }
            rest = q;
            fives += 1;
        }
        if !rest.is_one() {
            return write!(f, "{}/{}", self.num, self.den);
        }
        let places = twos.max(fives);
        write!(f, "{}", decimal(&(&self.num * BigInt::from(10).pow(places as u32) / &self.den), places as usize))
    }
}

impl Exact {
    fn new(num: BigInt, den: BigInt) -> Self {
        let gcd = num.gcd(&den);
        let divisor = if den.is_negative() { -gcd } else { gcd };
        if divisor.is_one() { Exact { num, den } } else { Exact { num: num / &divisor, den: den / &divisor } }
    }

    // The exact value of a finite floating-point number.
    pub fn from_f64(x: f64) -> Self {
        let bits = x.abs().to_bits();
        let exponent = (bits >> 52) as i64;
        let fraction = bits & ((1 << 52) - 1);
        let digits = if exponent == 0 { fraction } else { fraction | (1 << 52) };
        let shift = exponent.max(1) - 1075;
        let num = BigInt::from_biguint(if x < 0. { Sign::Minus } else { Sign::Plus }, digits.into());
        if shift >= 0 { (num << shift).into() } else { Exact::new(num, BigInt::one() << -shift) }
    }

    // Convert a literal, or the result of `to_string'.
    pub fn parse(s: &str) -> Result<Self> {
        let whole = |s: &str, base| {
            BigInt::parse_bytes(s.as_bytes(), base).ok_or_else(|| UrsaError::new(format!("Invalid number: {s}")))
        };
        for (prefix, base) in [("0b", 2), ("0x", 16)] {
            if let Some(digits) = s.strip_prefix(prefix) {
                return Ok(whole(digits, base)?.into());
            }
        }
        if let Some((num, den)) = s.split_once('/') {
            return Ok(Exact::new(whole(num, 10)?, whole(den, 10)?));
        }
        let (digits, exponent) = s.split_once(['e', 'E']).unwrap_or((s, "0"));
        let (before, after) = digits.split_once('.').unwrap_or((digits, ""));
        let Ok(exponent) = exponent.parse::<i64>() else { return fail("Number too large") };
        let power = exponent.saturating_sub(after.len() as i64);
        let num = whole(&format!("{before}{after}"), 10)?;
        let scale = power_of_10(power.unsigned_abs())?;
        Ok(if power < 0 { Exact::new(num, scale) } else { (num * scale).into() })
    }

    pub fn is_whole(&self) -> bool {
        self.den.is_one()
    }

    // The value as an integer of 64 bits, if it is one.
    pub fn to_i64(&self) -> Option<i64> {
        if self.is_whole() { self.num.to_i64() } else { None }
    }

    // The nearest floating-point number, in a format whose numbers have the given
    // number of significant bits, and whose least number is 2 ** min_exponent. Halfway
    // between two, it is the one whose last bit is 0.
    fn nearest_float(&self, precision: i64, min_exponent: i64) -> f64 {
        let num = self.num.abs();
        // Find the bits of the result, or fewer if it is too small to have that many.
        let mut exponent = (num.bits() as i64 - self.den.bits() as i64 - precision).max(min_exponent);
        loop {
            let n = if exponent < 0 { &num << -exponent } else { num.clone() };
            let d = if exponent < 0 { self.den.clone() } else { &self.den << exponent };
            let (mut bits, rest) = n.div_rem(&d);
            match BigInt::cmp(&(rest * 2), &d) {
                Ordering::Greater => bits += 1,
                Ordering::Equal if bits.is_odd() => bits += 1,
                _ => {}
            }
            if bits <= BigInt::one() << precision {
                let bits = bits.to_f64().unwrap();
                // The least numbers have exponents that `powi' may not reach directly.
                let size = if exponent > 971 {
                    f64::INFINITY
                } else if exponent < -1000 {
                    bits * 2f64.powi(-1000) * 2f64.powi((exponent + 1000) as i32)
                } else {
                    bits * 2f64.powi(exponent as i32)
                };
                return if self.num.is_negative() { -size } else { size };
            }
            exponent += 1;
        }
    }

    pub fn to_f64(&self) -> f64 {
        self.nearest_float(53, -1074)
    }

    // Rounding to 64 bits first could give a different number.
    pub fn to_f32(&self) -> f32 {
        self.nearest_float(24, -149) as f32
    }

    // In a base from 2 to 36. In bases other than 10, a number that is not whole is
    // always written as a fraction.
    pub fn to_base(&self, base: u32) -> String {
        if base == 10 {
            return self.to_string();
        }
        let num = self.num.to_str_radix(base);
        if self.is_whole() { num } else { format!("{num}/{}", self.den.to_str_radix(base)) }
    }

    pub fn to_fixed(&self, places: u32) -> String {
        decimal(&round_div(&(&self.num * BigInt::from(10).pow(places)), &self.den), places as usize)
    }

    // The value of an operand that must be whole.
    fn whole(&self, op: &str) -> Result<&BigInt> {
        if self.is_whole() { Ok(&self.num) } else { fail(format!("{op}: {self} is not a whole number")) }
    }

    // How far to shift.
    fn distance(&self, op: &str) -> Result<u64> {
        let distance = self.whole(op)?;
        if distance.is_negative() {
            return fail(format!("{op}: {self} is less than 0"));
        }
        Ok(distance.to_u64().unwrap_or(u64::MAX))
    }

    pub fn add(&self, y: &Exact) -> Result<Exact> {
        Exact::new(&self.num * &y.den + &y.num * &self.den, &self.den * &y.den).limited()
    }

    pub fn sub(&self, y: &Exact) -> Result<Exact> {
        Exact::new(&self.num * &y.den - &y.num * &self.den, &self.den * &y.den).limited()
    }

    pub fn mul(&self, y: &Exact) -> Result<Exact> {
        Exact::new(&self.num * &y.num, &self.den * &y.den).limited()
    }

    pub fn div(&self, y: &Exact) -> Result<Exact> {
        if y.num.is_zero() {
            return fail("Division by zero");
        }
        Exact::new(&self.num * &y.den, &self.den * &y.num).limited()
    }

    pub fn modulo(&self, y: &Exact) -> Result<Exact> {
        let quotient = self.div(y)?.trunc();
        Ok(Exact::new(&self.num * &y.den - quotient.num * &y.num * &self.den, &self.den * &y.den))
    }

    pub fn power(&self, y: &Exact) -> Result<Exact> {
        if !y.is_whole() {
            return fail(format!("**: {y} is not a whole number: use Floats to get an inexact result"));
        }
        if y.num.is_zero() {
            return Ok(BigInt::one().into());
        }
        let size = y.num.magnitude();
        let raise = |x: &BigInt| {
            if x.magnitude().is_one() || x.is_zero() {
                return Ok(if size.is_even() { x * x } else { x.clone() });
            }
            let Some(power) = size.to_u32() else { return fail("Number too large") };
            check_bits((x.bits() - 1).saturating_mul(power.into()))?;
            Ok(x.pow(power))
        };
        let res = Exact { num: raise(&self.num)?, den: raise(&self.den)? };
        if y.num.is_negative() { Exact::from(BigInt::one()).div(&res) } else { res.limited() }
    }

    pub fn and(&self, y: &Exact) -> Result<Exact> {
        Ok((self.whole("&")? & y.whole("&")?).into())
    }

    pub fn or(&self, y: &Exact) -> Result<Exact> {
        Ok((self.whole("|")? | y.whole("|")?).into())
    }

    pub fn xor(&self, y: &Exact) -> Result<Exact> {
        Ok((self.whole("^")? ^ y.whole("^")?).into())
    }

    pub fn not(&self) -> Result<Exact> {
        Ok((!self.whole("~")?).into())
    }

    pub fn shift_left(&self, y: &Exact) -> Result<Exact> {
        let (n, distance) = (self.whole("<<")?, y.distance("<<")?);
        if n.is_zero() {
            return Ok(self.clone());
        }
        check_bits(n.bits().saturating_add(distance))?;
        Ok((n << distance).into())
    }

    pub fn shift_right(&self, y: &Exact) -> Result<Exact> {
        let (n, distance) = (self.whole(">>")?, y.distance(">>")?);
        Ok((n >> distance.min(n.bits() + 1)).into())
    }

    pub fn gcd(&self, y: &Exact) -> Result<Exact> {
        Ok(self.whole("gcd")?.gcd(y.whole("gcd")?).into())
    }

    pub fn floor(&self) -> Exact {
        self.num.div_floor(&self.den).into()
    }

    pub fn ceil(&self) -> Exact {
        (-(-&self.num).div_floor(&self.den)).into()
    }

    pub fn round(&self) -> Exact {
        round_div(&self.num, &self.den).into()
    }

    pub fn trunc(&self) -> Exact {
        (&self.num / &self.den).into()
    }

    pub fn compare(&self, y: &Exact) -> Ordering {
        (&self.num * &y.den).cmp(&(&y.num * &self.den))
    }

    fn limited(self) -> Result<Exact> {
        check_bits(self.num.bits().max(self.den.bits()))?;
        Ok(self)
    }
}

// A type of whole numbers of a fixed size.
#[derive(Clone, Copy)]
pub struct IntType {
    bits: u32,
    is_signed: bool,
}

impl fmt::Display for IntType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}Int{}", if self.is_signed { "" } else { "U" }, self.bits)
    }
}

impl IntType {
    pub fn parse(name: &str) -> Option<Self> {
        let (rest, is_signed) = name.strip_prefix('U').map_or((name, true), |rest| (rest, false));
        let bits = rest.strip_prefix("Int")?.parse().ok()?;
        Some(IntType { bits, is_signed })
    }

    // Check that a number is a value of the type, and return it, as a signed number
    // even if the type is not signed. `shown' is the number as shown in errors.
    fn check(self, x: &Exact, shown: impl fmt::Display) -> Result<i64> {
        if !x.is_whole() {
            return fail(format!("{shown} is not a whole number"));
        }
        let n = x.num.to_i128().filter(|n| {
            let count = 1i128 << self.bits;
            if self.is_signed { -count / 2 <= *n && *n < count / 2 } else { 0 <= *n && *n < count }
        });
        n.map_or_else(|| fail(format!("{shown} does not fit in {self}")), |n| Ok(n as i64))
    }

    pub fn convert_exact(self, x: &Exact) -> Result<i64> {
        self.check(x, x)
    }

    pub fn convert_f64(self, x: f64) -> Result<i64> {
        let shown = float_to_string(x);
        if x.is_finite() {
            self.check(&Exact::from_f64(x), shown)
        } else {
            fail(format!("{shown} is not a whole number"))
        }
    }
}

// As JavaScript writes it.
pub fn float_to_string(x: f64) -> String {
    ryu_js::Buffer::new().format(x).to_string()
}

pub fn float_to_fixed(x: f64, places: u32) -> String {
    if !x.is_finite() || x.abs() >= 1e21 {
        return float_to_string(x);
    }
    let digits = Exact::from_f64(x.abs()).to_fixed(places);
    if x < 0. { format!("-{digits}") } else { digits }
}

// The shortest decimal that is nearer to the number than to any other.
pub fn float32_to_string(x: f32) -> String {
    if x == 0. || !x.is_finite() {
        return float_to_string(x.into());
    }
    float_to_string(format!("{x:e}").parse().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exact(s: &str) -> Exact {
        Exact::parse(s).unwrap()
    }

    #[test]
    fn strings() {
        for s in ["0", "-5", "1/3", "-7/6", "0.5", "-0.125", "123456789012345678901234567890", "0.05"] {
            assert_eq!(exact(s).to_string(), s);
        }
        for (s, expected) in
            [("0x1F", "31"), ("0b101", "5"), ("1.50", "1.5"), ("2.5e-3", "0.0025"), ("1e3", "1000"), (".5", "0.5")]
        {
            assert_eq!(exact(s).to_string(), expected);
        }
        assert_eq!(exact("255").to_base(16), "ff");
        assert_eq!(exact("-1/3").to_base(2), "-1/11");
        assert_eq!(exact("-2.5").to_fixed(0), "-3");
        assert_eq!(exact("1/3").to_fixed(4), "0.3333");
    }

    #[test]
    fn arithmetic() {
        let (x, y) = (exact("-7/2"), exact("2"));
        assert_eq!(x.add(&y).unwrap(), exact("-1.5"));
        assert_eq!(x.modulo(&y).unwrap(), exact("-1.5"));
        assert_eq!(x.power(&exact("-2")).unwrap(), exact("4/49"));
        assert_eq!(exact("-1").power(&exact("99999999999999999999")).unwrap(), exact("-1"));
        assert_eq!([x.floor(), x.ceil(), x.round(), x.trunc()], ["-4", "-3", "-4", "-3"].map(exact));
        assert_eq!(exact("-5").shift_right(&exact("1000")).unwrap(), exact("-1"));
        for res in [
            x.div(&exact("0")),
            x.and(&y),
            y.power(&x),
            y.power(&exact("1e30")),
            y.shift_left(&exact("1e30")),
            y.shift_left(&exact("-1")),
        ] {
            assert!(res.is_err());
        }
    }

    #[test]
    fn floats() {
        for x in [0.1, -2.5, 1e300, 5e-324, 2f64.powi(-1022), f64::MAX, 9007199254740993.] {
            assert_eq!(Exact::from_f64(x).to_f64(), x);
        }
        assert_eq!(exact("1e400").to_f64(), f64::INFINITY);
        assert_eq!(exact("9007199254740993").to_f64(), 9007199254740992.);
        assert_eq!(exact("16777217").to_f32(), 16777216.);
        assert_eq!(float_to_string(1e21), "1e+21");
        assert_eq!(float_to_string(-0.), "0");
        assert_eq!(float_to_fixed(1.005, 2), "1.00");
        assert_eq!(float_to_fixed(-2.5, 0), "-3");
        assert_eq!(float_to_fixed(-0.001, 2), "-0.00");
        assert_eq!(float_to_fixed(-0., 2), "0.00");
        assert_eq!(float32_to_string(0.1), "0.1");
        assert_eq!(float32_to_string(16777216.), "16777216");
    }

    #[test]
    fn sized() {
        let convert =
            |ty: &str, x: &str| IntType::parse(ty).unwrap().convert_exact(&exact(x)).map_err(|e| e.to_string());
        assert_eq!(convert("Int8", "-128"), Ok(-128));
        assert_eq!(convert("UInt64", "18446744073709551615"), Ok(-1));
        assert_eq!(convert("UInt8", "256"), Err("256 does not fit in UInt8".to_string()));
        assert_eq!(convert("Int8", "0.5"), Err("0.5 is not a whole number".to_string()));
    }
}
