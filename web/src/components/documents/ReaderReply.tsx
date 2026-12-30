import { createContext, type ReactNode } from "react";
import { MarkdownBlock, MarkdownLinkOverride } from "../MarkdownBlock";
import { pageReferences } from "../../keating/papers/reading";

/** How a tutor's references to its source become links that open it. */
export interface Citations {
  /** Rewrites the references in a reply as Markdown links. `writtenAt` is when the reply was written, when that is known. */
  link: (markdown: string, writtenAt?: number) => string;
  /** Draws one of those links, or nothing for any other link. */
  render: (href: string, children: ReactNode) => ReactNode | undefined;
}

export interface ReaderPanel {
  cite: Citations;
  controls?: ReactNode;
  footer?: (turn: {
    session?: string;
    reply: string;
    draft: string;
    failed: boolean;
    busy: boolean;
    send: (text: string) => Promise<void>;
    retry?: () => void | Promise<void>;
  }) => ReactNode;
}
export const ReaderContext = createContext<ReaderPanel | undefined>(undefined);

export function ReaderReply({ reader, content, writtenAt, streaming }: {
  reader: ReaderPanel; content: string; writtenAt?: number; streaming?: boolean;
}) {
  return <MarkdownLinkOverride.Provider value={reader.cite.render}>
    <MarkdownBlock content={reader.cite.link(content, writtenAt)} streaming={streaming} />
  </MarkdownLinkOverride.Provider>;
}

/** `[p. 4]` opens page 4 of a paged document. */
export function pageCitations(count: number, open: (page: number) => void): Citations {
  return {
    link: (markdown) => pageReferences(markdown, count),
    render(href, children) {
      const page = Number(/^#paper-page-([1-9]\d*)$/.exec(href)?.[1]);
      return page <= count ? <button type="button" className="rd-cite" onClick={() => open(page)}>{children}</button> : undefined;
    },
  };
}
