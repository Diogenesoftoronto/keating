import { useState } from "react";

/** The board owns its shape and fallback. A slow or broken picture never takes their place. */
export function GameArt({ src, className }: { src: string; className?: string }) {
  const [loaded, setLoaded] = useState<string>();
  const ready = loaded === src;
  return <img key={src} className={className} src={src} alt="" aria-hidden="true" draggable={false} decoding="async"
    style={ready ? undefined : { display: "none" }} data-ready={ready || undefined}
    onLoad={() => setLoaded(src)} onError={() => setLoaded(undefined)} />;
}
