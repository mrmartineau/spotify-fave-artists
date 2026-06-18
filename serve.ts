#!/usr/bin/env bun
/**
 * serve.ts
 *
 * Tiny zero-dependency web server to visualise the favourite-artists-*.json
 * and favourite-albums-*.json files produced by index.ts / albums.ts. The
 * browser can't list a directory, so this exposes a small API and serves the
 * static page in ./web.
 *
 *   bun run serve.ts            # http://localhost:3000
 *   bun run serve.ts --port 8080 --dir .
 *
 * API:
 *   GET /api/runs        -> [{ file, kind, generatedAt, mode, signal, totals }]  (newest first)
 *   GET /api/runs/<file> -> { kind, meta, results }  (meta synthesised for legacy bare-array files)
 *
 * `kind` is "artists" or "albums", derived from the file name; the page picks
 * its renderer from it.
 */

import { Glob } from "bun";
import { parseArgs } from "util";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    port: { type: "string", default: "3000" },
    dir: { type: "string", default: "." }, // where the favourite-*.json files live
  },
  allowPositionals: false,
});

const DIR = values.dir!.replace(/\/$/, "");
const PORT = Number(values.port);
const RUN_GLOB = "favourite-*.json";
const RUN_PATTERN = /^favourite-(artists|albums)[\w.\-:]*\.json$/; // also guards against path traversal

type RunKind = "artists" | "albums";

interface RunMeta {
  generatedAt: string | null;
  mode: string | null;
  signal: string | null;
  config?: unknown;
  totals: { plays: number | null; artists: number | null; ranked: number };
}

function kindOf(file: string): RunKind {
  return file.startsWith("favourite-albums") ? "albums" : "artists";
}

/** Read a run file, normalising legacy bare-array output into { meta, results }. */
async function readRun(file: string): Promise<{ kind: RunKind; meta: RunMeta; results: any[] }> {
  const kind = kindOf(file);
  const parsed = await Bun.file(`${DIR}/${file}`).json();

  if (Array.isArray(parsed)) {
    return {
      kind,
      meta: {
        generatedAt: null,
        mode: null,
        signal: null,
        totals: { plays: null, artists: null, ranked: parsed.length },
      },
      results: parsed,
    };
  }

  const results = parsed.results ?? [];
  const t = parsed.meta?.totals ?? {};
  return {
    kind,
    meta: {
      generatedAt: parsed.meta?.generatedAt ?? null,
      mode: parsed.meta?.mode ?? null,
      signal: parsed.meta?.signal ?? null,
      config: parsed.meta?.config,
      totals: {
        plays: t.plays ?? null,
        artists: t.artists ?? null,
        ranked: t.rankedArtists ?? t.rankedAlbums ?? results.length,
      },
    },
    results,
  };
}

async function listRuns() {
  const glob = new Glob(RUN_GLOB);
  const runs: Array<{ file: string; kind: RunKind } & RunMeta> = [];
  for await (const file of glob.scan({ cwd: DIR })) {
    if (!RUN_PATTERN.test(file)) continue; // ignore unrelated favourite-*.json
    try {
      const { kind, meta } = await readRun(file);
      runs.push({ file, kind, ...meta });
    } catch {
      // skip unreadable / malformed files
    }
  }
  // newest first; files without a timestamp sink to the bottom
  return runs.sort((a, b) => (b.generatedAt ?? "").localeCompare(a.generatedAt ?? ""));
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/api/runs") {
      return json(await listRuns());
    }

    if (path.startsWith("/api/runs/")) {
      const file = decodeURIComponent(path.slice("/api/runs/".length));
      if (!RUN_PATTERN.test(file)) return json({ error: "bad file name" }, 400);
      try {
        return json(await readRun(file));
      } catch {
        return json({ error: "not found" }, 404);
      }
    }

    // static page
    if (path === "/" || path === "/index.html") {
      return new Response(Bun.file(`${import.meta.dir}/web/index.html`));
    }

    return new Response("Not found", { status: 404 });
  },
});

console.log(`favourites viewer -> http://localhost:${server.port}  (reading "${DIR}")`);
