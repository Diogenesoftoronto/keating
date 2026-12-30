#!/usr/bin/env python3
"""Record the terminal UI from a scenario, without VHS.

    python3 scripts/tui-capture.py SCENARIO.json [more.json ...] --out DIR

Each scenario runs `keating tui` from source under a pseudo-terminal, in a
throwaway project wired to the loopback demo provider
(`scripts/tui-demo-provider.mjs`), so nothing reads an operator's credentials
or reaches a hosted model. The recording (`<name>.cast.json`) keeps every byte
the TUI wrote with its time, plus the named marks to photograph, and a plain
text copy of each marked screen lands beside it for quick reading.
`scripts/tui-render.mjs` turns recordings into PNGs with xterm.js.

A scenario is JSON:

    {
      "name": "home-120x40",
      "size": [120, 40],
      "env": {"KEATING_THEME": "light"},
      "prompt": "Optional first message",
      "onboarded": true,
      "project": "jotter", "copy": "path/to/a/repository",   the folder it runs in, and what is in it
      "files": {".keating/state/learner.json": {...}},   "{project}" in a string is its path
      "steps": [
        {"until": "Ask Keating"},          wait for text on screen
        {"strip": "intro", "frames": 8, "every": 0.12},
        {"type": "What is Raft?"}, {"key": "enter"},
        {"paste": "Two lines\\nat once"},
        {"settle": 0.8},                   wait for the output to go quiet
        {"mark": "answer"}
      ]
    }

Only the standard library is used. The screen model below covers what OpenTUI
emits (absolute cursor moves, SGR, erases); it is for finding text and drawing
stills, not a general terminal.
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import pty
import re
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import termios
import time
import unicodedata
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent

KEYS = {
    "enter": "\r",
    "return": "\r",
    "tab": "\t",
    "shift+tab": "\x1b[Z",
    "escape": "\x1b",
    "space": " ",
    "backspace": "\x7f",
    "up": "\x1b[A",
    "down": "\x1b[B",
    "right": "\x1b[C",
    "left": "\x1b[D",
    "home": "\x1b[H",
    "end": "\x1b[F",
    "pageup": "\x1b[5~",
    "pagedown": "\x1b[6~",
}

CSI = re.compile(r"\x1b\[([?>=<!]*)([0-9;:]*)([ -/]*)([@-~])")
OSC = re.compile(r"\x1b[\]P_^X](.*?)(?:\x07|\x1b\\)", re.S)


class Screen:
    """A grid of `(text, foreground, background, attributes)` cells."""

    def __init__(self, cols: int, rows: int):
        self.cols, self.rows = cols, rows
        self.pending = ""
        self.replies: list[str] = []
        self.cursor_visible = True
        self.mid_frame = False
        self.reset()

    def reset(self) -> None:
        self.pen: tuple = (None, None, frozenset())
        self.x = self.y = 0
        self.saved = (0, 0)
        self.grid = [self.blank_row() for _ in range(self.rows)]

    def blank(self):
        return (" ", None, self.pen[1], frozenset())

    def blank_row(self):
        return [self.blank() for _ in range(self.cols)]

    def resize(self, cols: int, rows: int) -> None:
        self.cols, self.rows = cols, rows
        self.reset()

    def text(self) -> str:
        return "\n".join("".join(cell[0] for cell in row).rstrip() for row in self.grid)

    def feed(self, data: str) -> None:
        data = self.pending + data
        self.pending = ""
        index = 0
        while index < len(data):
            char = data[index]
            if char == "\x1b":
                match = CSI.match(data, index)
                if match:
                    self.control(*match.groups())
                    index = match.end()
                    continue
                following = data[index + 1 : index + 2]
                if following and following in "]P_^X":
                    match = OSC.match(data, index)
                    if not match:
                        self.pending = data[index:]
                        return
                    self.string(following, match.group(1))
                    index = match.end()
                    continue
                if following == "7":
                    self.saved = (self.x, self.y)
                elif following == "8":
                    self.x, self.y = self.saved
                elif following in ("", "["):
                    self.pending = data[index:]
                    return
                index += 3 if following and following in "()*+#% " else 2
                continue
            if char == "\r":
                self.x = 0
            elif char == "\n":
                self.line_feed()
            elif char == "\b":
                self.x = max(0, self.x - 1)
            elif char == "\t":
                self.x = min(self.cols - 1, (self.x // 8 + 1) * 8)
            elif char >= " " and char != "\x7f":
                self.put(char)
            index += 1

    def put(self, char: str) -> None:
        if unicodedata.combining(char) or char in "‍︎️":
            x = max(0, self.x - 1)
            text, *rest = self.grid[self.y][x]
            self.grid[self.y][x] = (text + char, *rest)
            return
        width = 2 if unicodedata.east_asian_width(char) in "WF" else 1
        if self.x + width > self.cols:
            self.x = 0
            self.line_feed()
        self.grid[self.y][self.x] = (char, *self.pen)
        if width == 2 and self.x + 1 < self.cols:
            self.grid[self.y][self.x + 1] = ("", *self.pen)
        self.x += width

    def line_feed(self) -> None:
        if self.y == self.rows - 1:
            self.grid.pop(0)
            self.grid.append(self.blank_row())
        else:
            self.y += 1

    def string(self, kind: str, body: str) -> None:
        if kind == "]" and body in ("10;?", "11;?"):
            self.replies.append(f"\x1b]{body[:2]};rgb:{'dcdc/efef/e0e0' if body[:2] == '10' else '0c0c/1515/1010'}\x1b\\")

    def control(self, prefix: str, body: str, middle: str, final: str) -> None:
        numbers = [int(part) if part else 0 for part in re.split("[;:]", body)] if body else []
        first = numbers[0] if numbers else 0
        step = max(1, first)
        if final == "m" and not prefix:
            self.sgr(numbers or [0])
        elif final in "Hf":
            self.y = min(self.rows - 1, max(0, first - 1))
            self.x = min(self.cols - 1, max(0, (numbers[1] if len(numbers) > 1 else 1) - 1))
        elif final == "A":
            self.y = max(0, self.y - step)
        elif final == "B":
            self.y = min(self.rows - 1, self.y + step)
        elif final == "C":
            self.x = min(self.cols - 1, self.x + step)
        elif final == "D":
            self.x = max(0, self.x - step)
        elif final == "G":
            self.x = min(self.cols - 1, step - 1)
        elif final == "d":
            self.y = min(self.rows - 1, step - 1)
        elif final == "J":
            if first in (2, 3):
                self.grid = [self.blank_row() for _ in range(self.rows)]
            else:
                self.erase(self.y, self.x, self.cols)
                for row in range(self.y + 1, self.rows):
                    self.erase(row, 0, self.cols)
        elif final == "K":
            self.erase(self.y, 0 if first else self.x, self.x + 1 if first == 1 else self.cols)
        elif final == "X":
            self.erase(self.y, self.x, min(self.cols, self.x + step))
        elif final == "b":
            previous = self.grid[self.y][max(0, self.x - 1)][0]
            for _ in range(step):
                self.put(previous)
        elif final in "hl" and prefix == "?":
            if 1049 in numbers:
                self.reset()
            if 25 in numbers:
                self.cursor_visible = final == "h"
            if 2026 in numbers:
                self.mid_frame = final == "h"
        elif final == "n" and first == 6:
            self.replies.append(f"\x1b[{self.y + 1};{self.x + 1}R")
        elif final == "c" and not prefix:
            self.replies.append("\x1b[?1;2c")
        elif final == "p" and middle == "$":
            self.replies.append(f"\x1b[?{first};{2 if first in (1004, 2004, 2026) else 0}$y")

    def erase(self, row: int, start: int, end: int) -> None:
        for x in range(start, end):
            self.grid[row][x] = self.blank()

    def sgr(self, numbers: list[int]) -> None:
        fg, bg, attributes = self.pen
        marks = set(attributes)
        names = {1: "bold", 2: "dim", 3: "italic", 4: "underline", 7: "inverse", 9: "strike"}
        index = 0
        while index < len(numbers):
            code = numbers[index]
            if code == 0:
                fg, bg, marks = None, None, set()
            elif code in names:
                marks.add(names[code])
            elif code == 22:
                marks -= {"bold", "dim"}
            elif code in (23, 24, 27, 29):
                marks.discard(names[code - 20])
            elif code in (38, 48):
                if numbers[index + 1 : index + 2] == [2]:
                    colour = tuple(numbers[index + 2 : index + 5])
                    index += 4
                else:
                    colour = numbers[index + 2]
                    index += 2
                if code == 38:
                    fg = colour
                else:
                    bg = colour
            elif code == 39:
                fg = None
            elif code == 49:
                bg = None
            elif 30 <= code <= 37 or 90 <= code <= 97:
                fg = code - 30 if code < 40 else code - 82
            elif 40 <= code <= 47 or 100 <= code <= 107:
                bg = code - 40 if code < 50 else code - 92
            index += 1
        self.pen = (fg, bg, frozenset(marks))


class Session:
    """One TUI process on a pseudo-terminal, with everything it wrote."""

    def __init__(self, command: list[str], cwd: Path, env: dict[str, str], cols: int, rows: int):
        self.screen = Screen(cols, rows)
        self.chunks: list[list] = []
        self.marks: list[dict] = []
        self.exited = False
        self.decoder = b""
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.chdir(cwd)
            # The size must be right before the child first asks for it.
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
            os.execvpe(command[0], command, env)
        self.started = time.monotonic()

    def pump(self, seconds: float) -> bool:
        """Read for up to `seconds`; true when anything arrived."""
        ready, _, _ = select.select([self.fd], [], [], max(0, seconds))
        if not ready:
            return False
        try:
            data = os.read(self.fd, 1 << 16)
        except OSError:
            data = b""
        if not data:
            self.exited = True
            return False
        raw = self.decoder + data
        for cut in range(4):
            try:
                text = raw[: len(raw) - cut].decode()
                self.decoder = raw[len(raw) - cut :]
                break
            except UnicodeDecodeError:
                continue
        else:
            text, self.decoder = raw.decode(errors="replace"), b""
        self.chunks.append([round(time.monotonic() - self.started, 4), text])
        self.screen.feed(text)
        for reply in self.screen.replies:
            os.write(self.fd, reply.encode())
        self.screen.replies.clear()
        return True

    def run_for(self, seconds: float) -> None:
        end = time.monotonic() + seconds
        while not self.exited and (left := end - time.monotonic()) > 0:
            self.pump(left)

    def wait(self, ready, timeout: float, label: str) -> None:
        end = time.monotonic() + timeout
        while not ready():
            if self.exited or time.monotonic() > end:
                reason = "the TUI exited" if self.exited else f"timed out after {timeout:g}s"
                raise RuntimeError(f"{reason} waiting for {label}\n{self.screen.text()}")
            self.pump(0.1)

    def settle(self, quiet: float, timeout: float) -> None:
        end = time.monotonic() + timeout
        last = time.monotonic()
        while not self.exited and time.monotonic() - last < quiet and time.monotonic() < end:
            if self.pump(0.05):
                last = time.monotonic()

    def write(self, text: str) -> None:
        os.write(self.fd, text.encode())

    def mark(self, name: str) -> None:
        # A terminal shows whole frames, so a photograph waits for the one being written.
        end = time.monotonic() + 0.5
        while self.screen.mid_frame and not self.exited and time.monotonic() < end:
            self.pump(0.05)
        self.marks.append({
            "name": name,
            "time": round(time.monotonic() - self.started, 4),
            "chunk": len(self.chunks),
            "size": [self.screen.cols, self.screen.rows],
            "text": self.screen.text(),
        })

    def resize(self, cols: int, rows: int) -> None:
        self.chunks.append([round(time.monotonic() - self.started, 4), "", [cols, rows]])
        self.screen.resize(cols, rows)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        os.kill(self.pid, signal.SIGWINCH)

    def close(self) -> None:
        for sign in (signal.SIGINT, signal.SIGTERM, signal.SIGKILL):
            try:
                os.kill(self.pid, sign)
            except ProcessLookupError:
                break
            end = time.monotonic() + 3
            while time.monotonic() < end:
                if os.waitpid(self.pid, os.WNOHANG)[0]:
                    os.close(self.fd)
                    return
                if not self.exited:
                    self.pump(0.1)
                else:
                    time.sleep(0.05)
        os.close(self.fd)


def key_bytes(name: str) -> str:
    if name in KEYS:
        return KEYS[name]
    if name.startswith("ctrl+") and len(name) == 6:
        return chr(ord(name[5].upper()) & 0x1F)
    if len(name) == 1:
        return name
    raise ValueError(f"unknown key {name!r}")


def play(session: Session, steps: list[dict]) -> None:
    for step in steps:
        timeout = float(step.get("timeout", 60))
        if "until" in step:
            session.wait(lambda: step["until"] in session.screen.text(), timeout, repr(step["until"]))
        elif "gone" in step:
            session.wait(lambda: step["gone"] not in session.screen.text(), timeout, f"{step['gone']!r} to go")
        elif "wait" in step:
            session.run_for(float(step["wait"]))
        elif "settle" in step:
            session.settle(float(step["settle"]), timeout)
        elif "type" in step:
            for char in step["type"]:
                session.write(char)
                session.run_for(float(step.get("delay", 0.02)))
        elif "paste" in step:
            session.write(f"\x1b[200~{step['paste']}\x1b[201~")
            session.run_for(float(step.get("delay", 0.15)))
        elif "key" in step or "keys" in step:
            for name in step.get("keys") or [step["key"]]:
                session.write(key_bytes(name))
                session.run_for(float(step.get("delay", 0.15)))
        elif "mark" in step:
            session.mark(step["mark"])
        elif "strip" in step:
            for index in range(int(step["frames"])):
                session.mark(f"{step['strip']}-{index:02d}")
                session.run_for(float(step["every"]))
        elif "resize" in step:
            session.resize(*step["resize"])
        else:
            raise ValueError(f"unknown step {step}")


def relay(socket_path: str, entry: str, *arguments: str) -> int:
    """Stand in for `pi-pty-relay.js` where node-pty has no native build.

    The TUI starts its relay with `KEATING_NODE_BINARY`, so a wrapper there can
    answer the same socket contract with Python's own pseudo-terminal.
    """
    link = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    link.connect(socket_path)
    pid, fd = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 160, 0, 0))
        os.execvp("node", ["node", entry, *arguments])
    # One hangup, as node-pty sends it: Pi saves the session on the first and dies of a second.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    watched = [link, fd]
    try:
        while True:
            for ready in select.select(watched, [], [])[0]:
                if ready is link:
                    data = link.recv(1 << 16)
                    if not data:
                        watched.remove(link)
                        os.kill(pid, signal.SIGHUP)
                    while data:
                        data = data[os.write(fd, data):]
                else:
                    try:
                        data = os.read(fd, 1 << 16)
                    except OSError:
                        return 0
                    if link in watched:
                        link.sendall(data)
    finally:
        link.close()


def relay_binary(directory: Path) -> str | None:
    if (REPO / "node_modules" / "node-pty" / "build" / "Release" / "pty.node").exists():
        return None
    wrapper = directory / "relay"
    # argv[1] is the built relay script this process replaces.
    wrapper.write_text(f'#!/bin/sh\nshift\nexec "{sys.executable}" "{Path(__file__).resolve()}" --relay "$@"\n')
    wrapper.chmod(0o755)
    return str(wrapper)


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value if isinstance(value, str) else json.dumps(value, indent=2))


def prepare_project(root: Path, scenario: dict, port: int) -> None:
    if "copy" in scenario:
        shutil.copytree(scenario["copy"], root, dirs_exist_ok=True)
    fixtures = REPO / "docs" / "fixtures"
    if scenario.get("provider", True):
        config = root / ".keating" / "pi-config"
        config.mkdir(parents=True)
        config.joinpath("models.json").write_text(
            fixtures.joinpath("tui-demo-models.json").read_text().replace("58173", str(port)))
        shutil.copy(fixtures / "tui-demo-auth.json", config / "auth.json")
        shutil.copy(fixtures / "tui-demo-config.json", root / "keating.config.json")
    if scenario.get("onboarded", True):
        version = json.loads(REPO.joinpath("package.json").read_text())["version"]
        write_json(root / ".keating" / "state" / "tui-onboarding.json",
                   {"schemaVersion": 1, "lastSeenVersion": version, "completedAt": "2026-12-25T09:00:00.000Z"})
    for path, value in scenario.get("files", {}).items():
        write_json(root / path, value.replace("{project}", str(root)) if isinstance(value, str) else value)


def record(scenario: dict, out: Path) -> Path:
    cols, rows = scenario.get("size", [120, 40])
    base = Path(tempfile.mkdtemp(prefix="keating-tui-"))
    # In the home directory, so that the header says "~/study" and not where the scratch space is.
    root = base / "home" / scenario.get("project", "study")
    root.mkdir(parents=True)
    port = free_port()
    prepare_project(root, scenario, port)
    provider = subprocess.Popen(["bun", str(REPO / "scripts" / "tui-demo-provider.mjs"), str(port)],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    env = {
        "HOME": str(base / "home"),
        "PATH": os.environ["PATH"],
        "LANG": "en_US.UTF-8",
        "TERM": "xterm-256color",
        "COLORTERM": "truecolor",
        "PI_CODING_AGENT_DIR": str(base / "pi"),
        "KEATING_NODE_BINARY": relay_binary(base),
        **scenario.get("env", {}),
    }
    env = {name: value for name, value in env.items() if value is not None}
    session = None
    failure = None
    try:
        for _ in range(200):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1).read()
                break
            except OSError:
                time.sleep(0.1)
        command = ["bun", str(REPO / "src" / "cli" / "main.ts"), "tui"]
        if scenario.get("prompt"):
            command.append(scenario["prompt"])
        session = Session(scenario.get("command", command), root, env, cols, rows)
        try:
            play(session, scenario["steps"])
        except RuntimeError as error:
            failure = error
            session.mark("failure")
    finally:
        if session:
            session.close()
        provider.terminate()
        provider.wait()
        shutil.rmtree(base, ignore_errors=True)
    out.mkdir(parents=True, exist_ok=True)
    cast = out / f"{scenario['name']}.cast.json"
    cast.write_text(json.dumps({"name": scenario["name"], "size": [cols, rows],
                                "chunks": session.chunks, "marks": session.marks}, ensure_ascii=False))
    for mark in session.marks:
        out.joinpath(f"{scenario['name']}.{mark['name']}.txt").write_text(mark["text"] + "\n")
    if failure:
        raise RuntimeError(f"{scenario['name']}: {failure}")
    return cast


def main() -> int:
    if sys.argv[1:2] == ["--relay"]:
        return relay(*sys.argv[2:])
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("scenarios", nargs="+", type=Path)
    parser.add_argument("--out", type=Path, default=REPO / ".keating" / "tui" / "captures")
    options = parser.parse_args()
    failed = 0
    for path in options.scenarios:
        loaded = json.loads(path.read_text())
        for scenario in loaded if isinstance(loaded, list) else [loaded]:
            try:
                print(record(scenario, options.out), flush=True)
            except RuntimeError as error:
                failed += 1
                print(f"FAILED {error}", file=sys.stderr, flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
