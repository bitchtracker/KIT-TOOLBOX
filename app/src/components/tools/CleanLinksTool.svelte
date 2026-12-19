<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";

  let input = $state("");
  let unwrap = $state(true);
  let amazon = $state(true);

  // Query parameters that only exist for tracking (exact names or prefixes ending in *).
  const TRACKERS = [
    "utm_*", "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "twclid", "ttclid", "li_fat_id", "mc_cid", "mc_eid",
    "igshid", "igsh", "_hsenc", "_hsmi", "__hssc", "__hstc", "__hsfp", "hsCtaTracking", "mkt_tok", "oly_anon_id", "oly_enc_id", "vero_id", "vero_conv",
    "rb_clickid", "s_cid", "ref_src", "ref_url", "_openstat", "spm", "scm", "pvid", "algo_pvid", "algo_expid", "share_id", "srsltid", "ga_*", "pk_*", "piwik_*",
    "matomo_*", "mtm_*", "wt_mc", "cmpid", "ncid", "sr_share", "feature", "si", "pp", "trk", "trkCampaign", "sc_campaign", "sc_channel", "sc_content",
    "sc_medium", "sc_outcome", "sc_geo", "sc_country", "_ga", "_gl", "ref_", "pd_rd_*", "pf_rd_*", "content-id", "smid", "smtyp", "xtor", "at_medium", "at_campaign",
    "redirect_log_mongo_id", "redirect_mongo_id", "sb_referer_host", "ved", "ei", "usg", "sa", "source", "campaign", "cvid", "ocid", "form", "mibextid", "rdid", "share",
  ];
  // Only strip these on sites where they're known to be tracking, so real parameters elsewhere survive.
  const SITE_ONLY: Record<string, RegExp> = {
    si: /(youtube\.com|youtu\.be|spotify\.com)$/, pp: /youtube\.com$/, feature: /(youtube\.com|youtu\.be)$/, source: /(medium\.com|reddit\.com)$/,
    ved: /google\./, ei: /google\./, usg: /google\./, sa: /google\./, campaign: /./, form: /bing\.com$/, cvid: /bing\.com$/, ocid: /(msn\.com|microsoft\.com)$/,
    share: /reddit\.com$/, rdid: /facebook\.com$/, mibextid: /facebook\.com$/, smid: /nytimes\.com$/, smtyp: /nytimes\.com$/, cmpid: /./,
  };
  const isTracker = (k: string, host: string) =>
    TRACKERS.some((t) => (t.endsWith("*") ? k.toLowerCase().startsWith(t.slice(0, -1).toLowerCase()) : k === t)) && (!SITE_ONLY[k] || SITE_ONLY[k].test(host));

  // Redirect wrappers: host pattern → query key that holds the real URL.
  const WRAPPERS: [RegExp, RegExp, string][] = [
    [/(^|\.)google\.[a-z.]+$/, /^\/url$/, "q"], [/(^|\.)google\.[a-z.]+$/, /^\/url$/, "url"], [/^l\.facebook\.com$|^lm\.facebook\.com$/, /^\/l\.php$/, "u"],
    [/^l\.instagram\.com$/, /^\/$/, "u"], [/(^|\.)youtube\.com$/, /^\/redirect$/, "q"], [/safelinks\.protection\.outlook\.com$/, /./, "url"],
    [/^out\.reddit\.com$/, /./, "url"], [/^steamcommunity\.com$/, /^\/linkfilter\//, "url"], [/^www\.linkedin\.com$/, /^\/safety\/go$/, "url"],
    [/^slack-redir\.net$/, /^\/link$/, "url"], [/^(www\.)?bing\.com$/, /^\/ck\/a$/, "u"], [/^t\.umblr\.com$/, /^\/redirect$/, "z"], [/^href\.li$/, /./, ""],
    [/^disq\.us$/, /^\/url$/, "url"], [/^away\.vk\.com$/, /^\/away\.php$/, "to"], [/^www\.deviantart\.com$/, /^\/users\/outgoing$/, ""],
  ];

  function unwrapUrl(u: URL): URL | null {
    try {
      for (const [h, p, key] of WRAPPERS) {
        if (!h.test(u.hostname) || !p.test(u.pathname)) continue;
        let target = key ? u.searchParams.get(key) : decodeURIComponent(u.search.slice(1));
        if (u.hostname === "www.bing.com" && target?.startsWith("a1")) target = atob(target.slice(2).replace(/-/g, "+").replace(/_/g, "/"));
        if (target && /^https?:\/\//i.test(target)) return new URL(target);
      }
    } catch {
      // malformed percent-escapes, base64 or nested URL: leave the link as it is
    }
    return null;
  }

  function clean(raw: string): { out: string; removed: string[] } {
    let u: URL;
    try { u = new URL(raw); } catch { return { out: raw, removed: [] }; }
    try {
      const removed: string[] = [];
      for (let i = 0; unwrap && i < 3; i++) {
        const inner = unwrapUrl(u);
        if (!inner) break;
        removed.push(`redirect via ${u.hostname}`);
        u = inner;
      }
      for (const k of [...u.searchParams.keys()]) if (isTracker(k, u.hostname)) { u.searchParams.delete(k); removed.push(k); }
      if (amazon && /(^|\.)amazon\.[a-z.]+$/.test(u.hostname)) {
        const m = /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/.exec(u.pathname);
        if (m) { const before = u.pathname + u.search; u.pathname = `/dp/${m[1]}`; u.search = ""; if (before !== u.pathname) removed.push("amazon extras"); }
      }
      if (/^#(?:Echobox|xtor)=/.test(u.hash)) { removed.push(u.hash); u.hash = ""; }
      let out = u.toString();
      if (!u.search && out.endsWith("?")) out = out.slice(0, -1);
      return { out, removed };
    } catch {
      return { out: raw, removed: [] };
    }
  }

  const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]]+[^\s<>"'`)\].,;:!?]/gi;
  const results = $derived([...new Set(input.match(URL_RE) ?? [])].map((u) => ({ from: u, ...clean(u) })));
  const cleanedText = $derived(input.replace(URL_RE, (u) => clean(u).out));
  const changed = $derived(results.filter((r) => r.out !== r.from).length);
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="inline-opts">
      <label><input type="checkbox" bind:checked={unwrap} /> Unwrap redirect links (Google, Facebook, Outlook…)</label>
      <label><input type="checkbox" bind:checked={amazon} /> Shorten Amazon links</label>
    </div>
    <button disabled={!input} onclick={() => copyText(cleanedText, "Cleaned text copied")}><Icon name="copy" />Copy cleaned text</button>
  </div>
  <textarea id="cl-input" class="short" style="height: 150px" bind:value={input} spellcheck="false" placeholder="Paste links or any text containing links…"></textarea>
  {#if results.length}
    <h2>{results.length} link{results.length === 1 ? "" : "s"} <small>&ensp;{changed} cleaned</small></h2>
    {#each results as r}
      <div class="panel" style="gap: 4px">
        <div class="between"><span class="mono cut grow" data-clean>{r.out}</span><button class="icon" aria-label="Copy link" onclick={() => copyText(r.out)}><Icon name="copy" /></button></div>
        {#if r.removed.length}<small>Removed: {r.removed.join(", ")}</small>{:else}<small class="good">Already clean</small>{/if}
      </div>
    {/each}
  {/if}
  <small>Works offline. Short links (bit.ly, t.co) can't be expanded without visiting them.</small>
</div>
