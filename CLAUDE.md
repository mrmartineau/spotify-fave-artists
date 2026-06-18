# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Bun CLI that ranks your favourite Spotify music from an exported **Extended streaming history** by *album engagement* (how thoroughly you explored albums), not raw play count. Something you played only one track of, on repeat, scores zero.

- `index.ts` — ranks favourite **artists** (by number of albums genuinely explored).
- `albums.ts` — ranks favourite **albums** (the same heuristics, with the album as the unit).
- `lib.ts` — the shared core both import: load + filter + aggregate, the Spotify API enrichment, and formatting helpers.
- `serve.ts` — tiny zero-dep web viewer for both `favourite-artists*.json` and `favourite-albums*.json` output (see `./web`); picks a renderer per run `kind`.

No runtime dependencies beyond Bun itself.

## Commands

```bash
bun install                                 # dev deps only (@types/bun, typescript)

bun run index.ts --dir ./data               # offline mode (default)
bun run start --dir ./data                  # same; `start` script == `bun run index.ts`

# enriched mode — needs a Spotify app's Client ID/Secret (Client Credentials, no user login)
SPOTIFY_CLIENT_ID=xxx SPOTIFY_CLIENT_SECRET=yyy bun run index.ts --dir ./data --enrich

bun run albums.ts --dir ./data              # favourite albums; `albums` script == `bun run albums.ts`
bun run serve.ts                            # web viewer for the artist JSON; `web` script == this

bunx tsc --noEmit                           # typecheck (tsconfig is strict + noEmit)
```

No tests and no lint config exist. Typecheck via `tsc --noEmit`.

CLI flags (same set for `index.ts` and `albums.ts`, defined by `parseArgs` in each): `--dir`, `--enrich`, `--min-ms`, `--min-tracks`, `--min-coverage`, `--min-album-tracks`, `--top`, `--market`, `--out`. (`albums.ts` only changes the defaults for `--top` and `--out`.) `serve.ts` has its own `--port`/`--dir`. Bun auto-loads `.env`, so credentials can live there instead of being passed inline.

## Architecture

`lib.ts` owns the shared pipeline up to (but not including) scoring; each CLI imports it and adds its own scoring + output:

`loadPlays` → `aggregate` (via `isMusicListen` + `normalizeAlbum`) → **`scoreOffline` OR `scoreEnriched`** → `printTable` + write JSON.

Core data shape: `ArtistMap = Map<artist, Map<albumKey, AlbumAgg>>`. `AlbumAgg.trackUris` is a `Set` of distinct `spotify_track_uri`s — distinct-tracks-per-album is the central signal every scoring mode builds on. `aggregate(plays, minMs)` and `isMusicListen(p, minMs)` take `minMs` as a param (no shared global config); the API helpers `resolveTracks(artists, market, cacheFile)` and the formatters (`hours`, `timestampSlug`, `withTimestamp`) live in `lib.ts` too.

**`index.ts` (artists)** — two modes share one philosophy, **breadth dominates, depth breaks ties**: `score = qualifyingAlbums * 1000 + depth`.

- **Offline (`scoreOffline`):** an album qualifies if you played ≥ `--min-tracks` distinct tracks. Albums are keyed by `normalizeAlbum`, which strips deluxe/remaster/live/edition markers so editions collapse into one album. Depth = total distinct tracks.
- **Enriched (`scoreEnriched`):** resolves each played track to its canonical album via the Web API (`resolveTracks`) to get the album's real `total_tracks`, then qualifies albums by *coverage* = distinct played / total. Re-keys plays by the API's `albumId`, so editions stay **separate** here (unlike offline). Depth = summed coverage.

**`albums.ts` (albums)** — the album is the unit, so there's no breadth term; `score` *is* the depth signal. Offline: `score = distinctTracks` (qualifies at ≥ `--min-tracks`). Enriched: regroups every play across the whole library by the API's `albumId`, qualifies by coverage (and `--min-album-tracks`), `score = round(coverage * 100)`; album artist comes from the history's album-artist field, not the track artist. Ties broken by distinct tracks then listening time.

### Things to know before editing

- **Listen filter (`isMusicListen`):** drops podcasts (`episode_name != null`), skips/short plays (`ms_played < --min-ms`, default 30s = Spotify's stream threshold), and any record missing track/artist/album/URI. Everything downstream assumes these fields are non-null.
- **API enrichment (`resolveTracks`):** batches 50 ids per `/v1/tracks` call, caches to `.spotify-track-cache.json` and checkpoints every 10 batches, so re-runs are near-instant. `spotifyGet` retries HTTP 429 using `retry-after`. Tracks unavailable in `--market` return `null` and are skipped. `getToken` uses the Client Credentials flow only (public metadata, no OAuth/redirect).
- **Cover art (enriched only):** `resolveTracks` also stores each album's cover URL (`albumImage`) and the album-artist id (`artistId`) on `TrackMeta` — album covers are free from the existing `/v1/tracks` response. Artist photos need a second pass, `resolveArtists` (`/v1/artists`, batches of 50, separate `.spotify-artist-cache.json`). Both scorers attach `artistImage`/album `image` after scoring. Offline runs have no images; the web viewer falls back to coloured initials. Old `.spotify-track-cache.json` entries (pre-cover fields) are detected via `albumImage === undefined` and refetched.
- **Per-track ms in enriched mode is approximate:** `agg.msPlayed / agg.trackUris.size` splits an album-agg's listening time evenly across its tracks. Per-artist `totalMsPlayed` is exact; per-album ms is a rough share.

### Naming

The artist entry point is `index.ts` (some older notes called it `favourite-artists.ts` — that name no longer appears in `index.ts` or `README.md`). The default output file is still `favourite-artists.json`; don't confuse the output name with the script name.

## Bun conventions

This project targets Bun, not Node. Use `bun <file>`, `bun test`, `bun install`, `bunx`. Prefer the Bun APIs already used here (`Bun.file`, `Bun.write`, `Bun.Glob`, `Bun.env`, `Bun.sleep`, global `fetch`) over `node:*` equivalents. Don't add `dotenv` (Bun loads `.env`) or other deps unless necessary — the zero-dependency footprint is intentional.
