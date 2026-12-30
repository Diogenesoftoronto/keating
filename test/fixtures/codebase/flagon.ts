/** A made-up package of one source file, with its tests written for tape. They take what the package builds, which is not in the repository. */
export const FLAGON: Readonly<Record<string, string>> = {
  "package.json": `{
  "name": "flagon",
  "version": "1.2.0",
  "description": "A tiny reader of command line flags",
  "main": "lib/index.js",
  "module": "lib/index.mjs",
  "license": "MIT",
  "files": ["lib"],
  "scripts": { "build": "bundt", "test": "tape test/*.js | tap-spec" },
  "devDependencies": { "bundt": "1.0.1", "tape": "4.9.1", "tap-spec": "4.1.2" }
}
`,
  "README.md": `# flagon

> Quickly read the flags that somebody typed after a command

Flagon turns the words of a command line into an object. It has no dependencies.

## Install

\`\`\`
$ npm install flagon
\`\`\`

## Usage

\`\`\`js
const flagon = require('flagon');

flagon(['--port=8080', '-v', 'site']);
//=> { _: ['site'], port: 8080, v: true }
\`\`\`

## API

### flagon(args, options)

#### options.alias

Other names for a flag.
`,
  "src/index.js": `function toList(any) {
	return any == null ? [] : Array.isArray(any) ? any : [any];
}

// Puts one value into the result, next to the ones that are there already.
function put(out, key, value, options) {
	var old = out[key], number;
	var next = options.string.indexOf(key) > -1 ? (value == null || value === true ? '' : String(value))
		: typeof value === 'boolean' ? value
		: options.boolean.indexOf(key) > -1 ? value !== 'false'
		: (number = +value, number * 0 === 0) ? number : value;
	out[key] = old == null ? next : Array.isArray(old) ? old.concat(next) : [old, next];
}

export default function (args, options) {
	args = args || [];
	options = options || {};

	var key, names, at, other, word, name, value, dashes;
	var out = { _: [] };
	var strict = options.unknown !== undefined;
	var total = args.length;

	options.alias = options.alias || {};
	options.string = toList(options.string);
	options.boolean = toList(options.boolean);

	for (key in options.alias) {
		names = options.alias[key] = toList(options.alias[key]);
		for (at = 0; at < names.length; at++) {
			(options.alias[names[at]] = names.concat(key)).splice(at, 1);
		}
	}

	for (at = 0; at < total; at++) {
		word = args[at];

		if (word === '--') {
			out._ = out._.concat(args.slice(++at));
			break;
		}

		for (dashes = 0; dashes < word.length; dashes++) {
			if (word.charCodeAt(dashes) !== 45) break;
		}

		if (dashes === 0) {
			out._.push(word);
		} else if (word.substring(dashes, dashes + 3) === 'no-') {
			name = word.substring(dashes + 3);
			if (strict && !options.alias[name]) {
				return options.unknown(word);
			}
			out[name] = false;
		} else {
			for (other = dashes + 1; other < word.length; other++) {
				if (word.charCodeAt(other) === 61) break;
			}

			name = word.substring(dashes, other);
			value = word.substring(++other) || (at + 1 === total || ('' + args[at + 1]).charCodeAt(0) === 45 || args[++at]);
			names = dashes === 2 ? [name] : name;

			for (other = 0; other < names.length; other++) {
				name = names[other];
				if (strict && !options.alias[name]) return options.unknown('-'.repeat(dashes) + name);
				put(out, name, (other + 1 < names.length) || value, options);
			}
		}
	}

	if (options.default) {
		for (key in options.default) {
			if (out[key] === undefined) out[key] = options.default[key];
		}
	}

	for (key in out) {
		names = options.alias[key] || [];
		while (names.length > 0) out[names.shift()] = out[key];
	}

	return out;
}
`,
  "test/alias.js": `const test = require('tape');
const flagon = require('../lib');

test('alias', t => {
	const out = flagon(['-p', '80'], { alias: { p: 'port' } });
	t.same(out, { _: [], p: 80, port: 80 });
	t.end();
});

test('alias :: several names', t => {
	const out = flagon(['-p', '80'], { alias: { p: ['port', 'door'] } });
	t.is(out.port, 80);
	t.is(out.door, 80);
	t.end();
});
`,
  "test/index.js": `const test = require('tape');
const flagon = require('../lib');

test('returns what was not a flag', t => {
	const out = flagon(['one', '--two', '3']);
	t.same(out._, ['one']);
	t.is(out.two, 3);
	t.end();
});

test('stops at two dashes', t => {
	t.same(flagon(['--', '--a'])._, ['--a']);
	t.end();
});

test('a flag that begins with no is false', t => {
	t.is(flagon(['--no-color']).color, false);
	t.end();
});
`,
};
