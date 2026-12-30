//! The way to the computer's speakers. One thread of its own makes the cues, opens the device when the first one sounds
//! and lets it sleep after a while of silence. A computer without a device stays silent, and nothing else changes.

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, RecvTimeoutError, SyncSender, TryRecvError, sync_channel},
    },
    time::{Duration, Instant},
};

use cpal::{
    BufferSize, FromSample, SampleFormat, SizedSample, Stream, StreamConfig, SupportedBufferSize,
    traits::{DeviceTrait as _, HostTrait as _, StreamTrait as _},
};
use keating_contracts::sound::SoundSettings;

use crate::{
    Options,
    mixer::{Mixer, Order, Voice},
    player::Player,
};

/// A cue that cannot start this soon stays silent: a sound that misses its moment is worse than none.
const LATE: Duration = Duration::from_millis(400);
const LATE_PREVIEW: Duration = Duration::from_secs(4);
/// After this much silence the device goes to sleep, so an idle app spends nothing on sound.
const SLEEP: Duration = Duration::from_secs(20);
/// A device that was not there is looked for again after this long.
const RETRY: Duration = Duration::from_secs(10);

#[derive(Debug)]
pub(crate) enum Command {
    Play(String, Options, Instant),
    Preview(String, Instant),
    Configure(SoundSettings),
    Hold(bool),
}

/// An open device.
struct Speaker {
    stream: Stream,
    orders: SyncSender<Order>,
    over: Receiver<Voice>,
    is_broken: Arc<AtomicBool>,
    is_awake: bool,
}

/// Follows the commands until the app is gone.
pub(crate) fn run(settings: SoundSettings, commands: &Receiver<Command>) {
    let started = Instant::now();
    let mut player = Player::new(settings, 48_000.0, random());
    let mut speaker: Option<Speaker> = None;
    let mut last = Instant::now();
    let mut failed: Option<Instant> = None;
    let mut is_warm = false;
    loop {
        // What nobody asked for yet is read while there is nothing else to do.
        let next = if speaker.is_some() && !is_warm {
            match commands.try_recv() {
                Ok(command) => Ok(command),
                Err(TryRecvError::Empty) => {
                    is_warm = !player.warm();
                    continue;
                }
                Err(TryRecvError::Disconnected) => return,
            }
        } else {
            let is_awake = speaker.as_ref().is_some_and(|speaker| speaker.is_awake);
            commands.recv_timeout(if is_awake { SLEEP } else { Duration::from_secs(3600) })
        };
        if let Some(speaker) = &speaker {
            // Their memory is given back here, not where every millisecond counts.
            speaker.over.try_iter().for_each(drop);
        }
        let command = match next {
            Ok(command) => command,
            Err(RecvTimeoutError::Timeout) => {
                if last.elapsed() >= SLEEP {
                    let slept = speaker.as_mut().is_none_or(Speaker::sleep);
                    if !slept {
                        speaker = None;
                    }
                }
                continue;
            }
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let now = started.elapsed().as_millis() as u64;
        let (is_cue, asked, patience) = match &command {
            Command::Play(_, _, asked) => (true, *asked, LATE),
            Command::Preview(_, asked) => (true, *asked, LATE_PREVIEW),
            _ => (false, last, LATE),
        };
        if is_cue && !player.is_quiet() {
            if speaker.as_ref().is_some_and(|speaker| speaker.is_broken.load(Ordering::Relaxed)) {
                speaker = None;
            }
            if speaker.is_none() && failed.is_none_or(|failed| failed.elapsed() > RETRY) {
                (speaker, failed) = match Speaker::open(&mut player) {
                    Some(speaker) => (Some(speaker), None),
                    None => (None, Some(Instant::now())),
                };
            }
            if speaker.as_mut().is_some_and(|speaker| !speaker.wake()) {
                speaker = None;
            }
        }
        let orders = match command {
            Command::Play(..) | Command::Preview(..) if speaker.is_none() || asked.elapsed() > patience => continue,
            Command::Play(id, options, _) => player.play(&id, options, now),
            Command::Preview(id, _) => player.preview(&id, now),
            Command::Configure(settings) => player.configure(settings),
            Command::Hold(is_held) => player.hold(is_held),
        };
        if let Some(speaker) = &speaker {
            last = Instant::now();
            speaker.send(orders);
        }
    }
}

/// A small generator is enough to choose between three takes.
fn random() -> crate::player::Random {
    let clock = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let mut state = clock.as_nanos() as u64 | 1;
    Box::new(move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 40) as f32 / (1_u64 << 24) as f32
    })
}

impl Speaker {
    /// Opens the device that the system plays on, as it is set there.
    fn open(player: &mut Player) -> Option<Self> {
        let device = cpal::default_host().default_output_device()?;
        let supported = device.default_output_config().ok()?;
        let mut config: StreamConfig = supported.config();
        // Soon enough to belong to a press, and long enough not to crackle on a busy computer.
        let wanted = config.sample_rate / 50;
        if let SupportedBufferSize::Range { min, max } = *supported.buffer_size() {
            config.buffer_size = BufferSize::Fixed(wanted.clamp(min, max.max(min)));
        }
        let usual = StreamConfig { buffer_size: BufferSize::Default, ..config };
        let format = supported.sample_format();
        let speaker = Self::with(&device, config, format).or_else(|| Self::with(&device, usual, format))?;
        player.set_rate(config.sample_rate as f32);
        speaker.send(player.settle());
        Some(speaker)
    }

    fn with(device: &cpal::Device, config: StreamConfig, format: SampleFormat) -> Option<Self> {
        match format {
            SampleFormat::F32 => Self::stream::<f32>(device, config),
            SampleFormat::F64 => Self::stream::<f64>(device, config),
            SampleFormat::I8 => Self::stream::<i8>(device, config),
            SampleFormat::I16 => Self::stream::<i16>(device, config),
            SampleFormat::I24 => Self::stream::<cpal::I24>(device, config),
            SampleFormat::I32 => Self::stream::<i32>(device, config),
            SampleFormat::U8 => Self::stream::<u8>(device, config),
            SampleFormat::U16 => Self::stream::<u16>(device, config),
            SampleFormat::U32 => Self::stream::<u32>(device, config),
            _ => None,
        }
    }

    fn stream<T: SizedSample + FromSample<f32>>(device: &cpal::Device, config: StreamConfig) -> Option<Self> {
        let (orders, receive) = sync_channel::<Order>(64);
        let (put_away, over) = sync_channel(64);
        let is_broken = Arc::new(AtomicBool::new(false));
        let mut mixer = Mixer::new(config.sample_rate as f32);
        let channels = usize::from(config.channels).max(1);
        let fill = move |out: &mut [T], _: &cpal::OutputCallbackInfo| {
            while let Ok(order) = receive.try_recv() {
                mixer.follow(order);
            }
            for frame in out.chunks_mut(channels) {
                let [left, right] = mixer.frame();
                let is_single = frame.len() == 1;
                for (channel, place) in frame.iter_mut().enumerate() {
                    *place = T::from_sample(match channel {
                        0 if is_single => (left + right) / 2.0,
                        0 => left,
                        1 => right,
                        _ => 0.0,
                    });
                }
            }
            for voice in mixer.over.drain(..) {
                put_away.try_send(voice).ok();
            }
        };
        let broken = is_broken.clone();
        let trouble = move |error: cpal::Error| {
            use cpal::ErrorKind::{DeviceChanged, RealtimeDenied, Xrun};
            if !matches!(error.kind(), DeviceChanged | RealtimeDenied | Xrun) {
                broken.store(true, Ordering::Relaxed);
            }
        };
        let stream = device.build_output_stream(config, fill, trouble, None).ok()?;
        stream.play().ok()?;
        Some(Self { stream, orders, over, is_broken, is_awake: true })
    }

    fn send(&self, orders: Vec<Order>) {
        for order in orders {
            // Full only when the device has stopped asking. Then nobody hears it anyway.
            self.orders.try_send(order).ok();
        }
    }

    fn wake(&mut self) -> bool {
        self.is_awake = self.is_awake || self.stream.play().is_ok();
        self.is_awake
    }

    /// False when it can only be closed.
    fn sleep(&mut self) -> bool {
        self.is_awake = false;
        self.stream.pause().is_ok()
    }
}
