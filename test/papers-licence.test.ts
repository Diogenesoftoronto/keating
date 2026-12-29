import { describe, expect, test } from "bun:test";
import { isOpenLicence, licenceMeaning, readLicence } from "../shared/papers/licence.js";

describe("readLicence", () => {
  test.each([
    ["https://creativecommons.org/licenses/by/4.0/", "cc-by-4.0", "CC BY 4.0", true],
    ["http://creativecommons.org/licenses/by/3.0/igo/", "cc-by-3.0-igo", "CC BY 3.0 IGO", true],
    ["http://creativecommons.org/licenses/by-sa/4.0", "cc-by-sa-4.0", "CC BY-SA 4.0", true],
    ["https://creativecommons.org/licenses/by/4.0/legalcode", "cc-by-4.0", "CC BY 4.0", true],
    ["https://creativecommons.org/licenses/by/4.0/deed.en", "cc-by-4.0", "CC BY 4.0", true],
    ["https://creativecommons.org/licenses/by-nc/2.0/uk/", "cc-by-nc-2.0-uk", "CC BY-NC 2.0 UK", false],
    ["cc by", "cc-by", "CC BY", true],
    ["cc_by", "cc-by", "CC BY", true],
    ["CC0", "cc0-1.0", "CC0 1.0", true],
    ["http://creativecommons.org/publicdomain/zero/1.0/", "cc0-1.0", "CC0 1.0", true],
    ["https://creativecommons.org/publicdomain/mark/1.0/", "public-domain", "Public domain", true],
    ["cc by-nc-nd", "cc-by-nc-nd", "CC BY-NC-ND", false],
    ["cc_by_nc", "cc-by-nc", "CC BY-NC", false],
    ["Creative Commons Attribution Non Commercial No Derivatives 4.0 International", "cc-by-nc-nd-4.0", "CC BY-NC-ND 4.0", false],
    ["Creative Commons Attribution 4.0 International", "cc-by-4.0", "CC BY 4.0", true],
    ["https://creativecommons.org/licenses/by-nd/4.0/", "cc-by-nd-4.0", "CC BY-ND 4.0", false],
    ["http://arxiv.org/licenses/nonexclusive-distrib/1.0/", "arxiv", "arXiv's own licence", false],
    ["arXiv.org perpetual, non-exclusive license", "arxiv", "arXiv's own licence", false],
  ])("%s", (text, id, name, open) => {
    const licence = readLicence(text)!;
    expect(licence).toMatchObject({ id, name });
    expect(licence.url).toMatch(/^https:\/\//);
    expect(isOpenLicence(licence)).toBe(open);
  });

  test.each(["", "cc_no", "https://www.elsevier.com/tdm/userlicense/1.0/", "http://www.springer.com/tdm", "© 2020 The Authors", "copyright", `cc by ${"x".repeat(400)}`])("claims nothing about %p", (text) => {
    expect(readLicence(text)).toBeUndefined();
  });

  test("says what each licence allows, and never more", () => {
    expect(licenceMeaning(undefined)).toContain("found no licence");
    expect(licenceMeaning(readLicence("cc by"))).toBe("Anyone may copy, change and share this paper, as long as you name its authors.");
    expect(licenceMeaning(readLicence("cc by-nc-nd"))).toBe("Anyone may copy and share this paper unchanged, as long as you name its authors and do not earn money with it.");
    expect(licenceMeaning(readLicence("https://creativecommons.org/licenses/by-nc-sa/3.0/"))).toBe("Anyone may copy, change and share this paper, as long as you name its authors, do not earn money with it and share your version under the same licence.");
  });
});
