#!/usr/bin/env node
import { parseArgs } from "node:util";
import { compileBaseToHTML } from "./index.js";

function formatMB(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function printMemoryStats(label: string): void {
  const mem = process.memoryUsage();
  console.log(
    `[${label}] RSS: ${formatMB(mem.rss)} | Heap Used: ${formatMB(mem.heapUsed)} / ${formatMB(mem.heapTotal)} | External: ${formatMB(mem.external)}`
  );
}

function printHelp(): void {
  console.log(`
Usage:
  obsidian-base-to-html-partial [--config <path/to/config.yaml>]

Options:
  -c, --config <path>   Path to config.yaml (defaults to ./config.yaml)
  -h, --help            Show this help message
`);
}

async function main(): Promise<void> {
  let configPath = "./config.yaml";

  try {
    const { values } = parseArgs({
      options: {
        config: { type: "string", short: "c", default: "./config.yaml" },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
    });

    if (values.help) {
      printHelp();
      process.exit(0);
    }

    configPath = values.config;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    printHelp();
    process.exit(1);
  }

  const startTime = performance.now();
  try {
    const index = await compileBaseToHTML({ configPath });
    const elapsedMs = (performance.now() - startTime).toFixed(0);
    const partialCount = new Set(Object.values(index.partials)).size;
    const noteCount = Object.keys(index.byNote).length;

    console.log(
      `[obsidian-base-to-html-partial] Compiled ${partialCount} unique HTML partial(s) across ${noteCount} note(s) in ${elapsedMs}ms.`
    );
    printMemoryStats("Final Memory");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    printMemoryStats("Crash Memory");
    process.exit(1);
  }
}

main();
