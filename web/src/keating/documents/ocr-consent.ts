/** A new model licence revision requires a new decision. */
const consentKey = "keating:document-reader:ocria-nano:v1.5.0:accepted";
let acceptedWithoutStorage = false;

export function hasOcrConsent(): boolean {
	if (acceptedWithoutStorage) return true;
	try { return window.localStorage.getItem(consentKey) === "yes"; }
	catch { return false; }
}

export function acceptOcrLicense(): void {
	try { window.localStorage.setItem(consentKey, "yes"); }
	catch { acceptedWithoutStorage = true; }
}

export const OCR_MODEL = "https://huggingface.co/llamaindex/OCRia-nano/tree/v1.5.0";
export const OCR_LICENSE = "/vendor/document-reader/OCRia-nano-LICENSE.txt";
