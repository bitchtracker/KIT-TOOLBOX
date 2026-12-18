# Kit · Windows desktop design notes

## Interaction model

Operate, not browse for its own sake. Keep categories available while a job runs. The directory uses two columns of ruled rows rather than separate cards. The first 18 video tools fit at 1280 × 800. The list toggle aligns descriptions in a single column of rows. Counts, favorites and recents come from the same 102-entry catalog. Change `brand` at the start of the script to rename the application.

## Tokens

The opening `:root` is the implementation source. Values below are CSS pixels at 100% scaling.

| Role | Variables and values |
| --- | --- |
| Surfaces | `--bar` #0e0e0f, `--base` #101011, `--rail` #141415, `--panel` #19191b |
| Interaction | `--hover` #212123, `--active` #29292b; `--line` #28282a separates content, `--edge` #373739 defines controls |
| Text | `--heading` #c5c3be, `--ink` #dad9d6, `--muted` #a19f9c, `--quiet` #969594. Quiet on active: 4.86:1. |
| Accent | `--accent` mint #a9d4b8. Alternatives: sand #dfbd8d, sky #9cc8df, rose #e3a9a2, lime #c5d58b. Only one active. Reserve for primary action, focus, progress and enabled switches. |
| Spacing | `--xs` 4, `--s` 8, `--m` 12, `--l` 16, `--xl` 24; `--gutter` 22–48, 20 at narrow widths |
| Shape | `--r` 6 for controls, `--lg` 10 for panels, `--pill` 99 for switches. One-pixel borders. Shadows only on floating UI. |
| Type | `--micro` 11 tracked capitals, `--sm` 13, `--body` 14, `--label` 15, `--title` 25. Regular copy, medium controls, semibold headings, bold Start. |
| Motion | `--fast` 140ms for color and progress. Reduced motion removes transitions. |

Hanken Grotesk kept small descriptions open without widening the tool names. Onest and Instrument Sans were the closest alternatives in the six-face comparison. Use tabular numerals for time, sizes and progress. Consolas is reserved for JSON. The preview has one Google Fonts link and falls back to Segoe UI offline. Bundle the chosen font in the desktop build.

## Layout and components

- Shell: 42px title bar, Jobs indicator, caption buttons. Sidebar clamps to 192–246px. Settings stays at its foot. The main pane owns scrolling; the search and output bars stay available.
- Directory: 44px search field, count, layout switch, group label, tool action and independent star. Compact rows are 59px with 36px navigation; Comfortable uses 77/41. At heights up to 700px, reduce outer spacing and use 32/35px navigation. Target minimum 960 × 640.
- Command palette: Ctrl+K focuses the global search overlay. Type a subsequence, move with arrows, Enter opens, Escape dismisses. Inline search filters the selected category. Drop files or use Browse files to see suggestions.
- File tool: back, title and star; wide drop target and removable rows beside a 254–330px options panel. Segmented quality, native select, switch and derived estimate. A fixed footer pairs destination with Start (Ctrl+Enter). Try Use sample files → Start → Jobs. Cancel keeps the queue; New job clears it.
- URL tool: paste or fetch, inspect a sample thumbnail and title, choose quality and format. Audio only swaps in audio formats.
- Text tool: equal input and read-only output panes, explicit actions, one-based error coordinates and Copy. JSON operations run locally using browser JSON semantics.
- Jobs: title-bar drawer links back to a running tool or opens a finished result preview. Navigation does not cancel jobs.
- Settings: parent folder dialog, completion switch, five swatches, density control, tool dependencies and disabled AI section.

## Prototype boundary

Three interactive tool screens; other entries preview their purpose and link to the working examples. Session state resets on reload. Sample favorites, recents, media, sizes, versions, detection and the dated path are fixtures. Video processing, URL retrieval, updates, Explorer and Windows caption actions are simulated. No source files are modified. In Tauri, replace these with native window commands, validated file compatibility, local date and download path resolution, worker events, and explicit filesystem permissions.
