//! Letters that our own typefaces do not have are drawn all the same.

use keating_kit::{
    ActiveLook as _, dress,
    gpui::{
        AppContext as _, Context, IntoElement, ParentElement as _, Render, Styled as _, Window, div, px, rems, size,
    },
    studio::Studio,
};

const ROW: f32 = 40.0;

struct Letters;

impl Render for Letters {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let fonts = cx.look().fonts.clone();
        let families = [fonts.ui, fonts.mono, fonts.reading, fonts.code, fonts.display, fonts.margin];
        let row = |family| div().h(px(ROW)).font_family(family).text_size(rems(1.4)).child("🌳 Tiny and elegant 🌊");
        dress::page(cx).children(families.map(row))
    }
}

#[test]
fn an_emoji_shows_in_every_typeface() {
    let mut studio = Studio::new();
    let page = studio.open(size(px(500.0), px(6.0 * ROW)), |_, cx| cx.new(|_| Letters));
    let picture = image::open(studio.photograph(&page, "kit-letters")).unwrap().to_rgb8();
    let (row, left) = (picture.height() / 6, picture.width() / 10);
    for at in 0..6 {
        // Paper and ink have next to no colour. A tree is green.
        let pixels = (at * row..(at + 1) * row).flat_map(|y| (0..left).map(move |x| (x, y)));
        let green = pixels.filter(|(x, y)| {
            let [red, green, blue] = picture.get_pixel(*x, *y).0.map(i32::from);
            green - red.max(blue) > 25
        });
        assert!(green.count() > 100, "no tree in row {at}");
    }
}
