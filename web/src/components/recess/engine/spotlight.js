import { paint, parts } from "./parts.js";

// Only the camera moves. Every machine keeps its authored entrance and hit area.
export function spotlight(c, G, boss) {
  const atlas = parts(G);
  if (!atlas) return;
  const time = G.calm ? 0 : G.RT;
  const scale = Math.min(2.15, G.W * .58 / boss.w, G.H * .32 / boss.h);
  const r = Math.max(boss.w, boss.h) * scale;
  c.translate(boss.x, G.H * .34 + (boss.y - boss.ty));
  const light = c.createRadialGradient(0, 0, 0, 0, 0, r * 1.18);
  light.addColorStop(0, G.dark ? "#ffc55e99" : "#f3c87ca6");
  light.addColorStop(.58, G.dark ? "#c8903d36" : "#d2a35835");
  light.addColorStop(1, "#dfac5600");
  c.fillStyle = light;
  c.fillRect(-r * 1.2, -r * 1.2, r * 2.4, r * 2.4);
  c.save();
  c.rotate(time * .075);
  c.fillStyle = G.dark ? "#ffdf9e16" : "#fffbdf77";
  for (let i = 0; i < 14; i++) {
    c.rotate(G.TAU / 14);
    c.beginPath(); c.moveTo(0, 0); c.lineTo(r * .8, -r * .065);
    c.lineTo(r * .8, r * .065); c.fill();
    if (i % 3 === 1) paint(c, atlas, "flash", r * .61, 0, 14 + Math.sin(time * 4 + i) * 5);
  }
  c.restore();
  c.scale(scale, scale);
  c.translate(-boss.x, -boss.y);
}

export function wear(c, G, e) {
  const atlas = parts(G);
  if (!atlas || !e.max || e.hp <= 0 || e.hp > e.max * .66) return;
  // Steam escapes from an outside seam, away from the open joint and both eyes.
  const critical = e.hp <= e.max * .33;
  for (const side of critical ? [-1, 1] : [-1]) {
    const anchor = e.bossLobes?.[side < 0 ? 0 : 1] ?? e;
    const x = anchor.x + side * e.w * (e.bossLobes ? .11 : .29);
    const y = anchor.y - e.h * .22;
    c.save();
    paint(c, atlas, "ink", x, y, 16);
    paint(c, atlas, "flash", x, y, critical ? 13 : 8);
    if (!G.calm) for (let i = 0; i < 3; i++) {
      const t = (G.T * 1.55 + i / 3 + side * .1 + 1) % 1;
      c.globalAlpha = .62 * (1 - t);
      c.fillStyle = G.dark ? "#ffe3bd" : "#6a533a";
      c.beginPath();
      c.arc(x + side * t * 16 + Math.sin(7 * t) * 3, y - t * 45, 3 + t * 7, 0, G.TAU);
      c.fill();
    }
    c.restore();
  }
}
