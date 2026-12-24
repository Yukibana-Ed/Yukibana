<script lang="ts">
  import { goto } from '$app/navigation';
  import { postAction } from '#lib/action.ts';
  import { GitHubState, openGitHubWindow } from '#lib/github/access.svelte.ts';
  import RepositoryChoice from '#lib/github/RepositoryChoice.svelte';
  import WaitForRepository from '#lib/github/WaitForRepository.svelte';
  import type { Pickable } from '#lib/github/types.ts';
  import { newRepositoryUrl, type NewRepository } from '#lib/templates.ts';
  import ProctoringChoice from '#lib/exams/ProctoringChoice.svelte';
  import ProjectDates from '#lib/ProjectDates.svelte';
  import Hint from '#lib/Hint.svelte';
  import type { ActionData, PageData } from './$types';

  /** New project: a title, a slug, a kind, and where its releases come from: a new repository made from a template, a
   *  repository that exists, or none for now (a token or the CLI, from the project page). GitHub is asked for nothing
   *  until a repository is wanted, and then only in a window beside this page, so nothing typed here is lost. */
  let { data, form }: { data: PageData; form: ActionData } = $props();
  const edition = $derived(data.edition);

  type Source = 'new' | 'existing' | 'none';
  // svelte-ignore state_referenced_locally
  let source = $state<Source>(data.github !== null ? 'new' : 'none');
  // svelte-ignore state_referenced_locally
  let title = $state(form?.title ?? '');
  // svelte-ignore state_referenced_locally
  let slug = $state(form?.slug ?? '');
  // svelte-ignore state_referenced_locally
  let slugTouched = $state(form?.slug !== undefined);
  // svelte-ignore state_referenced_locally
  let kind = $state(form?.kind ?? data.kinds[0]);
  // "This is an exam": the project is made an exam at once, its dates the exam's (#lib/server/exams `examFormOf`).
  let exam = $state(false);
  let existing = $state('');
  let plan = $state<NewRepository | null>(null);
  let failure = $state<string | null>(null);
  // The server's refusal of the last plain post, until the person tries something else.
  let refusalShown = $state(true);
  $effect(() => {
    if (form?.error) refusalShown = true;
  });
  let busy = $state(false);
  let waiting = $state<{ project: string; plan: NewRepository; url: string } | null>(null);

  const github = new GitHubState();
  // Only once a repository is wanted: a project with none asks nothing of GitHub, not even whether it is connected.
  let watching = $derived(data.github !== null && source !== 'none');
  $effect(() => {
    return watching ? github.watch() : undefined;
  });

  /** What a slug is: lowercase letters, digits and dashes, from the title until the person types one. */
  const slugOf = (t: string): string =>
    t
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64)
      .replace(/-+$/, '');
  $effect(() => {
    if (!slugTouched) slug = slugOf(title);
  });
  // A project made from a template is the template's kind; switching away keeps it chosen.
  $effect(() => {
    if (source === 'new' && plan !== null && plan.template.kind !== null) kind = plan.template.kind;
  });
  // The kind a recommended template fixes, or null where the person chooses it.
  const kindFixed = $derived(source === 'new' && plan !== null ? plan.template.kind : null);
  const account = $derived(waiting !== null && github.current?.connected ? github.current.accounts.find((a) => a.login === waiting?.plan.owner) : undefined);
  const ready = $derived(
    title.trim() !== '' && slug !== '' && !busy && waiting === null && (source === 'none' || (source === 'existing' ? existing !== '' : plan !== null)),
  );

  /** A new repository: GitHub's new-repository page opens in the window beside this one, filled in, from the click
   *  (the only moment browsers allow a window); the project is made meanwhile, and the page waits for the repository
   *  to appear, then links it. A project the edition refuses (a slug it has) stops here, with the window left open on
   *  the same repository: pressing Create again after fixing the slug waits for that one. */
  async function createWithNewRepository(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    if (plan === null) return;
    const chosen = plan;
    const url = newRepositoryUrl(chosen, title);
    failure = null;
    refusalShown = false;
    busy = true;
    openGitHubWindow(url);
    try {
      // Everything the form holds (the exam's fields among it), with what this page decided.
      const typed = Object.fromEntries([...new FormData(e.currentTarget as HTMLFormElement)].filter((f): f is [string, string] => typeof f[1] === 'string'));
      const answer = await postAction('?/create', { ...typed, title, slug, kind: chosen.template.kind ?? kind, answer: 'id' });
      const project = typeof answer['project'] === 'string' ? answer['project'] : null;
      if (project === null) throw new Error('the project was made, but its page did not say where');
      waiting = { project, plan: chosen, url };
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  async function found(repository: Pickable): Promise<void> {
    const w = waiting;
    if (w === null) return;
    const page = `/editions/${edition.edition_id}/projects/${w.project}`;
    try {
      await postAction(`${page}?tab=releases&/linkRepository`, { repository_id: repository.id });
      await goto(`${page}?tab=releases`);
    } catch (err) {
      waiting = null;
      failure = `The project was made, but linking ${repository.fullName} failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /** Stops waiting: the project is made, without a repository; its page links one later. */
  function cancel(): void {
    const w = waiting;
    waiting = null;
    if (w !== null) void goto(`/editions/${edition.edition_id}/projects/${w.project}?tab=releases`);
  }
</script>

<div class="head">
  <nav class="crumbs" aria-label="Breadcrumb">
    <a href="/">Courses</a>
    <a href="/editions/{edition.edition_id}">{edition.code} {edition.label}</a>
    <span>New project</span>
  </nav>
  <h1>New project</h1>
</div>

<section>
  <form method="POST" action="?/create" class="stack" onsubmit={(e) => source === 'new' && void createWithNewRepository(e)}>
    <label>Title <input class="yk-input" name="title" bind:value={title} required /></label>
    <label
      >Slug
      <!-- The dash is escaped: browsers compile `pattern` with the v flag, where a bare one is an error and the check is silently dropped. -->
      <input class="yk-input mono" name="slug" bind:value={slug} oninput={() => (slugTouched = true)} pattern="[a-z0-9][a-z0-9\-]*" placeholder="warmup" required spellcheck="false" />
    </label>
    {#if kindFixed !== null}
      <input type="hidden" name="kind" value={kindFixed} />
      <label>Kind <input class="yk-input" value={kindFixed} disabled /></label>
    {:else}
      <label>Kind
        <select class="yk-input" name="kind" bind:value={kind}>{#each data.kinds as k (k)}<option value={k}>{k}</option>{/each}</select>
      </label>
    {/if}

    {#if data.examsEnabled}
      <label class="row">
        <input class="yk-check" type="checkbox" name="exam" bind:checked={exam} />
        This is an exam
        <Hint label="an exam project">
          Students see an exam only as participants, once you mark it ready, and only between their own start and close. Every
          student of the edition starts as a participant; the project's Exam tab adjusts that, and marks it ready. Its dates are the project's, changed later on its Settings tab.
        </Hint>
      </label>
      {#if exam}
        <!-- The exam's dates are the project's, so they are the same fields as on its Settings tab. -->
        <ProjectDates required={['available_after', 'deadline']} />
        <p class="note">A close left empty is five minutes after the deadline: work sent between the two is marked late.</p>
        <ProctoringChoice offered={data.proctoring} />
      {/if}
    {/if}

    {#if data.github !== null}
      <div class="field">
        <span>Repository</span>
        <div class="yk-segmented" role="group" aria-label="Repository">
          <button type="button" aria-pressed={source === 'new'} onclick={() => ((source = 'new'), (refusalShown = false))}>New</button>
          <button type="button" aria-pressed={source === 'existing'} onclick={() => ((source = 'existing'), (refusalShown = false))}>Existing</button>
          <button type="button" aria-pressed={source === 'none'} onclick={() => ((source = 'none'), (refusalShown = false))}>None</button>
        </div>
      </div>
      {#if source !== 'none'}
        <RepositoryChoice {github} templates={data.github.templates} suggested={slug} install={data.github.install} mode={source} bind:existing bind:plan />
      {:else}
        <p class="note">Publish later from the project page, with a token or the CLI, or link a repository there.</p>
      {/if}
    {/if}

    {#if failure !== null}<p class="error">{failure}</p>{:else if form?.error && refusalShown}<p class="error">{form.error}</p>{/if}
    {#if waiting !== null}
      <WaitForRepository fullName="{waiting.plan.owner}/{waiting.plan.name}" url={waiting.url} {account} onfound={(r) => void found(r)} oncancel={cancel} />
    {:else}
      <button class="yk-btn yk-btn--primary" disabled={!ready}>
        {#if busy}<span class="yk-spinner" aria-hidden="true"></span>{/if}
        {source === 'new' ? 'Create project and repository' : 'Create project'}
      </button>
    {/if}
  </form>
  <p class="note">
    {exam ? 'An exam opens to its participants once you mark it ready, from its project’s Exam tab.' : 'A project starts as a draft: students see it once you set its dates on its page.'}
  </p>
</section>
