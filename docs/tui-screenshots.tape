# Current TUI documentation screenshots, captured from the real source host.
# Initial capture reference: 2026-10-01 UTC; Keating 4.0.7;
# HEAD ca81830b7ead66aae4b4e37a52aef35c6c31c96b; VHS 0.12.1.
# Current per-run dates, revision and image hashes are written to
# scripts/docs-site/assets/screenshots/captures.json by keating:docs-screenshots.
# These screenshots show the production TUI against deterministic demo replies,
# not a live hosted model. Re-run from the repository root. This exercises the current `keating tui` source host
# in an isolated project with a deterministic, loopback-only OpenAI-compatible model.
# The fixture makes the capture repeatable without reading operator credentials.

Output .keating/tmp/tui-screenshots.mp4

Require bun
Require curl
Require sed

Set Shell "bash"
Set FontSize 18
Set Width 1440
Set Height 900
Set Padding 28
Set Framerate 25
Set TypingSpeed 28ms
Set Theme "Catppuccin Mocha"

# Keep transient sessions out of the repository and never show a home path.
# Plumbing stays hidden; on camera only plain `keating` commands are typed.
Hide
Set TypingSpeed 1ms
Type "KEATING_CAPTURE_REPO=$PWD; KEATING_CAPTURE_TMP=$(mktemp -d); KEATING_DEMO_PORT=$((49152 + RANDOM % 10000)); mkdir -p $KEATING_CAPTURE_TMP/.keating/pi-config; sed s/58173/$KEATING_DEMO_PORT/ $KEATING_CAPTURE_REPO/docs/fixtures/tui-demo-models.json >$KEATING_CAPTURE_TMP/.keating/pi-config/models.json; cp $KEATING_CAPTURE_REPO/docs/fixtures/tui-demo-auth.json $KEATING_CAPTURE_TMP/.keating/pi-config/auth.json; cp $KEATING_CAPTURE_REPO/docs/fixtures/tui-demo-config.json $KEATING_CAPTURE_TMP/keating.config.json; bun $KEATING_CAPTURE_REPO/scripts/tui-demo-provider.mjs $KEATING_DEMO_PORT >$KEATING_CAPTURE_TMP/provider.log 2>&1 & KEATING_DEMO_PID=$!; KEATING_DEMO_READY=; for attempt in 1 2 3 4 5 6 7 8 9 10; do kill -0 $KEATING_DEMO_PID 2>/dev/null || break; if curl -fsS http://127.0.0.1:$KEATING_DEMO_PORT/health >/dev/null; then KEATING_DEMO_READY=1; break; fi; sleep 0.1; done; test $KEATING_DEMO_READY = 1 || { cat $KEATING_CAPTURE_TMP/provider.log; exit 1; }; trap 'kill $KEATING_DEMO_PID 2>/dev/null || true; wait $KEATING_DEMO_PID 2>/dev/null || true; case $KEATING_CAPTURE_TMP in /tmp/tmp.*) rm -rf -- $KEATING_CAPTURE_TMP;; esac' EXIT; cd $KEATING_CAPTURE_TMP; keating() { bun $KEATING_CAPTURE_REPO/src/cli/main.ts $@; }; clear"
Enter
Sleep 1s
Show
Set TypingSpeed 28ms

# Starting with a question shows the opening, then the question, the signal on
# the composer's frame and the streaming answer.
Type "keating tui 'In three sentences, explain why proof by contradiction works.'"
Enter
Sleep 8s

Screenshot scripts/docs-site/assets/screenshots/current-tui-conversation.png

# Open the side panel. Opening it moves the keyboard to its actions, so the
# selection is visible without a mouse-only demo.
Ctrl+B
Sleep 2s

# The actions start on Commands. Move to Model and open the picker: one list by
# provider, with the provider and the model in use first.
Down 2
Sleep 1s
Enter
Sleep 3s

# Look at the next row for a moment, then keep the current model so the capture
# does not silently alter the operator's choice.
Down
Sleep 2s
Screenshot scripts/docs-site/assets/screenshots/current-tui-model-picker.png
Up
Enter
Sleep 2s
Escape

# A follow-up adds another question and answer and shows the signal again, with
# the model still named in the header.
Type "Give me one tiny numerical example."
Enter
Sleep 8s

# Open the session browser, choose the open session, and clone its whole branch:
# the third thing that can be done with it.
Ctrl+S
Sleep 2s
Enter
Sleep 2s
Down 2
Sleep 1s
Enter
Sleep 4s

# Tab past the transcript and the actions to the session tree, and highlight the
# fork. The tree uses opaque session values, so no absolute session path is ever
# painted.
Tab
Tab
Tab
Sleep 2s
Down
Sleep 3s
Screenshot scripts/docs-site/assets/screenshots/current-tui-session-tree.png
Escape

Ctrl+C
Sleep 1s
Hide
Set TypingSpeed 1ms
Type "kill $KEATING_DEMO_PID 2>/dev/null || true"
Enter
Type "wait $KEATING_DEMO_PID 2>/dev/null || true; cd /; case $KEATING_CAPTURE_TMP in /tmp/tmp.*) rm -rf -- $KEATING_CAPTURE_TMP;; esac; trap - EXIT"
Enter
