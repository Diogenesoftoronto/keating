/* What a board throws when something lands: sparks, score pops and a short shake. One canvas lies over the
 * board and draws only while something is in the air. In calm play none of it happens; every effect here
 * repeats something the board also shows and says. */

export type SparkTone = "good" | "bad" | "dust" | "scrap";
type Spot = Element | { x: number; y: number };

interface Spark { x: number; y: number; vx: number; vy: number; turn: number; spin: number; size: number; age: number; life: number; tone: SparkTone; color: string }
interface Pop { x: number; y: number; age: number; text: string; color: string }

/** How each kind of spark flies: speed, pull, drag, seconds in the air and size. */
const FLIGHT: Record<SparkTone, { speed: number; lift: number; pull: number; drag: number; life: number; size: number }> = {
  good: { speed: 210, lift: 40, pull: 340, drag: 1.6, life: 0.6, size: 4 },
  bad: { speed: 130, lift: 20, pull: 620, drag: 0.8, life: 0.55, size: 5 },
  dust: { speed: 90, lift: 10, pull: 46, drag: 1.9, life: 1.15, size: 3 },
  scrap: { speed: 120, lift: 90, pull: 420, drag: 1.4, life: 0.85, size: 6 },
};
const POP_SECONDS = 0.9;
const MAX_SPARKS = 220;

export class Effects {
  calm = false;
  private canvas: HTMLCanvasElement | null = null;
  private board: HTMLElement | null = null;
  private sparks: Spark[] = [];
  private pops: Pop[] = [];
  private frame = 0;
  private last = 0;

  attach(canvas: HTMLCanvasElement | null, board: HTMLElement | null) {
    this.canvas = canvas;
    this.board = board;
    if (!canvas) this.clear();
  }

  /** Sparks from the middle of an element, or from a point in the board. */
  burst(at: Spot, tone: SparkTone, count = 14) {
    const from = this.place(at);
    if (!from) return;
    const flight = FLIGHT[tone], color = this.color(`--arc-spark-${tone}`);
    for (let index = 0; index < count && this.sparks.length < MAX_SPARKS; index++) {
      const angle = Math.PI * 2 * (index + Math.random()) / count, speed = flight.speed * (0.45 + Math.random() * 0.75);
      this.sparks.push({
        x: from.x + Math.cos(angle) * 6, y: from.y + Math.sin(angle) * 6, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - flight.lift,
        turn: Math.random() * Math.PI, spin: (Math.random() - 0.5) * 9, size: flight.size * (0.6 + Math.random() * 0.8), age: 0,
        life: flight.life * (0.7 + Math.random() * 0.6), tone, color,
      });
    }
    this.start();
  }

  /** Points rising from where they were earned: on the right, clear of the words that earned them. `below` is how far under the top edge they start. */
  pop(at: Element, text: string, below = 10) {
    const from = this.place(at);
    if (!from) return;
    const box = at.getBoundingClientRect();
    this.pops.push({ x: from.x + Math.max(0, box.width / 2 - 34), y: from.y - box.height / 2 + below, age: 0, text, color: this.color("--arc-pop") });
    this.start();
  }

  shake(strength = 4) {
    if (this.calm) return;
    const by = Math.min(6, strength);
    this.board?.animate?.([0, -1, 0.8, -0.5, 0.25, 0].map(step => ({ transform: `translate(${step * by}px, ${-step * by * 0.4}px)` })), { duration: 190, easing: "linear" });
  }

  clear() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.sparks = [];
    this.pops = [];
  }

  private place(at: Spot): { x: number; y: number } | null {
    if (this.calm || !this.canvas) return null;
    if (!(at instanceof Element)) return at;
    const box = at.getBoundingClientRect(), base = this.canvas.getBoundingClientRect();
    return { x: box.left + box.width / 2 - base.left, y: box.top + box.height / 2 - base.top };
  }

  private color(name: string): string {
    return getComputedStyle(this.canvas!).getPropertyValue(name).trim() || "currentColor";
  }

  private start() {
    if (this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.draw);
  }

  private draw = (now: number) => {
    const { canvas } = this, ink = canvas?.getContext("2d");
    if (!canvas || !ink) { this.clear(); return; }
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const scale = Math.min(2, window.devicePixelRatio || 1), width = Math.round(canvas.clientWidth * scale), height = Math.round(canvas.clientHeight * scale);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    ink.setTransform(scale, 0, 0, scale, 0, 0);
    ink.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    this.sparks = this.sparks.filter(spark => (spark.age += dt) < spark.life);
    for (const spark of this.sparks) {
      const flight = FLIGHT[spark.tone], drag = Math.exp(-flight.drag * dt);
      spark.vx *= drag;
      spark.vy = spark.vy * drag + flight.pull * dt;
      spark.x += spark.vx * dt;
      spark.y += spark.vy * dt;
      spark.turn += spark.spin * dt;
      ink.globalAlpha = Math.min(1, (1 - spark.age / spark.life) * 1.6);
      ink.fillStyle = spark.color;
      ink.save();
      ink.translate(spark.x, spark.y);
      if (spark.tone !== "good") ink.rotate(spark.turn);
      if (spark.tone === "dust") { ink.beginPath(); ink.arc(0, 0, spark.size / 2, 0, 7); ink.fill(); }
      else ink.fillRect(-spark.size / 2, -spark.size / 2, spark.size, spark.tone === "scrap" ? spark.size * 0.6 : spark.size);
      ink.restore();
    }
    this.pops = this.pops.filter(pop => (pop.age += dt) < POP_SECONDS);
    ink.font = "700 17px 'Space Mono', ui-monospace, monospace";
    ink.textAlign = "center";
    for (const pop of this.pops) {
      const share = pop.age / POP_SECONDS;
      ink.globalAlpha = Math.min(1, (1 - share) * 2.4);
      ink.fillStyle = pop.color;
      ink.fillText(pop.text, pop.x, pop.y - 14 - 30 * (1 - (1 - share) ** 3));
    }
    ink.globalAlpha = 1;
    this.frame = this.sparks.length || this.pops.length ? requestAnimationFrame(this.draw) : 0;
  };
}
