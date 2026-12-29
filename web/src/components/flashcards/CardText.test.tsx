import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CardText } from "./CardText";

const shown = (text: string, plain = false) => renderToStaticMarkup(<CardText text={text} plain={plain} />);
const words = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#x27;", "'");

test("a card shows its maths, its lists and its listings", () => {
	expect(shown("The derivative of $\\sin(3x)$ is ____.")).toContain('class="katex"');
	expect(words(shown("Photosynthesis happens in the ____."))).toBe("Photosynthesis happens in the ____.");
	expect(shown("1. Prophase\n2. Metaphase")).toContain("<li>Prophase</li>");
	expect(shown("Which line is wrong?\n\n```\n1  while (a <= b) {\n2  }\n```")).toContain("<pre><code>1  while (a &lt;= b) {\n2  }\n</code></pre>");
});

test("nothing on a card can be pressed by itself, because the card is one button", () => {
	const html = shown("# The [cell](https://example.com) ![nucleus](https://example.com/n.png)");
	expect(words(html)).toBe("The cell nucleus");
	expect(html).not.toMatch(/<(?:a|img|h1)\b/);
});

test("a long name breaks between its words, and a path before its file name", () => {
	expect(shown("`keatingStorage.getQuestionChecks`")).toContain("<code>keating<wbr/>Storage.<wbr/>get<wbr/>Question<wbr/>Checks</code>");
	expect(shown("`web/src/keating/app-storage.ts`")).toContain("<code>web/<wbr/>src/<wbr/>keating/<wbr/>app-storage.ts</code>");
	expect(shown("`hasSafeRemoteUrl`")).toContain("<code>has<wbr/>Safe<wbr/>Remote<wbr/>Url</code>");
	expect(shown("`loadConfig()`")).toContain("<code>loadConfig()</code>");
});

test("an imported card is plain text: only its maths is typeset", () => {
	const text = "__init__ takes *args\n1. Array<T> costs $5 or $6 # not `code`";
	expect(words(shown(text, true))).toBe(text);
	expect(shown("Then \\(x^2\\) grows", true)).toContain('class="katex"');
});
