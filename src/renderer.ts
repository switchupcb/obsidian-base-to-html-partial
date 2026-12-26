import crypto from "node:crypto";
import path from "node:path";
import type { EvaluatedViewResult } from "./evaluator.js";
import type { NoteRecord, VaultData } from "./vault.js";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatVaultHref(vaultRelPath: string): string {
  const withoutMd = vaultRelPath.endsWith(".md")
    ? vaultRelPath.slice(0, -3)
    : vaultRelPath;
  return `/${withoutMd.replace(/^\/+/, "")}`;
}

function resolveMediaSrc(raw: string, vault: VaultData): string | null {
  if (/^https?:\/\//i.test(raw)) return raw;
  const wikilink = raw.match(/^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/);
  const target = wikilink ? wikilink[1].split("#")[0].trim() : raw.trim();
  const resolved = vault.resolveLinkTarget(target);
  return resolved ? formatVaultHref(resolved) : null;
}

function renderResolvedLink(
  rawTarget: string,
  alias: string | undefined,
  vault: VaultData,
  allowedNotePaths: Set<string>
): string {
  const cleanTarget = rawTarget.split("#")[0].trim();
  const label = alias?.trim() || path.posix.basename(cleanTarget, ".md");
  const resolved = vault.resolveLinkTarget(cleanTarget);

  if (!resolved) return escapeHtml(label);

  if (resolved.endsWith(".md") && !allowedNotePaths.has(resolved)) {
    return escapeHtml(label);
  }

  const href = formatVaultHref(resolved);
  return `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
}

function isTagColumn(col: string): boolean {
  return col === "tags" || col === "file.tags" || col === "note.tags";
}

function formatTagItem(value: unknown): string {
  const raw = String(value).trim();
  if (!raw) return "";
  const prefixed = raw.startsWith("#") ? raw : `#${raw}`;
  return `<span class="obsidian-base-tag">${escapeHtml(prefixed)}</span>`;
}

function renderCellValue(
  value: unknown,
  col: string,
  rowNote: NoteRecord,
  vault: VaultData,
  allowedNotePaths: Set<string>
): string {
  if (col === "file.name" || col === "file.basename") {
    const href = formatVaultHref(rowNote.path);
    return `<a href="${escapeHtml(href)}">${escapeHtml(rowNote.basename)}</a>`;
  }

  if (value === null || value === undefined) return "";

  if (typeof value === "boolean") {
    return value
      ? `<input type="checkbox" class="obsidian-base-checkbox" checked disabled>`
      : "";
  }

  if (Array.isArray(value)) {
    if (isTagColumn(col)) {
      return value.map(formatTagItem).filter(Boolean).join(" ");
    }
    return value
      .map((item) => renderCellValue(item, col, rowNote, vault, allowedNotePaths))
      .filter(Boolean)
      .join(", ");
  }

  if (isTagColumn(col)) {
    return formatTagItem(value);
  }

  if (value instanceof Date) {
    return escapeHtml(value.toISOString().split("T")[0]);
  }

  // Unwrap `obsidian-bases-expression` objects (Date wrappers, Link objects, Image objects)
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;

    // Suppress formula evaluation errors cleanly if an optional field was missing
    if (typeof obj.error === "string") {
      return "";
    }

    // 1. Image object (`image(...)`)
    if (obj.type === "image" || typeof obj.src === "string") {
      const rawSrc = obj.src ?? obj.url ?? obj.path;
      if (typeof rawSrc === "string") {
        const resolvedSrc = resolveMediaSrc(rawSrc, vault);
        if (resolvedSrc) {
          return `<img class="obsidian-base-image" src="${escapeHtml(resolvedSrc)}" alt="" loading="lazy">`;
        }
      }
    }

    // 2. Link object (`{ path: "...", display?: "...", alias?: "..." }` from `link(...)` or `file.asLink(...)`)
    if (typeof obj.path === "string") {
      const display =
        typeof obj.display === "string"
          ? obj.display
          : typeof obj.alias === "string"
            ? obj.alias
            : typeof obj.title === "string"
              ? obj.title
              : undefined;
      return renderResolvedLink(obj.path, display, vault, allowedNotePaths);
    }

    // 3. Date wrapper object
    if (obj.date instanceof Date) {
      return escapeHtml(obj.date.toISOString().split("T")[0]);
    }
    if (typeof (obj as { valueOf?: () => unknown }).valueOf === "function") {
      const prim = (obj as { valueOf: () => unknown }).valueOf();
      if (prim !== obj && prim !== null && prim !== undefined) {
        return renderCellValue(prim, col, rowNote, vault, allowedNotePaths);
      }
    }
    if (typeof (obj as { toISOString?: () => string }).toISOString === "function") {
      return escapeHtml((obj as { toISOString: () => string }).toISOString().split("T")[0]);
    }

    const json = JSON.stringify(obj);
    return json === "{}" ? "" : escapeHtml(json);
  }

  const str = String(value);

  if (/^https?:\/\//i.test(str)) {
    return `<a href="${escapeHtml(str)}">${escapeHtml(str)}</a>`;
  }

  const wikilinkMatch = str.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
  if (wikilinkMatch) {
    return renderResolvedLink(wikilinkMatch[1], wikilinkMatch[2], vault, allowedNotePaths);
  }

  return escapeHtml(str);
}

export function renderViewToHtml(
  result: EvaluatedViewResult,
  vault: VaultData,
  allowedNotePaths: Set<string>
): string {
  const { viewType, columns, columnLabels, rows } = result;

  if (viewType === "cards") {
    const cardsHtml = rows
      .map((row) => {
        const coverSrc = row.coverImage ? resolveMediaSrc(String(row.coverImage), vault) : null;
        const coverHtml = coverSrc
          ? `    <img class="obsidian-base-card-cover" src="${escapeHtml(coverSrc)}" alt="" loading="lazy">\n`
          : "";
        const fields = columns
          .map((col) => {
            const valHtml = renderCellValue(
              row.cells[col],
              col,
              row.note,
              vault,
              allowedNotePaths
            );
            return `    <div class="obsidian-base-card-field" data-property="${escapeHtml(col)}">${valHtml}</div>`;
          })
          .join("\n");
        return `  <article class="obsidian-base-card">\n${coverHtml}${fields}\n  </article>`;
      })
      .join("\n");

    return `<div class="obsidian-base-cards">\n${cardsHtml}\n</div>\n`;
  }

  if (viewType === "list") {
    const itemsHtml = rows
      .map((row) => {
        const parts = columns
          .map((col) =>
            renderCellValue(row.cells[col], col, row.note, vault, allowedNotePaths)
          )
          .filter(Boolean);
        return `  <li>${parts.join(" — ")}</li>`;
      })
      .join("\n");

    return `<ul class="obsidian-base-list">\n${itemsHtml}\n</ul>\n`;
  }

  const thead = columns
    .map(
      (col) =>
        `      <th data-property="${escapeHtml(col)}">${escapeHtml(columnLabels[col] ?? col)}</th>`
    )
    .join("\n");

  const tbody = rows
    .map((row) => {
      const tds = columns
        .map((col) => {
          const valHtml = renderCellValue(
            row.cells[col],
            col,
            row.note,
            vault,
            allowedNotePaths
          );
          return `      <td data-property="${escapeHtml(col)}">${valHtml}</td>`;
        })
        .join("\n");
      return `    <tr>\n${tds}\n    </tr>`;
    })
    .join("\n");

  return [
    `<table class="obsidian-base-table">`,
    `  <thead>`,
    `    <tr>`,
    thead,
    `    </tr>`,
    `  </thead>`,
    `  <tbody>`,
    tbody,
    `  </tbody>`,
    `</table>`,
    "",
  ].join("\n");
}

/**
 * Renders one or more evaluated views from a `.base` file:
 * - Single view (`![[File.base#View]]`): renders a result count header and the view HTML.
 * - Multiple views (`![[File.base]]`): renders a single `<select>` dropdown + live result
 *   counter (`X results`) and all view panels with self-contained switching.
 */
export function renderViewsToHtml(
  results: EvaluatedViewResult[],
  vault: VaultData,
  allowedNotePaths: Set<string>
): string {
  if (results.length === 1) {
    const single = results[0];
    const countLabel = `${single.rows.length} ${single.rows.length === 1 ? "result" : "results"}`;
    const innerHtml = renderViewToHtml(single, vault, allowedNotePaths).trim();
    return [
      `<div class="obsidian-base-views">`,
      `  <div class="obsidian-base-controls">`,
      `    <span class="obsidian-base-count">${countLabel}</span>`,
      `  </div>`,
      `  <section class="obsidian-base-view" data-view-index="0" data-view-name="${escapeHtml(single.viewName)}" data-row-count="${single.rows.length}">`,
      innerHtml,
      `  </section>`,
      `</div>`,
      "",
    ].join("\n");
  }

  const optionsHtml = results
    .map(
      (r, idx) =>
        `      <option value="${idx}"${idx === 0 ? " selected" : ""}>${escapeHtml(r.viewName)}</option>`
    )
    .join("\n");

  const initialCount = results[0]?.rows.length ?? 0;
  const initialCountLabel = `${initialCount} ${initialCount === 1 ? "result" : "results"}`;

    const sectionsHtml = results
    .map((r, idx) => {
      const innerHtml = renderViewToHtml(r, vault, allowedNotePaths).trim();
      const styleAttr = idx === 0 ? "" : ` style="display:none"`;
      return [
        `  <section class="obsidian-base-view" data-view-index="${idx}" data-view-name="${escapeHtml(r.viewName)}" data-row-count="${r.rows.length}"${styleAttr}>`,
        innerHtml,
        `  </section>`,
      ].join("\n");
    })
    .join("\n");

  const scriptTag = [
    `<script>`,
    `if (!window.__obsidianBaseSwitcherInit) {`,
    `  window.__obsidianBaseSwitcherInit = true;`,
    `  document.addEventListener("change", function(e) {`,
    `    var sel = e.target && e.target.closest ? e.target.closest(".obsidian-base-select") : null;`,
    `    if (!sel) return;`,
    `    var root = sel.closest(".obsidian-base-views");`,
    `    if (!root) return;`,
    `    var idx = Number(sel.value);`,
    `    var count = 0;`,
    `    root.querySelectorAll(".obsidian-base-view").forEach(function(s, i) {`,
    `      var active = i === idx;`,
    `      s.style.display = active ? "" : "none";`,
    `      if (active) count = Number(s.getAttribute("data-row-count") || 0);`,
    `    });`,
    `    var counter = root.querySelector(".obsidian-base-count");`,
    `    if (counter) counter.textContent = count + (count === 1 ? " result" : " results");`,
    `  });`,
    `}`,
    `</script>`,
  ].join("\n");

  return [
    `<div class="obsidian-base-views">`,
    `  <div class="obsidian-base-controls">`,
    `    <select class="obsidian-base-select" aria-label="Select view">`,
    optionsHtml,
    `    </select>`,
    `    <span class="obsidian-base-count">${initialCountLabel}</span>`,
    `  </div>`,
    sectionsHtml,
    `</div>`,
    scriptTag,
    "",
  ].join("\n");
}

export function computeHtmlHash(html: string): string {
  return crypto.createHash("sha256").update(html, "utf8").digest("hex").slice(0, 12);
}

