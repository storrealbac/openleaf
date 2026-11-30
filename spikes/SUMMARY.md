# M0 spikes: summary

Date: 2026-11-29. Full results are in `spikes/<name>/RESULT.md`. The organizer reran each spike's main command and got matching numbers. All timings were taken on one Linux desktop (14 GB RAM), in headless Chromium, with other agents loading the machine.

## Verdicts

| Risk | Spike | Verdict | Numbers that matter |
|---|---|---|---|
| 1. Compile speed | `engine-bench` | GO | Recompile after a one-character edit: 0.33 s (10-page article), 0.74 s (62-page thesis with Biber), both pdfLaTeX; 1.6 s on LuaLaTeX; 1.2 s for a CJK page on XeLaTeX. Cold first PDF: 3.6 to 6.2 s on pdfLaTeX. At 4x slower CPU: 1.4 s and 3.0 s per edit |
| 2. Drive sharing | `drive-share` | GO, with a design change | Run on 2026-11-29 with two Workspace accounts on different domains: 404 before approval, 200 after one Picker approval, write 200, approval persists after reload, read-only file rejects writes with 403. Picker did not load with Brave Shields on; it worked with them off |
| 3. Relay | `relay` | GO, with design changes | Every run converged. Failover 0.11 s when a relay dies, 5 s when it freezes. A 200 ms send window projects to 2,305 billable requests per 5-typist room-hour |
| 4. TeX Live hosting | `texlive-hosting` | GO | Static tree 3.29 GB in 155,957 files. Index 535 KB gzipped. A cold compile fetches 11 to 124 files. R2 cost: $0 per month |

## Design changes

Compile:

1. The app runs its own compile loop. It keeps aux files between compiles and runs one TeX pass for a normal edit. The engine wrapper's default (three passes plus bibliography every time) takes 1.2 s where one pass takes 0.33 s.
2. Biber runs only when the `.bcf` file changed. One run costs 2.5 to 6 s.
3. Missing-file lookups are answered from the local index, never from the network. Fetched files and known misses persist across sessions (Cache API or OPFS).
4. Each project saves the list of TeX files it used. On open, the app fetches that list in parallel before compiling. The engine itself fetches one file at a time, so without this every new file costs a network round trip.
5. First-visit download is the open problem: the engine is 10 MB compressed, the `recommended` data bundle 146 MB compressed. M1 builds a small core bundle and takes the rest from the static tree.
6. Desktop first. Each tab uses 0.9 to 1.4 GB of extra memory, so phones will not compile.

Hosting:

7. TeX files come from a pre-extracted TeX Live tree on R2 with a client-side filename index. No lookup server.
8. A Cloudflare Cache Rule must mark the tree's hostname as cacheable. By default `.sty`, `.tex`, `.tfm`, `.pfb` and `.cfg` files are not cached.
9. The tree is pruned of `tex/latex-dev` and similar folders, so a development copy cannot shadow a kernel file.

Collaboration:

10. Sends are batched over a 200 to 250 ms window, or an adaptive one. Shorter windows do not reduce message count at normal typing speed.
11. Clients keep one socket per relay and send local changes to all of them. Plain failover splits the room when the Worker refuses new connections but keeps old ones.
12. Clients send a heartbeat only after a silence, answered by the relay without waking the object. A frozen relay is otherwise never detected.
13. Only one peer answers a late joiner (the elected Drive saver). With every peer answering, a 1 MB document cost the joiner 3.1 MB.
14. Updates over 256 KiB are split into chunks, each signed.
15. Only content updates need an editor's signature. Viewers must still send a sync request and their cursor, which the original "drop everything not signed by a listed key" rule would block.

Drive (from Google's docs; the two-account run may add more):

16. Picker can be filtered to the shared file's id but cannot pre-select it. The collaborator clicks the file, then Select.
17. Saves over 5 MB use the resumable upload method.
18. Google documents no silent token refresh. The local-first save queue and a reconnect button stay in the design.

## Steps only the user can do, in order

1. Run the Drive test: `spikes/drive-share/SETUP.md` (20 to 30 minutes), then `CHECKLIST.md` (15 minutes).
2. Confirm or change the product name, before buying the domain.
3. Buy a domain and put it on Cloudflare.
4. Create the R2 bucket, connect the domain, add the Cache Rule, run `spikes/texlive-hosting/scripts/upload-r2.example.sh`, then measure real latency with `node run.mjs --texmf-base https://<domain>/<prefix>/texmf/`.
5. Deploy the relay spike and read real billing figures. Commands are in `spikes/relay/RESULT.md`. Delete the Worker afterwards.

## Not measured

- Latency against real R2, and Durable Objects billing. The free plan allows an estimated 28 to 43 fully active 5-typist room-hours per day; which limit binds depends on how Cloudflare bills an object that never goes idle.
- Font lookup by family name on LuaLaTeX, and LuaLaTeX from the static tree.
- Phones and real slow hardware.
- Peak memory in Firefox.
