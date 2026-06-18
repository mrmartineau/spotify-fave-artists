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
| **Score**          | The computed rank value. Artist: `breadth × 1000 + depth`. Album: the depth signal alone          | Rating, points, weight    |

## Modes & enrichment

| Term            | Definition                                                                                          | Aliases to avoid        |
| --------------- | --------------------------------------------------------------------------------------------------- | ----------------------- |
| **Offline mode** | Default scoring using only the export; uses **Distinct tracks** as the depth proxy (no album sizes)  | Local mode, basic mode  |
| **Enriched mode** | Scoring with `--enrich`; resolves tracks via the Web API to compute true **Coverage**               | API mode, online mode   |
| **Enrichment**  | Resolving each played **Track** to its canonical album + `total_tracks` (and its images) via the Web API | Lookup, fetching     |
| **Edition**     | A variant release (deluxe / remaster / live / anniversary) of the same logical album                 | Version, pressing       |
| **Canonical album** | The single album identity from the Web API's `albumId`, used to regroup plays in enriched mode    | Real album, master album |

## Covers & display

| Term             | Definition                                                                                         | Aliases to avoid              |
| ---------------- | -------------------------------------------------------------------------------------------------- | ----------------------------- |
| **Cover art**    | An album's cover image URL (`albumImage`), free from the `/v1/tracks` **Enrichment**                | Artwork, cover, image, thumbnail |
| **Artist photo** | An artist's image URL (`artistImage`), fetched in a separate `/v1/artists` pass                     | Avatar, artist cover, headshot |
| **Placeholder**  | The coloured-initial tile shown when no image exists (always for **Offline mode** runs)             | Fallback, blank, default image |

## Viewing & sorting

| Term             | Definition                                                                                          | Aliases to avoid              |
| ---------------- | --------------------------------------------------------------------------------------------------- | ----------------------------- |
| **Sort order**   | A **Viewer** display toggle — score order (default) or **Hours played**; reorders only, never changes the **Score** | Sort, ordering, sort mode |
| **Rank**         | A result's 1-based position in the current **Sort order**, recomputed over the full set (the `#` badge) | Place, index, position number |
| **Hours played** | A result's total **Listen** time — stored as milliseconds (`msPlayed` per album, `totalMsPlayed` per artist), shown as hours | Playtime, duration, minutes |

## Outputs & tooling

| Term             | Definition                                                                                          | Aliases to avoid           |
| ---------------- | --------------------------------------------------------------------------------------------------- | -------------------------- |
| **Run**          | One execution of a CLI, producing a timestamped JSON + Markdown pair plus its embedded metadata      | Report, job, output        |
| **Run kind**     | Whether a **Run** ranks artists or albums (`"artists"` / `"albums"`), derived from the **Run file** name; selects the **Viewer**'s renderer | Type, run mode, category |
| **Run file**     | A `favourite-artists*.json` / `favourite-albums*.json` output of `{ meta, results }`                 | Result file, data file     |
| **Viewer**       | The `serve.ts` zero-dependency web server that lists and renders **Run files** from a directory       | Server, web app, UI        |
| **Track cache**  | `.spotify-track-cache.json` — persisted track → album + **Cover art** lookups, shared by both CLIs    | Cache, store, db           |
| **Artist cache** | `.spotify-artist-cache.json` — persisted artist id → **Artist photo** lookups                        | Cache, image store         |

## Relationships

- A **Run** reads many **Plays**; each **Play** that survives the filter becomes a **Listen**.
- **Listens** aggregate into **Distinct tracks**, grouped under **Album** → **Artist**.
- An **Album** becomes a **Qualifying album** when its distinct tracks (offline) or **Coverage** (enriched) clears the threshold.
- **Offline mode** collapses **Editions** into one **Album** by normalized name; **Enriched mode** keeps them separate as distinct **Canonical albums**.
- An artist's **Score** = **Breadth** × 1000 + **Depth**; an album's **Score** is its **Depth** signal alone.
- **Enrichment** writes **Cover art** to the **Track cache** and **Artist photos** to the **Artist cache**; **Offline mode** writes neither, so the **Viewer** renders a **Placeholder**.
- A **Run** writes a **Run file** whose **Run kind** tells the **Viewer** which renderer to use.
- The default **Sort order** is by **Score**; switching to **Hours played** re-derives each result's **Rank** over the full set without touching its **Score**.

## Example dialogue

> **Dev:** "When I rank favourite **albums**, why does a greatest-hits comp beat a real album in **offline mode**?"

> **Domain expert:** "Because offline **Score** is just **Distinct tracks** — a 40-track comp has more distinct tracks than a 10-track LP, even if you only half-listened. There's no album size to normalize against."

> **Dev:** "So **Coverage** fixes that?"

> **Domain expert:** "Right — in **enriched mode** we resolve each **Track** to its **Canonical album** and divide by its real `total_tracks`. A 10/10 album scores 100% **Coverage**; the comp's partial play drops."

> **Dev:** "In the **Viewer** I switched the **Sort order** to **Hours played** and the `#` badges all moved. Did the **Scores** change?"

> **Domain expert:** "No — **Score** is fixed by the **Run**. **Sort order** only re-derives each result's **Rank** for display. An album can be **Rank** 1 by **Hours played** while sitting mid-table by **Score**."

> **Dev:** "And the **Cover art** — free, or another fetch?"

> **Domain expert:** "Album **Cover art** rides along in the `/v1/tracks` **Enrichment** into the **Track cache**. **Artist photos** cost an extra `/v1/artists` pass into the **Artist cache**. Run **offline** and every tile is a **Placeholder**."

## Flagged ambiguities

- **"Track"** is overloaded: a *played* **Track** (`spotify_track_uri`, the distinct-counting unit) versus a *slot* on an album (`total_tracks` from the API). **Coverage** is the ratio between the two — keep "distinct tracks" vs "total tracks" explicit and never just "tracks" in scoring contexts.
- **"Album"** has two boundaries depending on mode: a normalized-name group (**Offline mode**, editions merged) versus a **Canonical album** by `albumId` (**Enriched mode**, editions split). Say which when it matters.
- **"Score"** vs **"Rank"**: **Score** is the computed value baked into the **Run**; **Rank** is a display position that depends on the current **Sort order**. They coincide only in the default sort. Don't use "rank" to mean the score value.
- **"Sort order"** never changes a **Score** — sorting by **Hours played** reorders the display and renumbers **Ranks** only. Don't describe it as "re-scoring".
- **"Play"** vs **"Listen"**: a **Play** is any raw record; a **Listen** is one that survived the music/duration filter. Use "Listen" only for filtered events.
- **"Engagement"** (the overall philosophy) vs **"Coverage"** (the concrete enriched metric) — don't use them interchangeably; coverage is one way to measure engagement.
- **"Cover" / "covers"** is loose: **Cover art** is an *album* image, an **Artist photo** is an *artist* image. "Covers" as an umbrella for both is fine in prose, but use the precise term for a single image. Neither is just "image".
- **"Cache"** names two stores: the **Track cache** (`.spotify-track-cache.json`) and the **Artist cache** (`.spotify-artist-cache.json`). Never write bare "the cache" — say which.
- **"Mode"** vs **"Run kind"**: **mode** is strictly **offline**/**enriched** (how scoring works); **Run kind** is artists/albums (what is ranked). Don't call a **Run kind** a "mode".
- **"Hours played"** is a *displayed* unit; the stored field is milliseconds (`msPlayed` / `totalMsPlayed`). Don't call the stored value "hours".