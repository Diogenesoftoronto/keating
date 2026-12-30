# Web storage architecture

Keating uses storage by data lifetime and authority, not by whichever browser API is easiest at a call site.

## The three layers

| Layer | Data | Browser implementation | Other authority |
|---|---|---|---|
| UI bootstrap | Theme, panel dimensions, dismissed hints, pending OAuth handshake | `localStorage` | Never synchronized |
| App records | Sessions, session metadata, provider definitions, provider keys, durable settings | `StorageBackend` over IndexedDB | P2P/Hyperbee today; a server backend must implement the same interface |
| Learning records | Evidence, learner beliefs, goals, reviews, quizzes, generated artifacts | `KeatingStorage` over versioned IndexedDB | Portable export/import until a remote learning-record backend exists |

`localStorage` is not appropriate for conversations, learner records, credentials, artifacts, or anything requiring transactions. It remains useful for tiny values needed before React or IndexedDB hydration, where a stale value is harmless.

## Source-of-truth rules

1. A record has one authoritative backend at a time. Browser and P2P/server stores are not written independently from feature code.
2. Feature code talks to `AppStorage`, `KeatingStorage`, or a domain hook. It does not open IndexedDB directly.
3. Provider keys are keyed by provider identity and reused by its models. A model never owns a duplicate credential.
4. Model discovery is advisory. Failure of `/models` cannot invalidate or prevent saving a provider.
5. Every persisted aggregate carries a schema version or lives in a database with an explicit migration version.
6. A change to a learning record is applied to the row as it is saved now, inside one transaction. Writing back a copy read earlier would undo what another tab changed since.
7. A learning record counts as saved when its transaction has completed, not when the request has succeeded. The browser can still refuse the commit, for example when storage is full.

## Versioning and upgrades

The app-record database is `keating` version 2. Its IndexedDB backend declaratively reconciles missing stores and indices during upgrades, closes on `versionchange`, and reports upgrades blocked by an older tab.

The learning-record database is `keating-db` version 10. It writes upgrade metadata to `_meta`, closes stale connections on `versionchange`, and normalizes the learner aggregate to schema version 3. Record normalization is intentionally separate from database layout migration: adding a field does not require destructive store recreation.

Lessons are the exception to the rule about `localStorage`: an answer has to be stored in one step before the page shows it as saved. `web/src/keating/lesson-shelf.ts` keeps them within bounds. A lesson is stored once, with what each answer changed. When all lessons take more than 1.5 million characters, those not opened since the page loaded move to the database `keating-lesson-shelf-v1` until half of that is left. Read and write these entries only through `readLessonEntry` and `writeLessonEntry`, which know both places.

Chats run in the browser also have a checkpoint each in `keating-flue-runtime-v1`. A deleted chat leaves a mark there, so that a second tab cannot bring it back.

Papers (`keating-papers`), codebases (`keating-codebases`), self-paced courses (`keating-self-paced`) and saved submissions (`keating-submissions`) have a database each. What the learner did with a paper or a repository goes through `RecordKeeper`: the page shows a change at once, and the database gets the change and not the page's copy.

Two parts of the learner's record have their own database: `keating-memory-bank-v1` holds the judged memories of each account, and `keating-teaching-evolution` holds teaching experiments and revisions. [Memory and evolution](memory-and-evolution.md#what-is-remembered) lists what each store is for on every client.

Portable data formats keep their own schema versions because their compatibility boundary is independent of either browser database.

An import is all or nothing. Every database takes its part in one transaction and hands back a way to undo it, and a failure in a later part undoes the earlier ones. A tab that closes between two parts leaves the finished ones; importing the file again completes it.

## Adding a server backend

A future authenticated server store should implement `StorageBackend` with `kind = "server"` and be selected once during app bootstrap. Call sites must not dual-write IndexedDB and the server. Offline support belongs in that backend as an outbox with idempotent mutations, server revisions, and explicit conflict handling. Provider secrets should be server-encrypted or remain device-local; they must not enter portable learner exports.

## Migration checklist

- Identify the current authority and legacy key/store.
- Add a versioned, idempotent migration before changing readers.
- Copy and validate records, then mark migration completion.
- Keep rollback/read compatibility for one release.
- Remove the legacy copy only after the new authority is confirmed.
- Test upgrade from the previous database version, a blocked multi-tab upgrade, and quota/write failure.
