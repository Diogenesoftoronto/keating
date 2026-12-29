// Each painted object occupies one 128px cell. Crop the gutter so sizes here and
// in the simulation both describe the visible object, not its transparent square.
const cells = {
  dot: [18, 23, 92, 93], point: [140, 30, 102, 82], orb: [268, 18, 99, 101], nib: [424, 12, 46, 108],
  spark: [13, 138, 101, 107], card: [135, 149, 118, 92], cell: [288, 138, 59, 109], pod: [394, 141, 106, 106],
  heart: [3, 281, 123, 80], gear: [138, 265, 108, 108], spring: [267, 267, 104, 104], bolt: [397, 267, 100, 105],
  bulb: [25, 392, 75, 111], post: [159, 387, 64, 115], ink: [263, 393, 111, 103], flash: [387, 385, 119, 119],
};

export function parts(G) {
  const image = G.o?.parts;
  return image?.complete && image.naturalWidth === 512 && image.naturalHeight === 512 ? image : null;
}

export function paint(c, image, name, x, y, size) {
  const [sx, sy, w, h] = cells[name], scale = size / Math.max(w, h);
  c.drawImage(image, sx, sy, w, h, x - w * scale / 2, y - h * scale / 2, w * scale, h * scale);
}

const pickups = { s: ["spark", 17], c: ["card", 29], e: ["cell", 31], w: ["pod", 29], h: ["heart", 36] };
export function paintPickup(c, G, p) {
  const image = parts(G), item = pickups[p.k];
  if (!image || !item) return false;
  const [name, size] = item;
  const sway = G.calm ? 0 : Math.sin(G.T * 4 + p.x * .09);
  if (p.k === "w" || p.k === "e") {
    c.strokeStyle = G.pal.deep;
    c.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + (G.calm ? 0 : G.T * 1.5);
      c.beginPath(); c.arc(0, 0, 19, a, a + .66); c.stroke();
    }
  }
  c.rotate(sway * (p.k === "s" ? .22 : .1));
  paint(c, image, name, 0, 0, size);
  if (G.dark && p.k === "s") {
    c.globalCompositeOperation = "lighter";
    paint(c, image, name, 0, 0, size);
  }
  return true;
}
