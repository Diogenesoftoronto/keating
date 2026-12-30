import { spotlight, wear } from "./spotlight.js";
import { drawRails } from "./rails.js";
import { install as installAudio } from "./audio.js";
import { autoAimSpread } from "./aim.js";
import { install as installFeedback } from "./feedback.js";
import { install as installBullets } from "./bullets.js";
import { advanceBombFields, drawBombFields, interceptBombBullet, releaseBomb, resolveBombKind } from "./bombs.js";
import { createBossScenes } from "./boss-scenes.js";
import { flightTouchGestures } from "./touch-gestures.js";
import { install as installPatterns } from "./patterns.js";
import { RecessArt } from "./foes.js";
import { RecessFx } from "./fx.js";
import { RecessPatterns } from "./patterns.js";
import { answerTargetGate, drawTargetGate, hitTargetGate, startTargetGate, updateTargetGate } from "./targets.js";
import { drawHelpers, drawShots, fireWeapon, helperMagnetScale, pickDropWeapon, stepShot, updateHelpers, WEAPON_LABELS } from "./arsenal.js";
// Recess core: the loop, the player, collisions, the chat's words, gates, scoring.
// Owner: the coordinator. Other modules never edit this file; they read and write the game
// object G, listen to its events, and attach hooks. The contract is written down in lanes/API.md.
//
// Core decides WHAT happened and says so with G.emit(...). It draws and plays nothing for
// effect: feedback.js turns events into particles and shake, audio.js into sound, fx.js into
// the shader pass, patterns.js and bullets.js decide what enemies and bullets do.
export const Recess = (function () {
  "use strict";
  const A = RecessArt, PAL = A.PAL, TAU = A.TAU, MONO = A.MONO;
  const rnd = (a, b) => (b === undefined ? Math.random() * (a === undefined ? 1 : a) : a + Math.random() * (b - a));
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v), lerp = (a, b, t) => a + (b - a) * t;
  const PW = [0, 28, 75, 150]; // sparks needed for each power level

  function create(o) {
    const arena = o.arena, thread = o.thread, view = o.view;
    const g = document.createElement("canvas"), under = g.getContext("2d"); // what the glow pass lays over the page
    const ge = document.createElement("canvas"), em = ge.getContext("2d"); // emissive layer: only what should glow
    let post = null;
    const shader = o.shader;
    if (shader && !o.calm) {
      try { post = RecessFx.post(shader); }
      catch { shader.getContext("webgl")?.getExtension("WEBGL_lose_context")?.loseContext(); }
    }
    const v2 = view.getContext("2d");
    let c = v2, glowing = null; // without the glow pass the picture is drawn once, straight onto the page
    if (!under || !em || !v2) throw new Error("The browser could not open a game canvas.");
    // Frame governor: if play stays slow, shed the glow pass first, then canvas resolution. Never mid-flicker: one way only.
    let frameEma = 16, slowFor = 0, postOff = false, dprCap = 2;
    let AR = null, raf = 0, lastTs = 0, outT = 0, returned = false, pickN = 0, pickT = 0, bombT = 0, heap = new Float32Array(1), script = null;
    let hitT = 0, lastHit = -99, calmT = 0, usedWind = false;
    const listeners = Object.create(null), hooks = Object.create(null);
    let disposed = false;

    const G = {
      o, c, em, rnd, clamp, lerp, TAU, PW, MONO,
      W: 1, H: 1, dpr: 1, floorY: 1, T: 0, RT: 0, state: "idle",
      theme: o.theme || "paper", pal: PAL[o.theme || "paper"], dark: o.theme === "term", pack: o.pack, control: o.control || "follow", toy: o.toy || null,
      calm: Boolean(o.calm),
      P: { scale: 1, x: 0, y: 0, vx: 0, vy: 0, tilt: 0, inv: 0, hearts: 4, bombs: 2, power: 1, pw: 0, shotT: 0, vol: 0, anim: "hover", animT: 0, focus: false, ox: 0, oy: 0, left: false, thrust: 0, aim: -Math.PI / 2, lock: null, fireT: 9, manual: false, flick: 0, seed: 0 },
      home: { x: 0, y: 0 }, inp: { tx: 0, ty: 0, ax: 0, ay: 0, held: false, keys: {}, lx: 0, ly: 0, pid: null, aid: null, touch: false, usingKeys: false },
      foes: [], shots: [], bul: [], picks: [], helpers: [], words: [], timers: [], gates: null, boss: null, ring: null, tldr: null,
      bombKind: resolveBombKind(o.bombKind), bombFields: [],
      loadout: {
        weapon: o.loadout?.weapon || "pulse",
        helper: o.loadout?.helper || "drone",
        perks: {
          chargeGain: o.loadout?.perks?.chargeGain ?? 1,
          grazeRadius: o.loadout?.perks?.grazeRadius ?? 26,
          scoreBonus: o.loadout?.perks?.scoreBonus ?? 1,
          focusSpeed: o.loadout?.perks?.focusSpeed ?? 1,
          headStart: o.loadout?.perks?.headStart ?? 0,
        },
      },
      tempWeapon: null, tempWeaponT: 0,
      activeWeapon() { return (G.tempWeaponT > 0 && G.tempWeapon) || G.loadout.weapon; },
      score: 0, mult: 1, chain: 0, comboT: 0, kills: 0, grazes: 0, meter: 0, rattled: 0, label: "", won: false, quit: false, res: { gates: [], myths: [] },
      // How well he has been looked after (lanes/CARE-design.md), each 0 to 1; 0.75 is the standard bot.
      // charge: top speed and how hard his jets burn. tune: how fast he fires and turns to aim. shine: a third Eureka at 0.9.
      care: { charge: 0.75, tune: 0.75, shine: 0.75 }, sparks: 0,
      // Firing charge: starts at his Care charge, drains only when he fires, refills from pickups.
      energy: 0.75, energy0: 0.75, cellT: 0,
      // 0 to 1. Rises quietly when he is hit twice in twenty seconds, eases back after thirty without a hit.
      // Core slows new bullets by up to 15% and softens new enemies by up to 12% with it. Never shown to the player.
      mercy: 0,
      // what the screen is doing; feedback.js and fx.js own the meaning, core only decays and applies it
      fx: { shake: 0, flash: 0, hit: 0, stop: 0, slow: 1, slowT: 0, speed: 0.3, focus: 0, on: 0, shocks: [] },
      kinds: {}, bullets: {}, snd: o.sound, J: null,
      on(name, fn) { (listeners[name] = listeners[name] || []).push(fn); return G; },
      emit(name, d) { const l = listeners[name]; if (l) for (const fn of l) { try { fn(d || {}, G); } catch (e) { console.error("Recess listener for " + name + ":", e); } } },
      hook(name, fn) { (hooks[name] = hooks[name] || []).push(fn); return G; },
      later(s, fn) { G.timers.push({ t: s, fn }); },
      aim: (x, y) => Math.atan2(G.P.y - y, G.P.x - x),
      // bullets: kind is a key of G.bullets (bullets.js). extra is merged in, for kinds that need more state.
      fire(x, y, ang, spd, kind, extra) {
        if (G.bul.length > 700) return null;
        spd *= 1 - 0.15 * G.mercy;
        const def = G.bullets[kind || 0] || G.bullets[0], b = { x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, r: def.r, k: kind || 0, gz: false, a: rnd(TAU), t: 0, spd, ang };
        if (extra) Object.assign(b, extra); G.bul.push(b); return b;
      },
      mk(k, x, y, props) { const e = Object.assign({ k, x, y, r: 13, hp: 3, max: 0, t: 0, flash: 0, seed: rnd(1000), pts: 100, born: 0, born0: 0.5, dead: 0, sym: "", act: "idle", actT: 0 }, props); if (G.mercy > 0 && e.per === undefined && e.hp > 3) e.hp = Math.max(3, Math.round(e.hp * (1 - 0.12 * G.mercy))); e.max = e.hp; e.born0 = e.born || 0.5; return e; },
      spawn(e) { G.foes.push(e); G.emit("foeSpawn", { e }); return e; },
      addPick(k, x, y, mag) { const p = { k, x, y, vx: rnd(-50, 50), vy: rnd(-130, -40), t: 0, mag: !!mag }; G.picks.push(p); return p; },
      addScore(n) { G.score += n; },
      addChain() { G.chain++; G.comboT = 2.8; const m = Math.min(8, 1 + Math.floor(G.chain / 4)); if (m > G.mult) { G.mult = m; G.emit("multUp", { mult: m }); } },
      dropChain() { if (G.mult > 1 || G.chain > 0) G.emit("chainLost", { mult: G.mult }); G.chain = 0; G.mult = 1; G.comboT = 0; },
    };
    const run = (name, a) => { const l = hooks[name]; if (l) for (const fn of l) fn(a, G); };
    const P = G.P, inp = G.inp, fx = G.fx;

    function size() {
      AR = arena.getBoundingClientRect(); G.W = Math.max(240, AR.width); G.H = Math.max(240, AR.height); G.dpr = Math.min(dprCap, window.devicePixelRatio || 1);
      const w = Math.round(G.W * G.dpr), h = Math.round(G.H * G.dpr);
      if (view.width !== w || view.height !== h) { view.width = w; view.height = h; fitLayers(); if (post && !post.lost) { shader.width = w; shader.height = h; post.resize(w, h); } }
      const d = o.dock.getBoundingClientRect(); G.floorY = d.top - AR.top + 4;
      const b = o.bot.getBoundingClientRect(); G.home.x = b.left - AR.left + b.width / 2; G.home.y = b.top - AR.top + b.height / 2;
    }

    /** The two layers under the glow pass take a full screen each, and nothing at all while it is off. */
    function fitLayers() {
      g.width = ge.width = glowing ? view.width : 1; g.height = ge.height = glowing ? view.height : 1;
    }
    function chooseLayers() {
      const glow = Boolean(post && !post.lost && !G.calm && !postOff);
      if (glow === glowing) return;
      glowing = glow; c = G.c = glow ? under : v2;
      if (shader) shader.hidden = !glow;
      view.hidden = glow;
      fitLayers();
    }

    // ── the chat's words: measured where they sit, lifted off the page only when knocked ──
    function collect() {
      G.words = [];
      // Words in one run of text share a style: compute it once per parent, not once per word.
      const styles = new Map();
      for (const el of thread.querySelectorAll(".w")) {
        const r = el.getBoundingClientRect(); if (r.width < 1 || r.bottom < AR.top || r.top > AR.bottom) continue;
        let look = styles.get(el.parentElement);
        if (!look) { const cs = getComputedStyle(el); look = { font: cs.fontStyle + " " + cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily, col: cs.color }; styles.set(el.parentElement, look); }
        G.words.push({ el, text: el.textContent, hx: r.left - AR.left + r.width / 2, hy: r.top - AR.top + r.height / 2, w: r.width, h: r.height, font: look.font, col: look.col, st: 0, x: 0, y: 0, vx: 0, vy: 0, rot: 0, vr: 0, t: 0, rest: false, taken: false, delay: 0, sx: 0, sy: 0, sr: 0, rt: undefined });
      }
    }
    G.knock = function (x, y, r, f) {
      let n = 0;
      for (const w of G.words) {
        if (w.st !== 0) continue;
        const dx = w.hx - x, dy = w.hy - y, d = Math.hypot(dx, dy), reach = r + w.w * 0.4; if (d > reach) continue;
        const k = 1 - d / reach, l = d || 1;
        w.st = 1; w.x = w.hx; w.y = w.hy; w.vx = (dx / l) * f * (0.5 + k) + rnd(-40, 40); w.vy = (dy / l) * f * (0.5 + k) - rnd(60, 170); w.rot = 0; w.vr = rnd(-5, 5); w.rest = false; w.taken = false; w.rt = undefined;
        w.el.style.visibility = "hidden"; G.rattled++; n++;
      }
      if (n) G.emit("wordsKnocked", { x, y, n });
      return n;
    };
    // An enemy can pick a word off the page (nearest to x, y that is still in place). The word
    // vanishes from the thread; the caller draws it however it likes (a bullet kind, a shield)
    // and hands it back with G.dropWord, or simply leaves it: every word flies home at the end.
    G.takeWord = function (x, y, maxDist) {
      let best = null, bd = (maxDist || 1e9) * (maxDist || 1e9);
      for (const w of G.words) { if (w.st !== 0) continue; const d = (w.hx - x) * (w.hx - x) + (w.hy - y) * (w.hy - y); if (d < bd) { bd = d; best = w; } }
      if (!best) return null;
      best.st = 1; best.rest = true; best.taken = true; best.x = best.hx; best.y = best.hy; best.el.style.visibility = "hidden"; G.rattled++;
      return { ref: best, text: best.text, x: best.hx, y: best.hy, w: best.w, h: best.h, font: best.font, col: best.col };
    };
    // Let a taken word go at (x, y) with a velocity: it becomes loose debris and joins the pile.
    G.dropWord = function (ref, x, y, vx, vy) {
      if (!ref || ref.st !== 1) return; ref.taken = false; ref.rest = false; ref.rt = undefined; ref.x = x; ref.y = y; ref.vx = vx || 0; ref.vy = vy || 0; ref.rot = 0; ref.vr = rnd(-5, 5);
    };
    // Make the words already lying on the composer hop, as when something heavy lands at x.
    G.jolt = function (x, f, reach) {
      const R = reach || 220; let n = 0;
      for (const w of G.words) {
        if (w.st !== 1 || !w.rest || w.taken) continue; const d = Math.abs(w.x - x); if (d > R) continue;
        const k = 1 - d / R; w.rest = false; w.rt = undefined; w.vy = -f * (0.4 + 0.6 * k) - rnd(0, 40); w.vx = (w.x < x ? -1 : 1) * rnd(10, 60) * k; w.vr = rnd(-4, 4); n++;
      }
      if (n) heap.fill(0); // they will pile up again where they land
      return n;
    };
    function returnWords() {
      let i = 0;
      for (const w of G.words) if (w.st === 1) { w.st = 2; w.t = 0; w.delay = (i++ % 50) * 0.012; w.sx = w.taken ? w.hx : w.x; w.sy = w.taken ? w.hy - 26 : w.y; const r = ((w.rot % TAU) + TAU) % TAU; w.sr = w.taken ? 0 : r > Math.PI ? r - TAU : r; w.taken = false; }
      G.emit("wordsHome", { n: i });
    }
    // An enemy peels off a marked term in the thread. make(x, y, born) creates it.
    G.fromTerm = function (kind, make) {
      const el = thread.querySelector('[data-foe="' + kind + '"]');
      if (!el || !el.getClientRects().length) { make(rnd(70, G.W - 70), -24, false); return; }
      el.classList.add("stir");
      const r0 = el.getBoundingClientRect(); G.emit("termStir", { kind, x: r0.left - AR.left + r0.width / 2, y: r0.top - AR.top + r0.height / 2 });
      G.later(0.8, () => {
        el.classList.remove("stir");
        const r = el.getBoundingClientRect(), x = clamp(r.left - AR.left + r.width / 2, 40, G.W - 40), y = r.top - AR.top + r.height / 2; let text = "";
        for (const w of G.words) if (w.st === 0 && el.contains(w.el)) { w.st = 1; w.rest = true; w.taken = true; w.el.style.visibility = "hidden"; text += w.text; }
        G.emit("termLift", { kind, x, y, text }); make(x, y, true);
      });
    };

    // ── things that happen ──
    G.cancelBullets = function (toSparks) {
      const list = G.bul; G.bul = []; let n = 0;
      for (const b of list) if (toSparks && n++ < 70) G.addPick("s", b.x, b.y, true);
      G.emit("cancel", { bullets: list, toSparks: !!toSparks });
    };
    // ang, where given, is the direction the shot that landed was travelling
    G.hurtFoe = function (e, d, x, y, ang, critical = false) {
      if (e.born > 0 || e.dead) return; e.hp -= d; e.flash = 1; G.emit("foeHit", { e, d, x: x === undefined ? e.x : x, y: y === undefined ? e.y : y, ang, critical });
      if (e.hp <= 0) G.kill(e, ang);
    };
    G.kill = function (e, ang) {
      if (e.dead) return; e.dead = 1; G.kills++; G.addChain();
      const pts = Math.round(e.pts * G.mult * (G.loadout.perks.scoreBonus || 1)); G.score += pts; G.knock(e.x, e.y, 36 + e.r * 1.5, 240);
      const def = G.kinds[e.k]; const n = (def && def.drops) || 2;
      const isBoss = e === G.boss || e.k === "wall";
      for (let i = 0; i < n; i++) G.addPick("s", e.x + rnd(-e.r, e.r), e.y + rnd(-e.r, e.r) * 0.6, isBoss);
      // Occasional mid-run Weapon Pod drop so learners can sample other weapons mid-flight.
      if (G.kills > 0 && G.kills % 9 === 0 && !isBoss && G.tempWeaponT <= 0 && !G.picks.some((p) => p.k === "w")) {
        const pod = G.addPick("w", e.x, e.y, false);
        pod.weapon = pickDropWeapon(G.activeWeapon(), rnd);
      }
      G.emit("kill", { e, pts, big: e.r > 20, ang });
      if (def && def.death) def.death(G, e);
    };
    // part is the enemy itself, or one piece of it (a worm segment) returned by its hit test
    G.damage = function (e, part, d, x, y, ang) {
      const def = G.kinds[e.k];
      if (part !== e && def && def.hitPart) def.hitPart(G, e, part, d, x, y, ang); else G.hurtFoe(e, d, x, y, ang);
    };
    // A hit is not final for a tenth of a second: a Eureka pressed in that window cancels it.
    G.hitPlayer = function () {
      if (P.inv > 0 || G.state !== "play" || hitT > 0) return;
      if (P.bombs > 0) { hitT = 0.1; P.inv = 0.1; G.emit("hitPending", { x: P.x, y: P.y }); } else landHit();
    };
    function landHit() {
      hitT = 0; if (G.state !== "play") return;
      P.hearts--; P.inv = 2.2; P.anim = "hit"; P.animT = 0; G.dropChain();
      if (P.power >= 4) { P.power = 3; P.pw = PW[2]; } // only the top level is lost: a learner who is hit often keeps his firepower
      if (G.T - lastHit < 20) G.mercy = Math.min(1, G.mercy + 0.34); lastHit = G.T; calmT = 0;
      const gone = []; G.bul = G.bul.filter((b) => { if (Math.hypot(b.x - P.x, b.y - P.y) < 150) { gone.push(b); return false; } return true; });
      G.emit("playerHit", { x: P.x, y: P.y, hearts: P.hearts, cleared: gone });
      if (P.hearts <= 0) { if (!secondWind()) G.finish(false); }
    }
    // Solve to get back up. Once per run, when the last heart goes, time stops and the page asks a
    // question from the lesson (three answers, one right). Right: he is back with two hearts and a
    // clear screen. Wrong, or out of time: the run ends as it would have. The question is built before
    // the run, from the pack: no model call happens while the game is waiting.
    // Choices arrive correct-first. True/false keeps its natural left-to-right order; anything else is shuffled.
    function choiceOrder(a) {
      const idx = a.map((_, i) => i);
      if (a.length === 2 && a.every((t) => /^(true|false)$/i.test(String(t).trim()))) return idx.sort((x, y) => (/^true$/i.test(a[y]) ? 1 : 0) - (/^true$/i.test(a[x]) ? 1 : 0));
      for (let i = idx.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [idx[i], idx[j]] = [idx[j], idx[i]]; }
      return idx;
    }
    const readTime = (q) => (o.readSeconds ? o.readSeconds(q) : 0);
    function secondWind() {
      if (usedWind || !o.revive || G.quit) return false;
      const src = G.pack.revive?.length ? G.pack.revive : G.pack.myths.slice(1).map((m, i, all) => ({ q: "Which one is true?", a: [m.right, m.wrong, (all[(i + 1) % all.length] || G.pack.myths[0]).wrong] }));
      const pick = src[(Math.random() * src.length) | 0]; if (!pick) return false;
      usedWind = true; G.state = "down"; inp.keys = {}; inp.held = false;
      const order = choiceOrder(pick.a), answers = order.map((j) => ({ t: pick.a[j], ok: j === 0 }));
      G.emit("downed", { q: pick.q, x: P.x, y: P.y });
      const seconds = G.calm ? 0 : Math.max(pick.image ? 22 : 15, Math.ceil(readTime(pick) + 8)); // a long question gets its reading time and still leaves eight seconds to think
      o.revive({ q: pick.q, image: pick.image, answers, seconds }, (i) => {
        if (G.state !== "down") return; const a = answers[i], ok = !!(a && a.ok);
        G.res.wind = { q: pick.q, right: pick.a[0], picked: a ? a.t : null, ok, kind: pick.kind, id: pick.id }; G.state = "play"; lastTs = performance.now();
        if (ok) { P.hearts = 2; P.inv = 3; P.anim = "cheer"; P.animT = 0; G.cancelBullets(true); G.emit("revive", { x: P.x, y: P.y }); }
        else G.finish(false);
      });
      return true;
    }
    G.bomb = function () {
      if (G.state !== "play" || P.bombs <= 0 || bombT > 0) return;
      if (hitT > 0) { hitT = 0; G.emit("lastChance", { x: P.x, y: P.y }); } // pressed just in time: the hit never lands
      P.bombs--; bombT = 0.7; P.anim = o.rows.eureka === undefined ? P.anim : "eureka"; P.animT = 0;
      releaseBomb(G);
    };

    // ── gates: three answers to a question from the lesson ──
    G.startGates = function (i) {
      const q = G.pack.gates?.[i]; if (q) openGate(q); // a short chat may have fewer questions: skip, never repeat one
    };
    // The first question he missed comes back once, for less. It is the only one a run ever repeats.
    G.askAgain = function () {
      const first = G.res.gates.find((r) => !r.ok && r.again === undefined), q = first && G.pack.gates.find((item) => (first.id ? item.id === first.id : item.q === first.q));
      if (q) openGate(q, first); return !!q;
    };
    function openGate(q, first) {
      const order = choiceOrder(q.a), read = readTime(q); // two to four lanes, or floating targets for oddone
      G.gates = q.kind === "oddone" ? startTargetGate(G, q, order, read) : { q: q.q, kind: q.kind, id: q.id, a: order.map((j) => ({ t: q.a[j], ok: j === 0 })), y: -30, st: 0, t: 0, pick: -1, fall: q.image ? 56 : 84, read, hold: 0, side: 0 };
      G.gates.first = first;
      G.cancelBullets(true); if (o.ask) o.ask({ question: q.q, options: G.gates.a.map(a => a.t), kind: q.kind, image: q.image, again: !!first }); G.emit("gateStart", { q: q.q });
    }
    /**
     * The page says where the question ends, and the answers hang there while there is still something to read. He can
     * fly up into one at any time, so only a learner who needs the wait has it. Unplaced, a gate falls in from the top.
     */
    G.placeGate = function (y) {
      const Gt = G.gates; if (!Gt || Gt.mode === "targets" || Gt.st !== 0 || Gt.y >= 0) return;
      Gt.side = 0; // the side he was on of a gate nobody could see yet means nothing
      Gt.y = clamp(y, 40, G.H * 0.6); Gt.hold = Math.max(0.6, Gt.read - Math.max(0, P.y - Gt.y) / Gt.fall);
    };
    // One answer in the results. A question asked again keeps its first answer, and notes how the second look went.
    G.recordGate = function (Gt, entry) {
      if (Gt.first) Gt.first.again = entry.ok; else G.res.gates.push(entry);
      if (o.answered) o.answered({ ok: entry.ok, right: entry.right });
    };
    // "Explain it": play pauses (world frozen, nothing can hit him), the page asks for a sentence, and the
    // caller grades it, by Jev while paused or by words. The prompt was chosen before the run. A miss costs nothing.
    G.startExplain = function () {
      const ex = G.pack.explain; if (!ex || !o.explain || G.quit || G.state !== "play") return false;
      G.state = "pause"; inp.keys = {}; inp.held = false; G.cancelBullets(true); G.emit("explainStart", {});
      o.explain(ex, (level, answer) => {
        if (G.state !== "pause") return;
        G.res.explain = { prompt: ex.prompt, reference: ex.reference, answer: answer || "", level };
        const pts = level === "sound" ? 1500 * G.mult : level === "partial" ? 600 * G.mult : 0; G.score += pts;
        if (level === "sound" && P.bombs < 3) P.bombs++;
        G.state = "play"; lastTs = performance.now(); G.emit("explainEnd", { level, pts, x: P.x, y: P.y });
      });
      return true;
    };
    const gatePoints = G.gatePoints = (Gt) => (Gt.first ? 500 : 1000) * G.mult;
    /** A right answer clears quickly. A miss stays up until the right one has been read. */
    G.gateHold = (ok) => (ok ? 1.25 : 2.8);
    // One way to settle a lane gate, whether he flew through it or the learner pressed its number.
    function resolveLane(Gt, i) {
      const n = Gt.a.length, a = Gt.a[i], right = Gt.a.find((q) => q.ok).t; Gt.st = 1; Gt.t = 0; Gt.pick = i;
      G.recordGate(Gt, { q: Gt.q, right, picked: a.t, ok: a.ok, kind: Gt.kind, id: Gt.id });
      if (a.ok) { const pts = gatePoints(Gt); G.score += pts; P.pw += 22; for (let k = 0; k < 14; k++) G.addPick("s", (i + 0.5) * (G.W / n) + rnd(-60, 60), Gt.y, true); G.emit("gateResolve", { ok: true, x: P.x, y: Gt.y, right, picked: a.t, pts }); }
      else G.emit("gateResolve", { ok: false, x: P.x, y: Gt.y, right, picked: a.t, pts: 0 }); // a wrong answer costs nothing: the right one pays
    }
    /** Answer the open gate by its displayed position (number keys, buttons). Works at zero charge. */
    G.answerGate = function (i) {
      const Gt = G.gates; if (!Gt || Gt.st !== 0 || G.state !== "play" || i < 0 || i >= Gt.a.length) return false;
      if (Gt.mode === "targets") return answerTargetGate(G, i);
      resolveLane(Gt, i); return true;
    };
    function gatesUpdate(dt) {
      const Gt = G.gates; if (!Gt) return;
      if (Gt.mode === "targets") { updateTargetGate(G, dt); return; }
      Gt.t += dt;
      if (Gt.st === 0) {
        if (Gt.hold > 0) Gt.hold -= dt; else Gt.y += Gt.fall * dt;
        // Crossing it answers, from whichever side he was on once he was clear of it: a gate that opens on top of him is not an answer.
        if (!Gt.side && (Gt.hold <= 0 || (Gt.t > 0.6 && Math.abs(P.y - Gt.y) > 40))) Gt.side = P.y > Gt.y ? 1 : -1;
        const crossed = Gt.side > 0 ? Gt.y >= P.y - 8 : Gt.side < 0 && (P.y >= Gt.y - 8 || Gt.y > G.floorY - 24);
        if (crossed && G.state === "play") resolveLane(Gt, clamp(Math.floor(P.x / (G.W / Gt.a.length)), 0, Gt.a.length - 1));
      } else if (Gt.t > G.gateHold(Gt.a[Gt.pick].ok)) {
        G.gates = null; if (o.ask) o.ask(null);
      }
    }

    // ── a pause the learner asked for, or that the window losing focus asks for them ──
    // It waits for play: an entrance, a question or a landing is never interrupted. The world and every timer in it stand still.
    let pauseWanted = false, held = false;
    function pause() { if (G.state !== "idle" && G.state !== "outro" && !held) { pauseWanted = true; pauseIfWanted(); } }
    function resume() {
      pauseWanted = false; if (!held) return; held = false; G.state = "play"; lastTs = performance.now();
      P.inv = Math.max(P.inv, 1.2); // a moment to find him again
      if (o.paused) o.paused(false);
    }
    function pauseIfWanted() {
      if (!pauseWanted || G.state !== "play") return;
      pauseWanted = false; held = true; G.state = "pause"; resetFlightInput(); if (o.paused) o.paused(true);
    }

    // ── player ──
    // The automatic sight holds the nearest foe, opens at long range and
    // tightens under focus. Twin-stick and a second aiming finger set the angle directly.
    const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; return d; };
    G.aimPoint = function (e) { const def = G.kinds[e.k]; return def && def.aimAt ? def.aimAt(G, e, P.x, P.y) : e; };
    function aimUpdate(dt) {
      let want = -Math.PI / 2, turn = 11;
      const ct = clamp(G.care.tune / 0.75, 0, 1);
      P.flick *= Math.exp(-dt * 4.5);
      P.manual = inp.aid !== null || (G.control === "twin" && !inp.touch);
      P.aimSpread = 0;
      if (P.manual) { want = Math.atan2(inp.ay - P.y, inp.ax - P.x); P.lock = null; turn = 40; }
      else {
        let best = null, bestRank = Infinity;
        for (const foe of G.foes) {
          if (foe.born > 0 || foe.dead) continue;
          const target = G.aimPoint(foe);
          const distance = Math.hypot(target.x - P.x, target.y - P.y);
          const rank = distance * (foe === P.lock ? 0.72 : 1);
          if (rank >= bestRank) continue;
          best = foe;
          bestRank = rank;
        }
        if (best) {
          const point = G.aimPoint(best);
          const dx = point.x - P.x, dy = point.y - P.y;
          want = Math.atan2(dy, dx);
          if (best !== P.lock) P.flick = clamp(angDiff(want, P.aim) * 0.25, -0.13, 0.13);
          P.aimSpread = autoAimSpread(Math.hypot(dx, dy), G.W, G.H, G.care.tune, P.focus);
          const drift = 0.62 * Math.sin(G.T * 0.83 + P.seed) + 0.38 * Math.sin(G.T * 2.17 + P.seed * 1.7);
          want += clamp(P.aimSpread * drift + P.flick, -P.aimSpread, P.aimSpread);
        }
        P.lock = best;
      }
      turn *= lerp(0.7, 1, ct);
      P.aim += clamp(angDiff(want, P.aim), -turn * dt, turn * dt);
    }
    function mkShot(x, y, a, d, hom) { const s = hom ? 520 : 980; return { x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, d, hom: !!hom, t: 0 }; }
    // Charge tiers. Full: the authored volley. Low: no side pair or homing, slower. Reserve: one shot, slower still. Empty: no fire.
    // Tuned so 0.75 lasts about 55 s of steady fire with no pickups (≈21 s full, 16 s low, 19 s reserve).
    const CHARGE = { cost: 0.002, low: 0.25, reserve: 0.1, cell: 0.12, cellBelow: 0.15, cellEvery: 7, spark: 0.004, card: 0.03 };
    G.chargeDelta = () => clamp(Math.round((G.energy - G.energy0) * 1000) / 1000, -1, 1);
    G.chargeTier = () => G.energy <= 0 ? 0 : G.energy < CHARGE.reserve ? 1 : G.energy < CHARGE.low ? 2 : 3;
    // Only pickups caught in play count: the outro's magnet sweep must not refund a run that was stopped.
    G.refill = function (amount) { if (G.state === "play") G.energy = clamp(G.energy + amount, 0, 1); };
    function drain(amount) {
      const was = G.chargeTier(); G.energy = Math.max(0, G.energy - amount); const now = G.chargeTier();
      if (now < was && now <= 2) G.emit(now === 0 ? "chargeEmpty" : "chargeLow", { energy: G.energy, tier: now });
    }
    // An emergency cell drifts down when he runs low: no kill needed, one at a time, on a fixed cadence.
    function cellUpdate(dt) {
      G.cellT = Math.max(0, G.cellT - dt);
      if (G.energy >= CHARGE.cellBelow || G.cellT > 0 || G.picks.some((p) => p.k === "e")) return;
      const x = clamp(P.x + (P.x < G.W / 2 ? 1 : -1) * rnd(70, 140), 40, G.W - 40);
      const cell = G.addPick("e", x, 34); cell.vx = 0; cell.vy = 20;
      G.cellT = CHARGE.cellEvery; G.emit("chargeCell", { x, y: 34 });
    }
    function volley() {
      return fireWeapon(G, G.activeWeapon(), G.chargeTier(), drain, CHARGE);
    }
    function player(dt) {
      const p = P, W = G.W, H = G.H, home = G.home; p.animT += dt; p.inv = Math.max(0, p.inv - dt); bombT = Math.max(0, bombT - dt);
      if (G.state === "intro") {
        const k = clamp((G.T - 0.38) / 0.8, 0, 1), e = 1 - Math.pow(1 - k, 3), nx = lerp(home.x, W / 2, e), ny = lerp(home.y, H * 0.7, e);
        p.vx = (nx - p.x) / Math.max(dt, 0.001); p.vy = (ny - p.y) / Math.max(dt, 0.001); p.x = nx; p.y = ny; p.tilt = clamp(p.vx / 900, -0.5, 0.5);
        p.scale = lerp(0.62, 1, e); inp.tx = p.x; inp.ty = p.y; p.thrust = G.T > 0.3 ? 1 : 0;
        if (G.T > 0.38 && !p.left) { p.left = true; G.knock(home.x, home.y - 30, 70, 280); G.emit("launch", { x: home.x, y: home.y }); }
        if (k >= 1) { G.state = "play"; p.vx = p.vy = 0; p.anim = "hover"; p.animT = 0; G.emit("play", {}); } return;
      }
      if (G.state === "outro") {
        const k = G.T - outT;
        if (k < 1) { p.vx *= Math.exp(-dt * 6); p.vy *= Math.exp(-dt * 6); p.x += p.vx * dt; p.y += p.vy * dt + Math.sin(G.T * 5) * 0.2; p.ox = p.x; p.oy = p.y; p.tilt *= Math.exp(-dt * 6); p.thrust = 0.3; }
        else { const q = clamp((k - 1) / 0.8, 0, 1), e = q * q * (3 - 2 * q), nx = lerp(p.ox, home.x, e), ny = lerp(p.oy, home.y, e) - Math.sin(q * Math.PI) * 30; p.tilt = clamp((nx - p.x) / Math.max(dt, 0.001) / 900, -0.5, 0.5); p.x = nx; p.y = ny; p.scale = lerp(1, 0.62, e); p.thrust = q < 0.9 ? 0.4 : 0; if (q > 0.3 && o.rows.land !== undefined && p.anim !== "land") { p.anim = "land"; p.animT = 0; } }
        if (k > 0.55 && !returned) { returned = true; returnWords(); }
        if (k >= 1.95) done();
        return;
      }
      p.fireT += dt;
      const cc = clamp(G.care.charge / 0.75, 0, 1), ct = clamp(G.care.tune / 0.75, 0, 1); // 1 is top form
      const mv = (1 - clamp(p.mire || 0, 0, 0.6)) * lerp(0.8, 1, cc); p.mire = 0; // how freely he moves this frame; enemies set P.mire again every frame they hold him
      const K = inp.keys, kx = (K.ArrowRight || K.d ? 1 : 0) - (K.ArrowLeft || K.a ? 1 : 0), ky = (K.ArrowDown || K.s ? 1 : 0) - (K.ArrowUp || K.w ? 1 : 0);
      p.focus = !!K.Shift || (G.control !== "thrust" && inp.held) || (inp.pid !== null && touchGestures.isFocused(performance.now()));
      let thrust = 0.35, direct = false;
      const focusSpd = 270 * (G.loadout.perks.focusSpeed || 1);
      if (G.control === "thrust") {
        const on = inp.held || inp.pid !== null || kx || ky;
        if (on) { let dx = kx, dy = ky; if (!kx && !ky) { dx = inp.tx - p.x; dy = inp.ty - p.y; } const l = Math.hypot(dx, dy) || 1, a = 1650 * (kx || ky ? 1 : Math.min(1, l / 36)); p.vx += (dx / l) * a * dt; p.vy += (dy / l) * a * dt; thrust = 1; }
        p.vy += 560 * dt; p.vx *= Math.exp(-dt * 1.7); p.vy *= Math.exp(-dt * 1.2);
      } else if (G.control === "twin" && (kx || ky || inp.pid === null)) {
        const sp = (p.focus ? focusSpd : 400) * mv, l = Math.hypot(kx, ky) || 1, q = 1 - Math.exp(-dt * 24);
        p.vx = lerp(p.vx, (kx / l) * sp, q); p.vy = lerp(p.vy, (ky / l) * sp, q); thrust = kx || ky ? 0.8 : 0.3;
      } else if (kx || ky) {
        inp.usingKeys = true; const sp = (p.focus ? focusSpd : 400) * mv, l = Math.hypot(kx, ky), q = 1 - Math.exp(-dt * 24);
        p.vx = lerp(p.vx, (kx / l) * sp, q); p.vy = lerp(p.vy, (ky / l) * sp, q); thrust = 0.8;
      } else if (inp.usingKeys) { const q = 1 - Math.exp(-dt * 24); p.vx = lerp(p.vx, 0, q); p.vy = lerp(p.vy, 0, q); }
      else {
        // The pointer flies him directly: no spring, so the hit dot is where the hand put it.
        // vx, vy are kept only so his lean and his jets still follow through.
        const dx = inp.tx - p.x, dy = inp.ty - p.y, d = Math.hypot(dx, dy), cap = (p.focus ? 340 * (G.loadout.perks.focusSpeed || 1) : mv < 0.99 ? lerp(380, 900, cc) : 1700) * mv * dt, k = d > cap ? cap / d : 1, q = 1 - Math.exp(-dt * 20);
        p.x += dx * k; p.y += dy * k; direct = true;
        p.vx = lerp(p.vx, (dx * k) / Math.max(dt, 0.001), q); p.vy = lerp(p.vy, (dy * k) / Math.max(dt, 0.001), q);
        thrust = Math.min(1, Math.hypot(p.vx, p.vy) / 380) + 0.25;
      }
      if (!direct) { p.x += p.vx * dt; p.y += p.vy * dt; } p.thrust = thrust * lerp(0.45, 1, cc); // a flat battery burns a weak flame
      const bot = G.control === "thrust" ? G.floorY - 24 : H - 22;
      if (p.x < 16) { p.x = 16; p.vx = Math.max(0, p.vx); } if (p.x > W - 16) { p.x = W - 16; p.vx = Math.min(0, p.vx); }
      if (p.y < 26) { p.y = 26; p.vy = Math.max(0, p.vy); } if (p.y > bot) { p.y = bot; p.vy = G.control === "thrust" && p.vy > 60 ? -p.vy * 0.3 : Math.min(0, p.vy); }
      aimUpdate(dt);
      p.tilt = lerp(p.tilt, clamp(p.vx / 620, -0.48, 0.48), 1 - Math.exp(-dt * 12));
      if ((p.anim === "hit" && p.animT > 0.8) || (p.anim === "eureka" && p.animT > 0.85) || (p.anim === "cheer" && p.animT > 0.9)) { p.anim = "hover"; p.animT = 0; }
      cellUpdate(dt);
      if (G.tempWeaponT > 0) { G.tempWeaponT = Math.max(0, G.tempWeaponT - dt); if (G.tempWeaponT === 0) G.tempWeapon = null; }
      updateHelpers(G, dt);
      p.shotT -= dt; if (p.shotT <= 0) { const tier = G.chargeTier(); const cadence = volley(); p.shotT = 0.085 * cadence * lerp(1.2, 1, ct) * (tier === 3 ? 1 : tier === 2 ? 1.5 : tier === 1 ? 2.2 : 1); }
    }
    G.finish = function (w) {
      if (G.state !== "play") return;
      G.won = !!w; G.state = "outro"; outT = G.T; fx.slow = 1; fx.slowT = 0; returned = false; G.cancelBullets(G.won); G.gates = null; G.ring = null; if (o.ask) o.ask(null); G.timers = [];
      const left = G.foes.filter((e) => !e.dead); G.foes = []; G.boss = null;
      P.anim = G.won ? "cheer" : G.quit ? "hover" : "hit"; P.animT = 0; P.inv = 0; P.focus = false; for (const p of G.picks) p.mag = true;
      G.emit("finish", { won: G.won, quit: G.quit, left }); if (o.phase) o.phase("outro");
    };
    function done() {
      G.state = "idle"; cancelAnimationFrame(raf); raf = 0;
      for (const w of G.words) { w.el.style.visibility = ""; w.st = 0; }
      for (const el of thread.querySelectorAll(".stir")) el.classList.remove("stir");
      for (const x of [c, em]) { x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, view.width, view.height); }
      post?.clear();
      v2.clearRect(0, 0, view.width, view.height);
      unbind();
      const r = { won: G.won, quit: G.quit, bossName: G.res.bossName, score: G.score, kills: G.kills, grazes: G.grazes, rattled: G.rattled, hearts: P.hearts, gates: G.res.gates, myths: G.res.myths, wind: G.res.wind || null, explain: G.res.explain || null, tldr: G.won ? G.pack.tldr : null,
        care: { used: 0.1, chargeDelta: G.chargeDelta(), cogs: G.res.gates.filter((q) => q.ok).length, sparks: Math.floor(G.sparks / 20) } }; // what the run took from him and gave back
      if (G.res.minibosses?.length) r.minibosses = G.res.minibosses;
      G.emit("end", { result: r }); o.end(r);
    }

    // ── update ──
    function hitTest(e, x, y, pad) {
      if (e.born > 0) return null; const def = G.kinds[e.k];
      if (def && def.hit) return def.hit(G, e, x, y, pad);
      return (x - e.x) * (x - e.x) + (y - e.y) * (y - e.y) < (e.r + pad) * (e.r + pad) ? e : null;
    }
    G.hitTest = hitTest;
    function update(dt) {
      const W = G.W, H = G.H;
      for (let i = G.timers.length - 1; i >= 0; i--) { const t = G.timers[i]; t.t -= dt; if (t.t <= 0) { G.timers.splice(i, 1); t.fn(); } }
      if (G.state === "play" && script) script.step(dt);
      if (G.state === "cutscene") return;
      if (hitT > 0) { hitT -= dt; if (hitT <= 0) landHit(); }
      calmT += dt; if (calmT > 30 && G.mercy > 0) { G.mercy = Math.max(0, G.mercy - 0.34); calmT = 20; }
      player(dt); if (G.state === "idle") return;
      const playing = G.state === "play";
      if (G.comboT > 0) { G.comboT -= dt; if (G.comboT <= 0) G.dropChain(); }
      pickT -= dt; if (pickT <= 0) pickN = 0;
      // enemies
      for (const e of G.foes) {
        e.t += dt; e.actT += dt; e.flash = Math.max(0, e.flash - dt * 7);
        if (e.born > 0) { e.born -= dt; continue; }
        const def = G.kinds[e.k]; if (def && def.update) def.update(G, e, dt);
        if (playing && !e.dead && P.inv <= 0 && hitTest(e, P.x, P.y, def && def.body !== undefined ? def.body : -3)) G.hitPlayer();
      }
      if (G.foes.some((e) => e.dead)) G.foes = G.foes.filter((e) => !e.dead);
      gatesUpdate(dt);
      // his shots (and companion helper shots)
      for (const s of G.shots) {
        stepShot(G, s, dt);
        if (s.dead || s.y < -24 || s.x < -24 || s.x > W + 24 || s.y > H + 24 || s.t > 2.2) { s.dead = true; continue; }
        for (const e of G.foes) {
          if (s.pierce && s.hit && s.hit.has(e)) continue;
          const h = hitTest(e, s.x, s.y, s.r || 5);
          if (h) {
            G.damage(e, h, s.d, s.x, s.y, Math.atan2(s.vy, s.vx));
            if (s.pierce && s.hit) { s.hit.add(e); }
            else { s.dead = true; break; }
          }
        }
        if (!s.dead && !s.hom && G.gates && G.gates.mode === "targets" && hitTargetGate(G, s, dt)) s.dead = true;
      }
      if (G.shots.length) G.shots = G.shots.filter((s) => !s.dead);
      // their bullets
      advanceBombFields(G, dt);
      const px = P.x, py = P.y; let hit = false;
      let intercepted = null;
      const grazeR = G.loadout.perks.grazeRadius || 26;
      for (const b of G.bul) {
        const fromX = b.x, fromY = b.y;
        b.t += dt; const def = G.bullets[b.k]; if (def && def.move) def.move(G, b, dt); else { b.x += b.vx * dt; b.y += b.vy * dt; }
        if (G.bombFields.length && !b.dead && interceptBombBullet(G, b, fromX, fromY)) {
          b.dead = true;
          (intercepted ??= []).push(b);
          continue;
        }
        if (b.x < -40 || b.x > W + 40 || b.y < -50 || b.y > H + 40) { if (!b.keep) b.dead = true; continue; }
        if (!playing || b.safe) continue;
        const dx = b.x - px, dy = b.y - py, d2 = dx * dx + dy * dy, hr = b.r * 0.62 + 3;
        if (def && def.hits ? def.hits(G, b, px, py) : d2 < hr * hr) { if (P.inv <= 0) { hit = true; if (!b.pierce) b.dead = true; } }
        else if (!b.gz && d2 < grazeR * grazeR && P.inv <= 0) {
          b.gz = true; G.grazes++; G.meter++; G.score += 25 * G.mult; G.emit("graze", { x: (b.x + px) / 2, y: (b.y + py) / 2, b });
          if (G.meter >= 36) { G.meter = 0; if (P.bombs < 3) { P.bombs++; G.emit("charge", { x: px, y: py, bombs: P.bombs }); } }
        }
      }
      if (intercepted) G.emit("cancel", { bullets: intercepted, toSparks: false });
      if (hit) G.hitPlayer();
      if (G.bul.some((b) => b.dead)) G.bul = G.bul.filter((b) => !b.dead);
      // pickups
      const magScale = helperMagnetScale(G);
      const chargeScale = G.loadout.perks.chargeGain || 1;
      for (const p of G.picks) {
        p.t += dt; const dx = px - p.x, dy = py - p.y, d = Math.hypot(dx, dy) || 1;
        const pullR = (p.k === "e" || p.k === "w" ? 150 : 96) * magScale;
        if (p.mag || d < pullR || !playing) { const s = 380 + p.t * 900; p.vx = lerp(p.vx, (dx / d) * s, 1 - Math.exp(-dt * 10)); p.vy = lerp(p.vy, (dy / d) * s, 1 - Math.exp(-dt * 10)); }
        else if (p.k === "e" || p.k === "w") { p.vy = Math.min(34, p.vy + 40 * dt); p.vx = Math.sin(p.t * 1.6) * 18; }
        else { p.vy = Math.min(72, p.vy + 190 * dt); p.vx *= Math.exp(-dt * 2); }
        p.x += p.vx * dt; p.y += p.vy * dt;
        if (d < 18) {
          p.dead = true;
          if (p.k === "s") { G.score += 10 * G.mult; P.pw++; G.sparks++; G.refill(CHARGE.spark * chargeScale); pickN++; pickT = 0.5; G.emit("pickup", { p, streak: pickN }); while (P.power < 4 && P.pw >= PW[P.power]) { P.power++; G.emit("powerUp", { power: P.power, x: px, y: py }); } }
          else if (p.k === "c") { if (P.bombs < 3) P.bombs++; G.refill(CHARGE.card * chargeScale); G.emit("pickup", { p, streak: 0 }); }
          else if (p.k === "e") { G.refill(CHARGE.cell * chargeScale); G.cellT = CHARGE.cellEvery; G.emit("pickup", { p, streak: 0, amount: CHARGE.cell * chargeScale }); }
          else if (p.k === "w") { G.tempWeapon = p.weapon || "scatter"; G.tempWeaponT = 14; G.emit("weaponPick", { weapon: G.tempWeapon, label: WEAPON_LABELS[G.tempWeapon] || G.tempWeapon, x: px, y: py }); G.emit("pickup", { p, streak: 0 }); }
          else { if (P.hearts < 4) P.hearts++; G.refill(CHARGE.card * chargeScale); G.emit("pickup", { p, streak: 0 }); }
        } else if (p.y > H + 20) p.dead = true;
      }
      if (G.picks.some((p) => p.dead)) G.picks = G.picks.filter((p) => !p.dead);
      // the Eureka ring shakes the lesson as it passes
      if (G.ring) { G.ring.r += 620 * dt; G.knock(G.ring.x, G.ring.y, G.ring.r, 320); if (G.ring.r > 250) G.ring = null; }
      if (G.tldr) G.tldr.t += dt;
      // loose words pile up in rows on the composer, then fly home
      for (const w of G.words) {
        if (w.st === 1 && !w.rest) {
          w.vy += 640 * dt; w.x += w.vx * dt; w.y += w.vy * dt; w.rot += w.vr * dt;
          if (w.x < w.w / 2) { w.x = w.w / 2; w.vx = Math.abs(w.vx) * 0.5; } if (w.x > W - w.w / 2) { w.x = W - w.w / 2; w.vx = -Math.abs(w.vx) * 0.5; }
          const b0 = clamp(Math.floor((w.x - w.w * 0.4) / 22), 0, heap.length - 1), b1 = clamp(Math.floor((w.x + w.w * 0.4) / 22), 0, heap.length - 1); let top = 0; for (let i = b0; i <= b1; i++) top = Math.max(top, heap[i]);
          const fl = G.floorY - w.h * 0.3 - top;
          if (w.y > fl) { w.y = fl; if (w.vy > 90) { w.vy *= -0.32; w.vx *= 0.6; w.vr *= 0.5; } else { w.rest = true; w.rt = Math.round(w.rot / TAU) * TAU + rnd(-0.16, 0.16); const h = Math.min(58, top + w.h * 0.6); for (let i = b0; i <= b1; i++) heap[i] = h; } }
        } else if (w.st === 1 && !w.taken && w.rt !== undefined) { w.rot += (w.rt - w.rot) * (1 - Math.exp(-dt * 9)); }
        else if (w.st === 2) {
          w.t += dt; const k = clamp((w.t - w.delay) / 0.55, 0, 1), e = 1 - Math.pow(1 - k, 3);
          if (k > 0) { w.x = lerp(w.sx, w.hx, e); w.y = lerp(w.sy, w.hy, e) - Math.sin(k * Math.PI) * 16; w.rot = w.sr * (1 - e); }
          if (k >= 1) { w.st = 0; w.el.style.visibility = ""; }
        }
      }
      run("update", dt);
    }

    // ── draw: two layers. c is the picture; em holds only what should glow. ──
    function rr(x, c2, y, w, h, r) { c2.beginPath(); c2.moveTo(x + r, y); c2.lineTo(x + w - r, y); c2.quadraticCurveTo(x + w, y, x + w, y + r); c2.lineTo(x + w, y + h - r); c2.quadraticCurveTo(x + w, y + h, x + w - r, y + h); c2.lineTo(x + r, y + h); c2.quadraticCurveTo(x, y + h, x, y + h - r); c2.lineTo(x, y + r); c2.quadraticCurveTo(x, y, x + r, y); c2.closePath(); }
    function draw() {
      const W = G.W, H = G.H, pal = G.pal, dpr = G.dpr;
      // shake: two sines at unrelated rates, so the screen moves smoothly instead of jumping to a new
      // random place each frame. kx, ky: a kick away from a blow, written by the feedback module.
      const wob = (a, b) => (Math.sin(G.RT * a) + Math.sin(G.RT * b + 1.7)) * 0.5, on = fx.shake > 0.2 && !G.calm;
      const sx = (on ? wob(71, 113) * fx.shake * 0.6 : 0) + (G.calm ? 0 : fx.kx || 0), sy = (on ? wob(83, 127) * fx.shake * 0.6 : 0) + (G.calm ? 0 : fx.ky || 0);
      for (const x of [c, em]) { x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W, H); x.translate(sx, sy); x.globalAlpha = 1; x.globalCompositeOperation = "source-over"; }
      const env = { pal, T: G.T, lx: P.x, ly: P.y, dark: G.dark, toy: G.toy, G };
      if (G.state === "cutscene" && G.boss) {
        // Frame the actual opponent. Frozen pickups, shots and wave announcements return with play.
        const boss = G.boss;
        c.save();
        spotlight(c, G, boss);
        c.fillStyle = G.dark ? "rgba(168, 218, 168, 0.15)" : "rgba(65, 57, 33, 0.13)";
        c.beginPath();
        c.ellipse(boss.x, boss.y + boss.h * 0.49, boss.w * 0.34, 5, 0, 0, TAU);
        c.fill();
        // Let the idle poses breathe while the combat clock is stopped.
        A.drawFoe(c, boss, { ...env, T: G.calm ? G.T : G.RT });
        c.restore();
        return;
      }
      // loose words
      c.textAlign = "center"; c.textBaseline = "middle";
      for (const w of G.words) {
        if (w.st === 0 || (w.st === 1 && w.taken)) continue;
        // When the heap fills, let the ink soak away rather than printing dozens
        // of words on top of one another. In calm mode keep the type in place.
        if (w.rest) w.landedAt ??= G.T;
        else w.landedAt = undefined;
        const settled = w.rest ? Math.min(1, (G.T - w.landedAt) / .55) : 0;
        c.save();
        c.font = w.font; c.fillStyle = w.col;
        if (G.calm) {
          c.globalAlpha = o.thread.style?.opacity ? Number(o.thread.style.opacity) : .36;
          c.fillText(w.text, w.hx, w.hy);
        } else {
          c.translate(w.x, w.y); c.rotate(w.rot);
          c.globalAlpha = w.st === 2 ? .65 : .36 * (1 - settled);
          if (c.globalAlpha > 0) c.fillText(w.text, 0, 0);
        }
        c.restore();
      }
      // gates
      if (G.gates && G.gates.mode === "targets") {
        drawTargetGate(G, c, em, pal);
      } else if (G.gates) {
        const Gt = G.gates, n = Gt.a.length, sw = W / n, layer = o.gateLayer;
        // Keep the hinge below the tallest answer. The ticket itself lives outside
        // the shaken canvas and stays put for the whole outcome reading time.
        let rails = false;
        if (layer) {
          layer.style.setProperty("--gate-y", Gt.y + "px"); layer.dataset.st = String(Gt.st); layer.dataset.pick = String(Gt.pick);
          layer.dataset.ok = String(Gt.a.findIndex((a) => a.ok));
          if (!Gt.ticketHeight) Gt.ticketHeight = layer.offsetHeight;
          if (Gt.ticketHeight) rails = drawRails(c, G, Gt, Gt.ticketHeight);
        }
        if (!rails) {
          for (let i = 0; i < n; i++) {
            if (layer) { const a = Gt.a[i], x0 = i * sw; c.globalAlpha = Gt.st === 1 && !a.ok && i !== Gt.pick ? 0.3 : 1; c.strokeStyle = Gt.st === 1 ? (a.ok ? pal.deep : i === Gt.pick ? pal.red : pal.ink) : pal.ink; c.lineWidth = 2; c.setLineDash([6, 5]); c.beginPath(); c.moveTo(x0 + 10, Gt.y); c.lineTo(x0 + sw - 10, Gt.y); c.stroke(); c.setLineDash([]); c.globalAlpha = 1; continue; }
            const a = Gt.a[i], x0 = i * sw, cx = x0 + sw / 2; let col = pal.ink, fill = pal.card;
            if (Gt.st === 1) { if (a.ok) { col = pal.deep; fill = pal.wash; } else if (i === Gt.pick) { col = pal.red; fill = pal.blush; } else c.globalAlpha = 0.3; }
            c.strokeStyle = col; c.lineWidth = 2; c.setLineDash([6, 5]); c.beginPath(); c.moveTo(x0 + 10, Gt.y); c.lineTo(x0 + sw - 10, Gt.y); c.stroke(); c.setLineDash([]);
            c.font = "700 13px " + MONO; const tw = Math.min(sw - 22, c.measureText(a.t).width + 24);
            rr(cx - tw / 2, c, Gt.y - 14, tw, 28, 5); c.fillStyle = fill; c.fill(); c.stroke();
            c.fillStyle = col; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(a.t, cx, Gt.y + 0.5, tw - 12); c.globalAlpha = 1;
          }
          c.fillStyle = pal.ink; for (let i = 0; i <= n; i++) { const x = clamp(i * sw, 5, W - 5); c.beginPath(); c.moveTo(x, Gt.y - 6); c.lineTo(x + 6, Gt.y); c.lineTo(x, Gt.y + 6); c.lineTo(x - 6, Gt.y); c.closePath(); c.fill(); }
        }
      }
      run("draw.back", env);
      drawBombFields(G);
      if (G.toy && !G.gates) {
        c.save();
        c.fillStyle = G.dark ? "#0006" : "#422b121f";
        c.beginPath();
        for (const e of G.foes) {
          const r = e.r * .92;
          c.moveTo(e.x + r + 3, e.y + e.r + 6);
          c.ellipse(e.x + 3, e.y + e.r + 6, r, r * .23, 0, 0, TAU);
        }
        c.moveTo(P.x + 36, P.y + 54);
        c.ellipse(P.x + 6, P.y + 54, 30, 7, 0, 0, TAU);
        c.fill(); c.restore();
      }
      for (const p of G.picks) A.drawPickup(c, p, env);
      for (const e of G.foes) {
        A.drawFoe(c, e, env);
        if (e === G.boss || e.k === "mini") wear(c, G, e);
      }
      drawShots(c, em, G, pal);
      run("draw.flames", env);
      drawHelpers(c, em, G, pal);
      A.drawPlayer(c, env);
      // their bullets, always above everything that moves
      const byKind = {}; for (const b of G.bul) (byKind[b.k] = byKind[b.k] || []).push(b);
      for (const k in byKind) { const def = G.bullets[k] || G.bullets[0]; def.draw(c, byKind[k], env); if (def.glow !== false) def.draw(em, byKind[k], env, true); }
      run("draw.over", env);
      c.globalAlpha = 1; em.globalAlpha = 1;
    }
    function govern(ms, rdt) {
      if (ms <= 0 || ms > 250 || G.state !== "play") return; // a tab switch or a pause says nothing about speed
      frameEma += (ms - frameEma) * 0.1;
      slowFor = frameEma > 26 ? slowFor + rdt : Math.max(0, slowFor - rdt);
      if (slowFor < 1.5) return;
      slowFor = 0; frameEma = 16;
      if (glowing) { postOff = true; G.emit("degrade", { step: "glow" }); }
      else if (dprCap > 1 && G.dpr > 1) { dprCap = 1; size(); G.emit("degrade", { step: "resolution" }); }
    }
    function frame(ts) {
      raf = requestAnimationFrame(frame);
      const ms = ts - lastTs;
      const rdt = Math.min(0.034, Math.max(0, ms / 1000)); lastTs = ts; if (document.hidden) return;
      govern(ms, rdt);
      step(rdt);
    }
    function step(rdt) {
      pauseIfWanted();
      if (G.state === "pause") return;
      G.RT += rdt; fx.shake = G.calm ? 0 : Math.max(0, fx.shake - rdt * 40); fx.flash = Math.max(0, fx.flash - rdt * 3.2); fx.hit = Math.max(0, fx.hit - rdt * 1.6);
      fx.on = clamp(fx.on + (G.state === "outro" && G.T - outT > 1.1 ? -rdt * 1.6 : rdt * 2.2), 0, 1);
      fx.focus += ((P.focus && G.state === "play" ? 1 : 0) - fx.focus) * (1 - Math.exp(-rdt * 12));
      for (const s of fx.shocks) s.t += rdt; while (fx.shocks.length && fx.shocks[0].t > 1.3) fx.shocks.shift();
      let dt = G.state === "down" ? 0 : rdt;
      if (G.state === "cutscene") {
        dt = 0;
        bossScenes.tick(rdt);
      } else {
        if (fx.stop > 0) { fx.stop -= rdt; if (!G.calm) dt = 0; }
        if (fx.slowT > 0) { fx.slowT -= rdt; if (fx.slowT <= 0) fx.slow = 1; }
        dt *= fx.slow;
      }
      run("frame", rdt);
      if (dt > 0) { G.T += dt; update(dt); }
      if (G.state === "idle") return;
      chooseLayers(); draw(); if (glowing) post.draw(g, ge, G);
      o.hud({ hearts: P.hearts, bombs: P.bombs, score: G.score, mult: G.mult, combo: clamp(G.comboT / 2.8, 0, 1), power: P.power, charge: G.energy, meter: G.meter / 36, label: G.label, boss: G.boss ? Math.max(0, G.boss.hp) / G.boss.max : -1, weapon: G.activeWeapon(), weaponTemp: G.tempWeaponT > 0, helpers: G.helpers.length, helperKind: G.loadout.helper });
    }

    // ── input ──
    // Pointer moves arrive faster than frames; read the arena's box once and again only after a scroll or resize.
    let ptRect = null;
    const dropRect = () => { ptRect = null; };
    window.addEventListener("scroll", dropRect, { capture: true, passive: true });
    window.addEventListener("resize", dropRect, { passive: true });
    const pt = (e) => {
      const rect = ptRect || (ptRect = arena.getBoundingClientRect());
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const captured = new Set();
    const touchGestures = flightTouchGestures();
    const onControl = (e) => e.target !== arena && e.target?.closest?.("button, input, select, textarea, summary, a[href], [contenteditable=true], [role=dialog], [data-interface]");
    const canGesture = () => G.state === "play" && !G.gates && !document.hidden;
    const capture = (e) => { if (e.isTrusted) { arena.setPointerCapture(e.pointerId); captured.add(e.pointerId); } };
    // Touch: the first finger flies him (relative, like a trackpad), the second aims where it
    // rests. A third is ignored. Either finger can lift without disturbing the other.
    function down(e) {
      if (onControl(e)) { touchGestures.cancel(); return; }
      if (G.state !== "play" && G.state !== "intro") return;
      arena.focus({ preventScroll: true });
      G.snd.unlock();
      if (e.button === 2) { G.bomb(); e.preventDefault(); return; }
      const p = pt(e);
      if (e.pointerType === "touch") {
        inp.touch = true;
        if (e.pointerId === inp.pid || e.pointerId === inp.aid) { e.preventDefault(); return; }
        // A touch already down outside the arena owns the primary pointer. It
        // must not combine with new fingers on the playfield to fire a bomb.
        const firstOnField = inp.pid === null && inp.aid === null;
        touchGestures.down(e.pointerId, e.clientX, e.clientY, performance.now(), canGesture() && !(firstOnField && e.isPrimary === false));
        if (inp.pid === null) {
          inp.pid = e.pointerId; inp.lx = p.x; inp.ly = p.y;
          if (G.control === "thrust") { inp.tx = p.x; inp.ty = p.y; }
          else if (G.control === "twin" || inp.usingKeys) { inp.tx = P.x; inp.ty = P.y; }
        } else if (inp.aid === null) {
          inp.aid = e.pointerId; inp.ax = p.x; inp.ay = p.y;
        } else { e.preventDefault(); return; }
      } else {
        inp.touch = false;
        inp.ax = p.x; inp.ay = p.y;
        if (G.control !== "twin") { inp.tx = p.x; inp.ty = p.y; }
        inp.held = true;
      }
      capture(e);
      inp.usingKeys = false;
      e.preventDefault();
    }
    function move(e) {
      if (G.state !== "play" || onControl(e)) return;
      const p = pt(e);
      if (e.pointerType === "touch") {
        touchGestures.move(e.pointerId, e.clientX, e.clientY, performance.now());
        if (e.pointerId === inp.aid) { inp.ax = p.x; inp.ay = p.y; return; }
        if (e.pointerId !== inp.pid) return;
        if (G.control === "thrust") { inp.tx = p.x; inp.ty = p.y; }
        else {
          inp.tx = clamp(inp.tx + (p.x - inp.lx) * 1.3, 16, G.W - 16);
          inp.ty = clamp(inp.ty + (p.y - inp.ly) * 1.3, 26, G.H - 22);
        }
        inp.lx = p.x; inp.ly = p.y;
      } else {
        inp.touch = false;
        inp.ax = p.x; inp.ay = p.y;
        if (G.control !== "twin") { inp.tx = p.x; inp.ty = p.y; }
      }
      inp.usingKeys = false;
    }
    function up(e) {
      captured.delete(e.pointerId);
      if (e.pointerType !== "touch") inp.held = false;
      const completed = e.pointerType === "touch" && e.type === "pointerup" && canGesture() && !onControl(e);
      const bomb = touchGestures.up(e.pointerId, e.clientX, e.clientY, performance.now(), completed);
      if (e.pointerId === inp.pid) inp.pid = null;
      if (e.pointerId === inp.aid) inp.aid = null;
      if (bomb) G.bomb();
    }
    function release() {
      touchGestures.reset();
      for (const id of captured) if (arena.hasPointerCapture?.(id)) arena.releasePointerCapture(id);
      captured.clear();
      inp.pid = null; inp.aid = null;
    }
    function stop() {
      if (G.state !== "play" && G.state !== "intro" && G.state !== "down" && G.state !== "pause" && G.state !== "cutscene") return;
      bossScenes.cancel(); pauseWanted = held = false;
      G.state = "play"; G.quit = true; o.revive?.(null); o.explain?.(null); G.finish(false);
    }
    function key(e) {
      if (e.target !== arena || e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
      const dn = e.type === "keydown", k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (dn && k === "Escape" && G.state !== "idle") { e.preventDefault(); stop(); return; }
      if (dn && k === "p" && !e.repeat) { e.preventDefault(); pause(); return; }
      if (G.state !== "play" && G.state !== "intro") return;
      // Number keys answer an open gate directly: the choice never depends on aim, charge or flying skill.
      if (dn && /^[1-4]$/.test(k) && G.gates && G.gates.st === 0) { e.preventDefault(); G.answerGate(Number(k) - 1); return; }
      if (onControl(e)) return;
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " ", "w", "a", "s", "d", "Shift", "x"].includes(k)) return;
      if (k !== "Shift") e.preventDefault(); inp.keys[k] = dn;
      if (dn && (k === " " || k === "x") && !e.repeat) G.bomb();
    }
    const menu = (e) => e.preventDefault();
    // A control can keep keyboard focus without stealing a steering finger.
    const blur = () => { inp.keys = {}; inp.held = false; touchGestures.cancel(); };
    function resetFlightInput() {
      release();
      inp.keys = {}; inp.held = false; inp.usingKeys = false;
      inp.tx = P.x; inp.ty = P.y;
      P.focus = false; P.manual = false;
    }
    G.resetFlightInput = resetFlightInput;
    for (const event of ["downed", "explainStart", "finish"]) G.on(event, resetFlightInput);
    G.on("gateStart", touchGestures.cancel);
    const hidden = () => { if (document.hidden) resetFlightInput(); };
    const otherTouch = (e) => {
      if (e.pointerType === "touch" && (inp.pid !== null || inp.aid !== null) &&
          (onControl(e) || !e.composedPath().includes(arena))) touchGestures.cancel();
    };
    const bindings = [
      [arena, "pointerdown", down], [arena, "pointermove", move], [arena, "pointerup", up],
      [arena, "pointercancel", up], [arena, "lostpointercapture", up], [arena, "keydown", key],
      [arena, "keyup", key], [arena, "contextmenu", menu], [arena, "blur", blur], [window, "blur", resetFlightInput],
      [window, "visibilitychange", hidden, true], [window, "pointerdown", otherTouch, true],
    ];
    const bind = () => { for (const [target, event, fn, capture] of bindings) target.addEventListener(event, fn, capture); };
    const unbind = () => {
      for (const [target, event, fn, capture] of bindings) target.removeEventListener(event, fn, capture);
      release();
    };

    function start(scene) {
      if (disposed || G.state !== "idle") return false;
      size(); G.pal = PAL[G.theme]; G.dark = G.theme === "term"; collect(); heap = new Float32Array(Math.ceil(G.W / 22) + 1);
      G.foes = []; G.shots = []; G.bul = []; G.picks = []; G.helpers = []; G.timers = []; fx.shocks = []; G.gates = null; G.boss = null; G.ring = null; G.tldr = null;
      G.tempWeapon = null; G.tempWeaponT = 0;
      G.score = 0; G.mult = 1; G.chain = 0; G.comboT = 0; G.kills = 0; G.grazes = 0; G.meter = 0; G.rattled = 0; G.won = false; G.quit = false; returned = false; G.res = { gates: [], myths: [] };
      G.energy = G.energy0 = G.care.charge; G.cellT = 0;
      hitT = 0; lastHit = -99; calmT = 0; usedWind = pauseWanted = held = false; G.mercy = 0; G.sparks = 0; G.T = 0; fx.slow = 1; fx.slowT = 0; fx.stop = 0; fx.shake = 0; fx.kx = 0; fx.ky = 0; fx.flash = 0; fx.hit = 0; fx.on = 0; fx.speed = 0.3; G.label = "";
      Object.assign(P, { scale: 0.62, x: G.home.x, y: G.home.y, vx: 0, vy: 0, tilt: 0, inv: 0, hearts: 4, bombs: G.care.shine >= 0.9 ? 3 : 2, power: scene === "boss" ? 3 : scene === "myth" ? 2 : 1, shotT: 0.5, vol: 0, anim: o.rows.launch === undefined ? "hover" : "launch", animT: 0, focus: false, left: false, thrust: 0, aim: -Math.PI / 2, lock: null, fireT: 9, mire: 0, manual: false, flick: 0, seed: Math.random() * TAU });
      P.pw = PW[P.power - 1] + (G.loadout.perks.headStart || 0); inp.keys = {}; inp.held = false; inp.pid = null; inp.aid = null; inp.touch = false; inp.usingKeys = false; inp.tx = G.W / 2; inp.ty = G.H * 0.7; inp.ax = G.W / 2; inp.ay = 0;
      G.state = "intro";
      G.emit("start", { scene }); script = RecessPatterns.script(G, scene);
      bind(); lastTs = performance.now(); raf = requestAnimationFrame(frame); if (o.phase) o.phase("play");
      return true;
    }
    // A pack compiled by the AI director may give its boss lines (pack.boss.taunts). They are jokes on the boss.
    const taunt = (e, text) => { if (text && G.J) G.J.pop(e.x, e.y + (e.h || 60) / 2 + 30, "“" + text + "”", G.pal.ink, 12, 2.6); };
    let lowSaid = false;
    const bossScenes = createBossScenes(G);
    G.on("start", () => { lowSaid = false; });
    G.on("bossSpawn", ({ e }) => {
      G.res.bossName = G.label;
      if (bossScenes.open(e)) {
        hitT = 0; // the entrance also clears any pending hit from the previous wave
        return;
      }
      G.later(1.2, () => { const t = wallTaunts(e); if (t && G.boss === e) taunt(e, t.intro); });
    });
    function wallTaunts(e) { return e.k === "wall" ? G.pack.boss?.taunts : undefined; }
    G.on("bossPhase", (d) => { const t = wallTaunts(d.e); if (t && !d.first && t.phase?.length) G.later(0.9, () => { if (G.boss === d.e) taunt(d.e, t.phase[(d.stage - 1) % t.phase.length]); }); });
    G.on("foeHit", (d) => { const t = wallTaunts(d.e); if (t && !lowSaid && d.e === G.boss && d.e.hp < d.e.max * 0.2) { lowSaid = true; taunt(d.e, t.low); } });
    G.on("bossDeath", (d) => { const t = wallTaunts(d.e); if (t) taunt(d.e, t.defeat); });
    // The installation order matches the authored game. Each module is scoped to this run.
    for (const event of ["start", "finish", "downed", "gateStart"]) G.on(event, () => { G.bombFields = []; });
    G.on("start", () => { bombT = 0; });
    for (const install of [A.install, installAudio, installFeedback, installBullets, installPatterns]) install(G);
    return {
      start, stop, pause, resume, bomb: G.bomb, answerGate: (i) => G.answerGate(i), placeGate: (y) => G.placeGate(y),
      advanceBossScene: bossScenes.advance, skipBossScene: bossScenes.skip,
      get state() { return G.state; },
      /** Remaining firing charge minus the charge this run started with, in [-1, 1]. */
      get chargeDelta() { return G.chargeDelta(); },
      setCalm(value) { G.calm = Boolean(value); },
      setCondition(condition) {
        G.care = {
          charge: clamp(condition.charge, 0, 1),
          tune: clamp(condition.tune, 0, 1),
          shine: clamp(condition.shine, 0, 1),
        };
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        G.state = "idle";
        bossScenes.cancel();
        cancelAnimationFrame(raf);
        G.timers.length = 0;
        unbind();
        window.removeEventListener("scroll", dropRect, { capture: true });
        window.removeEventListener("resize", dropRect);
        for (const w of G.words) w.el.style.visibility = "";
        for (const el of thread.querySelectorAll(".stir")) el.classList.remove("stir");
        post?.dispose();
        G.snd.dispose();
      },
    };
  }
  return { create };
})();
