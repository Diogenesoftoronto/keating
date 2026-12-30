# What every Keating desktop shell has in common

Keating's page is the same web app everywhere. In a desktop app it also finds four objects on `window` that reach the learner's own computer. A shell is the program around the page: it opens the window, answers those four objects, and starts what the page needs. The released shell is written for Electron in `desktop/src`. This folder holds what another shell needs to give a learner the same app:

- `bridge.js`: the script that makes the four objects over one text channel.
- `host/`: a small Node program for the parts that need JavaScript or native Node modules.
- `reader/`: a second Node program that reads what a learner brings along, codebases and papers, for shells without a page. It has the rules of the web app and speaks the same JSON lines. `reader/paper.ts` lists its methods for papers. `bun desktop/scripts/build-reader.mjs` builds it into `desktop/dist/reader`.
- `offline-models.json`: the models that run on the computer, and the exact files behind them. Its part `models`, what the page knows of each, is [recorded](#recorded-for-an-app-without-the-page).
- `cases/`: the rules as inputs and expected outcomes. A shell in any language runs the same files.
- `rules/`, `exchanges/`, `prompts/` and the files beside them: what the page does, [recorded](#recorded-for-an-app-without-the-page) for an app that has none.

The tests in `desktop/test/contract-*.test.ts` hold the Electron app to the same cases and the same bridge scenarios. When a rule changes, change it in the case file and in every shell.

## The page's side

| Object | What it reaches | Types |
| --- | --- | --- |
| `keatingP2P` | the learner's store: lessons, settings, progress | `KeatingP2PBridge` in `desktop/src/preload.cts` |
| `keatingCredentials` | sign-ins and keys, kept encrypted | `KeatingCredentialBridge` there |
| `keatingDesktop` | the workspace, programs, and sign-in callbacks | `KeatingDesktopBridge` there |
| `keatingOffline` | the tutor that runs on this computer | `KeatingOfflineBridge` in `desktop/src/offline-contract.ts` |

The page never learns the address, the port or a password of anything behind these objects.

## Injecting the bridge

Run this at document start, before the page's own scripts, in the main frame only where the system allows that choice:

```js
(() => {
/* the text of bridge.js */
installKeatingBridge({ key, origin, receiver, supportedModels, supportedJudgementModels }, post);
})();
```

- `key`: 64 lowercase hexadecimal letters from a secure random source, new for every launch.
- `origin`: the app's own origin, for example `http://127.0.0.1:43117`. Anywhere else the script does nothing, and neither does it in a child frame.
- `receiver`: the name of the function on `window` that takes the shell's messages. Any name will do that no page uses.
- `supportedModels`, `supportedJudgementModels`: `tutors` and `judges` from `offline-models.json`, or fewer.
- `post`: a function that hands one text to the shell. Take the native function at once, so that nothing the page replaces later can listen in:

```js
// WebKitGTK and WKWebView, with a message handler named "keating"
((handler) => { const send = handler.postMessage.bind(handler); return (text) => send(text); })(window.webkit.messageHandlers.keating)
// WebView2
((view) => { const send = view.postMessage.bind(view); return (text) => send(text); })(window.chrome.webview)
```

Write the configuration into the script as JSON. The key must appear nowhere else: not in the address, not in a log, not in the page.

### Why there is a key

Keating shows generated pages in sandboxed child frames. On WebKitGTK a message handler is visible in every frame, and the message does not say which frame sent it. The script starts every message with the key, and a shell drops a text without it before it looks at anything else. Where the system names the sending frame (WKWebView, WebView2), check that too.

A child frame of the app's own origin that is not sandboxed can reach `parent.keatingP2P` in any browser, Electron included. That is how the web works, and why generated pages are always sandboxed.

## Messages

**From the page to the shell**, one text each: the key, directly followed by JSON.

```
8f0c…5b{"id":"c0a801fe00000001-7","bridge":"p2p","method":"get","params":{"storeName":"sessions","key":"s1"}}
```

`id`, `bridge` and `method` are texts, `params` may be missing, and nothing else is allowed. `cases/channel.json` lists what must be dropped without an answer. Compare the key in constant time.

**From the shell to the page**: run `window["<receiver>"]?.("<JSON>")`, where the argument is a JavaScript string that holds the message. Never write the message as an object: a stored field named `__proto__` would then change the object instead of staying a field. Escape U+2028 and U+2029.

```
{"id":"c0a801fe00000001-7","ok":true,"result":{"title":"Tides"}}
{"id":"c0a801fe00000001-7","ok":false,"error":{"message":"RPC key is invalid."}}
{"event":"peerstats","payload":{"peers":1}}
{"event":"oauth-callback","payload":"http://127.0.0.1:1455/auth/callback?code=…&state=…"}
```

The first message of every page is `{"bridge":"channel","method":"open"}`. It needs no answer. It says that events can now arrive: a shell that holds a sign-in from while the page was loading sends it now.

### Bridges and methods

| `bridge` | `method` | `params` | Result |
| --- | --- | --- | --- |
| `p2p` | `get` `set` `delete` `keys` `getAllFromIndex` `clear` `has` `batch` `stats` `quota` `requestPersistence` | see `cases/store-requests.json` | what the host's `store.*` returns |
| `credentials` | `status` | | `{"persistence":"encrypted"}` or `{"persistence":"session"}` |
| `credentials` | `get` `has` `delete` | `{id}` | text or null, true or false, nothing |
| `credentials` | `set` | `{id, value}` | nothing |
| `credentials` | `keys` `clear` | | sorted names, nothing |
| `desktop` | `prepareOAuthCallback` | `{state, provider}` | `{"available":true}` once the listener is open |
| `desktop` | `cancelOAuthCallback` | | nothing |
| `desktop` | `getNativeRuntime` | | `{"projectRoot":"…"}`, the workspace folder |
| `desktop` | `executeNative` | `{operation, payload}` | see `cases/workspace-operations.json` |
| `offline` | `status` `download` `cancelDownload` `remove` | `{modelId}`, the first tutor when missing | `OfflineStatus`, or nothing when done |
| `offline` | `generate` | `{request}` | the answer's text |
| `offline` | `scoreLabels` | `{request}` | the scores, or null for no opinion |
| `offline` | `cancelScoring` | `{requestId}` | nothing |
| `offline` | `cancelGeneration` `unloadJudgement` | | nothing |

`peerstats` is sent when the store reports a change, at most every two seconds. A provider key is never accepted by `p2p`: the store is shared between devices, credentials are not.

### Errors

The page shows `error.message` to a learner, so it is a sentence made for them. An error of the operating system never goes out as it is: it can hold a path or a secret. The case files give the exact words where the page or a test depends on them, and mark with `fails` where a shell chooses its own.

### Limits

| What | Limit |
| --- | --- |
| one message | 32 MiB |
| a store or credential request | 64 KiB as JSON, 12 levels, 1000 values |
| what is kept in the store (`set`, `batch`) | 14 MiB as JSON, 64 levels, 1,000,000 values, 100 changes in one batch |
| request ids remembered against a second use | the last 1024 |
| a workspace request | 2 MiB; 16 at once, then `Native runtime is busy.`; an operation's name up to 64 letters |
| a file read or written | 1 MiB |
| programs | 8 at once, 64 remembered, 1 MiB of output each, 30 minutes at most, 2 minutes unless asked otherwise |
| attachments for the offline tutor | 4, together 20 MiB |
| a sign-in | one at a time, ten minutes |

## The host program

`host/` carries the store (Hypercore and its native modules), the local web server (Nitro), the Needle embedder and the Julia judge. Everything else belongs to the shell.

```sh
bun run --cwd packages/p2p-core build
bun desktop/scripts/stage-host.mjs       # makes desktop/dist/host
node desktop/dist/host/host.js           # Node 24
```

Start it with an environment that has only what Node needs (`PATH`, `HOME`, the temporary folder, proxy and certificate settings). It reads one JSON message per line from standard input and writes one per line to standard output; standard error is for people. A line ends with `\n` and nothing else: lessons may contain U+2028.

```
< {"event":"host.ready","payload":{"version":1}}
> {"id":1,"method":"store.open","params":{"directory":"…/p2p","secret":"<64 hexadecimal letters>","label":"desktop:linux"}}
< {"id":1,"ok":true,"result":{"peers":0,"connected":false,"writableLength":1,"topicHex":"…"}}
```

| Method | `params` | Result |
| --- | --- | --- |
| `store.open` | `directory`, `secret`, `label`, `network` (true when missing) | the store's stats |
| `store.get` `has` `delete` | `storeName`, `key` | |
| `store.set` | `storeName`, `key`, `value` | |
| `store.keys` | `storeName`, `prefix` | |
| `store.getAllFromIndex` | `storeName`, `indexName`, `direction` | |
| `store.clear` | `storeName` | |
| `store.batch` | `mutations` | |
| `store.stats` `quota` `requestPersistence` | | |
| `server.start` | `entry` (`…/nitro/server/index.mjs`), `environment`, `timeoutMs` | `origin`, once the server answers |
| `server.stop` | | |
| `needle.open` | `workspace` | |
| `needle.status` `embed` `install` `remove` `cancelDownload` | the payload of the workspace operation of the same name | |
| `julia.open` | `directory`, `bundledDirectory` | |
| `julia.status` `download` `cancelDownload` `remove` `unload` | | |
| `julia.scoreLabels` | `request` | |
| `julia.cancelScoring` | `requestId` | |
| `close` | | everything is closed; the program then ends |

Events are `store.stats` and `server.exit`. The rules for what a page may ask are the shell's: the host does what it is told.

- **The secret** (`keating-user-secret.bin`) goes over standard input only. Arguments and the environment can be read by other programs of the same user.
- **The server** runs in a thread with exactly the environment that `server.start` names. `cases/environment.json` says what must be in it. The host reports it as ready only after the server itself has opened the port, so another program on that port is never mistaken for Keating. `The server's port is already in use.` means: try another one.
- **The end**: when standard input closes, the host closes the store and ends by itself. A shell that asks it to close waits a few seconds and then ends it.
- Opening the store takes the learner's own data only. The device joins the network afterwards, in the background, so lessons open without a connection.

A shell may run all services in one host or give each a host of its own.

## The reader of codebases

`reader/` answers everything about a codebase, with the code of the web app and the command line: opening it, its story, its files, its map, its course and its questions, and what a tutor beside it needs. A shell that draws its own screens starts one when the learner first opens the page, and keeps it until the app ends. It runs at a low priority, reads repositories in threads of its own, and calls no model.

```sh
bun desktop/scripts/build-reader.mjs     # makes the folder desktop/dist/reader
node desktop/dist/reader/reader.js       # Node 24
```

It speaks like the host: `host.ready` first, JSON lines, `close`, and it ends when its input does. An answer to a request never waits for another one.

| Method | `params` | Result |
| --- | --- | --- |
| `code.begin` | `directory` for copies, `ready` with the repositories that ship with the app (`web/public/codebases`), `views` that the shell has | send it first; without `directory` nothing is kept |
| `code.shelf` | `progress`, the learner's records | for the first page: `begun`; `records`, what was done with codebases whose copy is not here; and `ready`, which is null when the list is missing |
| `code.link` | `link`, what a learner wrote or pasted | `link` to open, or the `problem` with it |
| `code.open` | `link` or `folder`, `job` | what the codebase is, with its `key`; or `failure` |
| `code.update` | `key`, `progress`, `job` | `about`, `hasMoved`, and the record as it is after that |
| `code.forget` | `key`, `all` | the copy is gone. Its films stay, unless `all` is true. The learner's record is the shell's to keep or to remove |
| `code.story` | `key`, `again` | `status`, once its history was found or read; ask for the overview then |
| `code.overview` | `key`, `progress` | the first page: head, timeline, chapters, sections |
| `code.tree` | `key`, `open`, `path`, `filter` | `rows`, or `matches` for a filter |
| `code.file` | `key`, `path` | `lines`, their `colours`, `names` that lead somewhere; or a `problem` in words |
| `code.name` | `key`, `path`, `name`, `line` | what it refers to, or null |
| `code.lines` | `key`, `path`, `startLine`, `endLine` | their page on the forge, and the quote for a question |
| `code.note` `code.why` | `key`, `path`, `line`, `looking`, and `what` from a `why:` address | what is known about a file; `why` looks up more first |
| `code.find` | `key`, `query`, `deep` | groups of places; `deep` searches the text too |
| `code.fill` | `key` | reads more of the text, so that it can be searched |
| `code.plate` | `key`, `id`, `width`, `height` | one level of the map, laid out |
| `code.map` | `key`, `id`, `width`, `height`, `unit`, `progress`, `from` for the place one comes from, `wait` | one level of the map as it is drawn: boxes with their words, arrows, the course's way, what lights up with what. `isPartial` until the course is made; `wait` makes it |
| `code.map.heat` | the same | that level through time, or null where the record does not say which files changed |
| `code.map.note` | `key`, `id`, `progress` | the note beside the map |
| `code.map.why` | `key`, `id`, `what`: `uses <id>`, `usedBy <id>` or `pair <above>\n<below>` | the places in the code behind an arrow |
| `code.films` | `key`, `progress`, `wait` | the tour, requested films, updates and course units. Set `wait` to include the course once ready |
| `code.film` | `key`, `id`, `dark` | scenes, captions, chapter links to source and follow-up questions, or null for an unknown film |
| `code.film.keep` | `key`, `id` | retries saving a requested film that is only in memory and returns `isKept` |
| `code.film.delete` | `key`, `id` | removes a requested film from memory and disk |
| `code.document` | `key`, `name`: `tour` `course` `questions` `story` `updates` | the document as the web app has it |
| `code.standing` | `key`, `progress` | how many answers are `due`, and how many of the `units` were `shown` |
| `code.course` | `key`, `progress`, `at`: what stands behind `course:`, or `stop/<id>` | one page of the course (`reader/course.ts`) with its contents beside it, the exact place, and what the tutor is told; `elsewhere` when no lesson shows that stop |
| `code.practice` | `key`, `progress`, `kinds`, `module` | what can be asked, and what was answered so far |
| `code.round` | `key`, `progress`, `about`: `kinds`, `module`, `path`, `stopId`, `only` | the questions of one round, in order |
| `code.question` | `key`, `progress`, `id` | one of them with its code. The right answer is in it, for controls that mark each choice; what explains it comes with `code.did` |
| `code.did` | `key`, `progress`, and one deed: `stop`, `film`, `course` (`reader/learn.ts`), `question` with `answer` and `help`, or with `credit` and `helped`; `lookedUp` and `moved` are `true` | the learner's `progress` after it, absent when nothing changed. For an answer also what is `told` about it, and the `records` for the learner's history. The names of a map are the question `map:<id>`, `map:.` for the whole |
| `code.games` | `key`, `progress` | what the arcade can ask about it, as `GameContent` in the web app's `keating/arcade/content.ts`, or null |
| `games.lesson` | `messages` of a lesson | the same for a lesson |
| `code.tutor.prompt` `code.tutor.tools` | `key`, `stance`: `guide` or `answer`, `hasMovedOn` | `text`; `tools`, and `keeps`, the general ones that stay |
| `code.tutor.use` | `key`, `name`, `arguments`, `sight`, `progress` | `text`, and `acts` for the shell to carry out |
| `code.tutor.cite` | `key`, `markdown`, `stays`, `writtenAt` | the Markdown with citations as links: `code:`, `missing:`, and for an earlier commit its page or `past:` with the commit |
| `code.tutor.reveal` | `key`, `id` and `exact` of a quote from `code.lines` | the address of its lines now, or null |
| `code.tutor.arrive` `code.tutor.starters` | `key`, `kept`; `key`, `view` | the commits a conversation has stood at; questions to begin with |
| `stop` | `job` | the request with this `job` ends with `{"stopped":true}` |

`{"event":"code.progress","payload":{"job","stage"}}` says how far an `open` or `update` is, in steps with words. A `failure` has a `title`, a `message`, `retry`, and `folders` to open instead where the whole is too large. These are the web app's sentences.

- **What a learner did** is the web app's own record (`web/src/keating/codebase/progress.ts`). The shell keeps it, sends it along, and saves the `progress` that comes back. It changes one record at a time: two answers in a row, or two windows, must not write over each other.
- **Pages are blocks**: titles, quotes, lists, lines that lead somewhere. `reader/blocks.ts` names them, and all addresses that a link can have. The shell draws them, and hands an address to whatever can open it.
- **Words of strangers** come from repositories, commits and issues. They are escaped where they enter a block, so they are text and never a link or a picture, and a tutor gets them marked as quotes.
- **A folder** can name programs in its settings for git. The reader takes those back before it calls git, and never downloads what a partial clone left out.
- `open`, `plate`, `file` and `search` without `code.` show one folder and keep nothing. The app in Blood uses them.

It reads papers too, with a second set of methods that `reader/paper.ts` lists, all with `paper.` before their name. `KEATING_PAPERS` names the folder for their files, and `public/` beside the program holds the open index. Its events are `paper.stage`. What a learner does with a paper is the web app's own record as well (`web/src/keating/papers/progress.ts`).

## The data folder

All shells use the folder of the Electron app, so that a learner can change shells, and change back:

| Name | What it is |
| --- | --- |
| `keating-user-secret.bin` | 32 random bytes that name the learner's store. Made on the first start, readable by its owner only. |
| `p2p/` | the store |
| `credentials.v1.json` | the encrypted sign-ins: `cases/vault.json` and `cases/safe-storage.json` |
| `workspace/` | the learner's files |
| `nitro/courses/`, `nitro/courses-pear/` | the server's data |
| `codebases/` | copies of repositories that the reader keeps; all of it can be made again, except the films in it |
| `papers/` | the files of the papers a learner opened, with a list of them, `shelf.json` |
| `offline-tutor/` | downloaded models, with `bonsai-2-27b/` and `julia-1/` inside |

`safe-storage.json` describes how Electron encrypts. Where no keyring is available, new sign-ins stay in memory until the app closes, and `status` says `session`. Never fall back to Chromium's built-in password.

The page's own storage belongs to its origin, port included. A shell that takes the same port on every start keeps a learner's interface settings; take another one only when that port is in use.

## The cases

Each file begins with `about`, which explains its fields. Long values are written as recipes, objects with one field:

| Recipe | Value |
| --- | --- |
| `{"$repeat": ["a", 3]}` | `"aaa"` |
| `{"$join": ["a", …]}` | the texts, joined |
| `{"$fill": [v, 3]}` | `[v, v, v]` |
| `{"$fields": [2, "k", v]}` | `{"k0": v, "k1": v}` |
| `{"$nest": [2, v]}` | `[[v]]` |
| `{"$any": true}` | in an expected result: any value |

| File | Rules |
| --- | --- |
| `navigation` | which addresses stay in the window, which go to the system browser, which go nowhere |
| `permissions` | camera and microphone |
| `channel` | what counts as a message from the bridge |
| `request-ids`, `payloads` | second use of an id; size and shape |
| `store-requests`, `credentials` | what the page may ask, and the names and contents of credentials |
| `vault`, `safe-storage` | the credential file and its encryption |
| `workspace-paths`, `workspace-operations` | paths, links, files, programs |
| `environment` | what programs and the server find in their environment |
| `oauth` | the sign-in listener |
| `offline` | requests to the tutor, and its answers |

Text lengths are measured as JavaScript measures them, in UTF-16 units, except where a limit is given in bytes.

```sh
cd desktop && bun test ./test/contract-cases.test.ts ./test/contract-bridge.test.ts ./test/contract-host.test.ts ./test/contract-reader.test.ts ./test/contract-reader-papers.test.ts
```

The tests need Node 24 and a built `packages/p2p-core`. They use no network.

## Recorded for an app without the page

The app in `desktop/rust` draws everything itself, so it also has to do what the page does: ask models, teach, grade, keep records. What the page does is recorded here from its TypeScript, and both sides are held to it. Nobody writes a result by hand. A script in `desktop/scripts` does, and a test in `desktop/test` says when it is out of date.

| What | It holds | Written by |
| --- | --- | --- |
| `rules/` | functions of the page, called with arguments, and what they give. `about` explains a file, and `module` says where the functions are | `record-rules.ts <name>` |
| `exchanges/` | one file for each protocol of the model providers: what is sent for a question, and what is made of a raw answer | `record-exchanges.ts <name>` |
| `prompts/` | texts that the page puts together in code | `record-prompts.ts` |
| `tools.json` | the tutor's tools, as a model reads about them | `record-tools.ts` |
| `models.json`, `servers.json`, `offline-models.json` | the providers and models to choose from, the models found on a learner's own server, and those that run on the computer | `record-models.ts` |
| `not-organic.json` | addresses, permissions and models of Not Organic | `record-not-organic.ts` |
| `art.json` | the drawings for sort boards | `record-art.ts` |
| `topic-categories.json` | the subjects that the learning page sorts topics into, and the words by which it knows them | `record-topic-categories.ts` |
| `teaching-evolution.json` | the records of a tutor that tried to teach better, with made-up learners, and what the web app reads from them, also after somebody changed one | `record-teaching-evolution.ts` |
| `page/` | the page that goes around one that a tutor wrote, for the learner's own browser. `page.html` and `page.ts` are its source, `made.html` is made of them with the web app's own code, and `policies.json` says what each page may load | `record-page.ts` |

To add a case to `rules/` or `exchanges/`, write it without a result and run the script: it fills in what is missing. After a change that was made on purpose, `--all` records every case again. Read the difference before you commit it, because what is recorded becomes the promise.

```sh
bun desktop/scripts/record-rules.ts srs
cd desktop && bun test ./test/contract-{rules,exchanges,prompts,tools,models,not-organic,art,topic-categories,teaching-evolution,page}.test.ts
```

Neither the scripts nor the tests ask a real provider.
