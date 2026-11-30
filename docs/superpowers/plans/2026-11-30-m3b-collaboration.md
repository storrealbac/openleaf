# M3b Live Collaboration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People a project is shared with in Google Drive edit it together: typing and cursors appear live, viewers watch without being able to change anything, one editor saves to Drive for the room, and the room keeps working when a relay dies. The relay sees only ciphertext.

**Architecture:** A collaboration session in the core speaks a small protocol over an untrusted room: every frame is encrypted with the room key, and every message that changes the document is signed by an editor's device key. The room key and the list of editor keys live in the project file in Drive, outside the live document, so Drive's own permissions decide who can read them and who can change them. Four ports carry it: `CollabTransportPort` (adapter `libs/transport-relay`, WebSockets to the relays of plan M3a), `CryptoPort` (extended, adapter `libs/crypto-web`), `SharingPort` (adapter in `libs/storage-gdrive`), and the document port, which gains incremental updates and presence (adapter `libs/collab-yjs`). Task 1 writes contracts and fakes; Tasks 2 to 5 run against them; Task 6 wires the app.

**Tech Stack:** as M2, plus WebCrypto (AES-256-GCM, Ed25519), `y-protocols` awareness, Google Picker, Drive permissions.

**Spec:** `docs/superpowers/specs/2026-11-29-openleaf-design.md` ("Collaboration", "M0 results"). Measured background: `spikes/relay/RESULT.md` (batching, failover, late join cost) and `spikes/drive-share/RESULT.md` (sharing and Picker under `drive.file`). The relay itself: `docs/superpowers/plans/2026-11-29-m3a-relay.md`.

## Global Constraints

Everything in the "Global Constraints" of the M1, M2 and M3a plans still holds. In addition:

- **Agents run no test.** The owner's computer cannot take several agents running test suites (their instruction of 2026-11-29). An agent writes every test this plan lists, traces each one by hand against its code, and runs only `tsc` and ESLint, one at a time. It starts no server and no browser. The organizer runs the suites, alone and one at a time, when no agent is working. This replaces "see it fail, see it pass" in the earlier plans; the organizer checks that tests can fail by breaking rules on purpose.
- The relay is not trusted. Nothing readable leaves the browser for a relay: no file content, no path, no name, no email, no cursor. The room id is the only thing a relay learns.
- Only a message signed by a key listed in the receiver's own copy of the project's access list may change a document.
- A browser opens relay sockets only for a project whose sharing was turned on. With no relay configured the collaboration features are hidden and no socket is opened.
- A session that knows of no other peer sends nothing through the room except the transport's heartbeat.
- Collaboration never weakens M2's rule: losing the relays, the token or the remote file never loses local work and never blocks editing or compiling.
- Google scopes: `drive.file` as before. `drive.install` only if Google's current documentation says "Open with" needs it, and then only when the user presses the button that adds the app to Google Drive.
- No product name in the file format, in frames or in key labels.
- Timing constants: send window 200 ms; editor announcement every 10,000 ms, an editor counts as present for 25,000 ms after its last one; wait 3,000 ms for an answer before asking everyone; a standby editor takes over saving after 30,000 ms unsaved; the access list is re-read from Drive at most every 10,000 ms; a sequence gap is acted on after 2,000 ms; a partial chunked message is dropped after 30,000 ms; a nonce is remembered for 60,000 ms.
- Sizes: a message body over 200,000 bytes is chunked; a reassembled message is at most 64 MiB; a binary file sent through the room is at most 50 MiB.
- Transport constants: after 15,000 ms of silence on a socket send the heartbeat, and reconnect when nothing arrives within 5,000 ms; reconnect delays 1, 2, 5, 15, then 30 s, each with up to 20% random extra.
- Local ports for end-to-end tests: two Node relays on 8788 and 8789.

## Decisions made in this plan

These refine the design's "Collaboration" section. Task 7 copies them into the design.

1. **The access list is not live.** The room id, the room key and the editors' public keys are stored in `.project/access.json` inside the project file, not in the live document. A change to them reaches other people only when they read the file from Drive. Reason: after someone is removed, the new room key must never travel through the old room, which the removed person can still read.
2. **Saving is an optimisation, not a lock.** One elected editor uploads; the others stand by and record its saves. If two editors both believe they are the saver, both upload and M2's revision check and merge resolve it. No rule depends on the election being right.
3. **The room heals itself.** Editors announce what they hold. Anyone who lacks part of an announced state asks that editor for it. A late joiner asks the room once and one editor answers.
4. **Binary files travel through the room unsigned**, because their name is their SHA-256 hash and the receiver checks it.
5. **A viewer starts from Drive.** Joining always begins by reading the project file, so a room with no editor present can still be watched from the last save.
6. **Not in M3:** Cloudflare Turnstile at the relay (it needs the owner's Cloudflare account), anonymous read-only links (Drive probe 10 has not been run), comments and tracked changes (M4).

## Review Focus

1. A viewer who holds the room key sends a content update. Expected: every peer drops it and no document changes (Task 2, Step 3; e2e 44).
2. A removed collaborator stays connected to the old room. Expected: they learn no new key, the others move to the new room, and nothing they send is applied (Task 2, Step 6; e2e 49).
3. One of two relays dies or freezes while two people type. Expected: no character is lost and both documents are equal (Task 3, Step 2; e2e 47).
4. A frame that only deletes text is lost in transit. Expected: the gap in the sender's sequence is noticed and repaired (Task 2, Step 4).
5. Two editors each believe they are the saver. Expected: both upload, the merge of M2 resolves it, no edit is lost (Task 2, Step 5).
6. A late joiner on a 1 MB document. Expected: it receives at most 1.5 times the document's size (Task 2, Step 4; e2e 50).
7. A new editor types before the others have learned its key. Expected: its first edits are dropped by the others and arrive once they have re-read the access list (Task 2, Step 6).
8. One person adds an image. Expected: the others compile with it without waiting for a Drive save (Task 2, Step 7; e2e 42).

## Contracts

`packages/domain/src/access.ts`

```ts
export interface EditorKey { publicKey: string; email: string; addedAt: number }   // publicKey: base64url of the 32-byte Ed25519 key
export interface RemovedKey { publicKey: string; at: number }
export interface ProjectAccess {
  roomId: string;                      // 32 characters of base64url, from 24 random bytes
  roomKey: string;                     // base64url of 32 random bytes
  epoch: number;                       // 1 when sharing is turned on, plus 1 at each rotation
  editors: readonly EditorKey[];
  removed: readonly RemovedKey[];
}
/** Room fields from the higher epoch; on equal epochs with different rooms, the greater roomId. A key is listed when its latest addedAt is later than its latest removal. Commutative, associative, idempotent. */
export function mergeAccess(a: ProjectAccess, b: ProjectAccess): ProjectAccess;
export function parseAccess(value: unknown): ProjectAccess | null;   // strict; anything else gives null
export function presenceColor(seed: string): string;                  // one of 8 fixed colors, readable on light and dark
```

`packages/application/src/ports/crypto.ts` (replaces the one-method port)

```ts
export class DecryptError extends Error {}
export class CryptoUnavailableError extends Error {}   // this browser lacks AES-GCM or Ed25519
export interface CryptoPort {
  sha256Hex(bytes: Uint8Array): Promise<string>;
  randomBytes(length: number): Uint8Array;
  /** AES-256-GCM. key: 32 bytes. nonce: 12 bytes, never reused with one key. The result ends with the 16-byte tag. */
  encrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, associated: Uint8Array): Promise<Uint8Array>;
  /** Rejects with DecryptError when key, nonce, associated data or ciphertext do not match. */
  decrypt(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, associated: Uint8Array): Promise<Uint8Array>;
  /** This device's Ed25519 public key, 32 bytes. The pair is made on first use and kept on the device; the private key cannot be read out. */
  deviceKey(): Promise<Uint8Array>;
  sign(bytes: Uint8Array): Promise<Uint8Array>;                                             // 64 bytes, with the device key
  verify(publicKey: Uint8Array, signature: Uint8Array, bytes: Uint8Array): Promise<boolean>; // false for a bad key or signature; never throws
}
```

`packages/application/src/ports/collab-transport.ts`

```ts
export interface RelayStatus { url: string; state: 'connecting' | 'open' | 'waiting' | 'refused' }   // refused: the relay closed with "room full" or "too many from this address"
export interface RoomHandlers { onFrame(frame: Uint8Array): void; onStatus(relays: readonly RelayStatus[]): void }
export interface Room {
  /** Sends to every relay that is open. A frame sent while none is open is dropped: the session resyncs when one opens. Never echoed back. */
  send(frame: Uint8Array): void;
  status(): readonly RelayStatus[];
  leave(): void;   // closes every socket; no handler is called afterwards
}
export interface CollabTransportPort {
  readonly relayCount: number;           // 0: collaboration is not configured
  readonly maxFrameBytes: number;
  readonly maxFramesPerSecond: number;   // what one socket may send; the session stays under half of it
  join(roomId: string, handlers: RoomHandlers): Room;
}
```

A frame may arrive once per relay, so up to `relayCount` times. `onStatus` is called on every change; a relay going to `open` is the session's cue to resync.

`packages/application/src/ports/sharing.ts`

```ts
export type ShareRole = 'editor' | 'viewer';
export interface SharePerson { id: string; email: string | null; name: string | null; role: 'owner' | ShareRole }
export class SharingDeniedError extends Error {}        // this account may not change who the file is shared with
export class SharingUnavailableError extends Error {}   // the provider's file chooser could not load here
export interface SharingPort {
  people(remoteId: string): Promise<SharePerson[]>;
  invite(remoteId: string, email: string, role: ShareRole): Promise<SharePerson>;   // the provider sends its own email
  setRole(remoteId: string, personId: string, role: ShareRole): Promise<SharePerson>;
  remove(remoteId: string, personId: string): Promise<void>;
  /** Asks the user to approve this app for a file that was shared with them. Only inside a user gesture. */
  requestAccess(remoteId: string): Promise<'granted' | 'cancelled'>;
}
```

Other failures use the errors of `remote-store.ts` (`RemoteAuthError`, `RemoteNetworkError`, `RemoteNotFoundError`).

`packages/application/src/ports/project-document.ts` (additions)

```ts
export interface PresenceUser { name: string; color: string }
export interface PresencePeer { id: string; user: PresenceUser; path: string | null }   // path: the file their cursor is in
export interface DocumentPresence {
  readonly id: string;                                               // this copy's presence id
  setUser(user: PresenceUser | null): void;                          // null: not shown to others
  onLocalUpdate(listener: (bytes: Uint8Array) => void): () => void;  // this copy's user and cursor changes
  snapshot(): Uint8Array | null;                                     // this copy's presence in full, for a newcomer; null with no user
  applyRemote(bytes: Uint8Array): void;                              // malformed bytes are ignored
  peers(): readonly PresencePeer[];                                  // the others; one that sent nothing for 30 s is gone
  onPeers(listener: (peers: readonly PresencePeer[]) => void): () => void;
}
// ProjectDocument gains:
//   onLocalUpdate(listener: (update: Uint8Array) => void): () => void;   // changes made on this copy (this interface, a bound editor, restoreVersion). Not fired by applyUpdate or merge
//   applyUpdate(update: Uint8Array): void;      // from another copy. Safe to repeat and in any order. Fires onChange before it returns. Throws on bytes that are not an update
//   stateVector(): Uint8Array;                  // what this copy holds
//   updateSince(vector: Uint8Array): Uint8Array;  // what a copy with that vector lacks
//   lacks(vector: Uint8Array): boolean;         // true when a copy with that vector holds something this copy does not
//   readonly presence: DocumentPresence;
```

Other additions:

```ts
// remote-store.ts: RemoteProjectMeta gains   canEdit: boolean
// project-store.ts: StoredProject gains      access: ProjectAccess | null
// index.ts
//   Ports gains            transport: CollabTransportPort; sharing: SharingPort
//   ProjectFileContent gains   access: ProjectAccess | null      // file `.project/access.json`; absent means null
export type ProjectRole = 'editor' | 'viewer';   // viewer: the project is linked and its remote file says canEdit false
export interface CollabPeer { id: string; name: string; color: string; role: ProjectRole; path: string | null }
export type CollabState =
  | { status: 'off' }                                              // sharing is not turned on, or no relay is configured
  | { status: 'connecting' }
  | { status: 'live'; relaysOpen: number; relayCount: number; peers: readonly CollabPeer[]; saver: 'me' | 'peer' | 'none' }
  | { status: 'unreachable'; reason: 'no-relay' | 'room-full' }    // editing and Drive saves go on alone
  | { status: 'access-lost' };                                     // the room moved and this account can no longer read the file
// App gains:            requestRemoteAccess(remoteId: string): Promise<'granted' | 'cancelled'>
// ProjectSession gains:
//   getRole(): ProjectRole
//   getCollabState(): CollabState;  onCollabState(listener: (s: CollabState) => void): () => void
//   isShared(): boolean
//   enableSharing(): Promise<void>        // linked projects and editors only: makes the room, lists this device's key, uploads now
//   people(): Promise<SharePerson[]>
//   invite(email: string, role: ShareRole): Promise<SharePerson>              // turns sharing on first when needed
//   setPersonRole(personId: string, role: ShareRole): Promise<SharePerson>    // to viewer: also removes their keys and rotates the room
//   removePerson(personId: string): Promise<void>                             // provider first, then keys out, room rotated, upload now
```

### Protocol rules (the core owns the wire layout and documents it at the top of `collab.ts`)

**Envelope.** Every frame is encrypted with the room key, a fresh random nonce, and the room id and epoch as associated data. A frame that does not decrypt is dropped and counted. A nonce seen before is dropped, which also removes the second copy that the other relay delivers.

**Messages.**

| Message | Signed | Sent by | Carries |
|---|---|---|---|
| `update` | yes | editors | document updates collected over one send window, the sender's session id and a sequence number |
| `editor-state` | yes | editors | session id, a counter, the time, `canSave`, its presence id, its state vector, a `leaving` flag |
| `saved` | yes | the saver | the Drive revision and the content fingerprint it uploaded |
| `moved` | yes | the editor who rotated the room | the new epoch number, nothing else |
| `sync-request` | no | anyone | session id, state vector, an optional target session, an `everyone` flag |
| `presence` | no | anyone | presence bytes |
| `blob-request` | no | anyone | up to 16 hashes |
| `blob` | no | anyone | a hash and the bytes |

**Signatures.** A signature covers a fixed label, the room id, the epoch, the message type and the whole body, including a chunk's position. The receiver checks the signer against the `editors` of its own access list, then the signature. A signer it does not know: drop, and re-read the access list from Drive (rate limited). An `editor-state` is ignored when its counter is not above the last one from that session, or its time is more than 60 s from the receiver's clock.

**Chunks.** A body over the limit is split. Each chunk is its own frame with its own signature. The receiver joins chunks by sender session and message id, holds at most 4 partial messages per sender, and applies a message only when complete.

**Pacing.** A session sends at most `maxFramesPerSecond / 2` frames per second and queues the rest in order. A `presence` frame never waits behind another `presence` frame: the newer replaces it.

**Who answers, who saves.** The present editors are this session (when it is an editor) and every session with a verified, fresh `editor-state`. The answerer is the lowest session id among them. The saver is the lowest session id among those with `canSave`.

**Rules.**

1. On joining, and whenever a relay opens: send `sync-request`. If the session knows of a peer and nothing answers within the wait, send it again with `everyone`.
2. An untargeted `sync-request` is answered by the answerer: an `update` with what the asker lacks, its `editor-state`, its presence. Every other editor answers with its `editor-state` only, after a random delay of up to 500 ms. With `everyone`, every editor answers in full. A targeted request is answered by its target only.
3. A peer that lacks part of a verified announced state sends a targeted `sync-request` to that editor, at most one every 2 s per editor. The same after a gap in an editor's sequence numbers.
4. Local updates are collected for one send window and sent as one `update`.
5. An editor announces on the announcement interval while it knows of another peer, when `canSave` changes, and with `leaving` when its session closes.
6. A viewer never sends a signed message and never uploads.
7. The saver's upload policy is M2's. Every other editor stands by: it uploads no document change, and when a `saved` arrives whose fingerprint equals its own content it records that revision as synced, with no download. After the takeover time with content still unsaved, it runs one normal sync.
8. A change to the access list is uploaded at once by the device that made it, standby or not.
9. In a room, only the saver makes automatic versions.
10. **Registering.** An editor that opens a shared project and is not listed adds its device key with the account's email and uploads.
11. **Rotating.** Change the provider first. Then: new room id and key, epoch plus 1, that person's keys moved to `removed`. Upload now. On success send `moved` in the old room and join the new one. A peer that verifies a `moved`, or sees a different room after any read from Drive, joins the new room; if Drive answers that the file is gone, its state is `access-lost` and it leaves the room.
12. **Binary files.** A session that lacks a binary its current files use asks with `blob-request`, answered as in rule 2. A session that adds a binary sends it when it knows of a peer. A received binary is kept only when the document uses that hash, the session lacks it, and the bytes hash to it.

---

### Task 0: Branch (organizer)

After M2 is merged and its self-test passes: create `m3-collaboration` from `m2-google-drive`, run the relay branch's tests, fix what fails, and merge it.

### Task 1: Contracts, fakes and suites (one agent, runs alone)

**Files:** `packages/domain/src/access.ts`; `packages/application/src/ports/` and `src/index.ts` as above; `src/testing/`; stubs in `libs/` and `apps/web`; the import rule in `libs/config/eslint/` so that `libs/transport-relay` may import `@core/relay-core`.

- [ ] **Step 1:** The contract files, verbatim. `mergeAccess`, `parseAccess` and `presenceColor` with their tests: the three laws of `mergeAccess` on generated inputs, a removed key that a stale copy still lists stays out, a key added again later comes back, two rotations at the same epoch pick the same room on both sides.
- [ ] **Step 2: Fakes.** `MemoryRelayHub`: one hub, `hub.transport()` gives each simulated browser its own `CollabTransportPort`. Knobs: several relays, duplicate delivery, dropping the next frames, delay, cutting two transports apart and joining them again, taking a relay down, injecting raw bytes into a room, and a log of every frame's bytes. `FakeSharing` with a scripted list of people, a scripted chooser (grant, cancel, unavailable) and failure injection. `FakeCrypto`: deterministic, resolves on microtasks only, one device key per instance, and wrong on any wrong key, nonce, associated data or signature. `MemoryProjectDocumentPort` gains updates and presence; `MemoryRemoteStore` gains `canEdit` with a knob; `MemoryProjectStore` keeps `access`.
- [ ] **Step 3: Suites.** `collabTransportContract(harness)`, `cryptoContract(make)`, `sharingContract(harness)`, new document cases exported as `PROJECT_DOCUMENT_LIVE_CASES` (updates apply in any order and twice; `lacks` and `updateSince` agree; `onLocalUpdate` is silent for `applyUpdate` and `merge`; presence reaches the other copy and times out) and `PROJECT_STORE_ACCESS_CASES`. Each suite takes `expectedFailures` as in M2.
- [ ] **Step 4:** Stubs so the workspace type-checks: the new members throw "not implemented (M3b Task N)" in the adapters, with the new cases listed as expected failures; `apps/web` gets inert stand-ins (a transport with `relayCount` 0, a sharing port that rejects). Commit.

### Task 2: Core: the collaboration session

**Files:** `packages/application/src/use-cases/` (`collab.ts` new; `sync.ts`, `project-file.ts`, `project-session.ts`, `create-app.ts`).

- [ ] **Step 1:** Project file: `.project/access.json` written and read; a malformed one makes the file not a project file. `RemoteSync` merges the access list with `mergeAccess` at every merge, counts it in the fingerprint, and reports changes to the session.
- [ ] **Step 2:** Roles and sharing: `getRole`, `enableSharing`, `people`, `invite`. A viewer's session never uploads.
- [ ] **Step 3:** Envelope, signatures, chunks, pacing. Tests on `MemoryRelayHub` with three sessions: text typed in one reaches the others; nothing readable is in the frame log; a frame injected with a wrong key, with a correct room key but no signature, with a signature from an unlisted key, or replayed, changes nothing; a 3 MB update arrives through chunks; 200 frames queued stay under the pace.
- [ ] **Step 4:** Sync rules 1 to 5: late join through one answerer with the byte count asserted; the `everyone` retry when the answerer is cut off; a dropped frame repaired through the sequence gap; duplicate delivery ignored; two sessions cut apart, both edited, joined again, equal; a lone session sends nothing.
- [ ] **Step 5:** Saving, rules 7 to 9: one uploader in a room of three (assert on `MemoryRemoteStore.calls`); the standby sessions become `synced` from `saved` with no download; the saver leaves and the next takes over; the saver's token expires and another takes over; two sessions that each think they are the saver both upload and end equal.
- [ ] **Step 6:** Registering and rotating, rules 10 and 11: a new editor's first edits are dropped, then arrive after the others re-read the list; a removed person's session ends in `access-lost` and nothing it sends afterwards is applied; the frame log of the old room never holds the new key (search it for the key bytes after decrypting with the old key).
- [ ] **Step 7:** Binary files, rule 12. Presence passed through, with roles taken from signed announcements. `close()` leaves the room, sends `leaving`, and leaves no timer or listener.
- [ ] **Step 8:** `tsc` and ESLint. Commit.

### Task 3: `libs/transport-relay` (new) and `libs/crypto-web`

- [ ] **Step 1:** Read the current MDN pages for `SubtleCrypto` AES-GCM and Ed25519 and for storing a `CryptoKey` in IndexedDB; put each URL beside the code. `libs/crypto-web`: the port on WebCrypto. The device key pair is generated non-extractable and kept in the package's own IndexedDB database; imported AES keys are cached. Tests: `cryptoContract`, published test vectors for both algorithms, the device key survives a reload, the private key cannot be exported.
- [ ] **Step 2:** `createRelayTransport({ relays, webSocket? })`: one socket per relay, send to all open ones, heartbeat, reconnect with the delays above, the relay's close codes mapped to `refused` or to a later retry, limits taken from `@core/relay-core`. Tests with a scripted `WebSocket` class and fake timers: `collabTransportContract`; a relay that dies; a relay that stops answering; a relay that answers "room full"; `leave()` closes everything and nothing is called afterwards; no socket is opened when `relays` is empty.
- [ ] **Step 3:** `tsc` and ESLint. Commit.

### Task 4: `libs/collab-yjs`, `libs/editor`, `libs/storage-local`

- [ ] **Step 1:** Updates on the document: `onLocalUpdate` by transaction origin, `applyUpdate`, `stateVector`, `updateSince`, `lacks`. Remove the expected-failure marks.
- [ ] **Step 2:** Presence on `y-protocols` awareness: one per document, destroyed with it, its timers included. The editor binding shows other people's cursors and selections with their name and color, and publishes this copy's cursor with the file's path.
- [ ] **Step 3:** `libs/editor`: a read-only mode that still shows live changes and cursors. Stories for both.
- [ ] **Step 4:** `libs/storage-local`: `access` as one more field; a record saved before loads with `access: null`; the save path still issues its writes with no read first.
- [ ] **Step 5:** `tsc` and ESLint. Commit.

### Task 5: `libs/storage-gdrive`: sharing

- [ ] **Step 1:** Read Google's current documentation for `permissions.list`, `create`, `update` and `delete`, for `capabilities.canEdit`, for the Picker (filtering to one file id, the app id, the developer key), and for "Open with" (what the app must register, which scope it needs, the `state` parameter). Put each URL beside the code. If "Open with" needs more than this plan assumes, report it and leave that part out.
- [ ] **Step 2:** The simulator: accounts with roles per file, the four permission calls, `capabilities`, a Picker stand-in that grants the app access to a file, and control endpoints for all of it. Strict as before, with its own tests.
- [ ] **Step 3:** `createDriveSharing({ auth, apiKey, appId, baseUrl?, loadPicker? })` passing `sharingContract`; `canEdit` in the store; `parseOpenWithState(search)`. The Picker script loads only inside `requestAccess`. A Picker that cannot load rejects with `SharingUnavailableError`.
- [ ] **Step 4:** `tsc` and ESLint. Commit.

### Task 6: Wire the app, end-to-end tests (one agent, after Tasks 2 to 5 are merged and green)

**Files:** `apps/web/`, new keys in four languages, stories for every new state, `tests/e2e/40-` to `52-`.

- [ ] **Step 1: Composition.** `VITE_RELAY_URLS` (comma separated), `VITE_GOOGLE_API_KEY`, `VITE_GOOGLE_APP_ID`. The self-test composition uses the real transport against two Node relays and the real sharing adapter against the simulator.
- [ ] **Step 2: Screens.** A Share dialog (people with roles, invite by email, change role, remove, copy link; "save to Google Drive first" on a local project). The people present, with colors. The route `/join#<file id>`: sign in, open, or ask for approval, or explain the "Open with" path when the chooser cannot load. The route that Drive's "Open with" calls. A viewer's editor is read-only and says so. One line of state: live with n people, reconnecting, working alone, access removed. The `/selftest` page checks Ed25519, AES-GCM and each relay.
- [ ] **Step 3: End-to-end tests**, two or three browser contexts with different accounts:
  40. Turning sharing on writes `.project/access.json` to the file in the simulator.
  41. A second account opens the link, approves through the chooser, and the project opens.
  42. Typing in either context shows in the other within 2 s, and an image added in one compiles in the other.
  43. Each sees the other's cursor with its name.
  44. A viewer sees live changes, cannot type, and a content frame forced out of its page changes nothing for the others.
  45. With two editors typing, the simulator's log shows content uploads from one account only.
  46. The saver closes its tab; the other uploads within 40 s.
  47. One relay is killed while both type: both end equal. Both killed: both say they work alone. Started again: both end equal.
  48. One context goes offline, both edit the same paragraph, it returns: both show the same text with both edits.
  49. The owner removes the second account: its page says access was removed, and the file in the simulator has a new room and epoch 2.
  50. A third context joins a 1 MB document and receives at most 1.5 MB through the relays.
  51. With the chooser unable to load, the page explains "Open with", and the "Open with" route opens the project.
  52. A raw socket in the same room sees none of a marker text typed during the test.
- [ ] **Step 4:** `tsc` and ESLint. Commit. The organizer runs `pnpm selftest --full` and looks at the screenshots.

### Task 7: Integrate and report (organizer)

- [ ] **Step 1:** Launch Task 1; then Tasks 2 and 3 together; then 4 and 5 together. After each pair: run the suites one at a time, break rules on purpose to see the new tests fail, fix, merge.
- [ ] **Step 2:** Launch Task 6. Then the full self-test, alone.
- [ ] **Step 3:** Write the checklist for what no test covers: two real accounts through the real Picker and "Open with", the Google Cloud settings each needs, and a deployed relay. Copy "Decisions made in this plan" into the design and record M3.
