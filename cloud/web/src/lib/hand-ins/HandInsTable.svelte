<script lang="ts">
  import { SvelteMap } from 'svelte/reactivity';
  import { when } from '../format';
  import { viewer } from '../viewer.svelte';
  import { search, subtitle, type Base, type HandIn, type Release, type StudentHandIns } from '../hand-ins';
  import type { SubmissionId } from '../ids';
  import { downloadAll as saveAll, downloadOne, findings, type ToAssemble } from './assembled';
  import { placeMenu } from '../popover';
  import { notify } from '../toast.svelte';
  import Chip from '../Chip.svelte';
  import Icon from '../Icon.svelte';
  import BaseNote from './BaseNote.svelte';
  import StandingChip from './StandingChip.svelte';

  /** The staff's submissions, on a project's Overview: one table row per student, with a
   *  search box over names, logins and addresses that forgives missing
   *  letters (#lib/hand-ins `search`). A student with several submissions
   *  has a dropdown in their row that picks which one the row shows; it
   *  starts on the newest, the one assessed. `releases` are the project's,
   *  newest first; `slug` is the project's.
   *
   *  Download assembles the submission in the browser, choosing the release
   *  as `yukibana download --assemble` does (./assembled), and says under
   *  the row what the assembly changed. The arrow beside it downloads the
   *  archive as sent. Download all does the same for every student's latest
   *  submission, whatever the search shows, into one archive.
   *
   *  `triggers` marks each submission with how it was sent (`auto` by the IDE at an exam's deadline, or `manual`), for
   *  an exam's Submissions tab. */
  let { lines, releases, slug, triggers = false }: { lines: readonly StudentHandIns[]; releases: readonly Release[]; slug: string; triggers?: boolean } = $props();
  const newest = $derived<Base | null>(releases[0] === undefined ? null : { ...releases[0], version: releases.length, latest: true });

  type Fetching = { readonly state: 'busy' } | { readonly state: 'done'; readonly findings: readonly string[] } | { readonly state: 'failed'; readonly why: string };
  // Each submission's assembly this visit, by id; absent for none yet.
  const assemblies = new SvelteMap<SubmissionId, Fetching>();
  const job = (l: StudentHandIns, s: HandIn): ToAssemble => ({
    submission: s.submissionId,
    recorded: s.base?.releaseId ?? null,
    submittedAt: s.submittedAt,
    key: l.key,
    name: l.name,
    githubLogin: l.githubLogin,
    email: l.email,
  });
  const settle = (o: Awaited<ReturnType<typeof downloadOne>>) =>
    assemblies.set(o.submission, o.ok ? { state: 'done', findings: findings(o.report, o.notes) } : { state: 'failed', why: o.why });

  // Download all: every student's latest submission, the one assessed.
  const everyone = $derived(newest === null ? [] : lines.flatMap((l) => (l.latest === null ? [] : [job(l, l.latest)])));
  type All = { readonly state: 'busy'; readonly done: number } | { readonly state: 'done'; readonly saved: number; readonly failed: readonly string[] };
  let all = $state<All | null>(null);
  async function downloadAll(): Promise<void> {
    all = { state: 'busy', done: 0 };
    for (const it of everyone) assemblies.set(it.submission, { state: 'busy' });
    const outcomes = await saveAll(slug, releases, everyone, (done) => (all = { state: 'busy', done }));
    for (const o of outcomes) settle(o);
    const saved = outcomes.filter((o) => o.ok).length;
    all = { state: 'done', saved, failed: outcomes.flatMap((o) => (o.ok ? [] : [o.name])) };
    // That it worked is a passing notice (the browser's own download says so too); who was left out stays on the
    // page, since it is a failure to act on.
    if (saved > 0) notify(`Saved ${saved} assembled submission${saved === 1 ? '' : 's'}.`);
  }

  // A row's menu is a popover (../popover): placed by its button when it
  // opens, and closed when the page scrolls, since it would not follow.
  $effect(() => {
    const close = () => document.querySelectorAll<HTMLElement>('.hand-ins .menu:popover-open').forEach((m) => m.hidePopover());
    window.addEventListener('scroll', close, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', close, { capture: true });
  });

  async function download(l: StudentHandIns, s: HandIn): Promise<void> {
    assemblies.set(s.submissionId, { state: 'busy' });
    settle(await downloadOne(slug, releases, job(l, s)));
  }

  // Which submission each row shows, by the line's key; absent for the newest.
  const picked = new SvelteMap<string, SubmissionId>();
  let query = $state('');
  const found = $derived(search(lines, query));
  const shown = (l: StudentHandIns) => l.submissions.find((s) => s.submissionId === picked.get(l.key)) ?? l.latest;
</script>

<div class="hand-ins">
  <div class="toolbar">
    <label class="sr-only" for="hand-ins-search">Find a student</label>
    <input class="yk-input" id="hand-ins-search" type="search" placeholder="Find a student by name or email" autocomplete="off" bind:value={query} />
    {#if everyone.length > 0}
      <button type="button" class="yk-btn yk-btn--primary" disabled={all?.state === 'busy'} onclick={downloadAll} title="Every student's latest submission, assembled with its release, in one archive">
        {#if all?.state === 'busy'}<span class="yk-spinner" aria-hidden="true"></span>Assembling {all.done} of {everyone.length}{:else}Download all ({everyone.length}){/if}
      </button>
    {/if}
  </div>
  {#if all?.state === 'done' && all.failed.length > 0}
    {#if all.saved > 0}
      <p class="error" role="alert">Left out {all.failed.join(', ')}, whose rows say why.</p>
    {:else}
      <p class="error" role="alert">Nothing could be assembled; each row says why.</p>
    {/if}
  {/if}
  <div class="scroll">
    <table class="yk-table">
      <thead>
        <tr><th>Student</th><th>Status</th><th>Submission</th><th>Built on</th><th></th></tr>
      </thead>
      <tbody>
        {#each found as l (l.key)}
          {@const s = shown(l)}
          <tr class:missing={s === null}>
            <td>
              <strong>{l.name}</strong>
              <div class="muted small">{subtitle(l)}</div>
            </td>
            <td><StandingChip standing={l.standing} /></td>
            <td>
              {#if s === null}
                <span class="muted">—</span>
              {:else if l.submissions.length > 1}
                <label class="sr-only" for="pick-{l.key}">Submission of {l.name}</label>
                <select class="yk-input" id="pick-{l.key}" value={s.submissionId} onchange={(e) => picked.set(l.key, e.currentTarget.value as SubmissionId)}>
                  {#each l.submissions as o, i (o.submissionId)}
                    <option value={o.submissionId}>#{l.submissions.length - i} · {when(o.submittedAt, viewer.zone)}{o.late ? ' · late' : ''}{triggers && o.trigger === 'auto' ? ' · auto' : ''}{i === 0 ? ' (latest)' : ''}</option>
                  {/each}
                </select>
              {:else}
                {when(s.submittedAt, viewer.zone)}
              {/if}
              {#if s !== null && s !== l.latest && s.late}<Chip tone="late">late</Chip>{/if}
              {#if s !== null && triggers}<Chip tone={s.trigger === 'auto' ? 'info' : 'plain'} title={s.trigger === 'auto' ? 'Sent by the IDE at the deadline' : 'Sent by the student'}>{s.trigger}</Chip>{/if}
            </td>
            <td>{#if s !== null && newest !== null}<BaseNote handIn={s} {newest} />{:else if s !== null}<span class="muted small">no release</span>{/if}</td>
            <td>
              {#if s !== null}
                {@const busy = assemblies.get(s.submissionId)?.state === 'busy'}
                {@const raw = `/api/submissions/${s.submissionId}`}
                <div class="actions">
                  {#if newest === null}
                    <a class="yk-btn yk-btn--secondary" href={raw} download>Download</a>
                  {:else}
                    <div class="split-button">
                      <button type="button" class="yk-btn yk-btn--secondary" disabled={busy} onclick={() => download(l, s)} title="With the release's read-only and hidden files, ready to grade">
                        {#if busy}<span class="yk-spinner" aria-hidden="true"></span>Assembling{:else}Download{/if}
                      </button>
                      <button type="button" class="yk-btn yk-btn--secondary menu-toggle" popovertarget="menu-{s.submissionId}" aria-label="More ways to download"><Icon name="chevron-down" /></button>
                      <div class="menu" id="menu-{s.submissionId}" popover ontoggle={(e) => placeMenu(e)}>
                        <a href={raw} download onclick={(e) => e.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()}>Download without assembly</a>
                      </div>
                    </div>
                  {/if}
                </div>
              {/if}
            </td>
          </tr>
          {#if s !== null}
            {@const a = assemblies.get(s.submissionId)}
            {#if a?.state === 'failed'}
              <tr class="assembly"><td colspan="5"><p class="error">{a.why}</p></td></tr>
            {:else if a?.state === 'done' && a.findings.length > 0}
              <tr class="assembly">
                <td colspan="5">
                  <ul class="note-strip" aria-label="What the assembly changed">
                    {#each a.findings as f (f)}<li>{f}</li>{/each}
                  </ul>
                </td>
              </tr>
            {/if}
          {/if}
        {:else}
          <tr><td colspan="5" class="muted">Nobody matches “{query}”.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
</div>
