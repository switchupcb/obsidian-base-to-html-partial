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

function extractRawMediaString(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === "string") return raw.trim() || null;
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    return extractRawMediaString(obj.src ?? obj.url ?? obj.path);
  }
  return null;
}

function resolveMediaSrc(raw: unknown, vault: VaultData): string | null {
  const str = extractRawMediaString(raw);
  if (!str) return null;
  if (/^https?:\/\//i.test(str)) return str;
  const wikilink = str.match(/^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/);
  const target = wikilink ? wikilink[1].split("#")[0].trim() : str;
  if (!target || target.endsWith(".md")) return null;

  const resolved = vault.resolveLinkTarget(target);
  if (resolved) {
    return resolved.endsWith(".md") ? null : formatVaultHref(resolved);
  }
  return formatVaultHref(target);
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

const ROW_HEIGHT_MAP: Record<string, string> = {
  short: "36px",
  medium: "64px",
  tall: "120px",
  "extra-tall": "200px",
};

export function renderViewToHtml(
  result: EvaluatedViewResult,
  vault: VaultData,
  allowedNotePaths: Set<string>
): string {
  const { viewType, columns, columnLabels, rows } = result;
  const imageFit =
    typeof result.imageFit === "string" && result.imageFit.trim()
      ? result.imageFit.trim()
      : null;

  if (viewType === "cards") {
    const cardMinWidth = result.cardSize ?? 300;
    const cardCoverHeight = Math.round(cardMinWidth * 0.67);
    const gridStyle = `grid-template-columns:repeat(auto-fill,minmax(${cardMinWidth}px,1fr))`;
    const fitAttr = imageFit ? ` data-image-fit="${escapeHtml(imageFit)}"` : "";
    const coverStyle = ` style="width:100%;height:${cardCoverHeight}px;object-fit:${escapeHtml(imageFit ?? "cover")}"`;

    const cardsHtml = rows
      .map((row) => {
        const coverSrc = row.coverImage ? resolveMediaSrc(row.coverImage, vault) : null;
        const coverHtml = coverSrc
          ? `    <img class="obsidian-base-card-cover" src="${escapeHtml(coverSrc)}"${coverStyle} alt="" loading="lazy">\n`
          : "";
        const fields = columns
          .map((col) => {
            const valHtml = renderCellValue(
              row.cells[col],
              col,
              row.note,
              vault,
              allowedNotePaths,
              result.imageColumns
            );
            return `    <div class="obsidian-base-card-field" data-property="${escapeHtml(col)}">${valHtml}</div>`;
          })
          .join("\n");
        return `  <article class="obsidian-base-card">\n${coverHtml}${fields}\n  </article>`;
      })
      .join("\n");

    return `<div class="obsidian-base-cards"${fitAttr} style="${gridStyle}">\n${cardsHtml}\n</div>\n`;
  }

  if (viewType === "list") {
    const itemsHtml = rows
      .map((row) => {
        const parts = columns
          .map((col) =>
            renderCellValue(row.cells[col], col, row.note, vault, allowedNotePaths, result.imageColumns)
          )
          .filter(Boolean);
        return `  <li>${parts.join(" — ")}</li>`;
      })
      .join("\n");

    return `<ul class="obsidian-base-list">\n${itemsHtml}\n</ul>\n`;
  }

  const rowHeightKey =
    typeof result.rowHeight === "string" && result.rowHeight.trim()
      ? result.rowHeight.trim().toLowerCase()
      : null;
  const imgMaxHeight = rowHeightKey ? (ROW_HEIGHT_MAP[rowHeightKey] ?? rowHeightKey) : "80px";
  const fitValue = imageFit ?? "contain";
  const imgStyle = `max-height:${imgMaxHeight};max-width:160px;object-fit:${fitValue}`;
  const tableAttrs = [
    rowHeightKey ? ` data-row-height="${escapeHtml(rowHeightKey)}"` : "",
    imageFit ? ` data-image-fit="${escapeHtml(imageFit)}"` : "",
  ].join("");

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
            allowedNotePaths,
            result.imageColumns,
            imgStyle
          );
          return `      <td data-property="${escapeHtml(col)}">${valHtml}</td>`;
        })
        .join("\n");
      return `    <tr>\n${tds}\n    </tr>`;
    })
    .join("\n");

  return [
    `<table class="obsidian-base-table"${tableAttrs}>`,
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

function renderCellValue(
  value: unknown,
  col: string,
  rowNote: NoteRecord,
  vault: VaultData,
  allowedNotePaths: Set<string>,
  imageColumns?: Set<string>,
  imgStyle?: string
): string {
  const imgStyleAttr = imgStyle ? ` style="${escapeHtml(imgStyle)}"` : "";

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
      .map((item) => renderCellValue(item, col, rowNote, vault, allowedNotePaths, imageColumns, imgStyle))
      .filter(Boolean)
      .join(", ");
  }

  if (isTagColumn(col)) {
    return formatTagItem(value);
  }

  if (value instanceof Date) {
    return escapeHtml(value.toISOString().split("T")[0]);
  }

  // Unwrap `obsidian-bases-expression` objects (Date wrappers, Link objects, Image objects, Errors)
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;

    // Render formula evaluation errors visibly
    if (typeof obj.error === "string") {
      return `<span class="obsidian-base-error">${escapeHtml(obj.error)}</span>`;
    }

    // 1. Image object (`image(...)`)
    if (obj.type === "image" || obj.src !== undefined) {
      const rawSrc = obj.src ?? obj.url ?? obj.path;
      if (rawSrc && typeof rawSrc === "object" && "error" in (rawSrc as Record<string, unknown>)) {
        const errMsg = String((rawSrc as Record<string, unknown>).error ?? "Image formula error");
        return `<span class="obsidian-base-error">${escapeHtml(errMsg)}</span>`;
      }
      const extracted = extractRawMediaString(rawSrc);
      if (extracted) {
        if (extracted.startsWith("Cannot find function")) {
          return `<span class="obsidian-base-error">${escapeHtml(extracted)}</span>`;
        }
        const resolvedSrc = resolveMediaSrc(extracted, vault);
        if (resolvedSrc) {
          return `<img class="obsidian-base-image" src="${escapeHtml(resolvedSrc)}"${imgStyleAttr} alt="" loading="lazy">`;
        }
      }
      return "";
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
        return renderCellValue(prim, col, rowNote, vault, allowedNotePaths, imageColumns, imgStyle);
      }
    }
    if (typeof (obj as { toISOString?: () => string }).toISOString === "function") {
      return escapeHtml((obj as { toISOString: () => string }).toISOString().split("T")[0]);
    }

    const json = JSON.stringify(obj);
    return json === "{}" ? "" : escapeHtml(json);
  }

  const str = String(value);

  if (str.startsWith("Cannot find function")) {
    return `<span class="obsidian-base-error">${escapeHtml(str)}</span>`;
  }

  if (imageColumns?.has(col)) {
    const resolvedSrc = resolveMediaSrc(str, vault);
    if (resolvedSrc) {
      return `<img class="obsidian-base-image" src="${escapeHtml(resolvedSrc)}"${imgStyleAttr} alt="" loading="lazy">`;
    }
  }

  if (/^https?:\/\//i.test(str)) {
    return `<a href="${escapeHtml(str)}">${escapeHtml(str)}</a>`;
  }

  const wikilinkMatch = str.match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
  if (wikilinkMatch) {
    return renderResolvedLink(wikilinkMatch[1], wikilinkMatch[2], vault, allowedNotePaths);
  }

  const resolvedAttachment = vault.resolveLinkTarget(str.trim());
  if (resolvedAttachment && !resolvedAttachment.endsWith(".md")) {
    return `<a href="${escapeHtml(formatVaultHref(resolvedAttachment))}">${escapeHtml(str)}</a>`;
  }

  return escapeHtml(str);
}

function getViewIconSvg(viewType: string): string {
  const normalized = viewType.toLowerCase();
  if (normalized === "cards" || normalized === "card") {
    return `<svg class="obsidian-bases-view-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>`;
  }
  if (normalized === "list") {
    return `<svg class="obsidian-bases-view-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>`;
  }
  return `<svg class="obsidian-bases-view-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="3" y1="15" x2="21" y2="15"></line><line x1="9" y1="9" x2="9" y2="21"></line></svg>`;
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
  if (results.length === 0) {
    return "";
  }

  const first = results[0];
  const initialCount = first.rows.length;

  const chevronSvg = `<svg class="obsidian-bases-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>`;

  const dropdownItemsHtml = results
    .map(
      (r, idx) =>
        `        <button type="button" class="obsidian-bases-dropdown-item${idx === 0 ? " active" : ""}" data-view-index="${idx}" data-view-type="${escapeHtml(r.viewType)}" data-view-name="${escapeHtml(r.viewName)}">${getViewIconSvg(r.viewType)} ${escapeHtml(r.viewName)}</button>`
    )
    .join("\n");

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
    `if (!window.__obsidianBaseToolbarInit) {`,
    `  window.__obsidianBaseToolbarInit = true;`,
    `  document.addEventListener("click", function(e) {`,
    `    var toggleBtn = e.target && e.target.closest ? e.target.closest(".obsidian-bases-active-view") : null;`,
    `    if (toggleBtn) {`,
    `      var selector = toggleBtn.closest(".obsidian-bases-view-selector");`,
    `      var dropdown = selector && selector.querySelector(".obsidian-bases-dropdown");`,
    `      if (!dropdown) return;`,
    `      var isOpen = dropdown.style.display !== "none";`,
    `      dropdown.style.display = isOpen ? "none" : "block";`,
    `      toggleBtn.setAttribute("aria-expanded", String(!isOpen));`,
    `      return;`,
    `    }`,
    `    var itemBtn = e.target && e.target.closest ? e.target.closest(".obsidian-bases-dropdown-item") : null;`,
    `    if (itemBtn) {`,
    `      var root = itemBtn.closest(".obsidian-base-views");`,
    `      if (!root) return;`,
    `      var idx = Number(itemBtn.getAttribute("data-view-index") || 0);`,
    `      var viewName = itemBtn.getAttribute("data-view-name") || "";`,
    `      root.querySelectorAll(".obsidian-bases-dropdown-item").forEach(function(b, i) {`,
    `        b.classList.toggle("active", i === idx);`,
    `      });`,
    `      var activeNameEl = root.querySelector(".obsidian-bases-active-view-name");`,
    `      if (activeNameEl) activeNameEl.textContent = viewName;`,
    `      var activeBtn = root.querySelector(".obsidian-bases-active-view");`,
    `      if (activeBtn) activeBtn.setAttribute("aria-expanded", "false");`,
    `      var dropdown = root.querySelector(".obsidian-bases-dropdown");`,
    `      if (dropdown) dropdown.style.display = "none";`,
    `      var count = 0;`,
    `      root.querySelectorAll(".obsidian-base-view").forEach(function(s, i) {`,
    `        var active = i === idx;`,
    `        s.style.display = active ? "" : "none";`,
    `        if (active) {`,
    `          count = Number(s.getAttribute("data-row-count") || 0);`,
    `          s.querySelectorAll('img[loading="lazy"]').forEach(function(img) {`,
    `            img.loading = "eager";`,
    `          });`,
    `        }`,
    `      });`,
    `      var countValEl = root.querySelector(".obsidian-bases-count-value");`,
    `      if (countValEl) countValEl.textContent = String(count);`,
    `      return;`,
    `    }`,
    `    document.querySelectorAll(".obsidian-bases-dropdown").forEach(function(d) {`,
    `      d.style.display = "none";`,
    `    });`,
    `  });`,
    `}`,
    `</script>`,
  ].join("\n");

  return [
    `<div class="obsidian-base-views">`,
    `  <div class="obsidian-bases-toolbar">`,
    `    <div class="obsidian-bases-view-selector">`,
    `      <button type="button" class="obsidian-bases-active-view" aria-expanded="false">${getViewIconSvg(first.viewType)} <span class="obsidian-bases-active-view-name">${escapeHtml(first.viewName)}</span> ${chevronSvg}</button>`,
    `      <div class="obsidian-bases-dropdown" style="display: none;">`,
    dropdownItemsHtml,
    `      </div>`,
    `    </div>`,
    `    <span class="obsidian-bases-result-count" style="font-size:0.9rem"><span class="obsidian-bases-count-value">${initialCount}</span> ${initialCount === 1 ? "result" : "results"}</span>`,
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

