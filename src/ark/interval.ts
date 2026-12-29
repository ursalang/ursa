// Make source locations, like those that Ohm makes when it parses a program.
// © Reuben Thomas 2026
// Released under the MIT license.

import {type FailedMatchResult, grammar, type Interval} from 'ohm-js'

// Ohm does not export its class, so get it from an Interval that Ohm made: that
// of a failure to match.
export const IntervalClass = (grammar('Empty { Empty = end }').match('x') as FailedMatchResult).getInterval()
  .constructor as new (source: string, start: number, end: number) => Interval
