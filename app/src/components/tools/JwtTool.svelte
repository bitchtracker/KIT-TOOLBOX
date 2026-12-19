<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";

  let token = $state("");
  let secret = $state("");
  let verify = $state<{ ok: boolean; msg: string } | null>(null);
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });

  const b64urlBytes = (s: string) => {
    const b = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
    return Uint8Array.from(b, (c) => c.charCodeAt(0));
  };
  const b64urlJson = (s: string) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

  const parsed = $derived.by(() => {
    const t = token.trim().replace(/^Bearer\s+/i, "");
    if (!t) return null;
    const parts = t.split(".");
    if (parts.length === 5) return { error: "This is an encrypted JWT (JWE). Its contents can't be read without the private key." };
    if (parts.length !== 3) return { error: "A JWT has three parts separated by dots." };
    try {
      return { header: b64urlJson(parts[0]), payload: b64urlJson(parts[1]), parts, raw: t };
    } catch {
      return { error: "The header or payload is not valid Base64URL-encoded JSON." };
    }
  });

  const TIME_CLAIMS: Record<string, string> = { exp: "Expires", iat: "Issued", nbf: "Not before", auth_time: "Authenticated" };
  const NAMES: Record<string, string> = { iss: "Issuer", sub: "Subject", aud: "Audience", jti: "Token ID", scope: "Scope", azp: "Authorized party" };
  const rel = (sec: number) => {
    const d = Math.round(sec - now / 1000);
    const a = Math.abs(d);
    const u = a < 60 ? `${a} s` : a < 3600 ? `${Math.round(a / 60)} min` : a < 172800 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86400)} days`;
    return d >= 0 ? `in ${u}` : `${u} ago`;
  };
  const status = $derived.by(() => {
    const p = (parsed as any)?.payload;
    if (!p) return null;
    const t = now / 1000;
    if (typeof p.exp === "number" && p.exp < t) return { bad: true, text: `Expired ${rel(p.exp)}` };
    if (typeof p.nbf === "number" && p.nbf > t) return { bad: true, text: `Not valid yet (${rel(p.nbf)})` };
    if (typeof p.exp === "number") return { bad: false, text: `Valid, expires ${rel(p.exp)}` };
    return { bad: false, text: "No expiry set" };
  });

  let verifySeq = 0;
  $effect(() => {
    void token;
    void secret;
    verify = null;
    verifySeq++;
  });

  async function doVerify() {
    const p = parsed as any;
    if (!p?.header) return;
    // the token or key may change while the signature check is running: ignore a stale result then
    const my = ++verifySeq;
    const set = (r: { ok: boolean; msg: string }) => {
      if (my === verifySeq) verify = r;
    };
    const alg: string = p.header.alg ?? "";
    const data = new TextEncoder().encode(`${p.parts[0]}.${p.parts[1]}`);
    const sig = b64urlBytes(p.parts[2]);
    const hash = { "256": "SHA-256", "384": "SHA-384", "512": "SHA-512" }[alg.slice(2)] ?? "";
    try {
      let ok = false;
      if (/^HS/.test(alg)) {
        const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash }, false, ["verify"]);
        ok = await crypto.subtle.verify("HMAC", key, sig, data);
      } else if (/^(RS|PS|ES)/.test(alg)) {
        const pem = secret.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
        if (!pem) throw new Error("Paste the PEM public key (-----BEGIN PUBLIC KEY-----).");
        const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
        const algo: any = alg.startsWith("RS") ? { name: "RSASSA-PKCS1-v1_5", hash } : alg.startsWith("PS") ? { name: "RSA-PSS", hash } : { name: "ECDSA", namedCurve: { "256": "P-256", "384": "P-384", "512": "P-521" }[alg.slice(2)] };
        const key = await crypto.subtle.importKey("spki", der, algo, false, ["verify"]);
        const vp: any = alg.startsWith("PS") ? { name: "RSA-PSS", saltLength: Number(alg.slice(2)) / 8 } : alg.startsWith("ES") ? { name: "ECDSA", hash } : algo;
        ok = await crypto.subtle.verify(vp, key, sig, data);
      } else if (alg === "none") {
        set({ ok: false, msg: "alg is \"none\": the token is not signed at all." });
        return;
      } else throw new Error(`Algorithm ${alg} is not supported here.`);
      set(ok ? { ok: true, msg: `Signature verified (${alg}).` } : { ok: false, msg: `Signature does NOT match (${alg}).` });
    } catch (e: any) {
      set({ ok: false, msg: e?.message ?? String(e) });
    }
  }
  const pretty = (o: unknown) => JSON.stringify(o, null, 2);
</script>

<ToolHeader />
<div class="pad ttool">
  <textarea class="short" bind:value={token} spellcheck="false" placeholder="Paste a JWT (eyJhbGciOi…)"></textarea>
  {#if parsed && "error" in parsed}
    <p class="err">✗ {parsed.error}</p>
  {:else if parsed}
    {#if status}<p class={status.bad ? "err" : "good"} id="jwt-status">{status.bad ? "✗" : "✓"} {status.text}</p>{/if}
    <div class="panes" style="min-height: 0">
      <section class="col"><div class="between"><small>Header</small><button class="icon" aria-label="Copy header" onclick={() => copyText(pretty(parsed.header))}><Icon name="copy" /></button></div><div class="pre">{pretty(parsed.header)}</div></section>
      <section class="col"><div class="between"><small>Payload</small><button class="icon" aria-label="Copy payload" onclick={() => copyText(pretty(parsed.payload))}><Icon name="copy" /></button></div><div class="pre" id="jwt-payload">{pretty(parsed.payload)}</div></section>
    </div>
    <div class="panel">
      <h2>Claims</h2>
      {#each Object.entries(parsed.payload ?? {}) as [k, v]}
        <div class="line">
          <small style="width: 130px; flex: none">{TIME_CLAIMS[k] ?? NAMES[k] ?? k}</small>
          <span class="grow cut mono">{typeof v === "number" && k in TIME_CLAIMS ? `${new Date(v * 1000).toLocaleString()}  (${rel(v)})` : typeof v === "object" ? JSON.stringify(v) : String(v)}</span>
        </div>
      {/each}
    </div>
    <div class="panel">
      <h2>Check signature <small>&ensp;{parsed.header?.alg}</small></h2>
      <textarea class="short" bind:value={secret} spellcheck="false" placeholder={/^HS/.test(parsed.header?.alg ?? "") ? "Shared secret" : "Public key (PEM)"}></textarea>
      <div class="flex"><button id="jwt-verify" onclick={doVerify} disabled={!secret}>Verify</button>{#if verify}<span class={verify.ok ? "good" : "err"} id="jwt-verify-result">{verify.ok ? "✓" : "✗"} {verify.msg}</span>{/if}</div>
      <small>Checked locally; the token and key never leave this PC.</small>
    </div>
  {/if}
</div>
