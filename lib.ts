/**
 * lib.ts
 *
 * Shared pipeline used by index.ts (favourite artists) and albums.ts
 * (favourite albums): loading + filtering streaming history, aggregating
 * artist -> album -> distinct tracks, the Spotify Web API enrichment, and a
 * few formatting helpers.
 *
 * Both CLIs build on the same central signal — distinct tracks per album —
 * and the same "real listen" filter; only the scoring unit differs.
 */

import { Glob } from "bun";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One play record from a Streaming_History_Audio_*.json file. */
export interface PlayRecord {
  ms_played: number;
  master_metadata_track_name: string | null;
  master_metadata_album_artist_name: string | null;
  master_metadata_album_album_name: string | null;
  spotify_track_uri: string | null;
  episode_name: string | null; // present for podcasts; track fields are null
}

export interface AlbumAgg {
  displayName: string;
  trackUris: Set<string>; // distinct tracks played from this album
  plays: number;
  msPlayed: number;
}

/** artist -> albumKey -> aggregate */
export type ArtistMap = Map<string, Map<string, AlbumAgg>>;

export interface TrackMeta {
  albumId: string;
  albumName: string;
  albumTotalTracks: number;
  artist: string; // album artist name
  albumImage: string | null; // cover art URL (largest), null if none/unresolved
  artistId: string | null; // album artist id, used to fetch the artist image
}

/** Spotify artist image, resolved separately via /v1/artists. */
export interface ArtistMeta {
  name: string;
  image: string | null;
}

// ---------------------------------------------------------------------------
// Load + filter
// ---------------------------------------------------------------------------

export async function loadPlays(dir: string): Promise<PlayRecord[]> {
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
export function isMusicListen(p: PlayRecord, minMs: number): boolean {
  return (
    p.episode_name == null &&
    p.master_metadata_track_name != null &&
    p.master_metadata_album_artist_name != null &&
    p.master_metadata_album_album_name != null &&
    p.spotify_track_uri != null &&
    p.ms_played >= minMs
  );
}

/** Strip deluxe/remaster/live markers so editions collapse to one album. */
export function normalizeAlbum(name: string): string {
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

export function aggregate(plays: PlayRecord[], minMs: number): ArtistMap {
  const artists: ArtistMap = new Map();

  for (const p of plays) {
    if (!isMusicListen(p, minMs)) continue;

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
// API enrichment: true coverage via the Web API (Client Credentials)
// ---------------------------------------------------------------------------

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

/** spotify:track:<id>  (skip local files etc.) */
export function trackId(uri: string): string | null {
  const parts = uri.split(":");
  return parts[1] === "track" && parts[2] ? parts[2] : null;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function loadCache(cacheFile: string): Promise<Record<string, TrackMeta>> {
  try {
    return (await Bun.file(cacheFile).json()) as Record<string, TrackMeta>;
  } catch {
    return {};
  }
}

/** Resolve every distinct played track to its canonical album + total_tracks. */
export async function resolveTracks(
  artists: ArtistMap,
  market: string,
  cacheFile: string,
): Promise<Record<string, TrackMeta>> {
  const cache = await loadCache(cacheFile);

  const allIds = new Set<string>();
  for (const albums of artists.values()) {
    for (const agg of albums.values()) {
      for (const uri of agg.trackUris) {
        const id = trackId(uri);
        if (id) allIds.add(id);
      }
    }
  }

  // Refetch entries from an older cache format that predates the cover fields.
  const missing = [...allIds].filter((id) => !cache[id] || cache[id]!.albumImage === undefined);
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
        `https://api.spotify.com/v1/tracks?ids=${ids}&market=${market}`,
        token,
      );
      for (const t of data.tracks as any[]) {
        if (!t) continue; // null = unavailable in this market
        const album = t.album; // simplified album object: has artists, images, total_tracks
        cache[t.id] = {
          albumId: album.id,
          albumName: album.name,
          albumTotalTracks: album.total_tracks,
          artist: album.artists?.[0]?.name ?? t.artists?.[0]?.name ?? "",
          albumImage: album.images?.[0]?.url ?? null,
          artistId: album.artists?.[0]?.id ?? t.artists?.[0]?.id ?? null,
        };
      }
      if ((i + 1) % 10 === 0 || i === batches.length - 1) {
        console.error(`  fetched ${i + 1}/${batches.length} batches`);
        await Bun.write(cacheFile, JSON.stringify(cache)); // checkpoint
      }
    }
    await Bun.write(cacheFile, JSON.stringify(cache));
  }

  return cache;
}

/** Resolve artist ids to their name + image via /v1/artists (own cache file). */
export async function resolveArtists(
  artistIds: Iterable<string>,
  cacheFile: string,
): Promise<Record<string, ArtistMeta>> {
  let cache: Record<string, ArtistMeta>;
  try {
    cache = (await Bun.file(cacheFile).json()) as Record<string, ArtistMeta>;
  } catch {
    cache = {};
  }

  const ids = [...new Set([...artistIds].filter(Boolean))];
  const missing = ids.filter((id) => !cache[id]);
  if (missing.length > 0) {
    console.error(`Fetching ${missing.length.toLocaleString()} artist image(s)…`);
    const token = await getToken();
    for (const batch of chunk(missing, 50)) {
      // /v1/artists accepts up to 50 ids; the full artist object carries images
      const data = await spotifyGet(`https://api.spotify.com/v1/artists?ids=${batch.join(",")}`, token);
      for (const a of (data.artists as any[]) ?? []) {
        if (!a) continue;
        cache[a.id] = { name: a.name, image: a.images?.[0]?.url ?? null };
      }
      await Bun.write(cacheFile, JSON.stringify(cache)); // checkpoint each batch
    }
  }

  return cache;
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function hours(ms: number): string {
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

/** Filesystem-safe timestamp slug, e.g. 2026-06-15T14-30-00. */
export function timestampSlug(d: Date): string {
  return d.toISOString().replace(/:/g, "-").replace(/\..+$/, "");
}

/** Insert a timestamp before the extension; optionally swap the extension. */
export function withTimestamp(path: string, slug: string, ext?: string): string {
  const dot = path.lastIndexOf(".");
  const base = dot === -1 ? path : path.slice(0, dot);
  const origExt = dot === -1 ? "" : path.slice(dot);
  return `${base}-${slug}${ext ?? origExt}`;
}
