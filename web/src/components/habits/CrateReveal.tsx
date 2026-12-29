import { useEffect, useRef, type ReactNode } from "react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button } from "../../design-system/kit";
import type { CrateFinds } from "../../keating/habits/collection";
import type { CrateRarity, HabitsCommand } from "../../keating/habits/contracts";
import { CRATE_NAMES, RARITY_NAMES } from "../../keating/habits/look-catalog";
import { useBotLook } from "../companion/use-bot-look";
import crates from "./art/habit-crates.webp";
import { KIT_SHEETS } from "./kit-art";
import { wear, wears } from "./outfit";
import { PiecePicture, Sprite } from "./PiecePicture";

export interface OpenedCrate { rarity: CrateRarity; finds: CrateFinds }

function Find({ picture, name, note, children }: { picture: ReactNode; name: string; note: ReactNode; children?: ReactNode }) {
  return <li data-glyph-host>{picture}<div><strong>{name}</strong>{note}</div>{children}</li>;
}

/** What came out of a crate. It stays until the learner puts it away, so nothing depends on catching a moment. */
export function CrateReveal({ crate: { rarity, finds }, act, show, close }: {
  crate: OpenedCrate; act(command: HabitsCommand): Promise<unknown>; show(id: string): void; close(): void;
}) {
  const look = useBotLook(), heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return <section className="crate-reveal" data-rarity={rarity} aria-labelledby="crate-reveal-title">
    <h3 id="crate-reveal-title" ref={heading} tabIndex={-1}><Sprite url={crates} cell={4} />Inside the {CRATE_NAMES[rarity]}</h3>
    <ul className="habit-list">
      {finds.pieces.map(piece => {
        const putOn = wear(piece), worn = wears(look, piece);
        return <Find key={piece.id} picture={<PiecePicture piece={piece} look={look} />} name={piece.name}
          note={<><p className="habit-muted">{RARITY_NAMES[piece.rarity]}{!putOn && ". It has gone on his shelf"}</p><p className="crate-reveal__lore">{piece.lore}</p></>}>
          {putOn && <Button disabled={worn} onClick={() => void act(putOn)}>{worn ? "On him now" : "Put it on"}</Button>}
          <Button variant="ghost" onClick={() => show(piece.id)}>See it in the workshop</Button>
        </Find>;
      })}
      {finds.shards > 0 && <Find picture={<Sprite url={KIT_SHEETS.extras} cell={7} />} name={finds.shards === 1 ? "A blueprint shard" : `${finds.shards} blueprint shards`}
        note={<p className="habit-muted">There was nothing new to put in this one. The workshop trades shards for pieces no crate can hold.</p>} />}
      {finds.shields > 0 && <Find picture={<KeatingGlyph name="shield" size={34} />} name="A Streak Rescue Shield"
        note={<p className="habit-muted">It buys one more try when you rescue a streak.</p>} />}
      {finds.vouchers > 0 && <Find picture={<Sprite url={crates} cell={7} />} name="A 2× Workshop Points voucher"
        note={<p className="habit-muted">Use it just before you study. It doubles workshop points for 30 minutes or two activities.</p>} />}
    </ul>
    <Button variant="ghost" onClick={close}>Put the crate away</Button>
  </section>;
}
