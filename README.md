# Spotify Favourites

Who are your *actual* favourite artists and albums on Spotify — not the ones with the biggest play counts, but the ones whose music you genuinely worked through?

Put one song on repeat for a week and Spotify will happily call that artist your favourite. This tool disagrees. It reads your full Spotify listening history and ranks by **album engagement** — how broadly and deeply you explored each artist's catalogue — so one track played 400 times counts for nothing, while steadily making your way through whole albums counts for everything.

It produces two rankings from the same idea:

- **Favourite artists** — ranked by how many of an artist's albums you've genuinely explored.
- **Favourite albums** — the same measure, but album by album. See [Favourite albums](#favourite-albums).

Everything runs locally from a data export. Use it **offline** with no account at all, or **enrich** it with the Spotify Web API to get true album coverage plus cover art and artist photos — then browse it in a small built-in [web viewer](#view-results-in-a-browser).

→ Curious how the ranking works? Jump to [How it works](#how-it-works). Ready to run it? Start at [Get your Spotify data](#1-get-your-spotify-data).

## How it works

### The idea

The premise: a *favourite* artist is one whose **albums** you've worked through — several songs across several records — not whichever track you happened to play most. So instead of counting plays, this measures **album engagement**: how broadly and deeply you explored each artist's catalogue.

### The core signal: distinct tracks per album

Everything is built on one number. For each album, it asks: **how many _different_ tracks of it have you played?** Not how many times — how many *distinct* tracks. Ten plays of one song count as 1. One play each of ten songs counts as 10. That single measure rewards exploration and ignores repetition, which is the whole point.

### Step by step

1. **Read every play** from your `Streaming_History_Audio_*.json` files.
2. **Keep only real listens.** A play survives only if it's music (podcasts dropped), lasted at least `--min-ms` (default 30 s — Spotify's own threshold for counting a "stream"), and has its artist / album / track fields filled in. Skips and 5-second previews don't count.
3. **Group** the survivors into **artist → album → set of distinct tracks**.
4. **Collapse editions.** *OK Computer*, *OK Computer (Deluxe)* and *OK Computer OKNOTOK 2017 Remaster* are the same album to you, so offline mode strips deluxe / remaster / live / anniversary markers and merges them by name. (Enriched mode handles this differently — see below.)
5. **Decide which albums _count_.** An album has to clear a bar to prove you explored it rather than just sampled it. These are its **qualifying albums**:
   - **Offline:** at least `--min-tracks` distinct tracks (default 4).
   - **Enriched:** you played at least `--min-coverage` of the album (default 0.4, i.e. 40%).
6. **Score** each artist from their qualifying albums (next section).

### Scoring: breadth first, depth as the tie-breaker

The score has a deliberate shape:

```
artist score = (number of qualifying albums × 1000) + depth
```

- **Breadth** — the *count* of qualifying albums — dominates. Each one is worth 1000 points, far more than depth can ever add, so an artist with three explored albums **always** outranks one with two. This is the headline claim: your favourite artists are the ones whose catalogue you keep returning to.
- **Depth** breaks ties between artists with the *same* number of qualifying albums. Offline, depth is the total distinct tracks across those albums; enriched, it's their summed coverage. Same album count → the one you explored more thoroughly wins.
- Exact ties fall back to total listening time.

Worked example, offline mode with `--min-tracks 4`:

| Artist          | Albums you played | Distinct tracks each | Qualifying (≥ 4) | Score                       |
| --------------- | ----------------- | -------------------- | ---------------- | --------------------------- |
| Radiohead       | 3                 | 9, 7, 5              | 3                | 3 × 1000 + 21 = **3021**    |
| Foals           | 2                 | 10, 8                | 2                | 2 × 1000 + 18 = **2018**    |
| One-hit wonder  | 1                 | 1 track, played 400× | 0                | **dropped**                 |

Radiohead beats Foals on breadth (3 albums vs 2), even though Foals' two albums are individually deeper. The one-hit wonder has no album with 4+ distinct tracks, scores zero, and falls off the list entirely — exactly the behaviour we want.

### Why enriched mode exists: the coverage problem

Offline mode never knows how *big* an album is. It only sees the tracks you played, so it treats **distinct tracks as a stand-in for thoroughness**. Good enough for most people — but it has a blind spot: playing 8 tracks of a 9-track album (nearly all of it) and 8 tracks of a 30-track compilation (a fraction) look identical to it.

**Enriched mode** (`--enrich`) closes that gap. It asks the Spotify Web API how many tracks each album really has, then scores by **coverage = distinct tracks played ÷ total tracks on the album**. Now *8 of 9* (89%) clearly beats *8 of 30* (27%). Because it resolves every track to its canonical album, enriched mode also keeps **editions separate** (each has its own Spotify album id) instead of merging them by name — the opposite of offline mode. It additionally pulls in cover art and artist photos for the [web viewer](#view-results-in-a-browser).

### Favourite albums use the same idea

[`albums.ts`](#favourite-albums) reuses this exact pipeline but makes the **album the unit** instead of the artist. There's no breadth term — the album *is* the thing being ranked — so its score is purely the depth signal: distinct tracks (offline) or coverage (enriched).

## Prerequisites

- [Bun](https://bun.sh) — the only requirement; there are no runtime dependencies.

Clone the repo and optionally run `bun install` (it just pulls dev-only types for typechecking; the tool itself runs without it).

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
bun run index.ts --dir ./data
```

This uses distinct-tracks-per-album as the depth proxy. It prints a ranked table and writes the full breakdown to a timestamped `favourite-artists-*.json` (and a matching `.md`). That's all most people need.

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
bun run index.ts --dir ./data --enrich
```

Track lookups are cached to `.spotify-track-cache.json` and checkpointed as they go, so re-runs are near-instant and rate limits (HTTP 429) are handled automatically. Enriched runs also pick up **album cover art** (free, from the same track lookups) and **artist photos** (one extra `/v1/artists` pass, cached to `.spotify-artist-cache.json`) for the [web viewer](#view-results-in-a-browser).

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

Each run writes a `favourite-artists*.json` or `favourite-albums*.json` file. To browse them in a small web UI instead of reading raw JSON, start the bundled viewer:

```bash
bun run web                          # http://localhost:3000, reads files in the current dir
bun run serve.ts --port 8080 --dir . # same; override port and where the JSON files live
```

The dropdown lists every run it finds — both artist and album runs — newest first. Pick one and it renders the matching view: ranked artists with their qualifying albums, or a grid of album cards. **Cover art and artist photos show up for enriched runs** (`--enrich`); offline runs fall back to coloured initials, since the streaming export carries no images.

It serves the static page in `./web` plus a tiny read-only API over your run files:

| Route | Returns |
| --- | --- |
| `GET /api/runs` | List of runs (newest first), each `{ file, kind, generatedAt, mode, signal, totals }` |
| `GET /api/runs/<file>` | A single run as `{ kind, meta, results }` |

`kind` is `"artists"` or `"albums"`, derived from the file name. Legacy bare-array output (a JSON file that's just an array) is handled too — its `meta` is synthesised on read. File names are validated against `favourite-(artists|albums)*.json`, so the API can't be used to read arbitrary paths.

| Flag | Default | Description |
| --- | --- | --- |
| `--port` | `3000` | Port to serve on |
| `--dir` | `.` | Folder containing the `favourite-*.json` run files |

## Notes & limitations

- **Editions:** offline mode collapses deluxe / remaster / live editions by name. Enriched mode keys on the API's album id, so different editions stay separate — adjust if that matters to you.
- **Album field:** the heuristic relies on the album a track was played from, which is occasionally a single rather than the parent album.
- **Privacy:** everything runs locally. In enriched mode the only data leaving your machine is track IDs sent to Spotify's metadata API.
