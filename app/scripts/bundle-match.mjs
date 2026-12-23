// Matches the file-name globs of `bundle.resources` in tauri.conf.json ("bin/ff*.exe": "bin/"): `*` is any run of characters
// within one path segment, everything else is literal. Shared by build-portable.mjs and its unit test.
export function globToRegExp(glob) {
  return new RegExp(`^${glob.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*/g, ".*")}$`);
}

/** True when `name` (a file name inside the pattern's folder) is matched by the file-name part of `pattern`. */
export function resourceMatches(pattern, name) {
  return globToRegExp(pattern.slice(pattern.lastIndexOf("/") + 1)).test(name);
}
