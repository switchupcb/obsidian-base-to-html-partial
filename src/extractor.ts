import path from "node:path";
import yaml from "js-yaml";
import { visit } from "unist-util-visit";
import type { Code, Node, Root } from "mdast";
import {
  createMarkdownParser,
  loadBaseFile,
  type BaseFileSchema,
  type NoteRecord,
  type VaultData,
} from "./vault.js";

export type ExtractedEmbed =
  | {
      kind: "transclusion";
      /** Exact matched string in note, e.g. "![[Books.base#Reading]]" */
      raw: string;
      /** Note where this embed was found */
      sourceNote: NoteRecord;
      /** Resolved `.base` schema */
      baseSchema: BaseFileSchema;
      /** Optional `#ViewName` from wikilink (null = render all views in the `.base` file) */
      viewName: string | null;
    }
  | {
      kind: "inline";
      /** Normalized fenced block string matching index.json key */
      raw: string;
      /** Note where this embed was found */
      sourceNote: NoteRecord;
      /** Parsed inline `.base` YAML schema */
      baseSchema: BaseFileSchema;
      /** Inline code blocks render all views in the block */
      viewName: string | null;
    };

interface WikiEmbedNode extends Node {
  type: "wikiEmbed";
  target: string;
  alias?: string | null;
}

function resolveBaseFromVault(rawBasePath: string, vault: VaultData): BaseFileSchema {
  const clean = rawBasePath.split(path.sep).join("/").replace(/^\/+/, "");

  const exact = vault.basesByPath.get(clean);
  if (exact) return exact;

  const baseName = path.posix.basename(clean).toLowerCase();
  const candidates = vault.basesByBasename.get(baseName);
  if (candidates && candidates.length > 0) {
    const sorted = [...candidates].sort((a, b) => a.path.length - b.path.length);
    return sorted[0];
  }

  throw new Error(`Embedded .base file not found in vault: "${rawBasePath}"`);
}

export function resolveConfiguredBaseFile(
  absBasePath: string,
  vault: VaultData
): BaseFileSchema {
  const rel = path.relative(vault.rootDir, absBasePath).split(path.sep).join("/");
  const existing = vault.basesByPath.get(rel);
  if (existing) return existing;

  return loadBaseFile(absBasePath, vault.rootDir);
}

/**
 * Visits the Markdown AST of Target notes to extract:
 *   1. `code` nodes with `lang === "base"` (fenced code blocks)
 *   2. `wikiEmbed` nodes representing `![[File.base]]` or `![[File.base#ViewName]]`
 */
export function extractEmbedsFromNotes(
  targetNotes: NoteRecord[],
  vault: VaultData
): ExtractedEmbed[] {
  const extracted: ExtractedEmbed[] = [];
  const markdownParser = createMarkdownParser();

  for (const note of targetNotes) {
    if (!note.content.includes(".base") && !note.content.includes("```base")) {
      continue;
    }

    const tree = markdownParser.parse(note.content) as Root;

    visit(tree, (node: Node) => {
      if (node.type === "code") {
        const codeNode = node as Code;
        if (codeNode.lang?.trim().toLowerCase() !== "base") return;

        const parsedYaml = yaml.load(codeNode.value);
        if (!parsedYaml || typeof parsedYaml !== "object") {
          throw new Error(`Invalid YAML in inline \`\`\`base block inside "${note.path}"`);
        }

        const rawBlock = "```base\n" + codeNode.value.trim() + "\n```";
        extracted.push({
          kind: "inline",
          raw: rawBlock,
          sourceNote: note,
          baseSchema: {
            ...(parsedYaml as Record<string, unknown>),
            path: note.path,
          },
          viewName: null,
        });
      } else if (node.type === "wikiEmbed") {
        const embedNode = node as WikiEmbedNode;
        const startOffset = embedNode.position?.start.offset;
        const endOffset = embedNode.position?.end.offset;

        if (typeof startOffset !== "number" || typeof endOffset !== "number") {
          return;
        }

        const raw = note.content.slice(startOffset, endOffset);
        if (!raw.startsWith("![[") || !raw.endsWith("]]")) return;

        const inner = raw.slice(3, -2).split("|")[0];
        const hashIdx = inner.indexOf("#");
        const baseRef = (hashIdx === -1 ? inner : inner.slice(0, hashIdx)).trim();
        if (!baseRef.endsWith(".base")) return;

        const viewName = hashIdx === -1 ? null : inner.slice(hashIdx + 1).trim();
        const baseSchema = resolveBaseFromVault(baseRef, vault);

        extracted.push({
          kind: "transclusion",
          raw,
          sourceNote: note,
          baseSchema,
          viewName,
        });
      }
    });
  }

  return extracted;
}
