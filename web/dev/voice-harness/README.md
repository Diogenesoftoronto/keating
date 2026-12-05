# Live voice harness (development only)

Mounts the real `useLiveSession` and `LiveConversation` in a bare page, with a
scripted GPT Live gateway served by the dev server. No network, no paid session.
Nothing in a build imports this directory.

Browser checks, in a namespace where nothing can leave the machine: loopback, a
dummy interface with no route (so the browser reports itself online), and all of
`/run` covered so no host service can be asked to reach out:

```sh
bun run panda                      # once, from web/
dev/voice-harness/run.sh           # needs playwright + chromium, unshare, ip
```

By hand (no account, no credits, no network), from `web/`:

```sh
bun run panda
dev/voice-harness/run.sh --manual
```

A Chromium window with a new, throwaway profile opens inside the same
namespace (only the sound and display sockets are put back), with the microphone already allowed. Press "Start a
live conversation": a tone plays where Keating's reply would. Close the window
to stop. Another browser cannot be used for this, since it cannot reach into the
namespace.

The pages refuse to run anywhere else: the dev config will not start while a
network is reachable, and the app's own dev server does not set the flag they
require. The dev config is separate from the app's: no proxy, service worker,
analytics or `.env`.

Each scenario prints the capture path that really ran. Some Chromium builds
never finish loading an audio worklet; the app then falls back to a
ScriptProcessor after 5 seconds, and that run says nothing about the worklet.
`VOICE_CAPTURE=script-processor` takes the fallback at once.

`tavus.html` mounts the video surface with a local stand-in for the Daily SDK.

What this cannot show: a real provider, a real model, or whether a person hears
it through their own output device.
