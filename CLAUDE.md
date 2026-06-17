# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-file Bun CLI (`index.ts`) that ranks your favourite Spotify artists from an exported **Extended streaming history** by *album engagement* (how many albums you genuinely explored), not raw play count. An artist whose only one track you played, on repeat, scores zero.

No runtime dependencies beyond Bun itself.

## Commands

```bash
bun install                                 # dev deps only (@types/bun, typescript)

bun run index.ts --dir ./data               # offline mode (default)
bun run start --dir ./data                  # same; `start` script == `bun run index.ts`

# enriched mode — needs a Spotify app's Client ID/Secret (Client Credentials, no user login)
SPOTIFY_CLIENT_ID=xxx SPOTIFY_CLIENT_SECRET=yyy bun run index.ts --dir ./data --enrich

bunx tsc --noEmit                           # typecheck (tsconfig is strict + noEmit)
```

No tests and no lint config exist. Typecheck via `tsc --noEmit`.

CLI flags (defined by `parseArgs` in `index.ts`): `--dir`, `--enrich`, `--min-ms`, `--min-tracks`, `--min-coverage`, `--min-album-tracks`, `--top`, `--market`, `--out`. Bun auto-loads `.env`, so credentials can live there instead of being passed inline.

## Architecture

The whole program is one linear pipeline in `index.ts`:

`loadPlays` → `aggregate` (via `isMusicListen` + `normalizeAlbum`) → **`scoreOffline` OR `scoreEnriched`** → `printTable` + write JSON.

Core data shape: `ArtistMap = Map<artist, Map<albumKey, AlbumAgg>>`. `AlbumAgg.trackUris` is a `Set` of distinct `spotify_track_uri`s — distinct-tracks-per-album is the central signal both scoring modes build on.

Two scoring modes share one philosophy — **breadth dominates, depth breaks ties**: `score = qualifyingAlbums * 1000 + depth`.

- **Offline (`scoreOffline`):** an album qualifies if you played ≥ `--min-tracks` distinct tracks. Albums are keyed by `normalizeAlbum`, which strips deluxe/remaster/live/edition markers so editions collapse into one album. Depth = total distinct tracks.
- **Enriched (`scoreEnriched`):** resolves each played track to its canonical album via the Web API (`resolveTracks`) to get the album's real `total_tracks`, then qualifies albums by *coverage* = distinct played / total. Re-keys plays by the API's `albumId`, so editions stay **separate** here (unlike offline). Depth = summed coverage.

### Things to know before editing

- **Listen filter (`isMusicListen`):** drops podcasts (`episode_name != null`), skips/short plays (`ms_played < --min-ms`, default 30s = Spotify's stream threshold), and any record missing track/artist/album/URI. Everything downstream assumes these fields are non-null.
- **API enrichment (`resolveTracks`):** batches 50 ids per `/v1/tracks` call, caches to `.spotify-track-cache.json` and checkpoints every 10 batches, so re-runs are near-instant. `spotifyGet` retries HTTP 429 using `retry-after`. Tracks unavailable in `--market` return `null` and are skipped. `getToken` uses the Client Credentials flow only (public metadata, no OAuth/redirect).
- **Per-track ms in enriched mode is approximate:** `agg.msPlayed / agg.trackUris.size` splits an album-agg's listening time evenly across its tracks. Per-artist `totalMsPlayed` is exact; per-album ms is a rough share.

### Known doc drift

The `index.ts` header comment and `README.md` call the entry file `favourite-artists.ts`; the actual file is `index.ts`. If you rename, fix both.

## Bun conventions

This project targets Bun, not Node. Use `bun <file>`, `bun test`, `bun install`, `bunx`. Prefer the Bun APIs already used here (`Bun.file`, `Bun.write`, `Bun.Glob`, `Bun.env`, `Bun.sleep`, global `fetch`) over `node:*` equivalents. Don't add `dotenv` (Bun loads `.env`) or other deps unless necessary — the zero-dependency footprint is intentional.
