<script lang="ts">
  // One provider's credentials (Phase 6C): "Sign in with browser" where the provider allows it, otherwise the steps to
  // create an API key on the provider's page, then the paste field (KeyField) and Sign out.
  import KeyField from "./KeyField.svelte";
  import Icon from "./Icon.svelte";
  import { keys } from "../lib/aiclient.svelte";
  import { authFor } from "../lib/oauth";
  import { cancelSignIn, forgetMark, isSignedIn, signIn, signInWithBrowser, signOut } from "../lib/oauthrun.svelte";
  import { openUrl } from "../lib/backend";
  import { settings, toast } from "../lib/state.svelte";

  /** `provider` is the id in `PROVIDER_AUTH` ("openrouter", "anthropic", "deepl", …), `name` the credential name. `compact` leaves out the key-page steps (the setup has its own button). */
  let { provider, name, label, title, onTest, testLabel, onSaved, scope = "", compact = false }: { provider: string; name: string; label: string; title: string; onTest?: () => Promise<string>; testLabel?: string; onSaved?: () => void; scope?: string; compact?: boolean } = $props();

  const auth = $derived(authFor(provider));
  const s = $derived(signIn[provider] ?? { phase: "idle", error: "" });
  const mark = $derived(settings.ai.signedIn[provider]);
  const signedIn = $derived(provider !== "deepl" && isSignedIn(provider));
  const open = (url: string) => openUrl(url).catch((e) => toast(String(e)));
</script>

<div class="stack provkey" data-provider={provider} data-signin={signedIn ? (mark?.reauth ? "again" : "yes") : "no"}>
  {#if auth.kind === "pkce"}
    <div class="flex">
      {#if s.phase !== "idle"}
        <span class="grow" id="signin-state-{scope}{provider}" role="status"><span class="spinner" aria-hidden="true"></span> Waiting for you in the browser… finish the sign-in there, then come back.</span>
        <button class="outline" id="signin-cancel-{scope}{provider}" onclick={() => cancelSignIn(provider)}>Cancel</button>
      {:else if signedIn && mark?.reauth}
        <span class="grow warn" id="signin-state-{scope}{provider}">Your sign-in to {title} ended.</span>
        <button class="primary" id="signin-{scope}{provider}" onclick={() => signInWithBrowser(provider)}><Icon name="globe" size={14} />Sign in again</button>
        <button class="outline" id="signout-{scope}{provider}" onclick={() => signOut(provider)}>Sign out</button>
      {:else if signedIn}
        <span class="grow ok" id="signin-state-{scope}{provider}">Signed in to {title} ✓</span>
        <button class="outline" id="signout-{scope}{provider}" onclick={() => signOut(provider)}>Sign out</button>
      {:else}
        <button class="primary" id="signin-{scope}{provider}" onclick={() => signInWithBrowser(provider)}><Icon name="globe" size={14} />Sign in with browser</button>
        <small class="grow">Opens {title} in your default browser. Kit never sees your password.</small>
      {/if}
    </div>
    {#if s.error}<small class="err" id="signin-error-{scope}{provider}" role="alert">{s.error}</small>{/if}
    {#if signedIn}
      <small>Sign out removes the key from this PC. {title} cannot revoke it from outside: to disable it for good, delete it on <button class="link" id="keys-page-{scope}{provider}" onclick={() => auth.keyPage && open(auth.keyPage)}>its key page</button>.</small>
    {/if}
  {:else if !compact && auth.keyPage}
    <ol class="steps" id="keysteps-{scope}{provider}">
      <li>Create a key on {title}'s page</li>
      <li>Copy it</li>
      <li>Paste it below{onTest ? " and press Test" : ""}</li>
    </ol>
    <div class="flex">
      <button class="outline" id="open-keypage-{scope}{provider}" data-href={auth.keyPage} onclick={() => open(auth.keyPage!)}><Icon name="globe" size={14} />Open API key page</button>
    </div>
  {/if}
  {#if auth.note && !compact}<small id="signin-note-{scope}{provider}">{auth.note}</small>{/if}
  <KeyField {scope} {name} label={auth.kind === "pkce" ? `${label} (or paste a key)` : label} {onTest} {testLabel} onSaved={() => { forgetMark(provider); onSaved?.(); }} onRemoved={() => forgetMark(provider)} />
</div>

<style>
  .ok {
    color: var(--mint);
  }
  .err {
    color: var(--rose);
  }
  .warn {
    color: var(--amber, var(--rose));
  }
  .steps {
    margin: 0;
    padding-left: 1.3em;
    font-size: 0.9em;
    color: var(--text-dim, inherit);
  }
  .link {
    all: unset;
    cursor: pointer;
    text-decoration: underline;
    color: var(--accent, inherit);
  }
  .spinner {
    display: inline-block;
    width: 0.8em;
    height: 0.8em;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: spin 0.9s linear infinite;
    vertical-align: -1px;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
