import { createContext, type ReactNode } from "react";
import { MarkdownBlock, MarkdownLinkOverride } from "../MarkdownBlock";
import { pageReferences } from "../../keating/paper-reader";

export interface ReaderPanel {
  pageCount: number;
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
  onPage: (page: number) => void;
}
export const ReaderContext = createContext<ReaderPanel | undefined>(undefined);

export function ReaderReply({ reader, content, streaming }: {
  reader: ReaderPanel; content: string; streaming?: boolean;
}) {
  function renderCitation(href: string, children: ReactNode) {
    const page = Number(/^#paper-page-([1-9]\d*)$/.exec(href)?.[1]);
    if (page <= reader.pageCount) {
      return <button type="button" className="rd-cite" onClick={() => reader.onPage(page)}>{children}</button>;
    }
  }
  return <MarkdownLinkOverride.Provider value={renderCitation}>
    <MarkdownBlock content={pageReferences(content, reader.pageCount)} streaming={streaming} />
  </MarkdownLinkOverride.Provider>;
}
