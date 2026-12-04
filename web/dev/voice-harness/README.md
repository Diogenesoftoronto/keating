# Live voice harness (development only)

Mounts the real `useLiveSession` and `LiveConversation` in a bare page, with a
scripted GPT Live gateway served by the dev server. No network, no paid session.
Nothing in a build imports this directory.

```sh
export VITE_NOTORGANIC_ENABLED=true \
  VITE_NOTORGANIC_PUBLIC_ISSUER=https://notorganic.invalid \
  VITE_NOTORGANIC_AUTHORIZATION_URL=https://notorganic.invalid/authorize
bunx vite --config dev/voice-harness/vite.config.ts   # VOICE_PORT, default 5199
node dev/voice-harness/check.mjs                      # needs playwright + chromium
```

By hand, in any browser: open `http://localhost:5199/dev/voice-harness/index.html`
and listen. A tone should play where Keating's reply would. `?autostart=1` opens
the session with no click.

`tavus.html` mounts the video surface with a local stand-in for the Daily SDK.

What this cannot show: a real provider, a real model, or whether a person hears
it through their own output device.
