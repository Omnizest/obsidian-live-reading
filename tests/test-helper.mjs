import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(__dirname, "..");

const require = createRequire(path.join(projectRoot, "package.json"));
const Module = require("node:module");
const esbuild = require("esbuild");
const cmState = require("@codemirror/state");

export const { EditorState, Transaction, StateEffect } = cmState;
export const scrollIntoViewEffect = StateEffect.define();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "live-reading-tests-"));

process.on("exit", () => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
});

let hookInstalled = false;
const moduleMocks = new Map();

function ensureRequireHook() {
  if (hookInstalled) return;
  hookInstalled = true;

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (moduleMocks.has(request)) {
      return moduleMocks.get(request);
    }
    if (request === "@codemirror/state") {
      return cmState;
    }
    return origLoad.call(this, request, parent, isMain);
  };
}

export function registerMock(specifier, exportsObj) {
  ensureRequireHook();
  moduleMocks.set(specifier, exportsObj);
}

/**
 * Compiles a TypeScript source entry in `src/` to a temporary CJS bundle and loads it
 * with externalized `@codemirror/*` and `obsidian` mocks.
 */
export async function loadSourceModule(relEntryPath) {
  ensureRequireHook();

  // Default @codemirror/view mock if not overridden.
  if (!moduleMocks.has("@codemirror/view")) {
    const noopFacet = { from: () => [], of: () => [] };
    moduleMocks.set("@codemirror/view", {
      EditorView: {
        editable: noopFacet,
        contentAttributes: noopFacet,
        editorAttributes: noopFacet,
        updateListener: noopFacet,
        scrollIntoView: (pos, opts) => scrollIntoViewEffect.of({ pos, opts }),
      },
    });
  }

  const outFile = path.join(
    tmpDir,
    relEntryPath.replace(/[^a-zA-Z0-9_-]/g, "_") + ".cjs"
  );

  await esbuild.build({
    entryPoints: [path.join(projectRoot, relEntryPath)],
    bundle: true,
    format: "cjs",
    platform: "node",
    external: ["obsidian", "@codemirror/state", "@codemirror/view"],
    outfile: outFile,
  });

  delete require.cache[require.resolve(outFile)];
  return require(outFile);
}
