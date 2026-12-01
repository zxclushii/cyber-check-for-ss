/**
 * Paths brought to one form so two spellings of a place compare equal:
 * forward slashes, `.` and `..` resolved and, for a Windows project, one
 * drive spelling (`C:\x`, `/c/x`, `/mnt/c/x` alike) in lower case, since
 * NTFS ignores case.
 */

/** Whether a path is spelled the Windows way: `C:\…` or `\\server\…`. */
export function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]{2}[^\\/]/.test(path);
}

/**
 * Resolves `path` against `base`, a place this function returned, into an
 * absolute place. Undefined where the path cannot be pinned down: relative
 * with no base, or relative to a drive's own current folder (`C:file`).
 */
export function toPlace(
  path: string,
  base: string | undefined,
  windows: boolean,
): string | undefined {
  let p = path.replace(/\\/g, "/");
  if (windows) {
    // \\?\C:\x and \\.\C:\x are C:\x.
    p = p.replace(/^\/\/[?.]\//, "");
    // Git Bash's /c/x, Cygwin's /cygdrive/c/x and WSL's /mnt/c/x are C:\x.
    const mount = /^\/(?:cygdrive\/|mnt\/)?([A-Za-z])(?=\/|$)/.exec(p);
    if (mount) p = `${mount[1]}:/${p.slice(mount[0].length)}`;
    if (/^[A-Za-z]:(?!\/)/.test(p)) return undefined;
    // A PowerShell drive other than a disk (HKCU:, Env:, Cert:) is never inside a folder.
    if (/^[A-Za-z][\w-]+:/.test(p)) return p.toLowerCase();
  }
  const absolute = p.startsWith("/") || (windows && /^[A-Za-z]:\//.test(p));
  if (!absolute) {
    if (base === undefined) return undefined;
    p = `${base}/${p}`;
  }
  return normalize(p, windows);
}

/** Whether `place` lies within the folder `root`, the folder itself excluded. */
export function isInside(place: string, root: string): boolean {
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return place.length > prefix.length && place.startsWith(prefix);
}

function normalize(path: string, windows: boolean): string {
  const head =
    /^[A-Za-z]:\//.exec(path)?.[0] ?? (path.startsWith("//") ? "//" : "/");
  const segments: string[] = [];
  for (const segment of path.slice(head.length).split("/")) {
    if (segment === "..") segments.pop();
    else if (segment !== "" && segment !== ".") segments.push(segment);
  }
  const place = head + segments.join("/");
  return windows ? place.toLowerCase() : place;
}
