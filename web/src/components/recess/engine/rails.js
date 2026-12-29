import { paint, parts } from "./parts.js";

// No knowledge of the right lane leaks into the tell. A missed barrier locks
// shut. The right one still opens, giving the reader time to see the way out.
export function gateArm(gate, i, calm) {
  if (gate.st !== 1) return 0;
  if (gate.a[i].ok) {
    if (calm) return 1;
    const t = Math.min(1, gate.t / .32);
    return 1 - (1 - t) ** 3 + Math.sin(t * Math.PI) * .14;
  }
  if (calm || i !== gate.pick || gate.t >= .2) return 0;
  return -.13 * Math.sin(gate.t * Math.PI / .2);
}

export function drawRails(c, G, gate, height) {
  const atlas = parts(G);
  if (!atlas) return false;
  const width = G.W / gate.a.length, reach = Math.min(width * .5 - 10, 82);
  const y = gate.y + height / 2 + 11;
  const p = G.pal;
  c.save();
  c.lineCap = "round";
  for (let i = 0; i < gate.a.length; i++) {
    const center = (i + .5) * width;
    const turn = gateArm(gate, i, G.calm);
    const opened = gate.st === 1 && gate.a[i].ok;
    const missed = gate.st === 1 && i === gate.pick && !opened;
    c.globalAlpha = gate.st && !opened && !missed ? .32 : 1;
    for (const sign of [-1, 1]) {
      const base = center + sign * reach;
      c.save(); c.translate(base, y);
      c.scale(-sign, 1); c.rotate(turn * 1.32);
      c.beginPath(); c.moveTo(0, 0); c.lineTo(reach - 4, 0);
      c.lineWidth = 8; c.strokeStyle = "#49331f"; c.stroke();
      c.lineWidth = 6; c.strokeStyle = "#ffe6b3"; c.stroke();
      c.setLineDash([7, 9]); c.lineCap = "butt";
      c.strokeStyle = opened ? "#198653" : missed ? "#b6381e" : "#ac682f"; c.stroke();
      c.restore();
      paint(c, atlas, "post", base, y - 3, 30);
      if (opened || missed) {
        c.beginPath(); c.arc(base, y - 14, 4, 0, G.TAU);
        c.fillStyle = opened ? p.phos : p.red; c.fill();
      }
    }
    if (opened || missed) {
      const x = center, cy = y + 10;
      c.beginPath(); c.arc(x, cy, 11, 0, G.TAU);
      c.fillStyle = p.card; c.fill();
      c.strokeStyle = opened ? p.deep : p.red; c.lineWidth = 2; c.stroke();
      c.beginPath();
      if (opened) {
        c.moveTo(x - 5, cy); c.lineTo(x - 1, cy + 4); c.lineTo(x + 5, cy - 4);
      } else {
        c.moveTo(x - 4, cy - 4); c.lineTo(x + 4, cy + 4);
        c.moveTo(x + 4, cy - 4); c.lineTo(x - 4, cy + 4);
      }
      c.stroke();
    }
  }
  c.restore();
  return true;
}
