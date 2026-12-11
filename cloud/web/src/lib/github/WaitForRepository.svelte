<script lang="ts">
  import { onMount } from 'svelte';
  import { linkable, openGitHubWindow } from './access.svelte.ts';
  import type { Account, Pickable } from './types';
  /** Waits for a repository being created on GitHub, in the window beside this page, until the App shows it to the
   *  person; then `onfound`. Asks every two and a half seconds. Where the App sees only chosen repositories of the
   *  account (`account.all` false) GitHub cannot be told to add the new one through the App, so "Give access" opens
   *  the installation's settings, where the person adds it: that is a step of its own, shown as the action to take,
   *  and the page shows itself waiting only once the person has started it. `url` is GitHub's new-repository page, to
   *  open again. */
  let {
    fullName,
    url,
    account,
    onfound,
    oncancel,
  }: { fullName: string; url: string; account: Account | undefined; onfound: (repository: Pickable) => void; oncancel: () => void } = $props();

  /** Whether the App must be given access by hand: it sees only chosen repositories of the owner. */
  const chosenOnly = $derived(account !== undefined && !account.all);
  /** Whether "Give access" was pressed: from then on the page waits for the access. */
  let giving = $state(false);

  function giveAccess(e: MouseEvent): void {
    if (account === undefined) return;
    if (openGitHubWindow(account.settings) !== null) e.preventDefault();
    giving = true;
  }

  onMount(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (): Promise<void> => {
      const found = await linkable(fullName).catch(() => null);
      if (stopped) return;
      if (found !== null) onfound(found);
      else timer = setTimeout(() => void ask(), 2500);
    };
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });
</script>

<div class="wait" role="status" aria-live="polite">
  {#if chosenOnly && !giving}
    <span>After you create <code>{fullName}</code> on GitHub, grant the Yukibana Cloud app access to it</span>
  {:else}
    <span class="yk-spinner" aria-hidden="true"></span>
    <span>{#if chosenOnly}Waiting for access to <code>{fullName}</code>{:else}Waiting for <code>{fullName}</code> to be created on GitHub{/if}</span>
  {/if}
  <span class="grow"></span>
  {#if chosenOnly && account !== undefined}
    <a class="yk-btn {giving ? 'yk-btn--secondary' : 'yk-btn--primary'}" href={account.settings} target="_blank" rel="noreferrer" onclick={giveAccess}>Grant access</a>
  {/if}
  <a
    class="yk-btn yk-btn--secondary"
    href={url}
    target="_blank"
    rel="noreferrer"
    onclick={(e) => {
      if (openGitHubWindow(url) !== null) e.preventDefault();
    }}>Open GitHub</a
  >
  <button type="button" class="yk-btn yk-btn--ghost" onclick={oncancel}>Cancel</button>
</div>

<svelte:window onkeydown={(e) => e.key === 'Escape' && oncancel()} />

<style>
  .wait {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--yk-space-2, 8px);
    padding: var(--yk-space-3, 12px);
    border: 1px solid var(--yk-line);
    border-radius: var(--yk-radius-md);
    background: var(--yk-surface);
  }
  .grow {
    flex: 1;
  }
</style>
