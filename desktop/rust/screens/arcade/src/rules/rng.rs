//! Chance from a seed. The same seed always deals the same game, so a session can be played again in a test.

/// mulberry32: small, fast, and even enough for dealing cards and shuffling steps.
pub struct Rng(u32);

impl Rng {
    pub fn new(seed: u32) -> Self {
        Self(if seed == 0 { 0x9e37_79b9 } else { seed })
    }

    /// A stream of its own for one round of a session: rounds that are dealt later never change the ones before.
    pub fn of_round(seed: u32, round: i64) -> Self {
        let round = (round + 1) as u32;
        let seed = (seed ^ 0x85eb_ca6b).wrapping_mul(0xc2b2_ae35);
        Self::new(seed.wrapping_add(round.wrapping_mul(0x27d4_eb2f)))
    }

    /// From 0 up to, but never quite, 1.
    pub fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 15)).wrapping_mul(mixed | 1);
        mixed ^= mixed.wrapping_add((mixed ^ (mixed >> 7)).wrapping_mul(mixed | 61));
        f64::from(mixed ^ (mixed >> 14)) / 4_294_967_296.0
    }

    pub fn below(&mut self, count: usize) -> usize {
        (self.unit() * count.max(1) as f64) as usize
    }

    /// Fisher and Yates, on a copy.
    pub fn shuffled<T: Clone>(&mut self, items: &[T]) -> Vec<T> {
        let mut out = items.to_vec();
        for index in (1..out.len()).rev() {
            let other = self.below(index + 1);
            out.swap(index, other);
        }
        out
    }

    /// Never the order that it was given, when there is another one. No two of the items may be the same.
    pub fn scrambled<T: Clone>(&mut self, items: &[T]) -> Vec<T> {
        let order: Vec<_> = (0..items.len()).collect();
        if order.len() < 2 {
            return items.to_vec();
        }
        for _ in 0..8 {
            let out = self.shuffled(&order);
            if out != order {
                return out.into_iter().map(|index| items[index].clone()).collect();
            }
        }
        [&items[1..], &items[..1]].concat()
    }
}

/// A seed for a new session. Play is the one place where a game looks at the clock; the rules never do.
pub fn fresh_seed() -> u32 {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    // The address of something new differs from start to start as well.
    let here = std::ptr::from_ref(&now) as usize as u64;
    let mixed = (now.as_nanos() as u64 ^ here).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    (mixed >> 32) as u32
}
