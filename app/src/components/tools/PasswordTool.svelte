<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText, randomInt } from "../../lib/toolkit";
  import WORDLIST from "../../assets/eff-wordlist.txt?raw";

  const WORDS = WORDLIST.split("\n").map((w) => w.trim()).filter(Boolean);
  let mode = $state<"password" | "passphrase" | "pin">("password");
  let length = $state(20);
  let upper = $state(true);
  let lower = $state(true);
  let digits = $state(true);
  let symbols = $state(true);
  let noAmbiguous = $state(false);
  let words = $state(5);
  let sep = $state("-");
  let capWords = $state(true);
  let addNumber = $state(true);
  let pinLen = $state(6);
  let howMany = $state(5);
  let seed = $state(0);

  const AMBIG = /[Il1O0o|`'";:,.]/g;
  const sets = $derived.by(() => {
    const s: string[] = [];
    const f = (x: string) => (noAmbiguous ? x.replace(AMBIG, "") : x);
    if (upper) s.push(f("ABCDEFGHIJKLMNOPQRSTUVWXYZ"));
    if (lower) s.push(f("abcdefghijklmnopqrstuvwxyz"));
    if (digits) s.push(f("0123456789"));
    if (symbols) s.push(f("!@#$%^&*()-_=+[]{};:,.?/~"));
    return s.filter(Boolean);
  });

  function makePassword(): string {
    const n = Math.max(4, Math.min(256, Math.floor(length)));
    const all = sets.join("");
    if (!all) return "";
    for (;;) {
      const chars = Array.from({ length: n }, () => all[randomInt(all.length)]);
      // make sure every chosen set appears at least once
      if (n < sets.length || sets.every((s) => chars.some((c) => s.includes(c)))) return chars.join("");
    }
  }
  function makePassphrase(): string {
    const n = Math.max(3, Math.min(20, Math.floor(words)));
    const ws = Array.from({ length: n }, () => {
      const w = WORDS[randomInt(WORDS.length)];
      return capWords ? w[0].toUpperCase() + w.slice(1) : w;
    });
    if (addNumber) {
      const i = randomInt(n);
      ws[i] += String(randomInt(10));
    }
    return ws.join(sep);
  }
  const makePin = () => Array.from({ length: Math.max(3, Math.min(32, Math.floor(pinLen))) }, () => String(randomInt(10))).join("");

  const bits = $derived(
    mode === "password"
      ? Math.floor(length) * Math.log2(Math.max(1, sets.join("").length))
      : mode === "passphrase"
        ? Math.floor(words) * Math.log2(WORDS.length) + (addNumber ? Math.log2(10 * Math.floor(words)) : 0)
        : Math.floor(pinLen) * Math.log2(10),
  );
  const strength = $derived(bits < 40 ? { t: "Weak", c: "err" } : bits < 64 ? { t: "Okay", c: "warn" } : bits < 90 ? { t: "Strong", c: "good" } : { t: "Very strong", c: "good" });
  // offline guessing at 10 billion guesses/second
  const crack = $derived.by(() => {
    const sec = 2 ** bits / 2 / 1e10;
    if (sec < 1) return "instantly";
    const units: [number, string][] = [[31557600e9, "billion years"], [31557600e6, "million years"], [31557600e3, "thousand years"], [31557600, "years"], [86400, "days"], [3600, "hours"], [60, "minutes"], [1, "seconds"]];
    const [d, u] = units.find(([x]) => sec >= x)!;
    const v = sec / d;
    return v > 1e6 ? "longer than the age of the universe" : `about ${v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString()} ${u}`;
  });
  const list = $derived.by(() => {
    void seed;
    const n = Math.max(1, Math.min(50, Math.floor(howMany)));
    const fn = mode === "password" ? makePassword : mode === "passphrase" ? makePassphrase : makePin;
    return Array.from({ length: n }, fn);
  });
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="seg">
      <button class:on={mode === "password"} onclick={() => (mode = "password")}>Password</button>
      <button class:on={mode === "passphrase"} onclick={() => (mode = "passphrase")}>Passphrase</button>
      <button class:on={mode === "pin"} onclick={() => (mode = "pin")}>PIN</button>
    </div>
    <div class="flex"><button onclick={() => seed++}>Regenerate</button><button onclick={() => copyText(list.join("\n"), "All copied")}><Icon name="copy" />Copy all</button></div>
  </div>
  <div class="inline-opts">
    {#if mode === "password"}
      <label>Length <input id="pw-length" type="number" min="4" max="256" bind:value={length} /></label>
      <label><input type="checkbox" bind:checked={upper} /> A–Z</label>
      <label><input type="checkbox" bind:checked={lower} /> a–z</label>
      <label><input type="checkbox" bind:checked={digits} /> 0–9</label>
      <label><input type="checkbox" bind:checked={symbols} /> !@#$</label>
      <label><input type="checkbox" bind:checked={noAmbiguous} /> No look-alikes (I l 1 O 0)</label>
    {:else if mode === "passphrase"}
      <label>Words <input type="number" min="3" max="20" bind:value={words} /></label>
      <label>Separator <input type="text" style="width: 50px" maxlength="3" bind:value={sep} /></label>
      <label><input type="checkbox" bind:checked={capWords} /> Capitalize</label>
      <label><input type="checkbox" bind:checked={addNumber} /> Add a digit</label>
    {:else}
      <label>Digits <input type="number" min="3" max="32" bind:value={pinLen} /></label>
    {/if}
    <label>How many <input type="number" min="1" max="50" bind:value={howMany} /></label>
  </div>
  {#if mode === "password" && !sets.length}<p class="err">✗ Pick at least one character type.</p>{/if}
  <p><span class={strength.c} id="pw-strength">{strength.t}</span> · {Math.round(bits)} bits · cracking would take {crack} <small>(offline, 10 billion guesses/s)</small></p>
  <div class="panel">
    {#each list as pw}
      <div class="line"><span class="grow mono cut" data-pw style="font-size: 15px">{pw}</span><button class="icon" aria-label="Copy password" onclick={() => copyText(pw, "Password copied")}><Icon name="copy" /></button></div>
    {/each}
  </div>
  <small>Generated on this PC with the system's secure random generator. Passphrases use the EFF long word list (7,776 words, © Electronic Frontier Foundation, CC BY 3.0 US).</small>
</div>
