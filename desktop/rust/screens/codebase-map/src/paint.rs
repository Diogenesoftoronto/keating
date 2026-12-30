//! Colours that are mixed as the web app's style sheets mix them.

use gpui::{App, Hsla, Rgba};
use keating_activities::drawing::mix;
use keating_kit::ActiveLook as _;

fn linear(part: f32) -> f32 {
    if part <= 0.04045 { part / 12.92 } else { ((part + 0.055) / 1.055).powf(2.4) }
}

fn curved(part: f32) -> f32 {
    let part = part.clamp(0.0, 1.0);
    if part <= 0.003_130_8 { part * 12.92 } else { 1.055 * part.powf(1.0 / 2.4) - 0.055 }
}

fn lab(colour: Hsla) -> [f32; 3] {
    let of = Rgba::from(colour);
    let [red, green, blue] = [of.r, of.g, of.b].map(linear);
    let long = (0.412_221_46 * red + 0.536_332_55 * green + 0.051_445_995 * blue).cbrt();
    let middle = (0.211_903_5 * red + 0.680_699_5 * green + 0.107_396_96 * blue).cbrt();
    let short = (0.088_302_46 * red + 0.281_718_85 * green + 0.629_978_7 * blue).cbrt();
    [
        0.210_454_26 * long + 0.793_617_8 * middle - 0.004_072_047 * short,
        1.977_998_5 * long - 2.428_592_2 * middle + 0.450_593_7 * short,
        0.025_904_037 * long + 0.782_771_77 * middle - 0.808_675_77 * short,
    ]
}

/// `color-mix(in oklab, one share, other)` of two solid colours: halfway between red and green lies no grey.
pub fn blend(one: Hsla, share: f32, other: Hsla) -> Hsla {
    let (one, other) = (lab(one), lab(other));
    let [light, a, b] = std::array::from_fn(|at| one[at] * share + other[at] * (1.0 - share));
    let long = (light + 0.396_337_78 * a + 0.215_803_76 * b).powi(3);
    let middle = (light - 0.105_561_346 * a - 0.063_854_17 * b).powi(3);
    let short = (light - 0.089_484_18 * a - 1.291_485_5 * b).powi(3);
    Rgba {
        r: curved(4.076_741_7 * long - 3.307_711_6 * middle + 0.230_969_94 * short),
        g: curved(-1.268_438 * long + 2.609_757_4 * middle - 0.341_319_4 * short),
        b: curved(-0.004_196_086_3 * long - 0.703_418_6 * middle + 1.707_614_7 * short),
        a: 1.0,
    }
    .into()
}

/// The darkest shade of what is changing.
pub fn hot(cx: &App) -> Hsla {
    let of = cx.colours();
    if cx.look().is_dark() { blend(of.amber, 0.52, of.card) } else { blend(of.amber, 0.76, of.series[2]) }
}

/// The shade of a part that was changed this much, from 0 to 1. Nothing where nobody touched it.
pub fn warmth(share: f32, cx: &App) -> Hsla {
    let card = cx.colours().card;
    if share <= 0.0 { card } else { blend(hot(cx), share, card) }
}

/// A part of the ink over whatever lies below.
pub fn ink(share: f32, cx: &App) -> Hsla {
    let of = cx.colours();
    mix(of.ink, share, of.ink.opacity(0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixes_as_a_browser_does() {
        let hex = |colour: Hsla| {
            let of = Rgba::from(colour);
            [of.r, of.g, of.b].map(|part| (part * 255.0).round() as u8)
        };
        let (white, black) = (gpui::white(), gpui::black());
        assert_eq!(hex(blend(white, 1.0, black)), [255; 3]);
        // `color-mix(in oklab, white, black)` is this grey, and not the one of 128.
        assert_eq!(hex(blend(white, 0.5, black)), [99; 3]);
        let (red, blue) = (gpui::rgb(0xff0000).into(), gpui::rgb(0x0000ff).into());
        assert_eq!(hex(blend(red, 0.5, blue)), [140, 83, 162]);
    }
}
