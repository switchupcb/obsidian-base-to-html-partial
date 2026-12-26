import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import yaml from "js-yaml";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkWikilink from "@lxcid/remark-wikilink";

export interface NoteRecord {
  /** Vault-relative POSIX path, e.g. "Books/Dune.md" */
  path: string;
  /** Basename without extension, e.g. "Dune" */
  basename: string;
  /** Parent folder POSIX path, e.g. "Books" or "" for root */
  folder: string;
  /** Parsed YAML frontmatter */
  frontmatter: Record<string, unknown>;
  /** Resolved vault-relative POSIX paths of outgoing wikilinks */
  outgoingLinks: string[];
  /** Resolved vault-relative POSIX paths of incoming backlinks */
  backlinks: string[];
  /** Raw Markdown body with frontmatter stripped */
  content: string;
  /** File stats for metadata queries */
  ctime: Date;
  mtime: Date;
  size: number;
}

export interface BaseViewSchema {
  type?: string;
  name?: string;
  filters?: unknown;
  order?: string[];
  sort?: Array<{ property: string; direction?: "ASC" | "DESC" }>;
  limit?: number;
  groupBy?: unknown;
  [key: string]: unknown;
}

export interface BaseFileSchema {
  path: string;
  filters?: unknown;
  formulas?: Record<string, string>;
  properties?: Record<string, { displayName?: string }>;
  views?: BaseViewSchema[];
  [key: string]: unknown;
}

export interface VaultData {
  rootDir: string;
  notes: NoteRecord[];
  notesByPath: Map<string, NoteRecord>;
  basesByPath: Map<string, BaseFileSchema>;
  basesByBasename: Map<string, BaseFileSchema[]>;
  resolveLinkTarget: (rawTarget: string) => string | null;
}

const IGNORE_GLOBS = [
  "**/.obsidian/**",
  "**/.trash/**",
  "**/.git/**",
  "**/node_modules/**",
];

function toPosixPath(p: string): string {
  return p.split(path.sep).join("/");
}

/**
 * Shared `unified` Markdown parser configured with `remark-parse` + `remark-wiki-link`
 * (used by `src/extractor.ts` on Target notes only).
 */
export function createMarkdownParser() {
  return unified()
    .use(remarkParse)
    .use(remarkWikilink);
}


/**
 * Extracts raw wikilink targets from Markdown content (ignoring fenced/inline code)
 * and frontmatter strings, without allocating full MDAST trees for every note in the vault.
 */
function extractWikilinksFromContentAndFrontmatter(
  content: string,
  frontmatter: Record<string, unknown>
): string[] {
  const targets = new Set<string>();
  const wikilinkRegex = /\[\[([^\]]+)\]\]/g;

  const collectFromText = (text: string) => {
    if (!text.includes("[[")) return;
    const stripped = text
      .replace(/```[\s\(\S\)]*?```/g, "")
      .replace(/`[^`\n]+`/g, "");

    wikilinkRegex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = wikilinkRegex.exec(stripped)) !== null) {
      const targetPart = match[1].split("|")[0].split("#")[0].trim();
      if (!targetPart || targetPart.endsWith(".base")) continue;
      targets.add(targetPart);
    }
  };

  collectFromText(content);

  const scanFrontmatter = (val: unknown): void => {
    if (typeof val === "string") {
      collectFromText(val);
    } else if (Array.isArray(val)) {
      val.forEach(scanFrontmatter);
    } else if (val && typeof val === "object") {
      Object.values(val).forEach(scanFrontmatter);
    }
  };
  scanFrontmatter(frontmatter);

  return Array.from(targets);
}

/**
 * Parses a `.base` YAML file from disk.
 */
export function loadBaseFile(absPath: string, rootDir: string): BaseFileSchema {
  const raw = fs.readFileSync(absPath, "utf8");
  const parsed = yaml.load(raw);
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Invalid YAML in .base file: ${absPath}`);
  }

  const rel = path.relative(rootDir, absPath);
  const posixRel = rel.startsWith("..") ? toPosixPath(absPath) : toPosixPath(rel);

  return {
    ...(parsed as Record<string, unknown>),
    path: posixRel,
  };
}

/**
 * Scans `rootDir` in a single `fs.globSync` pass and builds NoteRecords + `.base` indexes.
 */
export function loadVault(rootDir: string): VaultData {
  const allEntries = fs.globSync("**/*", {
    cwd: rootDir,
    exclude: IGNORE_GLOBS,
    withFileTypes: true,
  });

  const mdFiles: string[] = [];
  const baseFiles: string[] = [];
  const allFilesByPath = new Set<string>();
  const allFilesByBasename = new Map<string, string[]>();

  for (const entry of allEntries) {
    if (!entry.isFile()) continue;

    const fullPath = path.join(entry.parentPath, entry.name);
    const relPosix = toPosixPath(path.relative(rootDir, fullPath));

    allFilesByPath.add(relPosix);
    const base = path.posix.basename(relPosix);
    const baseList = allFilesByBasename.get(base) ?? [];
    baseList.push(relPosix);
    allFilesByBasename.set(base, baseList);

    if (entry.name.endsWith(".md")) {
      mdFiles.push(fullPath);
    } else if (entry.name.endsWith(".base")) {
      baseFiles.push(fullPath);
    }
  }

  // Pass 1: Load all `.md` files without retaining heavy ASTs in memory
  const notes: NoteRecord[] = [];
  const notesByPath = new Map<string, NoteRecord>();
  const notesByBasename = new Map<string, NoteRecord[]>();
  const rawLinksPerNote = new Map<string, string[]>();

  for (const absPath of mdFiles) {
    const rawFile = fs.readFileSync(absPath, "utf8");
    const stats = fs.statSync(absPath);
    const parsed = matter(rawFile);

    const relPosix = toPosixPath(path.relative(rootDir, absPath));
    const basename = path.posix.basename(relPosix, ".md");
    const dirName = path.posix.dirname(relPosix);
    const folder = dirName === "." ? "" : dirName;

    const record: NoteRecord = {
      path: relPosix,
      basename,
      folder,
      frontmatter: (parsed.data as Record<string, unknown>) ?? {},
      outgoingLinks: [],
      backlinks: [],
      content: parsed.content,
      ctime: stats.birthtime,
      mtime: stats.mtime,
      size: stats.size,
    };

    notes.push(record);
    notesByPath.set(relPosix, record);

    const byBaseList = notesByBasename.get(basename.toLowerCase()) ?? [];
    byBaseList.push(record);
    notesByBasename.set(basename.toLowerCase(), byBaseList);

    rawLinksPerNote.set(
      relPosix,
      extractWikilinksFromContentAndFrontmatter(parsed.content, record.frontmatter)
    );
  }

  const resolveLinkTarget = (rawTarget: string): string | null => {
    const clean = toPosixPath(rawTarget.replace(/^\/+/, ""));
    if (!clean) return null;

    if (allFilesByPath.has(clean)) return clean;
    if (allFilesByPath.has(`${clean}.md`)) return `${clean}.md`;

    const lowerBase = path.posix.basename(clean).toLowerCase();
    const matchedNotes = notesByBasename.get(lowerBase);
    if (matchedNotes && matchedNotes.length > 0) {
      const sorted = [...matchedNotes].sort((a, b) => a.path.length - b.path.length);
      return sorted[0].path;
    }

    const exactBase = path.posix.basename(clean);
    const matchedAttachments = allFilesByBasename.get(exactBase);
    if (matchedAttachments && matchedAttachments.length > 0) {
      const sorted = [...matchedAttachments].sort((a, b) => a.length - b.length);
      return sorted[0];
    }

    return null;
  };

  // Pass 2: Resolve outgoingLinks and compute backlinks
  const backlinkSets = new Map<string, Set<string>>();
  for (const note of notes) {
    backlinkSets.set(note.path, new Set<string>());
  }

  for (const note of notes) {
    const rawTargets = rawLinksPerNote.get(note.path) ?? [];
    const resolvedSet = new Set<string>();

    for (const target of rawTargets) {
      const resolved = resolveLinkTarget(target);
      if (resolved) {
        resolvedSet.add(resolved);
        backlinkSets.get(resolved)?.add(note.path);
      }
    }

    note.outgoingLinks = Array.from(resolvedSet);
  }

  for (const note of notes) {
    note.backlinks = Array.from(backlinkSets.get(note.path) ?? []);
  }

  // Pass 3: Load all `.base` files
  const basesByPath = new Map<string, BaseFileSchema>();
  const basesByBasename = new Map<string, BaseFileSchema[]>();

  for (const absPath of baseFiles) {
    const schema = loadBaseFile(absPath, rootDir);
    basesByPath.set(schema.path, schema);

    const baseName = path.posix.basename(schema.path).toLowerCase();
    const list = basesByBasename.get(baseName) ?? [];
    list.push(schema);
    basesByBasename.set(baseName, list);
  }

  return {
    rootDir,
    notes,
    notesByPath,
    basesByPath,
    basesByBasename,
    resolveLinkTarget,
  };
}
