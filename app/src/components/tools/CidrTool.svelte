<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText, saveAndShow } from "../../lib/toolkit";
  import { parseCidr, netInfo, splitByPrefix, splitIntoN, contains } from "../../lib/cidr";

  let input = $state("192.168.1.10/24");
  let splitMode = $state<"prefix" | "count">("prefix");
  let newPrefix = $state(26);
  let count = $state(4);
  let probe = $state("");

  const parsed = $derived(parseCidr(input));
  const info = $derived(parsed.ok ? netInfo(parsed.value) : null);
  const fmtBig = (n: bigint) => n.toLocaleString("en-US");

  const rows = $derived.by((): [string, string][] => {
    if (!info) return [];
    const r: [string, string][] = [
      ["CIDR", info.cidr],
      ["Address", info.address],
    ];
    if (info.expanded) r.push(["Expanded", info.expanded]);
    r.push(["Network", info.network]);
    if (info.broadcast) r.push(["Broadcast", info.broadcast]);
    else r.push(["Last address", info.lastAddress]);
    r.push(["Netmask", info.netmask], ["Wildcard", info.wildcard], ["First host", info.firstHost], ["Last host", info.lastHost]);
    r.push(["Addresses", fmtBig(info.total)], ["Usable hosts", fmtBig(info.usable)]);
    r.push(["Type", info.type]);
    if (info.ipClass) r.push(["Class", info.ipClass]);
    if (info.binary) r.push(["Binary address", info.binary.address], ["Binary netmask", info.binary.netmask], ["Binary network", info.binary.network]);
    return r;
  });

  const split = $derived.by(() => {
    if (!parsed.ok) return null;
    return splitMode === "prefix" ? splitByPrefix(parsed.value, Number(newPrefix)) : splitIntoN(parsed.value, Number(count));
  });
  const splitCsv = $derived(
    split?.ok ? ["subnet,network,first,last,broadcast", ...split.value.rows.map((r) => [r.cidr, r.network, r.first, r.last, r.broadcast ?? ""].join(","))].join("\r\n") : "",
  );
  const member = $derived(parsed.ok && probe.trim() ? contains(parsed.value, probe) : null);
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="field grow" style="max-width: 560px"><input id="cidr-input" class="mono" bind:value={input} placeholder="192.168.1.10/24, 10.0.0.1 255.255.0.0 or 2001:db8::/48" spellcheck="false" autocomplete="off" /></div>
    <div class="flex">
      <button disabled={!info} onclick={() => copyText(rows.map(([k, v]) => `${k}: ${v}`).join("\n"))}><Icon name="copy" />Copy</button>
    </div>
  </div>
  {#if !parsed.ok}<p class="err" id="cidr-error">✗ {parsed.error}</p>{/if}
  {#if info}
    <table class="data" id="cidr-output">
      <tbody>
        {#each rows as [k, v]}
          <tr><td style="width: 150px">{k}</td><td class="mono" data-row={k}>{v}</td><td style="width: 36px"><button class="icon" aria-label={`Copy ${k}`} onclick={() => copyText(v)}><Icon name="copy" /></button></td></tr>
        {/each}
      </tbody>
    </table>

    <div class="inline-opts">
      <label>Does <input id="cidr-probe" type="text" class="mono" bind:value={probe} placeholder={info.v === 4 ? "192.168.1.77" : "2001:db8::42"} spellcheck="false" /> belong to {info.cidr}?</label>
      {#if member}
        {#if !member.ok}<span class="err">✗ {member.error}</span>
        {:else if member.value}<b class="good" id="cidr-member">✓ Yes</b>
        {:else}<b class="warn" id="cidr-member">✗ No</b>{/if}
      {/if}
    </div>

    <h3>Split into subnets</h3>
    <div class="bar">
      <div class="flex">
        <div class="seg">
          <button class:on={splitMode === "prefix"} onclick={() => (splitMode = "prefix")}>By prefix</button>
          <button class:on={splitMode === "count"} onclick={() => (splitMode = "count")}>Into N</button>
        </div>
        <div class="inline-opts">
          {#if splitMode === "prefix"}
            <label>New prefix / <input id="cidr-newprefix" type="number" min={parsed.ok ? parsed.value.prefix : 0} max={info.v === 4 ? 32 : 128} bind:value={newPrefix} /></label>
          {:else}
            <label>Subnets <input id="cidr-count" type="number" min="1" bind:value={count} /></label>
          {/if}
          {#if split?.ok}<span id="cidr-split-info">{fmtBig(split.value.total)} subnets{split.value.total > 256n ? " · showing first 256" : ""}</span>{/if}
        </div>
      </div>
      <div class="flex">
        <button disabled={!splitCsv} onclick={() => copyText(splitCsv)}><Icon name="copy" />Copy</button>
        <button class="primary" disabled={!splitCsv} onclick={() => saveAndShow("subnets.csv", splitCsv)}>Save .csv</button>
      </div>
    </div>
    {#if split && !split.ok}<p class="err">✗ {split.error}</p>{/if}
    {#if split?.ok}
      <div class="tablewrap">
        <table class="data" id="cidr-subnets">
          <thead><tr><th>#</th><th>Subnet</th><th>First host</th><th>Last host</th>{#if info.v === 4}<th>Broadcast</th>{/if}</tr></thead>
          <tbody>
            {#each split.value.rows as r, i}
              <tr><td>{i + 1}</td><td class="mono">{r.cidr}</td><td class="mono">{r.first}</td><td class="mono">{r.last}</td>{#if info.v === 4}<td class="mono">{r.broadcast}</td>{/if}</tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/if}
</div>

<style>
  h3 { margin: var(--s) 0 0; font-size: var(--label); font-weight: 500; color: var(--heading); }
  .tablewrap { max-height: 420px; overflow: auto; flex: none; }
  .inline-opts input[type="text"].mono { width: 220px; }
</style>
