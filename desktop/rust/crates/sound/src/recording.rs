//! The recorded half of the palette: the files of the web app, which travel inside the program, and where each begins to
//! be heard.

use std::io::Cursor;

use symphonia::core::{
    codecs::audio::AudioDecoderOptions,
    errors::Error,
    formats::{FormatOptions, TrackType, probe::Hint},
    io::MediaSourceStream,
    meta::MetadataOptions,
};

use crate::catalogue::CATALOGUE;

macro_rules! files {
    ($($name:literal)*) => {
        &[$(($name, include_bytes!(concat!("../../../../../web/public/sounds/", $name, ".mp3")).as_slice())),*]
    };
}

/// Every file, by its name in `web/public/sounds`.
static FILES: &[(&str, &[u8])] = files!["attach-1" "attach-2" "bell" "brass-1" "brass-2" "brass-3" "brush-1" "brush-2"
    "card-1" "card-2" "card-3" "chalk-1" "chalk-2" "chalk-3" "clock-1" "clock-2" "crate-1" "crate-2" "detach" "finale"
    "flutter-1" "flutter-2" "flutter-3" "glass" "jot-1" "jot-2" "key-1" "key-2" "key-3" "knock-1" "knock-2" "lock"
    "mallet" "match-1" "match-2" "match-3" "page-1" "page-2" "puff-1" "puff-2" "puff-3" "rip-1" "rip-2" "rip-3"
    "roller-1" "roller-2" "roller-3" "setdown-1" "setdown-2" "spark-1" "spark-2" "spark-3" "stamp-1" "stamp-2" "tape"
    "tick-1" "tick-2" "tick-3" "win"];

/// One take of a recording, read and ready.
#[derive(Debug, Default)]
pub struct Take {
    pub samples: Vec<f32>,
    pub rate: f32,
    /// Where it is joined, in samples.
    pub onset: usize,
}

/// The names of the takes of a recording.
pub fn takes(recording: &str) -> Vec<String> {
    match CATALOGUE.recordings.get(recording) {
        Some(1) => vec![recording.to_owned()],
        Some(count) => (1..=*count).map(|take| format!("{recording}-{take}")).collect(),
        None => Vec::new(),
    }
}

/// Reads one take. A name without a file gives a silent one.
pub fn read(name: &str) -> Take {
    let Some((_, bytes)) = FILES.iter().find(|(file, _)| *file == name) else { return Take::default() };
    let (samples, rate) = decode(bytes).unwrap_or_default();
    let onset = (onset(&samples, rate) * rate).round() as usize;
    Take { samples, rate, onset }
}

fn decode(bytes: &'static [u8]) -> Result<(Vec<f32>, f32), Error> {
    let stream = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let mut hint = Hint::new();
    hint.with_extension("mp3");
    let probe = symphonia::default::get_probe();
    let mut format = probe.probe(&hint, stream, FormatOptions::default(), MetadataOptions::default())?;
    let track = format.default_track(TrackType::Audio).ok_or(Error::Unsupported("no sound in it"))?;
    let id = track.id;
    let of = track.codec_params.as_ref().and_then(|of| of.audio()).ok_or(Error::Unsupported("no sound in it"))?;
    let mut decoder = symphonia::default::get_codecs().make_audio_decoder(of, &AudioDecoderOptions::default())?;
    let (mut samples, mut rate, mut packet_samples) = (Vec::new(), 0.0, Vec::new());
    while let Some(packet) = format.next_packet()? {
        if packet.track_id != id {
            continue;
        }
        let sound = decoder.decode(&packet)?;
        rate = sound.spec().rate() as f32;
        let channels = sound.spec().channels().count().max(1);
        packet_samples.resize(sound.samples_interleaved(), 0.0_f32);
        sound.copy_to_slice_interleaved(&mut packet_samples);
        samples.extend(packet_samples.chunks(channels).map(|frame| frame.iter().sum::<f32>() / channels as f32));
    }
    Ok((samples, rate))
}

/// One moment of a recording, in seconds. Over a longer one a rustle just too soft to hear adds up to something that
/// seems to be heard.
const MOMENT: f64 = 0.001;
/// A recording counts as begun once it is within 20 dB of its loudest moment. Softer than that, it is lost under anything
/// else in the room.
const HEARD: f64 = 0.1;
/// A recording joined in the middle fades in over this long, so the cut makes no click of its own. In seconds.
pub const FADE_IN: f32 = 0.003;

/// Where to start a recording so that it answers a press at once, in seconds. A card that is flicked rustles for up to a
/// quarter of a second before it slaps, far too softly to hear, and a click after a pause like that feels late.
pub fn onset(samples: &[f32], rate: f32) -> f32 {
    let moment = ((f64::from(rate) * MOMENT).round() as usize).max(1);
    let energy = |part: &[f32]| part.iter().map(|sample| f64::from(*sample).powi(2)).sum::<f64>();
    let energies: Vec<_> = samples.chunks_exact(moment).map(energy).collect();
    let loudest = energies.iter().copied().fold(0.0, f64::max);
    let begun = energies.iter().position(|energy| *energy >= loudest * HEARD * HEARD).unwrap_or(0);
    ((begun * moment) as f32 / rate.max(1.0) - FADE_IN).max(0.0)
}
