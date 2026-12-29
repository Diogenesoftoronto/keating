/** Which licence a file holds, told by the phrases that only that licence uses. */

const APACHE = /apache license version 2\.0,? january 2004/;
const SIGNATURES: ReadonlyArray<readonly [spdx: string, phrase: RegExp, also?: RegExp]> = [
  ["MIT", /permission is hereby granted, free of charge, to any person obtaining a copy/, /the above copyright notice and this permission notice/],
  ["MIT-0", /permission is hereby granted, free of charge, to any person obtaining a copy/],
  ["ISC", /permission to use, copy, modify, and\/?(?:or)? ?distribute this software for any purpose with or without fee is hereby granted/, /provided that the above copyright notice/],
  ["0BSD", /permission to use, copy, modify, and\/?(?:or)? ?distribute this software for any purpose with or without fee is hereby granted/],
  ["Apache-2.0", APACHE],
  ["Apache-2.0", /licensed under the apache license, version 2\.0/],
  ["BSD-4-Clause", /redistribution and use in source and binary forms/, /all advertising materials mentioning features/],
  ["BSD-3-Clause", /redistribution and use in source and binary forms/, /(?:neither the names? of|the names? of the .{1,80} may not be used|may not be used to endorse or promote)/],
  ["BSD-2-Clause", /redistribution and use in source and binary forms/],
  ["MPL-2.0", /mozilla public license,? version 2\.0/],
  ["AGPL-3.0", /gnu affero general public license version 3/],
  ["LGPL-3.0", /gnu lesser general public license version 3/],
  ["LGPL-2.1", /gnu lesser general public license version 2\.1/],
  ["GPL-3.0", /gnu general public license version 3/],
  ["GPL-2.0", /gnu general public license version 2/],
  ["Unlicense", /this is free and unencumbered software released into the public domain/],
  ["CC0-1.0", /cc0 1\.0 universal/],
  ["CC-BY-SA-4.0", /attribution-sharealike 4\.0 international/],
  ["CC-BY-4.0", /attribution 4\.0 international/],
  ["BSL-1.0", /boost software license - version 1\.0/],
  ["Zlib", /altered source versions must be plainly marked as such/],
  ["EPL-2.0", /eclipse public license - v 2\.0/],
  ["Artistic-2.0", /the artistic license 2\.0/],
  ["BUSL-1.1", /business source license 1\.1/],
  ["WTFPL", /do what the fuck you want to public license/],
];

/** The SPDX id of the licence whose wording appears first in the text, or null when none is recognised. */
export function detectLicense(text: string): string | null {
  const words = text.toLowerCase().replace(/[*#>_"`]|\/\//g, " ").replace(/\s+/g, " ");
  let best: string | null = null;
  let first = Infinity;
  for (const [spdx, phrase, also] of SIGNATURES) {
    const at = phrase.exec(words)?.index;
    if (at !== undefined && at < first && (!also || also.test(words))) { best = spdx; first = at; }
  }
  return best;
}

/** Names a repository gives its licence file, most usual first. */
export function licenceFileOrder(name: string): number {
  const lower = name.toLowerCase();
  if (/^licen[cs]e(?:\.(?:md|txt|rst))?$/.test(lower)) return 0;
  if (/^(?:un)?licen[cs]e\b|^copying(?:\.\w+)?$/.test(lower)) return 1;
  return /\.licen[cs]e$/.test(lower) ? 2 : -1;
}
