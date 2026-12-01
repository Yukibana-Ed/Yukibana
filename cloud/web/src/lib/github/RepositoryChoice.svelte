<script lang="ts">
  import { openGitHubWindow, type GitHubState } from './access.svelte.ts';
  import ConnectGitHub from './ConnectGitHub.svelte';
  import { repositoryNameOf, type NewRepository, type Template } from '#lib/templates.ts';

  /** Where a project's releases come from on GitHub: a new repository made from a template, or one that exists. Asks
   *  for the GitHub connection only here, when a repository is wanted. The lists follow GitHub by themselves
   *  (`GitHubState.watch`): an account or a repository added in the GitHub window appears without a reload.
   *
   *  `mode` is which of the two is shown (the page offers the choice); `existing` the id of the repository picked (empty for none); `plan` the new repository as
   *  chosen, or null while one cannot be made (not connected, no account). `suggested` names a new repository until
   *  the person types a name of their own. `install` is the App's installation page. */
  let {
    github,
    templates,
    suggested,
    install,
    mode,
    existing = $bindable(),
    plan = $bindable(),
  }: {
    github: GitHubState;
    templates: readonly Template[];
    suggested: string;
    install: string;
    mode: 'new' | 'existing';
    existing: string;
    plan: NewRepository | null;
  } = $props();

  const access = $derived(github.current);
  const accounts = $derived(access?.connected ? access.accounts : []);
  const repositories = $derived(access?.connected ? access.repositories : []);

  let templateIndex = $state(0);
  let owner = $state('');
  let name = $state('');
  let named = $state(false);
  let isPrivate = $state(true);

  // The first account until the person chooses one, and the first repository: something is always chosen.
  $effect(() => {
    if (!accounts.some((a) => a.login === owner)) owner = accounts[0]?.login ?? '';
  });
  $effect(() => {
    if (!repositories.some((r) => r.id === existing)) existing = repositories[0]?.id ?? '';
  });
  $effect(() => {
    if (!named) name = repositoryNameOf(suggested);
  });
  $effect(() => {
    const template = templates[templateIndex];
    plan = template !== undefined && owner !== '' && name.trim() !== '' ? { template, owner, name: repositoryNameOf(name), private: isPrivate } : null;
  });

  /** Opens the App's installation page beside this one, and keeps the lists following GitHub while it is open. */
  function addOnGitHub(e: MouseEvent): void {
    if (openGitHubWindow(install) !== null) e.preventDefault();
    github.pollForAWhile();
  }
</script>

<div class="choice-box">
  {#if access === null}
    <span class="yk-spinner" role="status" aria-label="Asking GitHub"></span>
  {:else if !access.connected}
    <ConnectGitHub {github} />
  {:else if access.failed !== null}
    <p class="error">{access.failed}</p>
    <button type="button" class="yk-btn yk-btn--secondary" onclick={() => void github.reload()}>Try again</button>
  {:else}
    {#if mode === 'new'}
      {#if templates.length > 1}
        <fieldset class="templates">
          <legend class="sr-only">Template</legend>
          {#each templates as t, i (t.repository)}
            <label class="template">
              <input type="radio" name="template" value={i} bind:group={templateIndex} />
              <b>{t.name}</b>
              <span class="note">{t.description}</span>
            </label>
          {/each}
        </fieldset>
      {:else if templates[0] !== undefined}
        <p class="note"><b>{templates[0].name}</b>: {templates[0].description}</p>
      {/if}
      {#if accounts.length === 0}
        <p class="note">The Yukibana Cloud App is not installed on any account you can see.</p>
        <a class="yk-btn yk-btn--primary" href={install} target="_blank" rel="noreferrer" onclick={addOnGitHub}>Install the App</a>
      {:else}
        <div class="row">
          <label class="sr-only" for="new-owner">Owner</label>
          <select id="new-owner" class="yk-input owner" bind:value={owner}>
            {#each accounts as a (a.login)}<option value={a.login}>{a.login}</option>{/each}
          </select>
          <span class="slash">/</span>
          <label class="sr-only" for="new-name">Repository name</label>
          <input id="new-name" class="yk-input mono" bind:value={name} oninput={() => (named = true)} spellcheck="false" required />
          <div class="yk-segmented" role="group" aria-label="Visibility">
            <button type="button" aria-pressed={isPrivate} onclick={() => (isPrivate = true)}>Private</button>
            <button type="button" aria-pressed={!isPrivate} onclick={() => (isPrivate = false)}>Public</button>
          </div>
        </div>
        <p class="note">
          GitHub makes the repository in a window beside this one, from the template, with the publishing workflow in it.
          <a href={install} target="_blank" rel="noreferrer" onclick={addOnGitHub}>Another account</a>
        </p>
      {/if}
    {:else}
      {#if repositories.length > 0}
        <label class="sr-only" for="existing-repository">Repository</label>
        <select id="existing-repository" class="yk-input existing" name="repository_id" bind:value={existing} required>
          {#each repositories as r (r.id)}<option value={r.id}>{r.fullName}{r.private ? ' (private)' : ''}</option>{/each}
        </select>
      {:else}
        <p class="note">GitHub shows no repository you administer or maintain where the App is installed.</p>
      {/if}
      <p class="note">
        Not listed? <a href={install} target="_blank" rel="noreferrer" onclick={addOnGitHub}>Add repositories</a> to the App
        on GitHub; they appear here once added.{#if access.truncated} Not every repository is shown.{/if}
      </p>
    {/if}
  {/if}
  {#if github.error !== null}<p class="error">{github.error}</p>{/if}
</div>

<style>
  .choice-box {
    display: grid;
    gap: var(--yk-space-3, 12px);
    justify-items: start;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--yk-space-2, 8px);
  }
  .slash {
    color: var(--yk-soft);
  }
  .row > .yk-input {
    width: auto;
    min-width: 0;
    flex: 1 1 10rem;
  }
  .row > .owner {
    flex: 0 1 12rem;
  }
  .mono {
    font-family: var(--yk-font-family-mono);
  }
  .templates {
    display: grid;
    gap: var(--yk-space-2, 8px);
    border: 0;
    padding: 0;
    margin: 0;
  }
  .template {
    display: grid;
    grid-template-columns: auto 1fr;
    column-gap: var(--yk-space-2, 8px);
  }
  .template .note {
    grid-column: 2;
  }
  .existing {
    min-width: 18rem;
    max-width: 100%;
  }
</style>
