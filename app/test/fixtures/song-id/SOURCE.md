# Song Identifier test audio

Two 30-second excerpts (96 kbps MP3, tags removed) used by `scripts/song-id-test.mjs` for real
recognition calls. The test derives every other variant (WAV, FLAC, M4A, OGG, Opus, correct/wrong
tags, 5-second clip, noise, corrupt file) at run time into `test/out/song-id/`.

| File | Recording | Source | Licence |
|---|---|---|---|
| `Kevin MacLeod - Carefree (excerpt).mp3` | "Carefree" by Kevin MacLeod, 2:46–3:16 | https://incompetech.com/music/royalty-free/mp3-royaltyfree/Carefree.mp3 | CC BY 4.0 |
| `Kevin MacLeod - Monkeys Spinning Monkeys (excerpt).mp3` | "Monkeys Spinning Monkeys" by Kevin MacLeod, 0:50–1:20 | https://incompetech.com/music/royalty-free/mp3-royaltyfree/Monkeys%20Spinning%20Monkeys.mp3 | CC BY 4.0 |

Attribution: "Carefree" and "Monkeys Spinning Monkeys" Kevin MacLeod (incompetech.com),
licensed under Creative Commons: By Attribution 4.0 License, http://creativecommons.org/licenses/by/4.0/.
Changes: cut to 30-second excerpts, re-encoded, metadata removed.

Unit-test fixtures (used by `scripts/unit/songid.test.ts`):
- `sig-input-4s.s16le`: 4 s of the Monkeys excerpt (0:05–0:09) as 16 kHz mono s16le PCM (same licence as above).
- `sig-reference.sig`: the signature an independent implementation (ShazamIO 0.4.0.1, MIT, via
  `scripts/songsig-oracle.py`) produces for that PCM; Kit's `src/lib/songsig.ts` must match it byte for byte.
- `shazam-response-monkeys.json`, `shazam-response-nomatch.json`: real responses captured from the recognition
  service for the Monkeys excerpt and for pink noise. `itunes-lookup-monkeys.json`: real iTunes Search API
  answer for that track/album id.
