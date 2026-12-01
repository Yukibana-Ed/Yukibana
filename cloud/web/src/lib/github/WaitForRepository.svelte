<script lang="ts">
  import { onMount } from 'svelte';
  import { linkable, openGitHubWindow } from './access.svelte.ts';
  import type { Account, Pickable } from './types';
  /** Waits for a repository being created on GitHub, in the window beside this page, until the App shows it to the
   *  person; then `onfound`. Asks every two and a half seconds. Where the App sees only chosen repositories of the
   *  account (`account.all` false) GitHub cannot be told to add the new one through the App, so "Give access" opens
   *  the installation's settings, where the person adds it. `url` is GitHub's new-repository page, to open again. */
  let {
    fullName,
    url,
    account,
    onfound,
    oncancel,
  }: { fullName: string; url: string; account: Account | undefined; onfound: (repository: Pickable) => void; oncancel: () => void } = $props();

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
  <span class="yk-spinner" aria-hidden="true"></span>
  <span>Waiting for <code>{fullName}</code> on GitHub</span>
  <span class="grow"></span>
  {#if account !== undefined && !account.all}
    <a
      class="yk-btn yk-btn--primary"
      href={account.settings}
      target="_blank"
      rel="noreferrer"
      onclick={(e) => {
        if (openGitHubWindow(account.settings) !== null) e.preventDefault();
      }}>Give access</a
    >
  {/if}
  <a
    class="yk-btn yk-btn--secondary"
    href={url}
    target="_blank"
    rel="noreferrer"
    onclick={(e) => {
      if (openGitHubWindow(url) !== null) e.preventDefault();
    }}>GitHub</a
  >
  <button type="button" class="yk-btn yk-btn--ghost" onclick={oncancel}>Cancel</button>
</div>
{#if account !== undefined && !account.all}
  <p class="note">The App sees only chosen repositories of {account.login}: once GitHub has made it, give the App access to the new one.</p>
{/if}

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
