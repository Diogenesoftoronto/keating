import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Button } from "../../design-system/kit";
import { deleteDocument, documentId } from "../../keating/documents/document-store";
import { ingestDocument, type IngestedDocument } from "../../keating/documents/ingest-document";
import { progressLabel, type ReadProgress } from "../../keating/documents/types";
import { DocumentReader } from "./DocumentReader";
import sampleUrl from "./fixtures/standing-waves-mixed.pdf?url";

/**
 * The real reader, running in this browser: pick a PDF, watch it being read,
 * then open it. The sample has one page with a text layer and two scanned
 * pages, so both paths run. The first scanned page downloads the reading model
 * (about 55 MB, kept by the browser afterwards).
 */
function Intake() {
  const [progress, setProgress] = useState<ReadProgress | null>(null);
  const [document, setDocument] = useState<IngestedDocument | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [failure, setFailure] = useState("");
  const [open, setOpen] = useState(false);
  const read = async (file: File) => {
    setDocument(null);
    setFailure("");
    setProgress({ stage: "opening" });
    const started = performance.now();
    try {
      // Read from scratch every time here, so the demo shows the reading and not the stored copy.
      await deleteDocument(await documentId(new Uint8Array(await file.arrayBuffer()))).catch(() => {});
      setDocument(await ingestDocument(file, { onProgress: setProgress }));
      setSeconds(Math.round((performance.now() - started) / 100) / 10);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setProgress(null);
    }
  };
  const readSample = async () => {
    const blob = await (await fetch(sampleUrl)).blob();
    await read(new File([blob], "standing-waves.pdf", { type: "application/pdf" }));
  };
  const scanned = document?.pages.filter((page) => page.source === "ocr").length ?? 0;
  return (
    <div style={{ display: "grid", gap: 14, maxWidth: 680, padding: 28, font: "15px/1.5 var(--font-ui)", color: "var(--ink)" }}>
      <h2 style={{ margin: 0, font: "600 20px/1.3 var(--font-ui)" }}>Read a document on this device</h2>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
        <Button variant="primary" glyph="scan" busy={Boolean(progress)} onClick={() => void readSample()}>Read the sample</Button>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          or your own PDF
          <input type="file" accept="application/pdf,.pdf" disabled={Boolean(progress)}
            onChange={(event) => { const file = event.target.files?.[0]; if (file) void read(file); }} />
        </label>
      </div>
      {progress ? <p role="status" style={{ margin: 0 }}>{progressLabel(progress)}…</p> : null}
      {failure ? <p role="alert" style={{ margin: 0, color: "var(--destructive)" }}>{failure}</p> : null}
      {document ? (
        <>
          <p style={{ margin: 0 }} data-testid="summary">
            Read {document.pages.length} pages in {seconds} s, {scanned} of them from scans. {document.saved ? "Stored on this device." : "Not stored."}
          </p>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {document.preview ? <img src={document.preview} alt="First page" style={{ width: 64, boxShadow: "0 0 0 1px var(--line)" }} /> : null}
            <Button onClick={() => setOpen(true)}>Open the reader</Button>
          </div>
          <details>
            <summary>What the tutor receives</summary>
            <pre style={{ maxHeight: 320, overflow: "auto", padding: 12, border: "1px solid var(--line)", font: "12px/1.5 var(--mono-body)", whiteSpace: "pre-wrap" }}>{document.text}</pre>
          </details>
        </>
      ) : null}
      {open && document ? <DocumentReader documentId={document.id} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

const meta = {
  title: "Documents/Reader",
  component: Intake,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Intake>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Pick a file or the sample and watch it being read. Nothing runs until you press a button. */
export const TryIt: Story = {};

/** Reads the sample end to end: a text page, two scanned pages through OCR, then the reader. Needs the network once, for the model. */
export const ReadsTheSample: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Read the sample" }));
    const summary = await canvas.findByTestId("summary", undefined, { timeout: 240_000 });
    await expect(summary).toHaveTextContent("Read 3 pages");
    await expect(summary).toHaveTextContent("2 of them from scans");
    await userEvent.click(canvas.getByRole("button", { name: "Open the reader" }));
    const reader = within(await within(document.body).findByRole("dialog", { name: "standing-waves.pdf" }));
    await waitFor(() => expect(reader.getByRole("heading", { name: /Standing Waves/ })).toBeVisible());
    await userEvent.click(reader.getByRole("button", { name: "Page 3, read from a scan" }));
    await waitFor(() => expect(reader.getByText(/titration of acetic acid/i)).toBeVisible());
    await expect(reader.getByRole("cell", { name: "21.35" })).toBeVisible();
  },
};
