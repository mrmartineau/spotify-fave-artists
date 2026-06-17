#!/usr/bin/env bun
/**
 * serve.ts
 *
 * Tiny zero-dependency web server to visualise the favourite-artists-*.json
 * files produced by index.ts. The browser can't list a directory, so this
 * exposes a small API and serves the static page in ./web.
 *
 *   bun run serve.ts            # http://localhost:3000
 *   bun run serve.ts --port 8080 --dir .
 *
 * API:
 *   GET /api/runs        -> [{ file, generatedAt, mode, signal, totals }]  (newest first)
 *   GET /api/runs/<file> -> { meta, results }  (meta synthesised for legacy bare-array files)
 */

import { Glob } from "bun";
import { parseArgs } from "util";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    port: { type: "string", default: "3000" },
    dir: { type: "string", default: "." }, // where the favourite-artists-*.json files live
  },
  allowPositionals: false,
});

const DIR = values.dir!.replace(/\/$/, "");
const PORT = Number(values.port);
const RUN_GLOB = "favourite-artists*.json";
const RUN_PATTERN = /^favourite-artists[\w.\-:]*\.json$/; // guards against path traversal

interface RunMeta {
  generatedAt: string | null;
  mode: string | null;
  signal: string | null;
  config?: unknown;
  totals: { plays: number | null; artists: number | null; rankedArtists: number };
}

/** Read a run file, normalising legacy bare-array output into { meta, results }. */
async function readRun(file: string): Promise<{ meta: RunMeta; results: any[] }> {
  const parsed = await Bun.file(`${DIR}/${file}`).json();
  if (Array.isArray(parsed)) {
    return {
      meta: {
        generatedAt: null,
        mode: null,
        signal: null,
        totals: { plays: null, artists: null, rankedArtists: parsed.length },
      },
      results: parsed,
    };
  }
  return { meta: parsed.meta as RunMeta, results: parsed.results ?? [] };
}

async function listRuns() {
  const glob = new Glob(RUN_GLOB);
  const runs: Array<{ file: string } & RunMeta> = [];
  for await (const file of glob.scan({ cwd: DIR })) {
    try {
      const { meta } = await readRun(file);
      runs.push({ file, ...meta });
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

console.log(`favourite-artists viewer -> http://localhost:${server.port}  (reading "${DIR}")`);
