<script lang="ts">
  // Settings → MCP server (Phase 6E): switch, status and clients, allowed folders, tool switches, safety, HTTP token, configs, log.
  import { invoke } from "@tauri-apps/api/core";
  import { open } from "@tauri-apps/plugin-dialog";
  import { CATEGORIES } from "../lib/types";
  import { applyMcp, clearLog, clientConfigs, exposableTools, httpConfig, mcp, mcpToken } from "../lib/mcp/runtime.svelte";
  import { MODERN_VERSION, LEGACY_VERSIONS } from "../lib/mcp/server";
  import { DEFAULT_HTTP_PORT } from "../lib/mcp/settings";
  import { saveSettings, settings, toast } from "../lib/state.svelte";
  import { clipboardCopySecret } from "../lib/system";

  const s = settings.mcp;
  const entries = $derived(exposableTools());
  const byCat = $derived(CATEGORIES.map((c) => ({ cat: c, items: entries.filter((e) => e.cat === c) })).filter((g) => g.items.length));
  const onCount = $derived(entries.filter((e) => !s.disabledTools.includes(e.id) && (s.allowOnline || e.net.network === "none")).length);
  const configs = $derived(clientConfigs(mcp.exe || "C:\\path\\to\\Kit\\bin\\kit-mcp.exe"));
  let token = $state("");
  let showToken = $state(false);
  let portDraft = $state(String(s.http.port));

  const persist = () => saveSettings();
  async function toggle(on: boolean) {
    s.enabled = on;
    persist();
    await applyMcp();
  }
  async function toggleHttp(on: boolean) {
    s.http.enabled = on;
    persist();
    if (on) token = await mcpToken(false).catch(() => "");
    await applyMcp();
  }
  async function setPort() {
    const n = Math.round(Number(portDraft));
    s.http.port = Number.isFinite(n) && n >= 1024 && n <= 65535 ? n : DEFAULT_HTTP_PORT;
    portDraft = String(s.http.port);
    persist();
    if (s.enabled && s.http.enabled) await applyMcp();
  }
  async function newToken() {
    token = await mcpToken(true);
    showToken = true;
    toast("New token created. Clients using the old one are locked out.");
  }
  $effect(() => {
    if (s.http.enabled && !token) void mcpToken(false).then((t) => (token = t)).catch(() => {});
  });
  async function addFolder() {
    const d = await open({ directory: true, multiple: false, title: "Folder agents may use" });
    if (typeof d !== "string") return;
    // Rust resolves the folder (links, case) and refuses drives, the user profile, application data, Windows folders and network paths
    let folder: string;
    try {
      folder = await invoke<string>("mcp_check_folder", { path: d });
    } catch (e) {
      toast(String(e));
      return;
    }
    if (!s.allowedFolders.some((x) => x.toLowerCase() === folder.toLowerCase())) {
      s.allowedFolders.push(folder);
      persist();
    }
    toast(`Agents may now use ${folder}`);
  }
  function removeFolder(f: string) {
    s.allowedFolders = s.allowedFolders.filter((x) => x !== f);
    persist();
  }
  function setTool(id: string, on: boolean) {
    s.disabledTools = on ? s.disabledTools.filter((x) => x !== id) : [...new Set([...s.disabledTools, id])];
    persist();
  }
  function num(key: "batchConfirm" | "maxJobs" | "maxFileMb", v: string, lo: number, hi: number) {
    const n = Math.round(Number(v));
    if (Number.isFinite(n)) s[key] = Math.min(hi, Math.max(lo, n));
    persist();
  }
  const copy = (text: string, what: string) => clipboardCopySecret(text).then(() => toast(`${what} copied`), () => toast("Could not copy"));
  const time = (t: number) => new Date(t).toLocaleTimeString();
  const recent = $derived([...mcp.log].reverse().slice(0, 100));
  const inputsOf = (a: unknown) => JSON.stringify(a ?? {}).slice(0, 160);
</script>

<section class="panel stack" id="settings-mcp">
  <div class="between">
    <h2>MCP server <small>for AI agents</small></h2>
    <button role="switch" id="mcp-enabled" aria-label="Let AI agents use Kit" aria-checked={s.enabled} class="switch" onclick={() => toggle(!s.enabled)}></button>
  </div>
  <small>Lets AI agents that speak the Model Context Protocol (Hermes Agent, Claude Desktop, Cursor, VS Code, …) use Kit's tools: “compress this video to 10 MB”, “merge these PDFs”. <b>Off by default.</b> Agents see only the folders and tools you allow below, results are always new files, and every call is logged. Protocol revisions served: {MODERN_VERSION} and {LEGACY_VERSIONS.join(", ")}.</small>
  <div class="line" id="mcp-status" data-running={mcp.running}>
    <span class="grow">Status</span>
    <small>{mcp.running ? `Listening${mcp.httpPort ? ` · HTTP on 127.0.0.1:${mcp.httpPort}` : ""}` : "Off"}</small>
  </div>
  {#each mcp.errors as e (e)}<small class="err" role="alert">{e}</small>{/each}

  {#if s.enabled}
    <h3>Connected clients</h3>
    {#if mcp.clients.length}
      <table class="data" id="mcp-clients">
        <thead><tr><th>Client</th><th>Via</th><th>Since</th><th>Calls</th></tr></thead>
        <tbody>
          {#each mcp.clients as c (c.conn)}
            <tr><td><b>{c.name}</b>{" "}{#if c.version} <small>{c.version}</small>{/if}{#if c.trusted} <small>always allowed while connected</small>{/if}</td><td>{c.transport === "stdio" ? "kit-mcp.exe" : "HTTP"}</td><td>{time(c.since)}</td><td>{c.calls}</td></tr>
          {/each}
        </tbody>
      </table>
    {:else}
      <small>No client is connected right now.</small>
    {/if}
  {/if}

  <h3>Allowed folders</h3>
  <small>Agents can only read from and write into these folders and Kit's output folder (<code>{settings.outputRoot || "Downloads\\Kit"}</code>). Nothing else on the PC, no network paths, no ways around it with <code>..</code> or links.</small>
  <div class="stack-s" id="mcp-folders">
    {#each s.allowedFolders as f (f)}
      <div class="between"><span class="cut">{f}</span><button class="outline" onclick={() => removeFolder(f)}>Remove</button></div>
    {:else}
      <small>No folder added yet: agents can only use Kit's output folder.</small>
    {/each}
  </div>
  <div><button class="outline" id="mcp-add-folder" onclick={addFolder}>Add folder…</button></div>

  <h3>Tools <small>{onCount} of {entries.length} available to agents</small></h3>
  <div class="between">
    <div class="grow">Allow online tools<br /><small>Tools that use the internet (downloads, web pages, translation, currency rates, cloud AI engines) stay off for agents until you allow them.</small></div>
    <button role="switch" id="mcp-online" aria-label="Allow online tools" aria-checked={s.allowOnline} class="switch" onclick={() => { s.allowOnline = !s.allowOnline; persist(); }}></button>
  </div>
  <small>Never offered to agents: everything in System (Keep Awake, Hosts and Environment editors, Ports &amp; Processes, Startup Items, Clipboard History, Windows Tweaks, …) and editors that need a person (screenshots and recorders, Sign/Organize/Redact PDF, batch rename, duplicate finder). Options that overwrite the original files are never offered. Tools with an editor-only screen (AI tools that run in their own window) are not exposed yet.</small>
  <details id="mcp-tools">
    <summary>Choose tools</summary>
    {#each byCat as g (g.cat)}
      <div class="stack-s group" data-cat={g.cat}>
        <b>{g.cat}</b>
        <div class="toolgrid">
          {#each g.items as e (e.id)}
            <label class="tool"><input type="checkbox" data-tool={e.id} checked={!s.disabledTools.includes(e.id)} onchange={(ev) => setTool(e.id, ev.currentTarget.checked)} />{e.name}{#if e.net.network !== "none"} <small class="net" title="Uses the internet">online</small>{/if}{#if e.kind === "headless"} <small class="net" title="Answers directly, no files">text</small>{/if}</label>
          {/each}
        </div>
      </div>
    {/each}
  </details>

  <h3>Safety</h3>
  <div class="between">
    <div class="grow">Ask before an agent runs something<br /><small>The first call of each client, and any call with more files than the limit below.</small></div>
    <button role="switch" id="mcp-confirm" aria-label="Ask before an agent runs something" aria-checked={s.confirm} class="switch" onclick={() => { s.confirm = !s.confirm; persist(); }}></button>
  </div>
  <div class="between"><label for="mcp-batch" class="grow">Ask again above this many files</label><div class="field"><input id="mcp-batch" type="number" min="1" max="1000" value={s.batchConfirm} onchange={(e) => num("batchConfirm", e.currentTarget.value, 1, 1000)} /></div></div>
  <div class="between"><label for="mcp-jobs" class="grow">Agent jobs at the same time</label><div class="field"><input id="mcp-jobs" type="number" min="1" max="8" value={s.maxJobs} onchange={(e) => num("maxJobs", e.currentTarget.value, 1, 8)} /></div></div>
  <div class="between"><label for="mcp-size" class="grow">Largest input file (MB)</label><div class="field"><input id="mcp-size" type="number" min="1" value={s.maxFileMb} onchange={(e) => num("maxFileMb", e.currentTarget.value, 1, 1_000_000)} /></div></div>

  <h3>Connect a client</h3>
  <small>Most clients start <code>kit-mcp.exe</code> themselves. It talks to the running Kit through a pipe that only your Windows user can open, and starts Kit (minimised) if it is not running. Paste one of these into the client's config:</small>
  {#each configs as c (c.id)}
    <div class="stack-s cfg" data-client={c.id}>
      <div class="between"><b>{c.name}</b><button class="outline" data-copy={c.id} onclick={() => copy(c.text, `${c.name} config`)}>Copy</button></div>
      <small>{c.where}</small>
      <pre class="code">{c.text}</pre>
    </div>
  {/each}

  <h3>Web address (optional)</h3>
  <div class="between">
    <div class="grow">HTTP endpoint on this PC only<br /><small>For clients that want a URL instead of a program. Listens on 127.0.0.1 only and needs the token.</small></div>
    <button role="switch" id="mcp-http" aria-label="HTTP endpoint" aria-checked={s.http.enabled} class="switch" onclick={() => toggleHttp(!s.http.enabled)}></button>
  </div>
  {#if s.http.enabled}
    <div class="between"><label for="mcp-port" class="grow">Port</label><div class="field"><input id="mcp-port" type="number" min="1024" max="65535" bind:value={portDraft} onchange={setPort} /></div></div>
    <div class="between">
      <div class="grow">Address<br /><code id="mcp-url">http://127.0.0.1:{s.http.port}/mcp</code></div>
      <button class="outline" onclick={() => copy(`http://127.0.0.1:${s.http.port}/mcp`, "Address")}>Copy</button>
    </div>
    <div class="between">
      <div class="grow">Token<br /><code id="mcp-token">{showToken ? token : "•".repeat(24)}</code></div>
      <div class="flex">
        <button class="outline" onclick={() => (showToken = !showToken)}>{showToken ? "Hide" : "Show"}</button>
        <button class="outline" id="mcp-token-copy" disabled={!token} onclick={() => copy(token, "Token")}>Copy</button>
        <button class="outline" id="mcp-token-new" onclick={newToken}>New token</button>
      </div>
    </div>
    <small>The token is kept in Windows Credential Manager. Clients send it as <code>Authorization: Bearer …</code>.</small>
    <div class="stack-s cfg">
      <div class="between"><b>Config for URL clients</b><button class="outline" id="mcp-http-copy" disabled={!token} onclick={() => copy(httpConfig(s.http.port, token), "HTTP config")}>Copy (contains the token)</button></div>
    </div>
  {/if}

  <h3>Log <small>{mcp.log.length} calls</small></h3>
  <div class="between"><small>Every call: who, which tool, inputs (passwords hidden), result.</small><button class="outline" id="mcp-log-clear" disabled={!mcp.log.length} onclick={clearLog}>Clear log</button></div>
  {#if recent.length}
    <div class="tablewrap"><table class="data" id="mcp-log">
      <thead><tr><th>Time</th><th>Client</th><th>Tool</th><th>Result</th><th>Inputs</th></tr></thead>
      <tbody>
        {#each recent as l (l.t + l.tool + l.client + l.ms)}
          <tr data-outcome={l.outcome}><td>{time(l.t)}</td><td>{l.client}</td><td>{l.tool}</td><td class:err={l.outcome === "error" || l.outcome === "refused" || l.outcome === "denied"} title={l.detail}>{l.outcome} <small>{l.ms} ms</small></td><td><small class="cut" title={inputsOf(l.args)}>{inputsOf(l.args)}</small></td></tr>
        {/each}
      </tbody>
    </table></div>
  {/if}
</section>

<style>
  .err {
    color: var(--rose);
  }
  .toolgrid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
    gap: 4px 12px;
  }
  .tool {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .net {
    color: var(--dim, inherit);
    border: 1px solid var(--line);
    border-radius: 999px;
    padding: 0 6px;
  }
  .group {
    margin-top: var(--m);
  }
  .code {
    margin: 0;
    padding: var(--s) var(--m);
    background: var(--base);
    border: 1px solid var(--line);
    border-radius: var(--r);
    overflow-x: auto;
    font-size: 0.85em;
    user-select: text;
  }
  .tablewrap {
    overflow-x: auto;
  }
  summary {
    cursor: pointer;
  }
</style>
