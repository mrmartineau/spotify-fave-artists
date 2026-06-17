#!/usr/bin/env bun
/**
 * favourite-artists.ts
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
 *   Offline (default):  bun run favourite-artists.ts --dir ./data
 *   API-enriched:       SPOTIFY_CLIENT_ID=xxx SPOTIFY_CLIENT_SECRET=yyy \
 *                       bun run favourite-artists.ts --dir ./data --enrich
 *
 * --enrich resolves each track to its album via the Web API (Client
 * Credentials — no user login) so it can compute true coverage
 * (distinct tracks played / total tracks on the album).
 */

import { Glob } from "bun";
import { parseArgs } from "util";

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

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One play record from a Streaming_History_Audio_*.json file. */
interface PlayRecord {
  ms_played: number;
  master_metadata_track_name: string | null;
  master_metadata_album_artist_name: string | null;
  master_metadata_album_album_name: string | null;
  spotify_track_uri: string | null;
  episode_name: string | null; // present for podcasts; track fields are null
}

interface AlbumAgg {
  displayName: string;
  trackUris: Set<string>; // distinct tracks played from this album
  plays: number;
  msPlayed: number;
}

/** artist -> albumKey -> aggregate */
type ArtistMap = Map<string, Map<string, AlbumAgg>>;

interface QualifyingAlbum {
  name: string;
  distinctTracks: number;
  totalTracks: number | null;
  coverage: number | null;
  msPlayed: number;
}

interface ArtistResult {
  artist: string;
  qualifyingAlbums: number;
  score: number; // breadth + depth; ties broken by total listening time
  totalMsPlayed: number;
  albums: QualifyingAlbum[];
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
// Load + filter
// ---------------------------------------------------------------------------

async function loadPlays(dir: string): Promise<PlayRecord[]> {
  const glob = new Glob("Streaming_History_Audio_*.json");
  const all: PlayRecord[] = [];
  let fileCount = 0;

  for await (const rel of glob.scan({ cwd: dir })) {
    const path = `${dir.replace(/\/$/, "")}/${rel}`;
    const data = (await Bun.file(path).json()) as PlayRecord[];
    all.push(...data);
    fileCount++;
  }

  if (fileCount === 0) {
    throw new Error(
      `No Streaming_History_Audio_*.json files found in "${dir}". ` +
        `Make sure you exported "Extended streaming history" (not "Account data") and unzipped it there.`,
    );
  }
  console.error(`Loaded ${all.length.toLocaleString()} plays from ${fileCount} file(s).`);
  return all;
}

/** Music only, real listens, with a track URI we can use as a distinct key. */
function isMusicListen(p: PlayRecord): boolean {
  return (
    p.episode_name == null &&
    p.master_metadata_track_name != null &&
    p.master_metadata_album_artist_name != null &&
    p.master_metadata_album_album_name != null &&
    p.spotify_track_uri != null &&
    p.ms_played >= CONFIG.minMs
  );
}

/** Strip deluxe/remaster/live markers so editions collapse to one album. */
function normalizeAlbum(name: string): string {
  return name
    .toLowerCase()
    .replace(
      /\s*[\(\[][^\)\]]*?(deluxe|remaster|remastered|expanded|edition|version|anniversary|live|bonus|reissue|mono|stereo)[^\)\]]*?[\)\]]/gi,
      "",
    )
    .replace(/\s*-\s*(deluxe|remaster|remastered|expanded|edition|live|bonus|reissue).*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function aggregate(plays: PlayRecord[]): ArtistMap {
  const artists: ArtistMap = new Map();

  for (const p of plays) {
    if (!isMusicListen(p)) continue;

    const artist = p.master_metadata_album_artist_name!;
    const albumKey = normalizeAlbum(p.master_metadata_album_album_name!);

    let albums = artists.get(artist);
    if (!albums) artists.set(artist, (albums = new Map()));

    let agg = albums.get(albumKey);
    if (!agg) {
      albums.set(albumKey, (agg = {
        displayName: p.master_metadata_album_album_name!,
        trackUris: new Set(),
        plays: 0,
        msPlayed: 0,
      }));
    }

    agg.trackUris.add(p.spotify_track_uri!);
    agg.plays += 1;
    agg.msPlayed += p.ms_played;
  }

  return artists;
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

interface TrackMeta {
  albumId: string;
  albumName: string;
  albumTotalTracks: number;
  artist: string;
}

async function getToken(): Promise<string> {
  const id = Bun.env.SPOTIFY_CLIENT_ID;
  const secret = Bun.env.SPOTIFY_CLIENT_SECRET;
  if (!id || !secret) {
    throw new Error(
      "--enrich needs SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET env vars. " +
        "Create an app at https://developer.spotify.com/dashboard to get them.",
    );
  }
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${btoa(`${id}:${secret}`)}`,
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new Error(`Token request failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function spotifyGet(url: string, token: string): Promise<any> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 429) {
      const wait = (Number(res.headers.get("retry-after")) || 2) + 1;
      console.error(`  rate limited; waiting ${wait}s...`);
      await Bun.sleep(wait * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    return res.json();
  }
  throw new Error("Gave up after repeated rate limiting.");
}

function trackId(uri: string): string | null {
  // spotify:track:<id>  (skip local files etc.)
  const parts = uri.split(":");
  return parts[1] === "track" && parts[2] ? parts[2] : null;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function loadCache(): Promise<Record<string, TrackMeta>> {
  try {
    return (await Bun.file(CACHE_FILE).json()) as Record<string, TrackMeta>;
  } catch {
    return {};
  }
}

/** Resolve every distinct played track to its canonical album + total_tracks. */
async function resolveTracks(artists: ArtistMap): Promise<Record<string, TrackMeta>> {
  const cache = await loadCache();

  const allIds = new Set<string>();
  for (const albums of artists.values()) {
    for (const agg of albums.values()) {
      for (const uri of agg.trackUris) {
        const id = trackId(uri);
        if (id) allIds.add(id);
      }
    }
  }

  const missing = [...allIds].filter((id) => !cache[id]);
  console.error(
    `${allIds.size.toLocaleString()} distinct tracks; ${missing.length.toLocaleString()} to fetch ` +
      `(${(allIds.size - missing.length).toLocaleString()} cached).`,
  );

  if (missing.length > 0) {
    const token = await getToken();
    const batches = chunk(missing, 50); // /v1/tracks accepts up to 50 ids
    for (let i = 0; i < batches.length; i++) {
      const ids = batches[i]!.join(",");
      const data = await spotifyGet(
        `https://api.spotify.com/v1/tracks?ids=${ids}&market=${CONFIG.market}`,
        token,
      );
      for (const t of data.tracks as any[]) {
        if (!t) continue; // null = unavailable in this market
        cache[t.id] = {
          albumId: t.album.id,
          albumName: t.album.name,
          albumTotalTracks: t.album.total_tracks, // present on the simplified album object
          artist: t.artists?.[0]?.name ?? "",
        };
      }
      if ((i + 1) % 10 === 0 || i === batches.length - 1) {
        console.error(`  fetched ${i + 1}/${batches.length} batches`);
        await Bun.write(CACHE_FILE, JSON.stringify(cache)); // checkpoint
      }
    }
    await Bun.write(CACHE_FILE, JSON.stringify(cache));
  }

  return cache;
}

async function scoreEnriched(artists: ArtistMap): Promise<ArtistResult[]> {
  const meta = await resolveTracks(artists);
  const results: ArtistResult[] = [];

  for (const [artist, albums] of artists) {
    // Regroup played tracks by canonical album id from the API.
    const byAlbum = new Map<
      string,
      { name: string; total: number; played: Set<string>; ms: number }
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
        let a = byAlbum.get(m.albumId);
        if (!a)
          byAlbum.set(m.albumId, (a = { name: m.albumName, total: m.albumTotalTracks, played: new Set(), ms: 0 }));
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

  return sortResults(results);
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function sortResults(results: ArtistResult[]): ArtistResult[] {
  return results.sort((a, b) => b.score - a.score || b.totalMsPlayed - a.totalMsPlayed);
}

function hours(ms: number): string {
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

/** Filesystem-safe timestamp slug, e.g. 2026-06-15T14-30-00. */
function timestampSlug(d: Date): string {
  return d.toISOString().replace(/:/g, "-").replace(/\..+$/, "");
}

/** Insert a timestamp before the extension; optionally swap the extension. */
function withTimestamp(path: string, slug: string, ext?: string): string {
  const dot = path.lastIndexOf(".");
  const base = dot === -1 ? path : path.slice(0, dot);
  const origExt = dot === -1 ? "" : path.slice(dot);
  return `${base}-${slug}${ext ?? origExt}`;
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
  const artists = aggregate(plays);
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
