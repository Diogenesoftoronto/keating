const files = import.meta.glob<string>("../../../node_modules/pdfjs-dist/cmaps/*.bcmap", { query: "?url&no-inline", import: "default", eager: true });

/** The address of every character table of pdf.js, by its file name. Few files need one, so this list is a module of its own. */
export const CHARACTER_TABLES = new Map(Object.entries(files).map(([path, address]) => [path.slice(path.lastIndexOf("/") + 1), address]));
