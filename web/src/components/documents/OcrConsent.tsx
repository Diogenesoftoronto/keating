import { Button } from "../../design-system/kit";
import { acceptOcrLicense, OCR_LICENSE, OCR_MODEL } from "../../keating/documents/ocr-consent";

export function OcrConsent({ onEnable }: { onEnable: () => void }) {
	return <div>
		<p>Read scans on this device with LlamaIndex’s <a href={OCR_MODEL} target="_blank" rel="noreferrer">OCRia-nano</a> (about 55 MB).
			By enabling it, you agree to the <a href={OCR_LICENSE} target="_blank" rel="noreferrer">model license and use restrictions</a>.</p>
		<Button size="sm" variant="primary" glyph="scan" onClick={() => { acceptOcrLicense(); onEnable(); }}>Enable scanned-page reading</Button>
	</div>;
}
