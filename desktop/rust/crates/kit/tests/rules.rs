//! Holds the kit to the calls recorded from the web app.

use keating_cases::{gives, hold};
use keating_kit::maths::with_dollars;

#[test]
fn formulas_between_dollar_signs() {
    hold("latex-delimiters", |_, args, _| gives(with_dollars(&args.get::<String>(0))));
}
