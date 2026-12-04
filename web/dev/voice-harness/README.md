# Live voice harness (development only)

Mounts the real `useLiveSession` and `LiveConversation` in a bare page, with a
scripted GPT Live gateway served by the dev server. No network, no paid session.
Nothing in a build imports this directory.

Browser checks, in a network namespace that has loopback and nothing else:

```sh
bun run panda                      # once, from web/
dev/voice-harness/run.sh           # needs playwright + chromium, unshare, ip
```

By hand, in any browser (no account, no network needed), from `web/`:

```sh
bun run panda
bunx vite --config dev/voice-harness/vite.config.ts   # VOICE_PORT, default 5199
```

Open `http://127.0.0.1:5199/dev/voice-harness/index.html`, press "Start a live
conversation" and allow the microphone. A tone plays where Keating's reply
would. The page seeds a fixture account itself. `?autostart=1` opens the session
with no click.

The dev config is separate from the app's: no proxy, service worker, analytics
or `.env`.

If a session never leaves "connecting" under the checks, the browser may not be
loading audio worklets. `VOICE_CAPTURE=script-processor` runs them on the app's
ScriptProcessor fallback and says so in the output.

`tavus.html` mounts the video surface with a local stand-in for the Daily SDK.

What this cannot show: a real provider, a real model, or whether a person hears
it through their own output device.
