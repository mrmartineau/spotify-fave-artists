# Ubiquitous Language

## Source data

| Term                          | Definition                                                                                            | Aliases to avoid              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------- |
| **Extended streaming history** | The full-lifetime Spotify data export (`Streaming_History_Audio_*.json`), not the ~1-year account data | Account data, history dump    |
| **Play**                      | One raw record in the export — a single playback event with `ms_played` and track metadata             | Stream, scrobble, event       |
| **Listen**                    | A **Play** that passed the filter: music (not podcast), `ms_played` ≥ `--min-ms`, with all fields set  | Valid play, real play         |
| **Track**                     | A song identified by its `spotify_track_uri`; the distinct-counting unit                               | Song, recording               |
| **Market**                    | The country code used for Web API lookups; tracks unavailable there resolve to null                    | Region, country               |

## Scoring concepts

| Term               | Definition                                                                                      | Aliases to avoid          |
| ------------------ | ----------------------------------------------------------------------------------------------- | ------------------------- |
| **Album engagement** | The guiding philosophy: rank by how thoroughly music was explored, not by raw play count        | Popularity, play count    |
| **Distinct tracks** | The count of unique **Tracks** played from one album — the central signal everything builds on   | Track count, plays        |
| **Coverage**       | Enriched-only metric: distinct tracks played ÷ the album's real `total_tracks` (capped at 1)      | Completion, ratio         |
| **Qualifying album** | An album that cleared the threshold (`--min-tracks` distinct, or `--min-coverage`)               | Counted album, valid album |
| **Depth**          | The tie-breaking magnitude within a result: distinct tracks (offline) or summed coverage (enriched) | Weight, bonus             |
| **Breadth**        | The number of **Qualifying albums** for an artist — the dominant term in artist scoring           | Range, spread             |
| **Score**          | The rank value. Artist: `breadth × 1000 + depth`. Album: the depth signal alone                   | Rank, rating, points      |

## Modes & enrichment

| Term            | Definition                                                                                          | Aliases to avoid        |
| --------------- | --------------------------------------------------------------------------------------------------- | ----------------------- |
| **Offline mode** | Default scoring using only the export; uses **Distinct tracks** as the depth proxy (no album sizes)  | Local mode, basic mode  |
| **Enriched mode** | Scoring with `--enrich`; resolves tracks via the Web API to compute true **Coverage**               | API mode, online mode   |
| **Enrichment**  | Resolving each played **Track** to its canonical album + `total_tracks` via the Spotify Web API       | Lookup, fetching        |
| **Edition**     | A variant release (deluxe / remaster / live / anniversary) of the same logical album                 | Version, pressing       |
| **Canonical album** | The single album identity from the Web API's `albumId`, used to regroup plays in enriched mode    | Real album, master album |

## Outputs & tooling

| Term         | Definition                                                                                          | Aliases to avoid       |
| ------------ | --------------------------------------------------------------------------------------------------- | ---------------------- |
| **Run**      | One execution of a CLI, producing a timestamped JSON + Markdown pair plus its embedded metadata      | Report, job, output    |
| **Run file** | A `favourite-artists*.json` / `favourite-albums*.json` output of `{ meta, results }`                 | Result file, data file |
| **Viewer**   | The `serve.ts` zero-dependency web server that lists and renders **Run files** from a directory       | Server, web app, UI    |
| **Cache**    | `.spotify-track-cache.json` — persisted track→album lookups shared across runs and both CLIs          | Store, db              |

## Relationships

- A **Run** reads many **Plays**; each **Play** that survives the filter becomes a **Listen**.
- **Listens** aggregate into **Distinct tracks**, grouped under **Album** → **Artist**.
- An **Album** becomes a **Qualifying album** when its distinct tracks (offline) or **Coverage** (enriched) clears the threshold.
- **Offline mode** collapses **Editions** into one **Album** by normalized name; **Enriched mode** keeps them separate as distinct **Canonical albums**.
- An artist's **Score** = **Breadth** × 1000 + **Depth**; an album's **Score** is its **Depth** signal alone.
- A **Run** writes a **Run file**; the **Viewer** reads **Run files**; **Enrichment** writes and reads the **Cache**.

## Example dialogue

> **Dev:** "When I rank favourite **albums**, why does a greatest-hits comp beat a real album in **offline mode**?"

> **Domain expert:** "Because offline **Score** is just **Distinct tracks** — a 40-track comp has more distinct tracks than a 10-track LP, even if you only half-listened. There's no album size to normalize against."

> **Dev:** "So **Coverage** fixes that?"

> **Domain expert:** "Right — in **enriched mode** we resolve each **Track** to its **Canonical album** and divide by its real `total_tracks`. A 10/10 album scores 100% **Coverage**; the comp's partial play drops."

> **Dev:** "And **Editions**? A deluxe and a remaster of the same record?"

> **Domain expert:** "Offline collapses them into one **Album** by normalized name. Enriched keeps them separate — each **Edition** has its own `albumId`, so it's a distinct **Canonical album**."

> **Dev:** "Both CLIs hit the API on enrich — do they re-fetch?"

> **Domain expert:** "No. They share one **Cache**. Run the artist CLI enriched, then the album CLI enriched, and the second **Run** is near-instant."

## Flagged ambiguities

- **"Track"** is overloaded: a *played* **Track** (`spotify_track_uri`, the distinct-counting unit) versus a *slot* on an album (`total_tracks` from the API). **Coverage** is the ratio between the two — keep "distinct tracks" vs "total tracks" explicit and never just "tracks" in scoring contexts.
- **"Album"** has two boundaries depending on mode: a normalized-name group (**Offline mode**, editions merged) versus a **Canonical album** by `albumId` (**Enriched mode**, editions split). Say which when it matters.
- **"Score"** means two different formulas: artist (`breadth × 1000 + depth`) versus album (depth only). Qualify it as artist-score or album-score across CLIs.
- **"Play"** vs **"Listen"**: a **Play** is any raw record; a **Listen** is one that survived the music/duration filter. Use "Listen" only for filtered events.
- **"Engagement"** (the overall philosophy) vs **"Coverage"** (the concrete enriched metric) — don't use them interchangeably; coverage is one way to measure engagement.
