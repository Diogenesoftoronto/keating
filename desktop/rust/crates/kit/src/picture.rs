//! Pictures from the web. The app loads none by itself: an address in an answer could carry something out of the
//! lesson, and loading it tells a stranger's server when the learner reads. So a page says what the picture shows
//! and which site it comes from, and the learner asks for it, once or for all pictures of that site.
//!
//! The kit does not know the network. The app says with [`set_pictures`] how a picture is brought.

use std::{io::Cursor, rc::Rc, sync::Arc};

use gpui::{
    App, Global, ImageSource, IntoElement, ObjectFit, RenderImage, RenderOnce, Role, SharedString, StyledImage as _,
    Task, Window,
    base::{MarkdownNode, MarkdownParseContext, MarkdownPlugin, markdown_ast::Node},
    div, img,
    prelude::*,
    px, relative,
};
use image::{
    AnimationDecoder, Delay, DynamicImage, Frame, ImageDecoder as _, ImageFormat, ImageReader, Limits,
    codecs::{gif::GifDecoder, webp::WebPDecoder},
    imageops::FilterType,
    metadata::Orientation,
};

use crate::{
    ActiveLook as _,
    button::button,
    dress::Dress as _,
    glyph::Glyph,
    look::rem,
    pattern,
    waiting::loading,
    words::{hint, named, words},
};

/// How the app brings pictures, and from which sites the learner always wants them.
pub trait Pictures {
    /// The site of an address, or nothing for one that is never loaded.
    fn site(&self, address: &str) -> Option<String>;

    /// Brings the bytes at an address, or says why not.
    fn fetch(&self, address: &str, cx: &mut App) -> Task<Result<Vec<u8>, SharedString>>;

    /// Whether pictures of this site come without a question.
    fn is_welcome(&self, site: &str, cx: &App) -> bool;

    /// From now on they do.
    fn welcome(&self, site: &str, cx: &mut App);
}

/// Says how pictures are brought. Without it a page shows only what they are about.
pub fn set_pictures(pictures: impl Pictures + 'static, cx: &mut App) {
    cx.default_global::<Album>().pictures = Some(Rc::new(pictures));
}

/// What the learner asked for since the app was opened.
#[derive(Default)]
pub(crate) struct Album {
    pictures: Option<Rc<dyn Pictures>>,
    /// The oldest first.
    pages: Vec<(SharedString, Page)>,
}

impl Global for Album {}

enum Page {
    Coming { _task: Task<()> },
    Here(Arc<RenderImage>),
    Missing(SharedString),
}

/// So many bytes of pictures stay in memory. Older ones are asked for again.
const MOST: usize = 128 * 1024 * 1024;

impl Album {
    fn page(&self, address: &str) -> Option<&Page> {
        self.pages.iter().find(|(known, _)| known == address).map(|(_, page)| page)
    }

    fn put(&mut self, address: SharedString, page: Page) {
        self.pages.retain(|(known, _)| *known != address);
        self.pages.push((address, page));
    }

    /// Takes out the oldest pictures until the rest is small enough.
    fn outgrown(&mut self) -> Vec<Arc<RenderImage>> {
        let mut size: usize = self.pages.iter().map(|(_, page)| page.size()).sum();
        let mut gone = Vec::new();
        while size > MOST
            && let Some(oldest) = self.pages.iter().position(|(_, page)| page.size() > 0)
            && oldest + 1 < self.pages.len()
            && let (_, Page::Here(image)) = self.pages.remove(oldest)
        {
            size -= bytes(&image);
            gone.push(image);
        }
        gone
    }
}

impl Page {
    fn size(&self) -> usize {
        if let Self::Here(image) = self { bytes(image) } else { 0 }
    }
}

fn bytes(image: &RenderImage) -> usize {
    (0..image.frame_count()).filter_map(|frame| image.as_bytes(frame)).map(<[u8]>::len).sum()
}

const UNREADABLE: &str = "The site sent something that is no picture.";

fn load(address: &SharedString, cx: &mut App) {
    let Some(pictures) = cx.global::<Album>().pictures.clone() else { return };
    let fetching = pictures.fetch(address, cx);
    let task = cx.spawn({
        let address = address.clone();
        async move |cx| {
            let read = match fetching.await {
                Ok(bytes) => {
                    let reading = cx.background_executor().spawn(async move { read(&bytes) });
                    reading.await.ok_or_else(|| UNREADABLE.into())
                }
                Err(reason) => Err(reason),
            };
            cx.update(|cx| {
                let album = cx.global_mut::<Album>();
                album.put(address, read.map_or_else(Page::Missing, Page::Here));
                for image in album.outgrown() {
                    cx.drop_image(image, None);
                }
                cx.refresh_windows();
            });
        }
    });
    cx.global_mut::<Album>().put(address.clone(), Page::Coming { _task: task });
    cx.refresh_windows();
}

/// A picture that lies on the web. `about` says what it shows.
#[derive(IntoElement)]
pub struct Picture {
    address: SharedString,
    about: SharedString,
    is_stage: bool,
}

pub fn picture(address: impl Into<SharedString>, about: impl Into<SharedString>) -> Picture {
    Picture { address: address.into(), about: about.into(), is_stage: false }
}

impl Picture {
    /// For a frame around it: it reaches the edges and draws no border.
    pub fn stage(mut self) -> Self {
        self.is_stage = true;
        self
    }
}

/// The height of the largest picture, in the web app's rem.
const HIGHEST: f32 = 24.0;

impl RenderOnce for Picture {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let album = cx.global::<Album>();
        let known = album.pictures.clone().and_then(|pictures| Some((pictures.site(&self.address)?, pictures)));
        if let Some((site, pictures)) = &known
            && album.page(&self.address).is_none()
            && pictures.is_welcome(site, cx)
        {
            load(&self.address, cx);
        }
        let of = cx.colours();
        let id = |part: &str| SharedString::from(format!("{part} {}", self.address));
        let ground = div()
            .relative()
            .w_full()
            .overflow_hidden()
            .bg(of.paper)
            .when(!self.is_stage, |ground| ground.framed(of.line))
            .child(pattern::grid(cx));
        // What the picture is about, and what can be done, on a ground of its own.
        let card = |remark: SharedString, cx: &App| {
            let about = (!self.about.is_empty())
                .then(|| words(self.about.clone()).ui(0.6, cx).line_height(relative(1.5)).text_color(of.ink_soft));
            div()
                .flex()
                .flex_col()
                .gap(rem(0.3))
                .max_w(rem(20.0))
                .mx_auto()
                .my(rem(0.72))
                .p(rem(0.58))
                .framed(of.line)
                .bg(of.card)
                .child(words(remark).ui(0.625, cx))
                .children(about)
        };
        let ask = |label: &'static str, glyph: Glyph| {
            let address = self.address.clone();
            button(id("show"), label).small().glyph(glyph).on_click(move |_, _, cx| {
                // The text can stand on something that can be pressed itself, such as a flashcard.
                cx.stop_propagation();
                load(&address, cx);
            })
        };
        let Some((site, pictures)) = known else {
            return ground.child(card("This picture is not available here.".into(), cx));
        };
        match cx.global::<Album>().page(&self.address) {
            Some(Page::Here(image)) => {
                let image = image.clone();
                let size = image.size(0);
                let (width, height) = (size.width.0.max(1) as f32, size.height.0.max(1) as f32);
                let highest = f32::from(rem(HIGHEST).to_pixels(window.rem_size()));
                let shown = img(ImageSource::Render(image)).id(id("shown")).size_full().object_fit(ObjectFit::Contain);
                // The picture is as wide as the page allows, and never larger than it is.
                let place = named(id("picture"), Role::Image, self.about.clone())
                    .w_full()
                    .max_w(px(width.min(highest * width / height)))
                    .aspect_ratio(width / height)
                    .mx_auto()
                    .child(shown);
                ground.child(div().p(rem(if self.is_stage { 0.0 } else { 0.2 })).child(place))
            }
            Some(Page::Coming { .. }) => {
                ground.child(div().flex().justify_center().py(rem(1.4)).child(loading("Loading the picture", cx)))
            }
            Some(Page::Missing(reason)) => {
                let remark = format!("The picture could not be loaded. {reason}").trim().to_owned();
                ground.child(card(remark.into(), cx).child(div().flex().child(ask("Try again", Glyph::Refresh))))
            }
            None => {
                let always = {
                    let (site, address) = (site.clone(), self.address.clone());
                    button(id("always"), "Always from this site").small().ghost().on_click(move |_, _, cx| {
                        cx.stop_propagation();
                        pictures.welcome(&site, cx);
                        load(&address, cx);
                    })
                };
                let buttons = div().flex().flex_wrap().gap(rem(0.3)).child(ask("Show it", Glyph::Image)).child(always);
                let why = hint("Loading it tells this site that you are reading here.", cx);
                ground.child(card(format!("A picture from {site}").into(), cx).child(why).child(buttons))
            }
        }
    }
}

/// A picture that stands alone in a text. One in the middle of a sentence is described there.
pub(crate) struct Alone;

impl MarkdownPlugin for Alone {
    fn is_block(&self) -> bool {
        true
    }

    fn name(&self) -> &str {
        "picture"
    }

    fn parse(&self, node: &Node, _: &MarkdownParseContext<'_>) -> Option<MarkdownNode> {
        let Node::Paragraph(paragraph) = node else { return None };
        let [Node::Image(image)] = paragraph.children.as_slice() else { return None };
        // One that stands in the text itself needs no site.
        if image.url.starts_with("data:") {
            return None;
        }
        let picture: (SharedString, SharedString) = (image.url.clone().into(), image.alt.clone().into());
        Some(MarkdownNode::new("picture", picture).accessibility_label(image.alt.clone()))
    }

    fn render(&self, node: &MarkdownNode, _: &mut Window, _: &mut App) -> impl IntoElement {
        let shown = node.data::<(SharedString, SharedString)>();
        div().py(rem(0.2)).children(shown.map(|(address, about)| picture(address.clone(), about.clone())))
    }
}

/// The longer side of a picture in memory, in pixels.
const LONGEST: u32 = 2048;
/// A film of pictures may take so many bytes. Of a larger one only the first picture is shown.
const LONGEST_FILM: usize = 64 * 1024 * 1024;

/// Reads a PNG, JPEG, GIF or WebP picture, whatever its name says. Large ones are made smaller.
pub fn read(bytes: &[u8]) -> Option<Arc<RenderImage>> {
    let reader = || {
        let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?;
        let mut limits = Limits::default();
        (limits.max_image_width, limits.max_image_height) = (Some(16_384), Some(16_384));
        limits.max_alloc = Some(256 * 1024 * 1024);
        reader.limits(limits);
        Some(reader)
    };
    let format = reader()?.format()?;
    let mut picture = match format {
        ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::Gif | ImageFormat::WebP => {
            let mut decoder = reader()?.into_decoder().ok()?;
            let turned = decoder.orientation().unwrap_or(Orientation::NoTransforms);
            let mut picture = DynamicImage::from_decoder(decoder).ok()?;
            picture.apply_orientation(turned);
            picture
        }
        _ => return None,
    };
    let film = match format {
        ImageFormat::Gif => GifDecoder::new(Cursor::new(bytes)).ok().and_then(film),
        ImageFormat::WebP => {
            WebPDecoder::new(Cursor::new(bytes)).ok().filter(WebPDecoder::has_animation).and_then(film)
        }
        _ => None,
    };
    let frames = film.unwrap_or_else(|| {
        if picture.width().max(picture.height()) > LONGEST {
            picture = picture.resize(LONGEST, LONGEST, FilterType::Triangle);
        }
        vec![Frame::new(picture.to_rgba8())]
    });
    let frames = frames.into_iter().map(|frame| {
        let delay = frame.delay();
        let mut picture = frame.into_buffer();
        // The toolkit wants blue first.
        for pixel in picture.pixels_mut() {
            pixel.0.swap(0, 2);
        }
        Frame::from_parts(picture, 0, 0, delay)
    });
    Some(RenderImage::new(frames.collect::<Vec<_>>()).into())
}

/// All pictures of a film, or nothing when it has just one or is too large.
fn film<'a>(decoder: impl AnimationDecoder<'a>) -> Option<Vec<Frame>> {
    let (mut frames, mut size) = (Vec::new(), 0);
    for frame in decoder.into_frames() {
        let frame = frame.ok()?;
        size += frame.buffer().len();
        let (width, height) = frame.buffer().dimensions();
        if size > LONGEST_FILM || width.max(height) > LONGEST {
            return None;
        }
        // Browsers show a picture without a time for a tenth of a second.
        let (time, share) = frame.delay().numer_denom_ms();
        let delay = if time < 20 * share { Delay::from_numer_denom_ms(100, 1) } else { frame.delay() };
        frames.push(Frame::from_parts(frame.into_buffer(), 0, 0, delay));
    }
    (frames.len() > 1).then_some(frames)
}

#[cfg(test)]
mod tests {
    use image::{ImageEncoder as _, Rgba, RgbaImage, codecs::gif::GifEncoder};

    use super::*;

    fn encoded(picture: &RgbaImage, format: ImageFormat) -> Vec<u8> {
        let mut bytes = Vec::new();
        let picture = DynamicImage::from(picture.clone());
        let picture = if format == ImageFormat::Jpeg { picture.to_rgb8().into() } else { picture };
        picture.write_to(&mut Cursor::new(&mut bytes), format).unwrap();
        bytes
    }

    fn sized(image: &RenderImage) -> (i32, i32) {
        let size = image.size(0);
        (size.width.0, size.height.0)
    }

    #[test]
    fn pictures_are_read_by_what_is_in_them() {
        let red = RgbaImage::from_pixel(30, 20, Rgba([200, 10, 40, 255]));
        for format in [ImageFormat::Png, ImageFormat::Gif, ImageFormat::WebP] {
            let image = read(&encoded(&red, format)).unwrap();
            assert_eq!((sized(&image), image.frame_count()), ((30, 20), 1), "{format:?}");
            assert_eq!(&image.as_bytes(0).unwrap()[..4], [40, 10, 200, 255], "{format:?}");
        }
        assert_eq!(sized(&read(&encoded(&red, ImageFormat::Jpeg)).unwrap()), (30, 20));
        for nothing in [b"".as_slice(), b"<svg xmlns='http://www.w3.org/2000/svg'/>", b"<html>", b"BM"] {
            assert!(read(nothing).is_none());
        }
        let half = encoded(&red, ImageFormat::Png);
        assert!(read(&half[..half.len() / 2]).is_none());
    }

    #[test]
    fn a_photo_is_turned_and_a_large_picture_is_made_smaller() {
        let mut wide = encoded(&RgbaImage::new(40, 10), ImageFormat::Jpeg);
        // The camera was held on its side: orientation 6 in the smallest possible Exif block.
        let exif = b"Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
        let mut block = vec![0xff, 0xe1];
        block.extend((exif.len() as u16 + 2).to_be_bytes());
        block.extend(exif);
        wide.splice(2..2, block);
        assert_eq!(sized(&read(&wide).unwrap()), (10, 40));
        let large = encoded(&RgbaImage::new(4096, 1024), ImageFormat::Png);
        assert_eq!(sized(&read(&large).unwrap()), (2048, 512));
    }

    #[test]
    fn a_film_moves_and_a_header_that_lies_is_refused() {
        let mut bytes = Vec::new();
        let mut encoder = GifEncoder::new(&mut bytes);
        for (shade, time) in [(0, 0), (120, 200), (240, 60)] {
            let picture = RgbaImage::from_pixel(8, 8, Rgba([shade, shade, shade, 255]));
            encoder.encode_frame(Frame::from_parts(picture, 0, 0, Delay::from_numer_denom_ms(time, 1))).unwrap();
        }
        drop(encoder);
        let film = read(&bytes).unwrap();
        let times: Vec<_> = (0..film.frame_count()).map(|frame| film.delay(frame).numer_denom_ms().0).collect();
        assert_eq!(times, [100, 200, 60]);
        // A few bytes that promise a picture as large as a house.
        let mut bomb = Vec::new();
        let tiny = image::codecs::png::PngEncoder::new(&mut bomb);
        tiny.write_image(&[0; 4], 1, 1, image::ExtendedColorType::Rgba8).unwrap();
        bomb[16..24].copy_from_slice(&[0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff]);
        assert!(read(&bomb).is_none());
    }
}
