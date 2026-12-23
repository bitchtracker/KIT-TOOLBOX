/**
 * Files Windows would run (or hand to a script host) when "opened". Kit never launches these from a result list: the
 * Open button is replaced by "Show in folder". The backend (`open_path`) refuses the same types, so this is only the UI half.
 * Keep in sync with RUNNABLE_EXTENSIONS in src-tauri/src/lib.rs.
 */
const RUNNABLE = new Set([
  "exe", "com", "scr", "pif", "bat", "cmd", "ps1", "psm1", "psd1", "ps1xml", "vbs", "vbe", "js", "jse", "wsf", "wsh", "ws", "hta", "msi", "msp",
  "msc", "cpl", "lnk", "url", "scf", "reg", "inf", "jar", "dll", "sys", "gadget", "application", "appref-ms", "appx", "msix", "msixbundle",
  "appxbundle", "sct", "xnk", "mht", "mhtml", "chm", "settingcontent-ms", "rdp", "docm", "xlsm", "pptm",
]);

/** Whether opening this file name/path could run code (Windows ignores trailing dots and spaces in names). */
export function isRunnableFile(path: string): boolean {
  const name = (path.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/[. ]+$/, "");
  const dot = name.lastIndexOf(".");
  return dot >= 0 && RUNNABLE.has(name.slice(dot + 1));
}
