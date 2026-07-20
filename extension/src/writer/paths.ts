/**
 * Path resolution/safety for the filesystem writer. The plugin is the
 * sole author of `PullItem.path` (posix-style, already escaped per
 * docs/naming-convention.md — ADR-0012's "Path ownership": the writer
 * materializes paths, it does not re-derive names). This module only
 * turns that path into a real, verified-safe location under the
 * project root.
 */
import * as path from "node:path";

export class PathOutsideRootError extends Error {
  constructor(public readonly itemPath: string) {
    super(`path resolves outside project root: ${itemPath}`);
    this.name = "PathOutsideRootError";
  }
}

/**
 * Resolves a protocol item path against the project root and verifies
 * the result doesn't escape it. Defense-in-depth: docs/protocol-spec.md
 * scopes `PATH_OUTSIDE_ROOT` to push, but a malformed or buggy pull path
 * (e.g. containing `..`) is exactly as dangerous to write blindly —
 * reusing the existing code here rather than inventing a new one
 * (ADR-0014).
 */
export function resolveItemPath(rootDir: string, itemPath: string): string {
  const normalized = itemPath.split("/").join(path.sep);
  const abs = path.resolve(rootDir, normalized);
  const relative = path.relative(rootDir, abs);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new PathOutsideRootError(itemPath);
  }
  return abs;
}

/** Converts an absolute path back to a project-relative, posix-style path (for the manifest). */
export function toRelativePosix(rootDir: string, absPath: string): string {
  return path.relative(rootDir, absPath).split(path.sep).join("/");
}
