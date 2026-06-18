# spotify-fave-artists

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run index.ts
```

```sh
# offline (default): distinct tracks per album as the depth proxy
bun run favourite-artists.ts --dir ./data

# true coverage via the Web API (no user login needed)
SPOTIFY_CLIENT_ID=xxx SPOTIFY_CLIENT_SECRET=yyy \
  bun run favourite-artists.ts --dir ./data --enrich
```

# favourite-artists

Rank your favourite artists from your Spotify **Extended streaming history** by how thoroughly you've explored their albums — not by raw play count.

An artist scores by the number of albums you've *genuinely engaged with*. A single track on repeat never qualifies an album; playing most of an album, across several albums, does.

## How it works

1. Reads every play from your exported streaming history.
2. Keeps only real music listens (≥30s, podcasts and skips dropped).
3. Groups **artist → album → distinct tracks played**.
4. An album only *counts* if you've explored it:
   - **Offline mode:** at least `--min-tracks` distinct tracks (default 4).
   - **Enriched mode:** at least `--min-coverage` of the album's real track count (default 0.4).
5. **Artist score = number of qualifying albums**, with depth (distinct tracks / summed coverage) as the tie-breaker.

A one-hit-on-repeat artist ends up with zero qualifying albums and drops off the list.

## Prerequisites

- [Bun](https://bun.sh) (no other dependencies)

## 1. Get your Spotify data

This needs the *full lifetime* export, which is **not** the default one.

1. Go to your [Spotify Privacy settings](https://www.spotify.com/account/privacy/).
2. Under **Download your data**:
   - **Untick** "Account data" (that's only ~1 year).
   - **Tick** "Extended streaming history".
3. Request it, then confirm via the email Spotify sends.
4. Wait — officially up to 30 days, usually 1–14.
5. Unzip the archive and put the `Streaming_History_Audio_*.json` files into a folder (e.g. `./data`).

## 2. Run it (offline — no API needed)

```bash
bun run favourite-artists.ts --dir ./data
```

This uses distinct-tracks-per-album as the depth proxy. It prints a ranked table and writes the full breakdown to `favourite-artists.json`. That's all most people need.

## 3. Run it with album coverage (optional API enrichment)

The export tells you *which* tracks you played, but not how many tracks each album has. To compute true coverage (`distinct tracks played / total tracks on the album`), the script looks each track up via the Spotify Web API.

### What you need from Spotify

Just a **Client ID** and **Client Secret**:

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and log in.
2. **Create app** — name and description can be anything.
3. For **Redirect URI**, enter any placeholder (e.g. `http://localhost`). It's required to create the app but this script never uses it.
4. Open the app's **Settings** to find your **Client ID** and **Client Secret**.

No user login, OAuth scopes, or redirect flow are involved — the script uses the **Client Credentials** flow and only reads public track/album metadata.

### Run

```bash
SPOTIFY_CLIENT_ID=your_client_id \
SPOTIFY_CLIENT_SECRET=your_client_secret \
bun run start --dir ./data --enrich
```

Track lookups are cached to `.spotify-track-cache.json` and checkpointed as they go, so re-runs are near-instant and rate limits (HTTP 429) are handled automatically.

## Options

| Flag | Default | Description |
| --- | --- | --- |
| `--dir` | `./data` | Folder containing the `Streaming_History_Audio_*.json` files |
| `--enrich` | off | Use the Web API to compute true album coverage |
| `--min-ms` | `30000` | Minimum play time (ms) to count as a real listen |
| `--min-tracks` | `4` | Offline: distinct tracks for an album to qualify |
| `--min-coverage` | `0.4` | Enriched: fraction of an album played to qualify |
| `--min-album-tracks` | `3` | Enriched: ignore singles / very short releases |
| `--top` | `30` | How many artists to print |
| `--market` | `US` | Market for API track lookups |
| `--out` | `favourite-artists.json` | Output file path |

## Output

A ranked table to your terminal, plus a full `favourite-artists.json` with every artist, their qualifying albums, coverage/track counts, and total listening time.

```
Top 30 artists by album engagement (coverage):

 1. Radiohead  — 4 albums, 38.2h total
      • In Rainbows — 10/10 tracks (100%)
      • OK Computer — 11/12 tracks (92%)
      …
```

## Favourite albums

Same data, same heuristics, but the **album** is the unit instead of the artist. `albums.ts` ranks individual albums by how thoroughly you explored each one.

```bash
bun run albums                       # offline: rank by distinct tracks played
bun run albums.ts --dir ./data

# enriched: rank by true coverage (distinct played / total tracks)
SPOTIFY_CLIENT_ID=xxx SPOTIFY_CLIENT_SECRET=yyy \
  bun run albums.ts --dir ./data --enrich
```

It accepts the same flags as the artists script (`--dir`, `--enrich`, `--min-ms`, `--min-tracks`, `--min-coverage`, `--min-album-tracks`, `--top`, `--market`, `--out`), defaulting to `--top 50` and `--out favourite-albums.json`. Enriched runs share the same `.spotify-track-cache.json`, so if you've already run the artists script the lookups are already cached.

```
Top 50 albums by engagement (coverage):

 1. In Rainbows — Radiohead  (10/10 tracks (100%), 12.4h)
 2. OK Computer — Radiohead  (11/12 tracks (92%), 9.1h)
 …
```

Offline mode only knows the tracks you *played*, not how many an album has, so it ranks by raw distinct-track count — which favours big compilations and box sets. Enriched mode (`--enrich`) ranks by true coverage and is the more honest "favourite album" signal.

## View results in a browser

Each run writes a `favourite-artists*.json` file. To browse them in a small web UI instead of reading raw JSON, start the bundled viewer:

```bash
bun run web                          # http://localhost:3000, reads files in the current dir
bun run serve.ts --port 8080 --dir . # same; override port and where the JSON files live
```

It serves the static page in `./web` plus a tiny read-only API over your run files:

| Route | Returns |
| --- | --- |
| `GET /api/runs` | List of runs (newest first) with metadata: `file`, `generatedAt`, `mode`, `signal`, `totals` |
| `GET /api/runs/<file>` | A single run as `{ meta, results }` |

Legacy bare-array output (a JSON file that's just an array of artists) is handled too — its `meta` is synthesised on read. The file name is validated against `favourite-artists*.json`, so the API can't be used to read arbitrary paths.

| Flag | Default | Description |
| --- | --- | --- |
| `--port` | `3000` | Port to serve on |
| `--dir` | `.` | Folder containing the `favourite-artists*.json` run files |

## Notes & limitations

- **Editions:** offline mode collapses deluxe / remaster / live editions by name. Enriched mode keys on the API's album id, so different editions stay separate — adjust if that matters to you.
- **Album field:** the heuristic relies on the album a track was played from, which is occasionally a single rather than the parent album.
- **Privacy:** everything runs locally. In enriched mode the only data leaving your machine is track IDs sent to Spotify's metadata API.
