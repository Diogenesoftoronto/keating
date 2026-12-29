import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { STANDARD_KIT, STANDARD_LOOK, type CurrentBotLook } from "../../keating/habits/bot-look";
import type { CollectionPiece } from "../../keating/habits/collection";
import { cosmetic } from "../../keating/habits/look-catalog";
import { KeatingBot } from "../KeatingBot";
import { liveFace } from "../companion/live-face";
import { drawFace } from "../companion/PixelScreen";
import type { KitSheet } from "./kit-art";
import { useKitSheet } from "./kit-picture";

/** One cell of an art sheet, four across and two down. */
export function Sprite({ url, cell, className = "" }: { url: string; cell: number; className?: string }) {
  return <span aria-hidden="true" className={`habit-sprite ${className}`} style={{
    backgroundImage: `url(${url})`, backgroundPosition: `${(cell % 4) * 100 / 3}% ${cell >= 4 ? 100 : 0}%`,
  }} />;
}

function KitSprite({ sheet, cell, look }: { sheet: KitSheet; cell: number; look: CurrentBotLook }) {
  return <Sprite url={useKitSheet(sheet, look)} cell={cell} />;
}

function FacePicture({ face, look }: { face: string; look: CurrentBotLook }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (context) drawFace(context, face === STANDARD_LOOK.face ? undefined : liveFace(face));
  }, [face]);
  return <span className="piece-face" aria-hidden="true" style={{ "--piece-color": cosmetic(look.screen)?.color } as CSSProperties}>
    <canvas ref={canvas} width={128} height={96} />
  </span>;
}

/** Boots have no art of their own, so this is him from the shins down. */
function BootsPicture({ boots, look }: { boots: string; look: CurrentBotLook }) {
  const worn = useMemo(() => ({ ...look, kit: { ...STANDARD_KIT, boots } }), [look, boots]);
  return <span className="piece-boots" aria-hidden="true"><KeatingBot variant="body" frame={0} label="" look={worn} /></span>;
}

/** A piece as the catalogue shows it: a paint chip, a face on his glass, or the thing itself in his colours. */
export function PiecePicture({ piece, look }: { piece: CollectionPiece; look: CurrentBotLook }) {
  if (!("part" in piece)) {
    return piece.art ? <KitSprite sheet={piece.art.sheet} cell={piece.art.cell} look={look} /> : <BootsPicture boots={piece.id} look={look} />;
  }
  if (piece.part === "relic") return <KitSprite sheet="extras" cell={piece.cell ?? 0} look={look} />;
  if (piece.part === "face") return <FacePicture face={piece.id} look={look} />;
  return <span className="piece-chip" data-part={piece.part} data-finish={piece.finish} aria-hidden="true" style={{ "--piece-color": piece.color } as CSSProperties} />;
}
