/**
 * Runs a component of the web app without a browser, so that the rules inside
 * it can be recorded: its hooks keep their state, its effects run, and a test
 * reads what it shows and presses its buttons. Nothing has a place, and no
 * reference to an element is ever filled, unless the test gives a width: then
 * every element is as wide as that.
 */
import * as React from "../../../web/node_modules/react/index.js";

const react = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

/** An element of the page, or a component that was left closed. */
export interface Shown { type: string; props: any; children: (Shown | string)[] }

interface Hook { value?: any; deps?: unknown[]; end?: unknown }

const isSame = (left?: unknown[], right?: unknown[]) => !!left && !!right && left.length === right.length && left.every((item, place) => Object.is(item, right[place]));

/** What a test sees at first, and then only what is different after each step. */
export function changes<Look extends object>(look: () => Look, steps: (() => void)[]): Partial<Look>[] {
  let before = {} as Look;
  return [() => {}, ...steps].map((step) => {
    step();
    const [now, last] = [look(), before];
    before = now;
    const isNew = ([name, value]: [string, unknown]) => JSON.stringify(value) !== JSON.stringify(last[name as keyof Look]);
    return Object.fromEntries(Object.entries(now).filter(isNew)) as Partial<Look>;
  });
}

export const textOf = (shown: Shown | string): string => typeof shown === "string" ? shown : shown.children.map(textOf).join("");

export class Screen {
  /** What components put on `window` for tests, such as `keatingSortBoard`. */
  readonly window: any = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  private parts = new Map<string, Hook[]>();
  private visited = new Set<string>();
  private effects: (() => void)[] = [];
  private timers: { id: number; at: number; run: () => void }[] = [];
  private lastTimer = 0;
  private now = 0;
  private isStale = true;
  private page: (Shown | string)[] = [];
  private onResize = new Set<() => void>();
  private element = Object.defineProperty({}, "clientWidth", { get: () => this.width });

  /** The components in `closed` are not run. They stand on the page under their names, and their properties can be read. */
  constructor(private component: any, private props: object, private closed: Record<string, unknown> = {}, private width?: number) {
    this.inside(() => {});
  }

  /** Makes every element as wide as this. */
  resize(width: number) {
    this.width = width;
    this.inside(() => this.onResize.forEach((resized) => resized()));
  }

  all(test: (shown: Shown) => boolean): Shown[] {
    const search = (items: (Shown | string)[]): Shown[] =>
      items.flatMap((item) => typeof item === "string" ? [] : [...(test(item) ? [item] : []), ...search(item.children)]);
    return search(this.page);
  }

  one(name: string, test: (shown: Shown) => boolean): Shown {
    const [found, ...more] = this.all(test);
    if (!found || more.length) throw new Error(`There are ${found ? more.length + 1 : 0} of ${name}.`);
    return found;
  }

  /** The words in the elements of a class. */
  words(className: string): string[] {
    return this.all(({ props }) => String(props.className ?? "").split(" ").includes(className)).map(textOf);
  }

  buttons(): { name: string; isOpen: boolean }[] {
    return this.all(({ type }) => type === "button").map((button) => ({ name: button.props["aria-label"] ?? textOf(button), isOpen: !button.props.disabled }));
  }

  press(name: string) {
    this.act(this.one(`the button ${name}`, ({ type, props, children }) => type === "button" && (props["aria-label"] ?? children.map(textOf).join("")) === name));
  }

  choose(name: string, value: string) {
    const field = this.one(`the field ${name}`, ({ type, props }) => ["select", "input", "textarea"].includes(type) && props["aria-label"] === name);
    if (field.props.disabled) return;
    const target = { value, checked: value === "true" };
    this.inside(() => field.props.onChange({ target, currentTarget: target }));
  }

  act(button: Shown) {
    if (!button.props.disabled) this.inside(() => button.props.onClick({ preventDefault() {}, stopPropagation() {} }));
  }

  /** How long it takes until something happens by itself, in milliseconds. */
  get pause(): number | undefined {
    return this.timers.length ? Math.min(...this.timers.map(({ at }) => at)) - this.now : undefined;
  }

  /** Waits for the next thing that happens by itself. */
  wait() {
    if (this.pause === undefined) return;
    this.now += this.pause;
    const timer = this.timers.find(({ at }) => at === this.now)!;
    this.timers = this.timers.filter((other) => other !== timer);
    this.inside(timer.run);
  }

  /** Runs something as an event of the page, and then brings the page up to date. */
  inside<T>(event: () => T): T {
    const { window, document, setTimeout, clearTimeout, ResizeObserver } = globalThis as any;
    const { DEV } = process.env;
    const { onResize } = this;
    Object.assign(globalThis, {
      window: this.window,
      ResizeObserver: class {
        constructor(private resized: () => void) {}
        observe() { onResize.add(this.resized); }
        disconnect() { onResize.delete(this.resized); }
      },
      document: { addEventListener() {}, removeEventListener() {}, body: { style: {} } },
      setTimeout: (run: () => void, wait = 0) => {
        this.timers.push({ id: ++this.lastTimer, at: this.now + wait, run });
        return this.lastTimer;
      },
      clearTimeout: (id: number) => { this.timers = this.timers.filter((timer) => timer.id !== id); },
    });
    process.env.DEV = "1";
    try {
      const result = event();
      for (let round = 0; this.isStale; round += 1) {
        if (round > 50) throw new Error("The component never comes to rest.");
        this.render();
      }
      return result;
    } finally {
      Object.assign(globalThis, { window, document, setTimeout, clearTimeout, ResizeObserver });
      if (DEV === undefined) delete process.env.DEV;
      else process.env.DEV = DEV;
    }
  }

  private render() {
    this.isStale = false;
    this.visited.clear();
    this.page = this.expand({ type: this.component, props: this.props }, "");
    for (const [path, hooks] of this.parts) {
      if (this.visited.has(path)) continue;
      for (const { end } of hooks) if (typeof end === "function") end();
      this.parts.delete(path);
    }
    for (const effect of this.effects.splice(0)) effect();
  }

  private expand(node: any, path: string): (Shown | string)[] {
    if (node === null || node === undefined || typeof node === "boolean") return [];
    if (typeof node !== "object") return [String(node)];
    if (Array.isArray(node)) return node.flatMap((child, place) => this.expand(child, `${path}/${child?.key ?? place}`));
    const { type, props } = node;
    if (typeof type === "string") {
      if (this.width !== undefined && props.ref && typeof props.ref === "object") props.ref.current = this.element;
      return [{ type, props, children: this.expand(props.children, `${path}/${type}`) }];
    }
    const closed = Object.keys(this.closed).find((name) => this.closed[name] === type);
    if (closed) return [{ type: closed, props, children: [] }];
    if (typeof type === "symbol") return this.expand(props.children, path);
    if (typeof type !== "function") return this.expand({ type: type.type ?? type.render, props }, path);
    const here = `${path}/${type.name}`;
    return this.expand(type.prototype?.isReactComponent ? new type(props).render() : this.run(here, () => type(props)), here);
  }

  private run(path: string, component: () => unknown) {
    this.visited.add(path);
    const hooks = this.parts.get(path) ?? [];
    this.parts.set(path, hooks);
    let place = 0;
    const hook = (start: () => unknown): Hook => (hooks[place++] ??= { value: start() });
    const kept = (make: () => unknown, deps?: unknown[]) => {
      const own = hook(() => undefined);
      if (!isSame(own.deps, deps)) Object.assign(own, { value: make(), deps });
      return own.value;
    };
    const effect = (start: () => unknown, deps?: unknown[]) => {
      const own = hook(() => undefined);
      if (isSame(own.deps, deps)) return;
      own.deps = deps;
      this.effects.push(() => {
        if (typeof own.end === "function") own.end();
        own.end = start();
      });
    };
    const before = react.H;
    react.H = {
      useState: (start: unknown) => {
        const own = hook(() => typeof start === "function" ? start() : start);
        const set = (next: unknown) => {
          const value = typeof next === "function" ? next(own.value) : next;
          if (Object.is(value, own.value)) return;
          own.value = value;
          this.isStale = true;
        };
        return [own.value, set];
      },
      useRef: (current: unknown) => hook(() => ({ current })).value,
      useId: () => hook(() => `:${path}${place}:`).value,
      useMemo: kept,
      useCallback: (callback: unknown, deps?: unknown[]) => kept(() => callback, deps),
      useEffect: effect,
      useLayoutEffect: effect,
    };
    try {
      return component();
    } finally {
      react.H = before;
    }
  }
}
