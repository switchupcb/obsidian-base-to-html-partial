import {
  createEvaluationContext,
  evaluateExpression,
  evaluateToPlain,
} from "obsidian-bases-expression";
import type { BaseFileSchema, BaseViewSchema, NoteRecord, VaultData } from "./vault.js";
import path from "node:path";

export interface EvaluatedRow {
  note: NoteRecord;
  cells: Record<string, unknown>;
  coverImage?: unknown;
}

export interface EvaluatedViewResult {
  viewName: string;
  viewType: string; // "table" | "cards" | "list"
  columns: string[];
  columnLabels: Record<string, string>;
  rows: EvaluatedRow[];
  cardSize?: number;
  imageFit?: string;
  rowHeight?: string;
  imageColumns?: Set<string>;
}

export function selectBaseView(
  schema: BaseFileSchema,
  viewName: string | null
): BaseViewSchema {
  const views = schema.views ?? [];
  if (views.length === 0) {
    throw new Error(`No views defined in .base file "${schema.path}".`);
  }

  if (viewName === null) {
    return views[0];
  }

  const matched = views.find((v) => v.name === viewName);
  if (!matched) {
    const available = views.map((v) => v.name ?? "(unnamed)").join(", ");
    throw new Error(
      `View "#${viewName}" not found in "${schema.path}". Available views: [${available}]`
    );
  }

  return matched;
}

function extractNormalizedTags(frontmatter: Record<string, unknown>): string[] {
  const rawTags = frontmatter.tags;
  if (!rawTags) return [];
  const list = Array.isArray(rawTags) ? rawTags : [rawTags];
  return list
    .map((t) => String(t).trim().replace(/^#/, ""))
    .filter(Boolean);
}

function stripMdExt(p: string): string {
  return p.endsWith(".md") ? p.slice(0, -3) : p;
}

function toFileContextShape(
  note: NoteRecord,
  hydratedProps: Record<string, unknown>,
  includeContent: boolean
) {
  return {
    path: note.path,
    name: `${note.basename}.md`,
    basename: note.basename,
    folder: note.folder,
    ext: "md",
    ctime: note.ctime,
    mtime: note.mtime,
    size: note.size,
    tags: extractNormalizedTags(note.frontmatter),
    properties: hydratedProps,
    ...(includeContent ? { content: note.content } : {}),
    links: note.outgoingLinks.map((resolvedPath) => {
      const normalized = stripMdExt(resolvedPath);
      return {
        path: normalized,
        resolvedPath: normalized,
      };
    }),
    backlinks: note.backlinks.map((resolvedPath) => {
      const normalized = stripMdExt(resolvedPath);
      return {
        path: normalized,
        resolvedPath: normalized,
      };
    }),
  };
}


const ISO_DATE_STRING_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function formatJsDateForObsidian(d: Date): string {
  const iso = d.toISOString();
  if (iso.endsWith("T00:00:00.000Z")) {
    return iso.slice(0, 10);
  }
  return iso.slice(0, 19).replace("T", " ");
}

/**
 * Hydrates frontmatter values into native `obsidian-bases-expression` objects:
 * - JS `Date` objects & ISO date strings -> `date("...")` DateValue (supports `.format()`, `.hour`, `.toString()`)
 * - `"[[target]]"` strings -> `link("...")` LinkValue (supports `== link("...")`)
 */
function hydrateFrontmatterValues(
  frontmatter: Record<string, unknown>,
  helperContext: ReturnType<typeof createEvaluationContext>
): Record<string, unknown> {
  const convertValue = (val: unknown): unknown => {
    if (val instanceof Date) {
      if (Number.isNaN(val.getTime())) return "";
      const formatted = formatJsDateForObsidian(val);
      return evaluateToPlain(`date("${formatted}")`, helperContext);
    }
    if (typeof val === "string") {
      const trimmed = val.trim();

      // Wikilink string -> LinkValue
      const linkMatch = trimmed.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
      if (linkMatch) {
        const target = linkMatch[1].replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const alias = linkMatch[2]
          ? `, "${linkMatch[2].replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
          : "";
        return evaluateToPlain(`link("${target}"${alias})`, helperContext);
      }

      // ISO date/datetime string -> DateValue
      if (ISO_DATE_STRING_REGEX.test(trimmed)) {
        const normalized = trimmed.replace("T", " ").slice(0, 19);
        return evaluateToPlain(`date("${normalized}")`, helperContext);
      }

      return val;
    }
    if (Array.isArray(val)) {
      return val.map(convertValue);
    }
    if (val && typeof val === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) {
        out[k] = convertValue(v);
      }
      return out;
    }
    return val;
  };

  return convertValue(frontmatter) as Record<string, unknown>;
}

function matchesFilterNode(
  filterNode: unknown,
  context: ReturnType<typeof createEvaluationContext>
): boolean {
  if (!filterNode) return true;

  if (typeof filterNode === "string") {
    const res = evaluateToPlain(filterNode, context);
    if (res && typeof res === "object" && "error" in res) {
      const errMsg = String((res as { error: unknown }).error ?? "");
      if (!errMsg.includes("on type Null")) {
        console.warn(`[obsidian-base-to-html-partial] Filter error in "${filterNode}":`, errMsg);
      }
      return false;
    }
    return res === true;
  }

  if (Array.isArray(filterNode)) {
    return filterNode.every((item) => matchesFilterNode(item, context));
  }

  if (typeof filterNode === "object") {
    const obj = filterNode as Record<string, unknown>;
    if (Array.isArray(obj.and)) {
      return obj.and.every((child) => matchesFilterNode(child, context));
    }
    if (Array.isArray(obj.or)) {
      return obj.or.some((child) => matchesFilterNode(child, context));
    }
    if (obj.not !== undefined) {
      const children = Array.isArray(obj.not) ? obj.not : [obj.not];
      return !children.some((child) => matchesFilterNode(child, context));
    }
  }

  return true;
}


function resolveCellExpression(
  prop: string,
  formulas: Record<string, string>,
  context: ReturnType<typeof createEvaluationContext>
): unknown {
  if (prop.startsWith("formula.")) {
    const formulaKey = prop.slice("formula.".length);
    if (!formulaKey) return null;
    const expr = formulas[formulaKey];
    return expr ? evaluateToPlain(expr, context) : null;
  }

  return evaluateToPlain(prop, context);
}

export function evaluateBaseView(
  schema: BaseFileSchema,
  viewName: string | null,
  poolNotes: NoteRecord[],
  thisNote: NoteRecord | null,
  _vault?: VaultData
): EvaluatedViewResult {
  const view = selectBaseView(schema, viewName);
  const formulas = schema.formulas ?? {};

  const linkHelperContext = createEvaluationContext();

  const hydratedCache = new WeakMap<NoteRecord, Record<string, unknown>>();
  const getHydratedProps = (n: NoteRecord) => {
    let cached = hydratedCache.get(n);
    if (!cached) {
      cached = hydrateFrontmatterValues(
        { file: `[[${n.path}]]`, ...n.frontmatter },
        linkHelperContext
      );
      hydratedCache.set(n, cached);
    }
    return cached;
  };

  // Pass `files` metadata when `files.`, `asFile`, or `link(` is used
  const schemaSerialized = JSON.stringify({
    filters: schema.filters,
    viewFilters: view.filters,
    formulas: schema.formulas,
    order: view.order,
    image: view.image,
  });

  const needsVaultFilesArray =
    schemaSerialized.includes("files.") || schemaSerialized.includes("asFile");

  const sharedAllFiles = needsVaultFilesArray
    ? poolNotes.map((n) => ({
        path: n.path,
        name: `${n.basename}.md`,
        basename: n.basename,
        folder: n.folder,
        ext: "md",
        properties: getHydratedProps(n),
      }))
    : undefined;

  const sharedThisContext = thisNote
    ? {
        this: {
          note: getHydratedProps(thisNote),
          file: toFileContextShape(thisNote, getHydratedProps(thisNote), true),
        },
      }
    : {};

  // 1. Filter pool notes
  const matchedWithContext: Array<{
    note: NoteRecord;
    context: ReturnType<typeof createEvaluationContext>;
  }> = [];

  for (const note of poolNotes) {
    const hydratedProps = getHydratedProps(note);
    const context = createEvaluationContext({
      note: hydratedProps,
      file: toFileContextShape(note, hydratedProps, true),
      formulas,
      ...(sharedAllFiles ? { files: sharedAllFiles } : {}),
      ...sharedThisContext,
    });

    const passesGlobal = matchesFilterNode(schema.filters, context);
    if (!passesGlobal) continue;

    const passesView = matchesFilterNode(view.filters, context);
    if (passesView) {
      matchedWithContext.push({ note, context });
    }
  }

  // 2. Sort matched notes
  const sortRules = view.sort ?? [];
  const sorted = [...matchedWithContext].sort((a, b) => {
    for (const rule of sortRules) {
      const valA = resolveCellExpression(rule.property, formulas, a.context);
      const valB = resolveCellExpression(rule.property, formulas, b.context);
      if (valA === valB) continue;
      const dir = rule.direction === "DESC" ? -1 : 1;
      if (valA == null) return 1;
      if (valB == null) return -1;
      return String(valA).localeCompare(String(valB), undefined, { numeric: true }) * dir;
    }
    return 0;
  });

  // 3. Apply row limit
  const limited =
    typeof view.limit === "number" && view.limit >= 0
      ? sorted.slice(0, view.limit)
      : sorted;

  // 4. Determine columns & labels
  const columns =
    Array.isArray(view.order) && view.order.length > 0 ? view.order : ["file.name"];

  const columnLabels: Record<string, string> = {};
  for (const col of columns) {
    const customLabel = schema.properties?.[col]?.displayName;
    if (customLabel) {
      columnLabels[col] = customLabel;
    } else if (col === "file.name") {
      columnLabels[col] = "Name";
    } else {
      columnLabels[col] = col.replace(/^(note|file|formula)\./, "");
    }
  }

  const imageColumns = new Set<string>();
  for (const col of columns) {
    if (col.startsWith("formula.")) {
      const expr = formulas[col.slice("formula.".length)]?.trim() ?? "";
      if (expr.startsWith("image(")) {
        imageColumns.add(col);
      }
    }
  }

  // 5. Project cell values + optional card cover image (`view.image`)
  const imageExpr = typeof view.image === "string" ? view.image : null;
  const unwrapCover = (raw: unknown): string | null => {
    if (typeof raw === "string") return raw.trim() || null;
    if (raw && typeof raw === "object") {
      const o = raw as Record<string, unknown>;
      return unwrapCover(o.src ?? o.path ?? o.url);
    }
    return null;
  };

  const rows: EvaluatedRow[] = limited.map(({ note, context }) => {
    const cells: Record<string, unknown> = {};
    for (const col of columns) {
      cells[col] = resolveCellExpression(col, formulas, context);
    }
    const coverImage = imageExpr
      ? unwrapCover(resolveCellExpression(imageExpr, formulas, context))
      : null;

    return { note, cells, coverImage };
  });

    return {
    viewName: view.name ?? "Default",
    viewType: view.type ?? "table",
    columns,
    columnLabels,
    rows,
    imageColumns,
    ...(typeof view.cardSize === "number" && view.cardSize > 0
      ? { cardSize: view.cardSize }
      : {}),
    ...(typeof view.imageFit === "string" && view.imageFit.trim()
      ? { imageFit: view.imageFit.trim() }
      : {}),
    ...(typeof view.rowHeight === "string" && view.rowHeight.trim()
      ? { rowHeight: view.rowHeight.trim() }
      : {}),
  };
}



