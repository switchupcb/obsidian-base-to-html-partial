# obsidian-base-to-html-partial

Compile Obsidian `.base` views into HTML partials for a static site generator (SSG).

## Table of Contents


| Section | Subsection | Description |
| :--- | :--- | :--- |
| **[How It Works](#how-it-works)** | [1. Configure the program](#1-configure-the-program) | `config.yaml` schema and `index.json` structure |
| | [2. Run the program](#2-run-the-program) | Usage via [CLI](#cli) and programmatic [API](#api) |
| | [3. Implement HTML partials with a Static Site Generator](#3-implement-html-partials-with-a-static-site-generator) | Integrating `index.json` and partials into an SSG (Eleventy example) |
| **[Execution Pipeline](#execution-pipeline)** | — | End-to-end data flow diagram from config to incremental output |
| **[Architecture](#architecture)** | [Module 1: Root & Vault Loader](#module-1-root--vault-loader) | `.obsidian/` auto-detection, `.md` parsing, and `.base` schema loading |
| | [Module 2: Dual-View Resolution & Embed Extractor](#module-2-dual-view-resolution--embed-extractor) | Resolving Pool vs. Target views and extracting wikilinks/code blocks |
| | [Module 3: Query Evaluator (`obsidian-bases-expression`)](#module-3-query-evaluator-obsidian-bases-expression) | Binding `this`, filtering Pool notes, and running formulas/sorting |
| | [Module 4: HTML Renderer & Deterministic Hasher](#module-4-html-renderer--deterministic-hasher) | Rendering semantic HTML partials and SHA-256 content hashes |
| | [Module 5: Index-Driven Incremental Writer](#module-5-index-driven-incremental-writer) | Skipping unchanged partials, pruning orphans, and writing `index.json` |


## How It Works


### 1. Configure the program

```yaml
# Path to a .base file#view
#
# Defines notes (.md files) the program SCANS for .base embeds (e.g., wikilinks and ```base code blocks).
scan_notes_for_code_in_view_of_base_file_at: path#view # (abspath or relative to `config.yaml`)

# Path to a .base file#view
#
# Defines notes (.md files) the program QUERIES using scanned .base code.
query_notes_in_view_of_base_file_at: path#view # (abspath or relative to `config.yaml`)

# Optional: Path to a directory (of .md files).
#
# Defines the root directory (of .md files) the program uses to locate files in the base view.
#
# The program automatically detects your vault (of .md files) \[using .obsidian\] when this key does not exist or is null.
#
# Otherwise, use `notes_path` to scan a folder of notes (.md files) without an Obsidian Vault.
notes_path: null # (abspath or relative to `config.yaml`)

# Path to the directory containing HTML partial output.
#
# The program compiles scanned base code into HTML code created in this directory.
output_html_to: path # (abspath or relative to `config.yaml`)

# Optional: File path of the JSON index.
#
# The program automatically outputs the index to the `output_html_to` directory when this key does not exist or is null.
#
# Otherwise, the program outputs the index to this file path.
#
# index.json stores
#   1. map of
#       note (.md file) path
#       to
#       an array of embed objects 
#       (e.g., 
#          [
#           { "raw": "![[Books.base]]", "partial": "8f9a2b1c4d5e.html" },
#           { "raw": "```base ...```", "partial": "8f9a2b1c4d5e.html" }
#          ]
#       )
#
#   2. map of 
#       .base code as parsed (e.g., wikilinks, \`\`\`base code blocks).
#       to
#       HTML partial filename (e.g., 8f9a2b1c4d5e.html)
#           which is a SHA-256 hash of rendered HTML output code.
output_index_to: path/filename.json # (abspath or relative to `config.yaml`)
```

### 2. Run the program

You run the program using a command-line interface (CLI) or application programming interface (API).

### CLI

`obsidian-base-to-html-partial --config ./config.yaml`

### API

```javascript
import { compileBaseToHTML } from "obsidian-base-to-html-partial";

// Option A
const index = await compileBaseToHTML({ configPath: "./config.yaml" });

// Option B
const index = await compileBaseToHTML({
  scan_notes_for_code_in_view_of_base_file_at: "/vault/Site.base#PagesWithBases",
  query_notes_in_view_of_base_file_at: "/vault/Site.base#PublicNotes",
  output_html_to: "./_includes/bases",
  output_index_to: "./_data/bases_index.json"
});
```

_The program uses the index as a cache to incrementally build your partials._

### 3. Implement HTML partials with a Static Site Generator

You implement generated HTML partials using a Static Site Generator (e.g., Eleventy, Hugo, Quartz, Astro).
1. Load `index.json`.
2. **Check `index.byNote[notePath]` first:** Look up the current note's path in `index.byNote` and match the raw embed string so embeds that depend on the current page (`this`) get their page-specific HTML partial.
3. **Fall back to `index.partials`:** If not found per-note (or when rendering outside a specific note context), look up the raw embed string (`![[File.base#View]]` or the fenced ```` ```base ```` block) directly in `index.partials`.


**Here is an example using Eleventy.**

`index.json`

```json
{
  "byNote": {
    "Books/index.md": [
      { "raw": "![[Books.base#Reading]]", "partial": "8f9a2b1c4d5e.html" },
      { "raw": "```base\nviews:\n  - type: table\n```", "partial": "3e7c1a9f0b2d.html" }
    ]
  },
  "partials": {
    "![[Books.base#Reading]]": "8f9a2b1c4d5e.html",
    "```base\nviews:\n  - type: table\n```": "3e7c1a9f0b2d.html"
  }
}
```

```javascript
import fs from "node:fs";
import path from "node:path";
import { compileBaseToHTML } from "obsidian-base-to-html-partial";

export default function (eleventyConfig) {
  let basesIndex = { byNote: {}, partials: {} };
  const partialsDir = "./_includes/bases";

  // 1. Run before Eleventy builds (re-runs automatically when Eleventy --serve detects file changes)
  eleventyConfig.on("eleventy.before", async () => {
    basesIndex = await compileBaseToHTML({ configPath: "./config.yaml" });
  });

  // 2. Helper to read the compiled HTML file from disk
  const getPartialHtml = (partialFilename) => {
    if (!partialFilename) return "";
    return fs.readFileSync(path.join(partialsDir, partialFilename), "utf8");
  };

  // 3. Helper to resolve partial via per-note `byNote` first, falling back to global `partials`
  const resolvePartial = (rawEmbed, noteRelPath) => {
    const noteEmbeds = noteRelPath ? basesIndex.byNote[noteRelPath] : null;
    const matched = noteEmbeds?.find((entry) => entry.raw === rawEmbed);
    const partialFile = matched ? matched.partial : basesIndex.partials[rawEmbed];
    return getPartialHtml(partialFile);
  };

  eleventyConfig.amendLibrary("md", (mdLib) => {
    // A. Handle inline ```base code blocks
    const defaultFence = mdLib.renderer.rules.fence || ((tokens, idx, options, env, self) => {
      return self.renderToken(tokens, idx, options);
    });

    mdLib.renderer.rules.fence = (tokens, idx, options, env, self) => {
      const token = tokens[idx];
      if (token.info.trim() === "base") {
        const rawBlock = "```base\n" + token.content.trim() + "\n```";
        const html = resolvePartial(rawBlock, env?.page?.filePathStem);
        if (html) return html;
      }
      return defaultFence(tokens, idx, options, env, self);
    };

    // B. Handle ![[File.base#View]] transclusions
    mdLib.core.ruler.before("normalize", "obsidian_bases_transclusion", (state) => {
      state.src = state.src.replace(/!\[\[([^\]]+\.base(?:#[^\]]+)?)\]\]/g, (match) => {
        const html = resolvePartial(match, state.env?.page?.filePathStem);
        return html ? `\n${html}\n` : match;
      });
    });
  });
}
```

## Execution Diagram

```text
┌───────────────────┐     ┌──────────────────────────────────────────┐
│  Config / API     │────▶│  1. Root & Vault Loader                  │
│  (config.yaml)    │     │     - Resolves notes_path or .obsidian/  │
└───────────────────┘     │     - Loads .md frontmatter & .base YAML │
                          └────────────────────┬─────────────────────┘
                                               ▼
                          ┌──────────────────────────────────────────┐
                          │  2. Dual-View Resolution                 │
                          │     - Evaluates query_notes view (Pool)  │
                          │     - Evaluates scan_notes view (Targets)│
                          └────────────────────┬─────────────────────┘
                                               ▼
                          ┌──────────────────────────────────────────┐
                          │  3. Embed Extractor                      │
                          │     - Scans Target notes for:            │
                          │       • ![[File.base#View]] wikilinks    │
                          │       • ```base fenced code blocks       │
                          └────────────────────┬─────────────────────┘
                                               ▼
                          ┌──────────────────────────────────────────┐
                          │  4. Query Evaluator & HTML Renderer      │
                          │     - Binds `this` (embedding note)      │
                          │     - Queries Pool notes only            │
                          │     - Renders semantic HTML + SHA-256    │
                          └────────────────────┬─────────────────────┘
                                               ▼
                          ┌──────────────────────────────────────────┐
                          │  5. Index-Driven Incremental Writer      │
                          │     - Compares hashes against old index  │
                          │     - Writes only new <hash>.html files  │
                          │     - Deletes orphaned .html files       │
                          │     - Writes updated index.json          │
                          └──────────────────────────────────────────┘
```

## Architecture

### Module 1: Root & Vault Loader

* Resolves the root directory from `notes_path` (if provided) or automatically locates the vault root by walking up to `.obsidian/` (exiting with an error if neither exists).
* Walks the root directory once in a single pass, parsing `.md` files into a lightweight `NoteRecord`.
* Parses `.base` files into validated YAML schemas keyed by relative path and basename (to support Obsidian's shortest-path wikilink resolution).

```ts
interface NoteRecord {
  path: string;           // Relative vault path: "Books/Dune.md"
  frontmatter: Record<string, any>;
  outgoingLinks: string[];
  backlinks: string[];    // Computed after first pass
  content: string;        // Stripped of frontmatter for embed scanning
}
```

### Module 2: Dual-View Resolution & Embed Extractor

* Evaluates `query_notes_in_view_of_base_file_at` against all loaded notes to establish the **Pool** ( queryable notes queryable by embedded bases).
* Evaluates `scan_notes_for_code_in_view_of_base_file_at` to establish the **Targets** (the notes scanned for `.base` embeds).
* Scans the `content` of **Target notes only** for two patterns:
  1. **Transclusions:** Regex `!\[\[([^\]]+\.base)(?:#([^\]]+))?\]\]` — captures the raw wikilink, `baseFile`, and optional `viewName`.
  2. **Inline Code Blocks:** Markdown AST (`remark-parse`) check for fenced code blocks with language `base` — captures the raw fenced block string and YAML schema.

### Module 3: Query Evaluator (`obsidian-bases-expression`)

For each extracted embed:
1. **Context Binding:** Sets `this` to the `NoteRecord` containing the embed (enabling self-referential queries like `file.hasLink(this)`).
2. **View Resolution:** Selects the matching view from `views[]` (requiring explicit `#view` in `config.yaml`, and defaulting to `views[0]` for unqualified `![[File.base]]` note transclusions).
3. **Execution:** Evaluates `filters` (AND/OR/NOT trees) exclusively against the **Pool** notes, computes dynamic `formulas`, applies `sort` rules, and slices `limit`.

### Module 4: HTML Renderer & Deterministic Hasher

* **HTML Generation:** Renders the evaluated rows into clean, semantic HTML partials (e.g., `<table class="obsidian-base-table">` or `<div class="obsidian-base-cards">`) using the view's `type` (`table`, `cards`, `list`). Internal note links render as vault-relative paths with `.md` stripped (e.g., `/Books/Dune`), while non-Markdown attachments preserve their file extensions (e.g., `/Assets/cover.jpg`).
* **Content-Addressed Hash:** Computes `sha256(renderedHtml).slice(0, 12)`. Hashing the rendered HTML ensures that changes to *either* the `.base` query or any matched note's frontmatter automatically produce a new hash and bust the cache.

### Module 5: Index-Driven Incremental Writer

* Reads the existing `index.json` (from `output_index_to` or `<output_html_to>/index.json`) if present.
* Writes `<hash>.html` to `output_html_to` **only** if that filename does not already exist on disk.
* Deletes any orphaned `.html` files in `output_html_to` that are no longer referenced by the new `index.json`.
* Writes the updated `index.json` containing both `byNote` and `partials` maps.
