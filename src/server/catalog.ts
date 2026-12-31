/**
 * Public catalogs of background music, searched on demand. Nothing is
 * downloaded until the user asks: the preview streams through the local
 * server, and "Baixar" saves one file into the recursos folder.
 *
 * - Kevin MacLeod / incompetech.com: ~1,400 tracks made for videos, CC BY 4.0.
 *   The whole index (pieces.json, ~900 KB) is fetched once and cached on disk.
 * - Openverse (api.openverse.org): Creative Commons music from Jamendo and
 *   others, searched on the API (anonymous, rate limited; answers are cached).
 *   The same API answers sound effects (`kind: "effects"`: its `sound_effect`
 *   category, mostly Freesound), saved into the resources' sound effects folder.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CatalogQuery, CatalogResult, CatalogTrack } from "./types.js";
import { netFetch } from "./net.js";
import { t } from "../i18n/index.js";

const INCOMPETECH = "https://incompetech.com/music/royalty-free/";
const OPENVERSE = "https://api.openverse.org/v1/audio/";
/** Openverse's audio category for each kind of search. */
const OV_CATEGORY = { music: "music", effects: "sound_effect" } as const;
const PAGE_SIZE = 30;
const INDEX_MAX_AGE = 7 * 24 * 3600 * 1000;

export class CatalogError extends Error {
  constructor(
    message: string,
    public status = 502,
  ) {
    super(message);
  }
}

// ------------------------------------------------------------------ labels

const GENRES: Record<string, string> = {
  get "2"() { return t("music.g.african"); }, get "3"() { return t("music.g.blues"); }, get "4"() { return t("music.g.classical"); }, get "5"() { return t("music.g.contemporary"); }, get "6"() { return t("music.g.disco"); }, get "7"() { return t("music.g.electronic"); }, get "8"() { return t("music.g.funk"); },
  get "9"() { return t("music.g.holiday"); }, get "10"() { return t("music.g.horror"); }, get "11"() { return t("music.g.jazz"); }, get "12"() { return t("music.g.latin"); }, get "13"() { return t("music.g.modern"); }, get "14"() { return t("music.g.musical"); }, get "15"() { return t("music.g.polka"); },
  get "16"() { return t("music.g.pop"); }, get "18"() { return t("music.g.reggae"); }, get "19"() { return t("music.g.rock"); }, get "20"() { return t("music.g.silent"); }, get "21"() { return t("music.g.ska"); }, get "22"() { return t("music.g.soundtrack"); }, get "23"() { return t("music.g.stingers"); },
  get "24"() { return t("music.g.other"); }, get "25"() { return t("music.g.world"); }, get "26"() { return t("music.g.urban"); },
};

const MOODS: Record<string, string> = {
  get Uplifting() { return t("music.m.uplifting"); }, get Bright() { return t("music.m.bright"); }, get Bouncy() { return t("music.m.bouncy"); }, get Calming() { return t("music.m.calm"); }, get Relaxed() { return t("music.m.relaxed"); }, get Grooving() { return t("music.m.grooving"); },
  get Driving() { return t("music.m.driving"); }, get Epic() { return t("music.m.epic"); }, get Action() { return t("music.m.action"); }, get Intense() { return t("music.m.intense"); }, get Humorous() { return t("music.m.humorous"); }, get Mysterious() { return t("music.m.mysterious"); },
  get Mystical() { return t("music.m.mystical"); }, get Somber() { return t("music.m.somber"); }, get Dark() { return t("music.m.dark"); }, get Suspenseful() { return t("music.m.suspense"); }, get Eerie() { return t("music.m.eerie"); },
  get Unnerving() { return t("music.m.unnerving"); }, get Aggressive() { return t("music.m.aggressive"); },
};

/** Openverse has no fixed genre list: these are common Jamendo genres for background music. */
const OV_GENRES: Record<string, string> = {
  get corporate() { return t("music.g.corporate"); }, get ambient() { return t("music.g.ambient"); }, get cinematic() { return t("music.g.cinematic"); }, get acoustic() { return t("music.g.acoustic"); }, get pop() { return t("music.g.pop"); }, get rock() { return t("music.g.rock"); },
  get electronic() { return t("music.g.electronic"); }, get lounge() { return t("music.g.lounge"); }, get hiphop() { return t("music.g.hiphop"); }, get jazz() { return t("music.g.jazz"); }, get classical() { return t("music.g.classical"); }, get piano() { return t("music.g.piano"); },
  get folk() { return t("music.g.folk"); }, get world() { return t("music.g.world"); }, get latin() { return t("music.g.latin"); },
};
const OV_MOODS: Record<string, string> = {
  get happy() { return t("music.m.bright"); }, get uplifting() { return t("music.m.uplifting"); }, get calm() { return t("music.m.calm"); }, get relaxing() { return t("music.m.relaxed"); }, get energetic() { return t("music.m.driving"); }, get epic() { return t("music.m.epic"); },
  get romantic() { return t("music.m.romantic"); }, get sad() { return t("music.m.somber"); }, get dark() { return t("music.m.dark"); }, get funny() { return t("music.m.humorous"); }, get motivational() { return t("music.m.motivational"); }, get inspiring() { return t("music.m.inspiring"); },
};

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// ------------------------------------------------------------------ incompetech

interface Piece {
  title: string;
  filename: string;
  length: string;
  instruments: string | null;
  genre: string | null;
  bpm: string | null;
  description: string | null;
  feel: string | null;
  uploaded: string | null;
  filmmusicURL: string | null;
}

function seconds(hms: string): number {
  return hms.split(":").reduce((acc, x) => acc * 60 + Number(x || 0), 0);
}

export function incompetechCredit(title: string): string {
  return `"${title}" Kevin MacLeod (incompetech.com)\nLicensed under Creative Commons: By Attribution 4.0 License\nhttp://creativecommons.org/licenses/by/4.0/`;
}

function pieceTrack(p: Piece): CatalogTrack {
  const moods = (p.feel ?? "").split(",").map((m) => m.trim()).filter(Boolean);
  return {
    id: `incompetech:${p.filename}`,
    provider: "incompetech",
    title: p.title,
    artist: "Kevin MacLeod",
    duration: seconds(p.length),
    genres: p.genre && GENRES[p.genre] ? [GENRES[p.genre]] : [],
    moods: moods.map((m) => MOODS[m] ?? m),
    bpm: p.bpm ? Number(p.bpm) || undefined : undefined,
    description: p.description ?? undefined,
    instruments: p.instruments ?? undefined,
    license: "CC BY 4.0",
    licenseUrl: "http://creativecommons.org/licenses/by/4.0/",
    commercial: true,
    credit: incompetechCredit(p.title),
    source: p.filmmusicURL ?? `${INCOMPETECH}music.html`,
  };
}

// ------------------------------------------------------------------ openverse

interface OvResult {
  id: string;
  title: string | null;
  url: string;
  creator: string | null;
  license: string;
  license_version: string | null;
  license_url: string | null;
  attribution: string | null;
  foreign_landing_url: string | null;
  genres: string[] | null;
  tags: { name: string }[] | null;
  duration: number | null;
  filetype: string | null;
}

function ovLicense(code: string, version: string | null): string {
  if (code === "cc0") return t("music.cc0");
  if (code === "pdm") return t("music.publicDomain");
  return `CC ${code.toUpperCase()}${version ? ` ${version}` : ""}`;
}

function ovTrack(r: OvResult): CatalogTrack {
  const tags = (r.tags ?? []).map((t) => t.name).filter((t) => !t.startsWith("speed_"));
  return {
    id: `openverse:${r.id}`,
    provider: "openverse",
    title: r.title ?? t("music.untitled"),
    artist: r.creator ?? "",
    duration: (r.duration ?? 0) / 1000,
    genres: r.genres ?? [],
    moods: tags.slice(0, 8),
    license: ovLicense(r.license, r.license_version),
    licenseUrl: r.license_url ?? "",
    commercial: !r.license.includes("nc"),
    credit: r.attribution ?? `"${r.title}" by ${r.creator} (${ovLicense(r.license, r.license_version)})`,
    source: r.foreign_landing_url ?? "",
  };
}

// ------------------------------------------------------------------ catalog

interface Audio {
  url: string;
  ext: string;
}

export class MusicCatalog {
  private pieces: Piece[] | null = null;
  private loading: Promise<Piece[]> | null = null;
  private ovCache = new Map<string, { at: number; data: { result_count: number; page_count: number; results: OvResult[] } }>();
  /** Openverse tracks seen in searches: id → track + audio URL. */
  private ovSeen = new Map<string, { track: CatalogTrack; audio: Audio }>();

  constructor(
    /** Folder for the cached index. */
    private readonly cacheDir: string,
    private readonly fetchFn: typeof netFetch = netFetch,
  ) {}

  private async loadPieces(): Promise<Piece[]> {
    if (this.pieces) return this.pieces;
    this.loading ??= (async () => {
      const file = path.join(this.cacheDir, "incompetech.json");
      const st = existsSync(file) ? await stat(file) : null;
      if (st && Date.now() - st.mtimeMs < INDEX_MAX_AGE) return JSON.parse(await readFile(file, "utf8")) as Piece[];
      try {
        const r = await this.fetchFn(`${INCOMPETECH}pieces.json`, { signal: AbortSignal.timeout(30_000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const text = await r.text();
        const data = JSON.parse(text) as Piece[];
        await mkdir(this.cacheDir, { recursive: true });
        await writeFile(file, text, "utf8");
        return data;
      } catch (e) {
        if (st) return JSON.parse(await readFile(file, "utf8")) as Piece[]; // offline: use the old copy
        throw new CatalogError(t("music.incompetechError", { message: (e as Error).message }));
      }
    })().finally(() => (this.loading = null));
    this.pieces = await this.loading;
    return this.pieces;
  }

  async search(q: CatalogQuery): Promise<CatalogResult> {
    // Sound effects are only in Openverse.
    return q.provider === "openverse" || q.kind === "effects" ? this.searchOpenverse(q) : this.searchIncompetech(q);
  }

  private async searchIncompetech(q: CatalogQuery): Promise<CatalogResult> {
    const pieces = await this.loadPieces();
    const terms = norm(q.q ?? "").split(/\s+/).filter(Boolean);
    const lenOk = (d: number) => !q.length || (q.length === "short" ? d < 60 : q.length === "medium" ? d >= 60 && d <= 180 : d > 180);
    const scored: { p: Piece; t: CatalogTrack; score: number }[] = [];
    for (const p of pieces) {
      const t = pieceTrack(p);
      if (q.genre && p.genre !== q.genre) continue;
      if (q.mood && !(p.feel ?? "").split(",").some((m) => m.trim() === q.mood)) continue;
      if (!lenOk(t.duration)) continue;
      let score = 0;
      if (terms.length) {
        const fields: [string, number][] = [
          [norm(p.title), 6],
          [norm(`${p.feel ?? ""} ${t.moods.join(" ")}`), 3],
          [norm(`${t.genres.join(" ")} ${p.genre ? "" : ""}`), 3],
          [norm(p.instruments ?? ""), 2],
          [norm(p.description ?? ""), 1],
        ];
        let all = true;
        for (const term of terms) {
          const s = fields.reduce((acc, [f, w]) => acc + (f.includes(term) ? w : 0), 0);
          if (!s) all = false;
          score += s;
        }
        if (!all) continue;
      }
      scored.push({ p, t, score });
    }
    const newest = (x: Piece) => x.uploaded ?? "";
    switch (q.sort ?? (terms.length ? "relevance" : "newest")) {
      case "relevance":
        scored.sort((a, b) => b.score - a.score || newest(b.p).localeCompare(newest(a.p)));
        break;
      case "newest":
        scored.sort((a, b) => newest(b.p).localeCompare(newest(a.p)));
        break;
      case "title":
        scored.sort((a, b) => a.t.title.localeCompare(b.t.title, "pt-BR"));
        break;
      case "duration":
        scored.sort((a, b) => a.t.duration - b.t.duration);
        break;
    }
    const page = Math.max(1, q.page ?? 1);
    const genreCount = new Map<string, number>();
    const moodCount = new Map<string, number>();
    for (const p of pieces) {
      if (p.genre) genreCount.set(p.genre, (genreCount.get(p.genre) ?? 0) + 1);
      for (const m of (p.feel ?? "").split(",").map((x) => x.trim()).filter((m) => MOODS[m])) moodCount.set(m, (moodCount.get(m) ?? 0) + 1);
    }
    return {
      provider: "incompetech",
      total: scored.length,
      page,
      pages: Math.max(1, Math.ceil(scored.length / PAGE_SIZE)),
      tracks: scored.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((x) => x.t),
      genres: Object.entries(GENRES)
        .filter(([id]) => genreCount.has(id))
        .map(([id, label]) => ({ id, label, count: genreCount.get(id) }))
        .sort((a, b) => a.label.localeCompare(b.label, "pt-BR")),
      moods: Object.entries(MOODS).map(([id, label]) => ({ id, label, count: moodCount.get(id) ?? 0 })),
    };
  }

  private async searchOpenverse(q: CatalogQuery): Promise<CatalogResult> {
    const page = Math.max(1, q.page ?? 1);
    const effects = q.kind === "effects";
    const words = [q.q?.trim(), ...(effects ? [] : [q.genre, q.mood])].filter(Boolean).join(" ");
    const params = new URLSearchParams({ category: OV_CATEGORY[effects ? "effects" : "music"], page: String(page), page_size: "20", mature: "false" });
    if (words) params.set("q", words);
    if (q.commercial) params.set("license_type", "commercial");
    const url = `${OPENVERSE}?${params}`;
    let data = this.ovCache.get(url);
    if (!data || Date.now() - data.at > 3600_000) {
      let r: Response;
      try {
        r = await this.fetchFn(url, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json" } });
      } catch (e) {
        throw new CatalogError(t("music.ovOffline", { message: (e as Error).message }));
      }
      const body = (await r.json().catch(() => ({}))) as { detail?: string; result_count?: number; page_count?: number; results?: OvResult[] };
      if (r.status === 429) {
        const wait = /(\d+) seconds/.exec(body.detail ?? "")?.[1];
        throw new CatalogError(t("music.ovRate", { wait: wait ? t("music.ovWaitS", { wait: wait }) : t("music.ovWaitSoon") }), 429);
      }
      if (!r.ok) throw new CatalogError(t("music.ovStatus", { status: r.status, detail: body.detail ?? "" }));
      data = { at: Date.now(), data: { result_count: body.result_count ?? 0, page_count: body.page_count ?? 0, results: body.results ?? [] } };
      this.ovCache.set(url, data);
    }
    const lenOk = (d: number) => !q.length || (q.length === "short" ? d < 60 : q.length === "medium" ? d >= 60 && d <= 180 : d > 180);
    const tracks: CatalogTrack[] = [];
    for (const r of data.data.results) {
      if (!r.url) continue;
      const t = ovTrack(r);
      this.ovSeen.set(t.id, { track: t, audio: { url: r.url, ext: ext(r.filetype, r.url) } });
      if (lenOk(t.duration)) tracks.push(t);
    }
    return {
      provider: "openverse",
      total: data.data.result_count,
      page,
      pages: Math.max(1, data.data.page_count),
      tracks,
      genres: effects ? [] : Object.entries(OV_GENRES).map(([id, label]) => ({ id, label })),
      moods: effects ? [] : Object.entries(OV_MOODS).map(([id, label]) => ({ id, label })),
    };
  }

  /** The track and where its audio is. */
  async get(id: string): Promise<{ track: CatalogTrack; audio: Audio }> {
    const [provider, key] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    if (provider === "incompetech") {
      const p = (await this.loadPieces()).find((x) => x.filename === key);
      if (!p) throw new CatalogError(t("music.notInCatalog"), 404);
      return { track: pieceTrack(p), audio: { url: `${INCOMPETECH}mp3-royaltyfree/${encodeURIComponent(p.filename)}`, ext: "mp3" } };
    }
    if (provider === "openverse") {
      const seen = this.ovSeen.get(id);
      if (seen) return seen;
      if (!/^[0-9a-f-]{36}$/.test(key)) throw new CatalogError(t("music.badId"), 400);
      const r = await this.fetchFn(`${OPENVERSE}${key}/`, { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new CatalogError(t("music.ovStatus2", { status: r.status }), r.status === 404 ? 404 : 502);
      const o = (await r.json()) as OvResult;
      const v = { track: ovTrack(o), audio: { url: o.url, ext: ext(o.filetype, o.url) } };
      this.ovSeen.set(id, v);
      return v;
    }
    throw new CatalogError(t("music.unknownCatalog"), 400);
  }

  /** Streams the remote audio (forwarding Range, so the player can seek). */
  async open(id: string, range?: string): Promise<Response> {
    const { audio } = await this.get(id);
    const r = await this.fetchFn(audio.url, { headers: range ? { range } : {} });
    if (!r.ok) throw new CatalogError(t("music.serverStatus", { status: r.status }));
    return r;
  }
}

function ext(filetype: string | null, url: string): string {
  const f = (filetype ?? "").toLowerCase();
  if (f.startsWith("mp3")) return "mp3";
  if (["ogg", "oga", "wav", "flac", "m4a", "aac"].includes(f)) return f === "oga" ? "ogg" : f;
  const m = /\.(mp3|ogg|wav|flac|m4a|aac)(\?|$)/i.exec(url);
  return m ? m[1].toLowerCase() : "mp3";
}
