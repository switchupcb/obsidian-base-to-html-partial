import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";

export interface RawConfig {
  scan_notes_for_code_in_view_of_base_file_at: string;
  query_notes_in_view_of_base_file_at: string;
  notes_path?: string | null;
  output_html_to: string;
  output_index_to?: string | null;
}

export interface CompileOptions extends Partial<RawConfig> {
  configPath?: string;
}

export interface BaseViewTarget {
  filePath: string;
  viewName: string;
}

export interface ResolvedConfig {
  scanTarget: BaseViewTarget;
  queryTarget: BaseViewTarget;
  rootNotesDir: string;
  outputHtmlDir: string;
  outputIndexFile: string;
}

/**
 * Expands leading `~` to the user's home directory and resolves relative paths
 * against the given `baseDir` (either `dirname(config.yaml)` or `process.cwd()`).
 */
export function resolveUserPath(inputPath: string, baseDir: string): string {
  const expanded =
    inputPath === "~"
      ? os.homedir()
      : inputPath.startsWith("~/") || inputPath.startsWith("~\\")
        ? path.join(os.homedir(), inputPath.slice(2))
        : inputPath;

  return path.isAbsolute(expanded)
    ? path.normalize(expanded)
    : path.resolve(baseDir, expanded);
}

/**
 * Parses a required `path/to/File.base#ViewName` string.
 * Fails fast if `#ViewName` is omitted or empty.
 */
export function parseBaseViewTarget(
  rawSpec: string,
  fieldName: string,
  baseDir: string
): BaseViewTarget {
  const hashIdx = rawSpec.lastIndexOf("#");
  if (hashIdx === -1) {
    throw new Error(
      `Invalid "${fieldName}": "${rawSpec}". Expected format "path/to/File.base#ViewName" (explicit #view is required).`
    );
  }

  const rawFile = rawSpec.slice(0, hashIdx).trim();
  const viewName = rawSpec.slice(hashIdx + 1).trim();

  if (!rawFile || !viewName) {
    throw new Error(
      `Invalid "${fieldName}": "${rawSpec}". Both the .base file path and #view name must be non-empty.`
    );
  }

  const filePath = resolveUserPath(rawFile, baseDir);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Base file not found for "${fieldName}": ${filePath}`);
  }

  return { filePath, viewName };
}

/**
 * Walks up the directory tree from `startFile` looking for an `.obsidian` directory.
 * Returns the directory containing `.obsidian`, or null if none is found.
 */
export function findObsidianVaultRoot(startFile: string): string | null {
  let currentDir = path.dirname(path.resolve(startFile));

  while (true) {
    const candidate = path.join(currentDir, ".obsidian");
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return currentDir;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return null; // Reached filesystem root without finding .obsidian/
    }
    currentDir = parentDir;
  }
}

/**
 * Loads configuration from `configPath` (if provided) merged with programmatic overrides,
 * resolves all paths, and detects the vault root directory.
 */
export function loadAndResolveConfig(options: CompileOptions): ResolvedConfig {
  let fileConfig: Partial<RawConfig> = {};
  let pathBaseDir = process.cwd();

  if (options.configPath) {
    const absConfigPath = resolveUserPath(options.configPath, process.cwd());
    if (!fs.existsSync(absConfigPath)) {
      throw new Error(`Configuration file not found: ${absConfigPath}`);
    }

    const rawYaml = fs.readFileSync(absConfigPath, "utf8");
    const parsed = yaml.load(rawYaml);
    if (!parsed || typeof parsed !== "object") {
      throw new Error(`Invalid YAML structure in config file: ${absConfigPath}`);
    }

    fileConfig = parsed as Partial<RawConfig>;
    // Relative paths inside config.yaml resolve relative to config.yaml's directory
    pathBaseDir = path.dirname(absConfigPath);
  }

  // Programmatic API keys override config.yaml values (resolved relative to process.cwd())
  const scanRaw =
    options.scan_notes_for_code_in_view_of_base_file_at ??
    fileConfig.scan_notes_for_code_in_view_of_base_file_at;
  const queryRaw =
    options.query_notes_in_view_of_base_file_at ??
    fileConfig.query_notes_in_view_of_base_file_at;
  const notesPathRaw =
    options.notes_path !== undefined ? options.notes_path : fileConfig.notes_path;
  const outputHtmlRaw = options.output_html_to ?? fileConfig.output_html_to;
  const outputIndexRaw =
    options.output_index_to !== undefined
      ? options.output_index_to
      : fileConfig.output_index_to;

  if (!scanRaw) {
    throw new Error(
      `Missing required config key: "scan_notes_for_code_in_view_of_base_file_at"`
    );
  }
  if (!queryRaw) {
    throw new Error(
      `Missing required config key: "query_notes_in_view_of_base_file_at"`
    );
  }
  if (!outputHtmlRaw) {
    throw new Error(`Missing required config key: "output_html_to"`);
  }

  const scanBaseDir = options.scan_notes_for_code_in_view_of_base_file_at
    ? process.cwd()
    : pathBaseDir;
  const queryBaseDir = options.query_notes_in_view_of_base_file_at
    ? process.cwd()
    : pathBaseDir;
  const outHtmlBaseDir = options.output_html_to ? process.cwd() : pathBaseDir;

  const scanTarget = parseBaseViewTarget(
    scanRaw,
    "scan_notes_for_code_in_view_of_base_file_at",
    scanBaseDir
  );
  const queryTarget = parseBaseViewTarget(
    queryRaw,
    "query_notes_in_view_of_base_file_at",
    queryBaseDir
  );

  // Resolve rootNotesDir: explicit `notes_path` OR auto-detected `.obsidian/` vault root
  let rootNotesDir: string;
  if (notesPathRaw) {
    const notesBaseDir =
      options.notes_path !== undefined ? process.cwd() : pathBaseDir;
    rootNotesDir = resolveUserPath(notesPathRaw, notesBaseDir);
    if (!fs.existsSync(rootNotesDir) || !fs.statSync(rootNotesDir).isDirectory()) {
      throw new Error(`Configured "notes_path" is not a valid directory: ${rootNotesDir}`);
    }
  } else {
    const detectedFromScan = findObsidianVaultRoot(scanTarget.filePath);
    const detectedFromQuery = findObsidianVaultRoot(queryTarget.filePath);

    if (!detectedFromScan && !detectedFromQuery) {
      throw new Error(
        `Could not auto-detect an Obsidian vault (no ".obsidian" directory found above your .base files). ` +
          `Set "notes_path" explicitly to scan a non-vault folder of .md files.`
      );
    }

    if (
      detectedFromScan &&
      detectedFromQuery &&
      detectedFromScan !== detectedFromQuery
    ) {
      throw new Error(
        `The two configured .base files belong to different Obsidian vaults:\n` +
          `  - scan_notes:  ${detectedFromScan}\n` +
          `  - query_notes: ${detectedFromQuery}\n` +
          `Please ensure both .base files reside in the same vault or set "notes_path" explicitly.`
      );
    }

    rootNotesDir = (detectedFromScan ?? detectedFromQuery)!;
  }

  const outputHtmlDir = resolveUserPath(outputHtmlRaw, outHtmlBaseDir);

  let outputIndexFile: string;
  if (outputIndexRaw) {
    const indexBaseDir =
      options.output_index_to !== undefined ? process.cwd() : pathBaseDir;
    outputIndexFile = resolveUserPath(outputIndexRaw, indexBaseDir);
  } else {
    outputIndexFile = path.join(outputHtmlDir, "index.json");
  }

  return {
    scanTarget,
    queryTarget,
    rootNotesDir,
    outputHtmlDir,
    outputIndexFile,
  };
}