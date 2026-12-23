import * as fs from "fs";
import * as path from "path";

import { ContinueError, ContinueErrorReason } from "core/util/errors.js";

import { env } from "../env.js";

const MAX_SYMLINK_DEPTH = 40;

/**
 * Resolve every existing symlink component in a path, even when the final
 * target (or some of its parent directories) does not exist yet.
 */
function resolvePathFollowingSymlinks(targetPath: string, depth = 0): string {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new ContinueError(
      ContinueErrorReason.PathResolutionFailed,
      `Too many symbolic links while resolving ${targetPath}`,
    );
  }

  const absolutePath = path.resolve(targetPath);
  const root = path.parse(absolutePath).root;
  const segments = absolutePath.slice(root.length).split(path.sep);
  let current = root;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (!segment) {
      continue;
    }

    const candidate = path.join(current, segment);
    let stats: fs.Stats | null = null;
    try {
      stats = fs.lstatSync(candidate);
    } catch {
      stats = null;
    }

    if (stats?.isSymbolicLink()) {
      const linkTarget = fs.readlinkSync(candidate);
      const resolvedLink = path.resolve(current, linkTarget);
      const remainingSegments = segments.slice(i + 1);
      const nextPath =
        remainingSegments.length > 0
          ? path.join(resolvedLink, ...remainingSegments)
          : resolvedLink;
      return resolvePathFollowingSymlinks(nextPath, depth + 1);
    }

    current = candidate;
  }

  return canonicalizeExistingPathCase(current);
}

/**
 * Canonicalize the casing and symlinks of the deepest existing ancestor so
 * containment checks also work on case-insensitive filesystems.
 */
function canonicalizeExistingPathCase(targetPath: string): string {
  let current = path.resolve(targetPath);
  const missingSegments: string[] = [];
  while (true) {
    try {
      const resolved = fs.realpathSync.native(current);
      return path.join(resolved, ...missingSegments.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return path.resolve(targetPath);
      }
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

function isPathInsideDirectory(candidate: string, directory: string): boolean {
  const relative = path.relative(directory, candidate);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

/**
 * Throw when a tool target is the Continue home directory or any path inside
 * it, including paths that reach it through symlinks.
 */
export function assertPathOutsideContinueHome(filePath: string): void {
  const continueHome = path.resolve(env.continueHome);
  const absoluteTarget = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(process.cwd(), filePath);

  if (isPathInsideDirectory(absoluteTarget, continueHome)) {
    throw new ContinueError(
      ContinueErrorReason.FileIsSecurityConcern,
      `Refusing to access the Continue configuration directory: ${filePath}`,
    );
  }

  const resolvedContinueHome = resolvePathFollowingSymlinks(continueHome);
  const resolvedTarget = resolvePathFollowingSymlinks(absoluteTarget);
  if (isPathInsideDirectory(resolvedTarget, resolvedContinueHome)) {
    throw new ContinueError(
      ContinueErrorReason.FileIsSecurityConcern,
      `Refusing to access the Continue configuration directory: ${filePath}`,
    );
  }
}
