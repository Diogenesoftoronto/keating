//! Draws parts of a paper's pages from its file, on a thread of its own.

use std::{
    fs,
    panic::{AssertUnwindSafe, catch_unwind},
    path::PathBuf,
    sync::{Arc, mpsc},
    thread,
};

use gpui::RenderImage;
use hayro::{
    RenderCache, RenderSettings,
    hayro_interpret::{InterpreterSettings, util::TransformExt as _},
    hayro_syntax::{Pdf, page::Page},
    kurbo::Affine,
    render_into,
    vello_cpu::{Pixmap, RasterizerSettings, RenderContext, Resources, TargetInit, color::palette::css::WHITE},
};
use image::{Frame, RgbaImage};
use tokio::sync::oneshot;

/// A page with many figures asks for a stack deeper than a thread usually has.
const STACK: usize = 32 << 20;
/// After so many pictures the drawing of letters is remembered anew, so that a long paper does not fill the memory.
const REMEMBERS: usize = 80;
/// Pixels along the longer side of a picture.
const LARGEST: f32 = 6_000.0;
/// Lighter than this is the paper itself and not the ink on it.
const BLANK: u8 = 244;
/// Points of paper that stay around a trimmed picture.
const MARGIN: f32 = 4.0;
/// Letters that an edge cut through leave no more than these many points of themselves,
const SLIVER: f32 = 6.0;
/// and so much blank paper lies between them and the picture.
const APART: f32 = 3.0;

/// Left, top, width and height, in points of the page as it is read.
pub(crate) type Area = [f32; 4];

/// A part of a page to draw.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Cut {
    /// Counted from one.
    pub page: usize,
    pub area: Area,
    /// So many degrees clockwise the page is turned to be read.
    pub turned: u16,
    /// Pixels for one point.
    pub scale: f32,
    /// Leaves out the blank paper around what is printed there.
    pub trims: bool,
    /// Draws the ink alone in this colour, red first, for a formula that stands between the lines.
    pub ink: Option<[u8; 3]>,
}

pub(crate) struct Drawn {
    pub image: Arc<RenderImage>,
    /// What it shows, which is less than was asked for when it was trimmed.
    pub area: Area,
    pub bytes: usize,
}

struct Job {
    cut: Cut,
    answer: oneshot::Sender<Option<Drawn>>,
}

pub(crate) struct Printer {
    jobs: mpsc::Sender<Job>,
}

impl Printer {
    pub(crate) fn new(file: PathBuf) -> Self {
        let (jobs, asked) = mpsc::channel();
        let run = move || run(&file, &asked);
        if let Err(cause) = thread::Builder::new().name("paper-pages".into()).stack_size(STACK).spawn(run) {
            eprintln!("keating: pages cannot be drawn: {cause}");
        }
        Self { jobs }
    }

    /// Nothing comes back when it cannot be drawn. What nobody waits for any more is not drawn at all.
    pub(crate) fn draw(&self, cut: Cut) -> oneshot::Receiver<Option<Drawn>> {
        let (answer, drawn) = oneshot::channel();
        // Without the thread the answer is dropped, and that is heard as a failure.
        _ = self.jobs.send(Job { cut, answer });
        drawn
    }
}

fn run(file: &PathBuf, asked: &mpsc::Receiver<Job>) {
    let pdf = match fs::read(file) {
        Ok(bytes) => catch_unwind(AssertUnwindSafe(|| Pdf::new(bytes))).ok().and_then(Result::ok),
        Err(cause) => {
            eprintln!("keating: {} is not readable: {cause}", file.display());
            None
        }
    };
    let Some(pdf) = pdf else { return };
    let settings = InterpreterSettings::default();
    let mut waiting = Vec::new();
    let mut cache = RenderCache::new();
    let mut count = 0;
    loop {
        if waiting.is_empty() {
            let Ok(job) = asked.recv() else { return };
            waiting.push(job);
        }
        waiting.extend(asked.try_iter());
        // What was asked for last is what the learner looks at now.
        let Some(job) = waiting.pop().filter(|job| !job.answer.is_closed()) else { continue };
        let page = job.cut.page.checked_sub(1).and_then(|at| pdf.pages().get(at));
        // A broken file must not take Keating down with it.
        let drawn = page.and_then(|page| {
            catch_unwind(AssertUnwindSafe(|| draw(page, &cache, &settings, &job.cut))).unwrap_or_else(|_| {
                count = REMEMBERS;
                None
            })
        });
        _ = job.answer.send(drawn);
        count += 1;
        if count > REMEMBERS {
            (cache, count) = (RenderCache::new(), 0);
        }
    }
}

fn draw<'a>(page: &'a Page<'a>, cache: &RenderCache<'a>, settings: &InterpreterSettings, cut: &Cut) -> Option<Drawn> {
    let [left, top, width, height] = cut.area;
    let longest = width.max(height);
    if width < 1.0 || height < 1.0 || !longest.is_finite() {
        return None;
    }
    let scale = cut.scale.min(LARGEST / longest);
    let (wide, high) = (pixels(width * scale), pixels(height * scale));
    let (across, down) = page.render_dimensions();
    let upright = upright(cut.turned, f64::from(across), f64::from(down));
    let transform = Affine::scale(f64::from(scale))
        * Affine::translate((-f64::from(left), -f64::from(top)))
        * upright
        * page.initial_transform(true).to_kurbo();
    let mut context = RenderContext::new(wide, high);
    render_into(page, cache, settings, &RenderSettings::default(), &mut context, transform);
    context.flush();
    let mut sheet = Pixmap::new(wide, high);
    let ground = RasterizerSettings { target_init: TargetInit::Clear(WHITE), ..Default::default() };
    context.render_with(&mut sheet, &mut Resources::default(), ground);

    let (stride, rows) = (usize::from(wide), usize::from(high));
    let mut bytes = sheet.data_as_u8_slice().to_vec();
    let kept = if cut.trims { inked(&bytes, stride, rows, scale) } else { None };
    let [x, y, w, h] = kept.unwrap_or([0, 0, stride, rows]);
    if kept.is_some() {
        bytes =
            (y..y + h).flat_map(|row| &bytes[(row * stride + x) * 4..(row * stride + x + w) * 4]).copied().collect();
    }
    for pixel in bytes.as_chunks_mut::<4>().0 {
        match cut.ink {
            Some([red, green, blue]) => {
                let light = (u32::from(pixel[0]) * 54 + u32::from(pixel[1]) * 183 + u32::from(pixel[2]) * 19) >> 8;
                pixel.copy_from_slice(&[blue, green, red, 255 - light.min(255) as u8]);
            }
            // The window takes blue first.
            None => pixel.swap(0, 2),
        }
    }
    let size = bytes.len();
    let picture = RgbaImage::from_raw(w as u32, h as u32, bytes)?;
    Some(Drawn {
        image: Arc::new(RenderImage::new([Frame::new(picture)])),
        area: [left + x as f32 / scale, top + y as f32 / scale, w as f32 / scale, h as f32 / scale],
        bytes: size,
    })
}

fn pixels(length: f32) -> u16 {
    length.round().clamp(1.0, LARGEST) as u16
}

/// Turns a printed page so that it can be read. `across` and `down` are its size as it is printed.
fn upright(turned: u16, across: f64, down: f64) -> Affine {
    match turned {
        90 => Affine::new([0.0, 1.0, -1.0, 0.0, down, 0.0]),
        180 => Affine::new([-1.0, 0.0, 0.0, -1.0, across, down]),
        270 => Affine::new([0.0, -1.0, 1.0, 0.0, 0.0, across]),
        _ => Affine::IDENTITY,
    }
}

/// The part of a picture that is not blank, with a margin around it. `point` is one point of the page in pixels.
fn inked(bytes: &[u8], width: usize, height: usize, point: f32) -> Option<[usize; 4]> {
    let is_inked = |x: usize, y: usize| {
        let at = (y * width + x) * 4;
        bytes[at..at + 3].iter().any(|part| *part <= BLANK)
    };
    let rows: Vec<_> = (0..height).map(|y| (0..width).any(|x| is_inked(x, y))).collect();
    let (top, bottom) = kept(&rows, point)?;
    let columns: Vec<_> = (0..width).map(|x| (top..bottom).any(|y| is_inked(x, y))).collect();
    let (left, right) = kept(&columns, point)?;
    let margin = (MARGIN * point).round() as usize;
    // Where something was cut away the margin must not bring it back.
    let (x, y) = (left.saturating_sub(margin), top.saturating_sub(margin));
    let (x, y) = (x.max(sliver(columns.iter(), point)), y.max(sliver(rows.iter(), point)));
    let right = (right + margin).min(width - sliver(columns.iter().rev(), point));
    let bottom = (bottom + margin).min(height - sliver(rows.iter().rev(), point));
    Some([x, y, right - x, bottom - y])
}

/// The first line with ink and the one after the last, without what does not belong to the picture.
fn kept(lines: &[bool], point: f32) -> Option<(usize, usize)> {
    let (begin, end) = (sliver(lines.iter(), point), lines.len() - sliver(lines.iter().rev(), point));
    let inside = lines.get(begin..end)?;
    let first = inside.iter().position(|is_inked| *is_inked)?;
    let last = inside.iter().rposition(|is_inked| *is_inked)?;
    Some((begin + first, begin + last + 1))
}

/// How many lines at an edge hold only the rest of letters that stand beside the picture: they are cut by the edge, and
/// blank paper parts them from the picture.
fn sliver<'a>(lines: impl Iterator<Item = &'a bool> + Clone, point: f32) -> usize {
    let cut = lines.clone().take_while(|is_inked| **is_inked).count();
    let blank = lines.skip(cut).take_while(|is_inked| !**is_inked).count();
    if cut as f32 <= SLIVER * point && blank as f32 >= APART * point { cut } else { 0 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hayro::kurbo::Point;

    #[test]
    fn a_page_on_its_side_is_turned_to_be_read() {
        // Printed 600 wide and 800 high. Turned a quarter clockwise its lower left corner is the upper left one.
        let turned = upright(90, 600.0, 800.0);
        assert_eq!(turned * Point::new(0.0, 800.0), Point::new(0.0, 0.0));
        assert_eq!(turned * Point::new(0.0, 0.0), Point::new(800.0, 0.0));
        assert_eq!(upright(270, 600.0, 800.0) * Point::new(600.0, 0.0), Point::new(0.0, 0.0));
        assert_eq!(upright(180, 600.0, 800.0) * Point::new(600.0, 800.0), Point::new(0.0, 0.0));
    }

    #[test]
    fn blank_paper_around_a_picture_is_left_out() {
        let mut sheet = vec![255; 10 * 8 * 4];
        sheet[(3 * 10 + 4) * 4] = 0;
        sheet[(5 * 10 + 6) * 4] = 0;
        assert_eq!(inked(&sheet, 10, 8, 0.25), Some([3, 2, 5, 5]));
        assert_eq!(inked(&[255; 4 * 4], 2, 2, 1.0), None);
    }

    #[test]
    fn letters_that_an_edge_cut_through_are_no_part_of_a_picture() {
        let lines = |marks: &str| marks.chars().map(|mark| mark == '#').collect::<Vec<_>>();
        assert_eq!(kept(&lines("##......####.##..."), 1.0), Some((8, 15)));
        // A frame around the picture reaches the edge, and nothing parts it from the rest.
        assert_eq!(kept(&lines("#.####"), 1.0), Some((0, 6)));
        // What is as wide as a line of letters was not cut.
        assert_eq!(kept(&lines("########.....###."), 1.0), Some((0, 16)));
    }

    #[test]
    fn a_file_that_is_no_pdf_draws_nothing() {
        let cut = Cut { page: 1, area: [0.0, 0.0, 10.0, 10.0], turned: 0, scale: 1.0, trims: false, ink: None };
        let printer = Printer::new(PathBuf::from("/nowhere/paper.pdf"));
        assert!(printer.draw(cut).blocking_recv().ok().flatten().is_none());
    }
}
