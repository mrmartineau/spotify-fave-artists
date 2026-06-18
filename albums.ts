#!/usr/bin/env bun
/**
 * albums.ts
 *
 * Rank your favourite *albums* from your Spotify *Extended streaming history*
 * by how thoroughly you've explored each one — the same heuristics index.ts
 * uses for artists, but the album is the unit instead of the artist.
 *
 * The signal is distinct-tracks-per-album. An album you played one track from,
 * on repeat, ranks near the bottom; one you played most of ranks near the top.
 *
 *   Offline (default):  bun run albums.ts --dir ./data
 *   API-enriched:       SPOTIFY_CLIENT_ID=xxx SPOTIFY_CLIENT_SECRET=yyy \
 *                       bun run albums.ts --dir ./data --enrich
 *
 * Offline ranks by distinct tracks played (no album size known). --enrich
 * resolves each track to its canonical album via the Web API (Client
 * Credentials — no user login) and ranks by true coverage
 * (distinct tracks played / total tracks on the album).
 */

import { parseArgs } from "util";
import {
  type ArtistMap,
  aggregate,
  hours,
  loadPlays,
  resolveArtists,
  resolveTracks,
  timestampSlug,
  trackId,
  withTimestamp,
} from "./lib";

// ---------------------------------------------------------------------------
// Config / CLI
// ---------------------------------------------------------------------------

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    dir: { type: "string", default: "./data" },
    enrich: { type: "boolean", default: false },
    "min-ms": { type: "string", default: "30000" }, // a "real listen": Spotify counts a stream at 30s
    "min-tracks": { type: "string", default: "4" }, // offline: distinct tracks for an album to qualify
    "min-coverage": { type: "string", default: "0.4" }, // enrich: fraction of an album played to qualify
    "min-album-tracks": { type: "string", default: "3" }, // enrich: ignore singles/2-track releases
    top: { type: "string", default: "50" },
    market: { type: "string", default: "US" },
    out: { type: "string", default: "favourite-albums.json" },
  },
  allowPositionals: false,
});

const CONFIG = {
  dir: values.dir!,
  enrich: values.enrich!,
  minMs: Number(values["min-ms"]),
  minTracks: Number(values["min-tracks"]),
  minCoverage: Number(values["min-coverage"]),
  minAlbumTracks: Number(values["min-album-tracks"]),
  top: Number(values.top),
  market: values.market!,
  out: values.out!,
};

const CACHE_FILE = ".spotify-track-cache.json"; // shared with index.ts; same /v1/tracks lookups
const ARTIST_CACHE_FILE = ".spotify-artist-cache.json"; // shared with index.ts; /v1/artists images

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface AlbumResult {
  artist: string;
  album: string;
  distinctTracks: number;
  totalTracks: number | null; // enriched only
  coverage: number | null; // enriched only
  plays: number;
  msPlayed: number;
  score: number; // distinct tracks (offline) / round(coverage * 100) (enriched)
  albumImage?: string | null; // cover art URL (enriched only)
  artistImage?: string | null; // artist photo URL (enriched only)
}

interface RunMeta {
  generatedAt: string; // ISO timestamp of this run
  mode: "offline" | "enriched";
  signal: "coverage" | "distinct tracks";
  config: typeof CONFIG;
  totals: {
    plays: number;
    artists: number;
    rankedAlbums: number;
  };
}

interface Output {
  meta: RunMeta;
  results: AlbumResult[];
}

// ---------------------------------------------------------------------------
// Offline scoring: distinct tracks per album as the depth proxy
// ---------------------------------------------------------------------------

function scoreOffline(artists: ArtistMap): AlbumResult[] {
  const results: AlbumResult[] = [];

  for (const [artist, albums] of artists) {
    for (const agg of albums.values()) {
      const distinct = agg.trackUris.size;
      if (distinct < CONFIG.minTracks) continue; // album you barely touched
      results.push({
        artist,
        album: agg.displayName,
        distinctTracks: distinct,
        totalTracks: null,
        coverage: null,
        plays: agg.plays,
        msPlayed: agg.msPlayed,
        score: distinct,
      });
    }
  }

  return sortResults(results);
}

// ---------------------------------------------------------------------------
// API enrichment: true coverage via the Web API (Client Credentials)
// ---------------------------------------------------------------------------

async function scoreEnriched(artists: ArtistMap): Promise<AlbumResult[]> {
  const meta = await resolveTracks(artists, CONFIG.market, CACHE_FILE);

  // Regroup every played track by its canonical album id from the API, across
  // the whole library (editions stay separate — they have distinct album ids).
  const byAlbum = new Map<
    string,
    {
      artist: string;
      artistId: string | null;
      name: string;
      total: number;
      played: Set<string>;
      plays: number;
      ms: number;
      image: string | null;
    }
  >();

  for (const [artist, albums] of artists) {
    for (const agg of albums.values()) {
      for (const uri of agg.trackUris) {
        const id = trackId(uri);
        const m = id ? meta[id] : undefined;
        if (!m) continue; // unresolved / unavailable in this market
        let a = byAlbum.get(m.albumId);
        if (!a)
          byAlbum.set(m.albumId, (a = {
            artist, // album_artist from the history (steadier than the track artist for compilations)
            artistId: m.artistId,
            name: m.albumName,
            total: m.albumTotalTracks,
            played: new Set(),
            plays: 0,
            ms: 0,
            image: m.albumImage,
          }));
        a.played.add(id!);
        a.plays += agg.plays / agg.trackUris.size; // rough per-track share
        a.ms += agg.msPlayed / agg.trackUris.size;
      }
    }
  }

  // Qualify albums, remembering each one's artist id for the photo lookup below.
  const qualified: Array<{ result: AlbumResult; artistId: string | null }> = [];
  for (const a of byAlbum.values()) {
    if (a.total < CONFIG.minAlbumTracks) continue; // skip singles/short releases
    const coverage = Math.min(1, a.played.size / a.total);
    if (coverage < CONFIG.minCoverage) continue;
    qualified.push({
      artistId: a.artistId,
      result: {
        artist: a.artist,
        album: a.name,
        distinctTracks: a.played.size,
        totalTracks: a.total,
        coverage,
        plays: Math.round(a.plays),
        msPlayed: Math.round(a.ms),
        score: Math.round(coverage * 100),
        albumImage: a.image,
      },
    });
  }

  // Second pass: resolve artist photos and attach them.
  const artistMeta = await resolveArtists(
    qualified.map((q) => q.artistId).filter((id): id is string => id != null),
    ARTIST_CACHE_FILE,
  );
  for (const q of qualified) {
    q.result.artistImage = q.artistId ? artistMeta[q.artistId]?.image ?? null : null;
  }

  return sortResults(qualified.map((q) => q.result));
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

/** Best exploration first; deeper albums and more listening time break ties. */
function sortResults(results: AlbumResult[]): AlbumResult[] {
  return results.sort(
    (a, b) =>
      b.score - a.score || b.distinctTracks - a.distinctTracks || b.msPlayed - a.msPlayed,
  );
}

function detailOf(a: AlbumResult): string {
  return CONFIG.enrich
    ? `${a.distinctTracks}/${a.totalTracks} tracks (${Math.round((a.coverage ?? 0) * 100)}%)`
    : `${a.distinctTracks} tracks`;
}

/** Human-readable Markdown, mirroring the CLI table. */
function renderMarkdown(results: AlbumResult[], meta: RunMeta): string {
  const top = results.slice(0, CONFIG.top);
  const out: string[] = [];

  out.push(`# Top ${top.length} favourite albums by engagement`);
  out.push("");
  out.push(`_Generated ${meta.generatedAt} — ${meta.mode} mode, ranked by ${meta.signal}._`);
  out.push("");
  out.push(
    `${meta.totals.plays.toLocaleString()} plays · ` +
      `${meta.totals.artists.toLocaleString()} artists · ` +
      `${meta.totals.rankedAlbums.toLocaleString()} ranked albums.`,
  );
  out.push("");

  top.forEach((a, i) => {
    out.push(`${i + 1}. **${a.album}** — ${a.artist} · ${detailOf(a)} · ${hours(a.msPlayed)}`);
  });
  out.push("");

  return out.join("\n");
}

function printTable(results: AlbumResult[]) {
  const top = results.slice(0, CONFIG.top);
  console.log(`\nTop ${top.length} albums by engagement (${CONFIG.enrich ? "coverage" : "distinct tracks"}):\n`);

  top.forEach((a, i) => {
    console.log(
      `${String(i + 1).padStart(2)}. ${a.album} — ${a.artist}  ` +
        `(${detailOf(a)}, ${hours(a.msPlayed)})`,
    );
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const plays = await loadPlays(CONFIG.dir);
  const artists = aggregate(plays, CONFIG.minMs);
  console.error(`${artists.size.toLocaleString()} distinct artists after filtering.`);

  const results = CONFIG.enrich ? await scoreEnriched(artists) : scoreOffline(artists);

  printTable(results);

  const meta: RunMeta = {
    generatedAt: new Date().toISOString(),
    mode: CONFIG.enrich ? "enriched" : "offline",
    signal: CONFIG.enrich ? "coverage" : "distinct tracks",
    config: CONFIG,
    totals: {
      plays: plays.length,
      artists: artists.size,
      rankedAlbums: results.length,
    },
  };

  const slug = timestampSlug(new Date(meta.generatedAt));
  const jsonPath = withTimestamp(CONFIG.out, slug);
  const mdPath = withTimestamp(CONFIG.out, slug, ".md");

  const output: Output = { meta, results };
  await Bun.write(jsonPath, JSON.stringify(output, null, 2));
  await Bun.write(mdPath, renderMarkdown(results, meta));
  console.error(`\nFull results written to ${jsonPath} and ${mdPath}`);
}

main().catch((err) => {
  console.error(`\nError: ${err.message}`);
  process.exit(1);
});
