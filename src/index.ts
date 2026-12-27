import fs from "node:fs";
import path from "node:path";
import { loadAndResolveConfig, type CompileOptions } from "./config.js";
import { loadVault } from "./vault.js";
import { extractEmbedsFromNotes, resolveConfiguredBaseFile } from "./extractor.js";
import { evaluateBaseView } from "./evaluator.js";
import { computeHtmlHash, renderViewsToHtml } from "./renderer.js";

export interface EmbedEntry {
  raw: string;
  partial: string;
}

export interface BasesIndex {
  byNote: Record<string, EmbedEntry[]>;
  partials: Record<string, string>;
}

export type { CompileOptions };

export async function compileBaseToHTML(
  options: CompileOptions = {}
): Promise<BasesIndex> {
  // 1. Load & resolve configuration + vault root
  const config = loadAndResolveConfig(options);
  const vault = loadVault(config.rootNotesDir);
  console.log(
    `[obsidian-base-to-html-partial] Vault loaded: ${vault.notes.length} note(s), ${vault.basesByPath.size} .base file(s)`
  );

  // 2. Dual-View Resolution:
  //    a) Pool notes: the sole universe of notes queryable by embedded bases
  const queryBaseSchema = resolveConfiguredBaseFile(config.queryTarget.filePath, vault);
  const queryViewResult = evaluateBaseView(
    queryBaseSchema,
    config.queryTarget.viewName,
    vault.notes,
    null,
    vault
  );
  const poolNotes = queryViewResult.rows.map((r) => r.note);
  const allowedNotePaths = new Set(poolNotes.map((n) => n.path));
  console.log(
    `[obsidian-base-to-html-partial] Query pool (${config.queryTarget.viewName}): ${poolNotes.length} note(s)`
  );

  //    b) Target notes: the notes scanned for `.base` embeds
  const scanBaseSchema = resolveConfiguredBaseFile(config.scanTarget.filePath, vault);
  const scanViewResult = evaluateBaseView(
    scanBaseSchema,
    config.scanTarget.viewName,
    vault.notes,
    null,
    vault
  );
  const targetNotes = scanViewResult.rows.map((r) => r.note);
  console.log(
    `[obsidian-base-to-html-partial] Scan targets (${config.scanTarget.viewName}): ${targetNotes.length} note(s)`
  );

  // 3. Extract embeds (`![[File.base#View]]` and ```base blocks) from Target notes
  const embeds = extractEmbedsFromNotes(targetNotes, vault);
  console.log(`[obsidian-base-to-html-partial] Embeds extracted: ${embeds.length}`);

  // 4. Evaluate each embed against Pool notes, render HTML, and hash
  const newIndex: BasesIndex = {
    byNote: {},
    partials: {},
  };
  const renderedByFilename = new Map<string, string>();
  
  for (const embed of embeds) {
    const viewNamesToEvaluate: Array<string | null> =
      embed.viewName !== null
        ? [embed.viewName]
        : (embed.baseSchema.views ?? []).map((v, idx) => v.name ?? null);

    if (viewNamesToEvaluate.length === 0) {
      throw new Error(`No views defined in .base file "${embed.baseSchema.path}".`);
    }

    const evaluatedViews = viewNamesToEvaluate.map((vName) =>
      evaluateBaseView(
        embed.baseSchema,
        vName,
        poolNotes,
        embed.sourceNote,
        vault
      )
    );

    const html = renderViewsToHtml(evaluatedViews, vault, allowedNotePaths);
    const filename = `${computeHtmlHash(html)}.html`;

    renderedByFilename.set(filename, html);

    if (!newIndex.byNote[embed.sourceNote.path]) {
      newIndex.byNote[embed.sourceNote.path] = [];
    }
    newIndex.byNote[embed.sourceNote.path].push({
      raw: embed.raw,
      partial: filename,
    });

    newIndex.partials[embed.raw] = filename;
  }

  // 5. Index-Driven Incremental Writer
  fs.mkdirSync(config.outputHtmlDir, { recursive: true });
  fs.mkdirSync(path.dirname(config.outputIndexFile), { recursive: true });

  // Load previous index (if any) to track previously generated partial files
  const previousFiles = new Set<string>();
  if (fs.existsSync(config.outputIndexFile)) {
    try {
      const oldRaw = fs.readFileSync(config.outputIndexFile, "utf8");
      const oldIndex = JSON.parse(oldRaw) as Partial<BasesIndex>;
      for (const file of Object.values(oldIndex.partials ?? {})) {
        previousFiles.add(file);
      }
      for (const entries of Object.values(oldIndex.byNote ?? {})) {
        for (const entry of entries) {
          previousFiles.add(entry.partial);
        }
      }
    } catch {
      // Ignore corrupt previous index; full write will regenerate cleanly
    }
  }

  // Write only new `<hash>.html` files not already on disk
  for (const [filename, html] of renderedByFilename.entries()) {
    const outPath = path.join(config.outputHtmlDir, filename);
    if (!fs.existsSync(outPath)) {
      fs.writeFileSync(outPath, html, "utf8");
    }
  }

  // Prune orphaned `.html` files no longer referenced by `newIndex`
  const activeFiles = new Set(renderedByFilename.keys());
  for (const oldFile of previousFiles) {
    if (!activeFiles.has(oldFile)) {
      const orphanPath = path.join(config.outputHtmlDir, oldFile);
      if (fs.existsSync(orphanPath)) {
        fs.unlinkSync(orphanPath);
      }
    }
  }

  // Write updated `index.json`
  fs.writeFileSync(
    config.outputIndexFile,
    JSON.stringify(newIndex, null, 2) + "\n",
    "utf8"
  );

  return newIndex;
}
