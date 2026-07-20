/**
 * Script-path helpers shared by the pull writer (baseline) and push
 * collector. Matches docs/naming-convention.md's three script suffixes
 * and the Walker's `init.<suffix>` form for scripts-with-children.
 */

const SCRIPT_SUFFIXES = [".server.lua", ".client.lua", ".lua"] as const;

/**
 * True for paths that represent script source files on disk.
 * Order matters: check `.server.lua` / `.client.lua` before bare `.lua`
 * so we don't mis-classify them (though endsWith(".lua") would still
 * match both — the explicit list keeps intent clear).
 */
export function isScriptFilePath(itemPath: string): boolean {
  // `.meta.json` ends with neither of the script suffixes.
  for (const suffix of SCRIPT_SUFFIXES) {
    if (itemPath.endsWith(suffix)) {
      return true;
    }
  }
  return false;
}
