#!/usr/bin/env bun
/**
 * index.ts
 *
 * Rank your favourite artists from your Spotify *Extended streaming history*
 * by how thoroughly you've explored their albums — not by raw play count.
 *
 * An artist scores by the number of albums you've genuinely engaged with.
 * A single track replayed 400 times never qualifies an album; playing most
 * of an album across multiple albums does.
 *
 * Get your data: Spotify Privacy page -> untick "Account data", tick
 * "Extended streaming history" -> confirm via email -> unzip the
 * Streaming_History_Audio_*.json files into a folder (default ./data).
 *
 *   Offline (default):  bun run index.ts --dir ./data
 *   API-enriched:       SPOTIFY_CLIENT_ID=xxx SPOTIFY_CLIENT_SECRET=yyy \
 *                       bun run index.ts --dir ./data --enrich
 *
 * --enrich resolves each track to its album via the Web API (Client
 * Credentials — no user login) so it can compute true coverage
 * (distinct tracks played / total tracks on the album).
 *
 * For favourite *albums* (the same heuristics, scored per album), see albums.ts.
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
    "min-tracks": { type: "string", default: "4" }, // offline: distinct tracks for an album to count
    "min-coverage": { type: "string", default: "0.4" }, // enrich: fraction of an album played to count
    "min-album-tracks": { type: "string", default: "3" }, // enrich: ignore singles/2-track releases
    top: { type: "string", default: "30" },
    market: { type: "string", default: "US" },
    out: { type: "string", default: "favourite-artists.json" },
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

const CACHE_FILE = ".spotify-track-cache.json";
const ARTIST_CACHE_FILE = ".spotify-artist-cache.json";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface QualifyingAlbum {
  name: string;
  distinctTracks: number;
  totalTracks: number | null;
  coverage: number | null;
  msPlayed: number;
  image?: string | null; // album cover URL (enriched mode only)
}

interface ArtistResult {
  artist: string;
  qualifyingAlbums: number;
  score: number; // breadth + depth; ties broken by total listening time
  totalMsPlayed: number;
  albums: QualifyingAlbum[];
  artistImage?: string | null; // artist photo URL (enriched mode only)
}

/** Run metadata embedded in the JSON output and the Markdown header. */
interface RunMeta {
  generatedAt: string; // ISO timestamp of this run
  mode: "offline" | "enriched";
  signal: "coverage" | "distinct tracks";
  config: typeof CONFIG;
  totals: {
    plays: number;
    artists: number;
    rankedArtists: number;
  };
}

interface Output {
  meta: RunMeta;
  results: ArtistResult[];
}

// ---------------------------------------------------------------------------
// Offline scoring: distinct tracks per album as the depth proxy
// ---------------------------------------------------------------------------

function scoreOffline(artists: ArtistMap): ArtistResult[] {
  const results: ArtistResult[] = [];

  for (const [artist, albums] of artists) {
    const qualifying: QualifyingAlbum[] = [];
    let totalMs = 0;

    for (const agg of albums.values()) {
      totalMs += agg.msPlayed;
      const distinct = agg.trackUris.size;
      if (distinct >= CONFIG.minTracks) {
        qualifying.push({
          name: agg.displayName,
          distinctTracks: distinct,
          totalTracks: null,
          coverage: null,
          msPlayed: agg.msPlayed,
        });
      }
    }

    if (qualifying.length === 0) continue;

    qualifying.sort((a, b) => b.distinctTracks - a.distinctTracks);
    const depth = qualifying.reduce((s, a) => s + a.distinctTracks, 0);

    results.push({
      artist,
      qualifyingAlbums: qualifying.length,
      // breadth dominates; depth (total distinct tracks) breaks ties
      score: qualifying.length * 1000 + depth,
      totalMsPlayed: totalMs,
      albums: qualifying,
    });
  }

  return sortResults(results);
}

// ---------------------------------------------------------------------------
// API enrichment: true coverage via the Web API (Client Credentials)
// ---------------------------------------------------------------------------

async function scoreEnriched(artists: ArtistMap): Promise<ArtistResult[]> {
  const meta = await resolveTracks(artists, CONFIG.market, CACHE_FILE);
  const results: ArtistResult[] = [];
  const artistIdOf = new Map<string, string>(); // history artist name -> Spotify artist id

  for (const [artist, albums] of artists) {
    // Regroup played tracks by canonical album id from the API.
    const byAlbum = new Map<
      string,
      { name: string; total: number; played: Set<string>; ms: number; image: string | null }
    >();
    let totalMs = 0;

    for (const agg of albums.values()) {
      totalMs += agg.msPlayed;
      // distribute this album-agg's listening time evenly is lossy; instead
      // re-key per track so coverage is accurate, and attribute ms at album level below.
      for (const uri of agg.trackUris) {
        const id = trackId(uri);
        const m = id ? meta[id] : undefined;
        if (!m) continue;
        if (m.artistId && !artistIdOf.has(artist)) artistIdOf.set(artist, m.artistId);
        let a = byAlbum.get(m.albumId);
        if (!a)
          byAlbum.set(m.albumId, (a = { name: m.albumName, total: m.albumTotalTracks, played: new Set(), ms: 0, image: m.albumImage }));
        a.played.add(id!);
        a.ms += agg.msPlayed / agg.trackUris.size; // rough per-track share
      }
    }

    const qualifying: QualifyingAlbum[] = [];
    for (const a of byAlbum.values()) {
      if (a.total < CONFIG.minAlbumTracks) continue; // skip singles/short releases
      const coverage = Math.min(1, a.played.size / a.total);
      if (coverage >= CONFIG.minCoverage) {
        qualifying.push({
          name: a.name,
          distinctTracks: a.played.size,
          totalTracks: a.total,
          coverage,
          msPlayed: Math.round(a.ms),
          image: a.image,
        });
      }
    }

    if (qualifying.length === 0) continue;

    qualifying.sort((a, b) => (b.coverage ?? 0) - (a.coverage ?? 0));
    const depth = qualifying.reduce((s, a) => s + (a.coverage ?? 0), 0);

    results.push({
      artist,
      qualifyingAlbums: qualifying.length,
      // breadth dominates; summed coverage (depth) breaks ties
      score: qualifying.length * 1000 + Math.round(depth * 100),
      totalMsPlayed: totalMs,
      albums: qualifying,
    });
  }

  // Second pass: resolve artist photos and attach them.
  const artistMeta = await resolveArtists(artistIdOf.values(), ARTIST_CACHE_FILE);
  for (const r of results) {
    const id = artistIdOf.get(r.artist);
    r.artistImage = id ? artistMeta[id]?.image ?? null : null;
  }

  return sortResults(results);
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function sortResults(results: ArtistResult[]): ArtistResult[] {
  return results.sort((a, b) => b.score - a.score || b.totalMsPlayed - a.totalMsPlayed);
}

/** Human-readable Markdown, mirroring the CLI table. */
function renderMarkdown(results: ArtistResult[], meta: RunMeta): string {
  const top = results.slice(0, CONFIG.top);
  const out: string[] = [];

  out.push(`# Top ${top.length} favourite artists by album engagement`);
  out.push("");
  out.push(`_Generated ${meta.generatedAt} — ${meta.mode} mode, ranked by ${meta.signal}._`);
  out.push("");
  out.push(
    `${meta.totals.plays.toLocaleString()} plays · ` +
      `${meta.totals.artists.toLocaleString()} artists · ` +
      `${meta.totals.rankedArtists.toLocaleString()} ranked.`,
  );
  out.push("");

  top.forEach((r, i) => {
    out.push(
      `## ${i + 1}. ${r.artist}`,
      "",
      `${r.qualifyingAlbums} album${r.qualifyingAlbums === 1 ? "" : "s"} · ${hours(r.totalMsPlayed)} total · score ${r.score}`,
      "",
    );
    for (const a of r.albums) {
      const detail = CONFIG.enrich
        ? `${a.distinctTracks}/${a.totalTracks} tracks (${Math.round((a.coverage ?? 0) * 100)}%)`
        : `${a.distinctTracks} tracks`;
      out.push(`- ${a.name} — ${detail}`);
    }
    out.push("");
  });

  return out.join("\n");
}

function printTable(results: ArtistResult[]) {
  const top = results.slice(0, CONFIG.top);
  console.log(`\nTop ${top.length} artists by album engagement (${CONFIG.enrich ? "coverage" : "distinct tracks"}):\n`);

  top.forEach((r, i) => {
    console.log(
      `${String(i + 1).padStart(2)}. ${r.artist}  ` +
        `— ${r.qualifyingAlbums} album${r.qualifyingAlbums === 1 ? "" : "s"}, ${hours(r.totalMsPlayed)} total`,
    );
    for (const a of r.albums.slice(0, 5)) {
      const detail = CONFIG.enrich
        ? `${a.distinctTracks}/${a.totalTracks} tracks (${Math.round((a.coverage ?? 0) * 100)}%)`
        : `${a.distinctTracks} tracks`;
      console.log(`      • ${a.name} — ${detail}`);
    }
    if (r.albums.length > 5) console.log(`      … +${r.albums.length - 5} more`);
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
      rankedArtists: results.length,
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
