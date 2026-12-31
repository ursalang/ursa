// Complex numbers.
// © Reuben Thomas 2026
// Released under the MIT license.

// This is compiled into programs that use complex numbers, before the program
// itself. It must start with the declaration of Complex, followed only by impls.
//
// Complex<T> has the arithmetic of T, so that of Num is exact. Its methods
// that need a square root or an angle are for Float only.
export const complexSource = `
struct Complex<T: Arith> { re: T; im: T }

impl<T: Arith> Complex<T> {
    pos: fn(self): Complex<T> { self }
    conj: fn(self): Complex<T> { Complex { re = self.re; im = -self.im } }
    norm: fn(self): T { self.re * self.re + self.im * self.im }
    toString: fn(self): Str { complexToString(self.re, self.im) }
}

impl<T: Arith> Eq for Complex<T> {
    equals: fn(self, right) { self.re == right.re and self.im == right.im }
}

impl<T: Arith> Arith for Complex<T> {
    neg: fn(self) { Complex { re = -self.re; im = -self.im } }
    add: fn(self, right) { Complex { re = self.re + right.re; im = self.im + right.im } }
    sub: fn(self, right) { Complex { re = self.re - right.re; im = self.im - right.im } }
    mul: fn(self, right) {
        Complex {
            re = self.re * right.re - self.im * right.im
            im = self.re * right.im + self.im * right.re
        }
    }
    div: fn(self, right) {
        let norm = right.norm()
        let product = self * right.conj()
        Complex { re = product.re / norm; im = product.im / norm }
    }
}

impl<T: Float> Complex<T> {
    abs: fn(self): Float { sqrt(self.norm()) }
    arg: fn(self): Float { atan2(self.im, self.re) }
}
`
