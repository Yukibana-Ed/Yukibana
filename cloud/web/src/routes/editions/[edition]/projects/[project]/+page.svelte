<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import Tabs from '#lib/Tabs.svelte';
  import Chip from '#lib/Chip.svelte';
  import Confirm from '#lib/Confirm.svelte';
  import InlineEdit from '#lib/InlineEdit.svelte';
  import Empty from '#lib/Empty.svelte';
  import CodeBlock from '#lib/CodeBlock.svelte';
  import { day, kb, sameDay, timeOf, when, whenFull } from '#lib/format.ts';
  import { viewer } from '#lib/viewer.svelte.ts';
  import { local } from '#lib/wall-time.ts';
  import { ideUrl } from '#lib/ide.ts';
  import { newRepositoryUrl, type NewRepository } from '#lib/templates.ts';
  import { postAction } from '#lib/action.ts';
  import { GitHubState, openGitHubWindow } from '#lib/github/access.svelte.ts';
  import RepositoryChoice from '#lib/github/RepositoryChoice.svelte';
  import WaitForRepository from '#lib/github/WaitForRepository.svelte';
  import type { Pickable } from '#lib/github/types.ts';
  import { hold, live, refresh } from '#lib/live.svelte.ts';
  import { actionIn, tabOf, type Tab } from '#lib/tabs.ts';
  import { handInsOf } from '#lib/hand-ins.ts';
  import HandInsTable from '#lib/hand-ins/HandInsTable.svelte';
  import ExamStatusChip from '#lib/exams/ExamStatusChip.svelte';
  import ExamActions from '#lib/exams/ExamActions.svelte';
  import ReadyBanner from '#lib/exams/ReadyBanner.svelte';
  import ExamParticipants from '#lib/exams/ExamParticipants.svelte';
  import ParticipantsSummary from '#lib/exams/ParticipantsSummary.svelte';
  import Proctoring from '#lib/exams/Proctoring.svelte';
  import ProctoringChoice from '#lib/exams/ProctoringChoice.svelte';
  import Hint from '#lib/Hint.svelte';
  import ProjectDates from '#lib/ProjectDates.svelte';
  import { examStatusOf, statusLine } from '#lib/exam-times.ts';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();
  const p = $derived(data.project);
  // Without a starter there is nothing to start from, so nothing to submit:
  // the page leaves submissions out until one is released. Submissions that
  // exist anyway (sent through the API before any release) stay visible.
  const submissions = $derived(p.ready || data.submissions.length > 0);
  // Submissions are on the Overview, under the dates, not a tab of their own: they are what the page is opened for.
  const tabs = $derived<Tab[]>(data.staff
    ? [
        { id: 'overview', label: 'Overview' },
        // Releases and every way of publishing one, tokens among them: a token is one way to publish, not a place of its own.
        { id: 'releases', label: 'Releases', count: data.releases.length },
        // The project's exam (docs/exams/design.md): at most one, whose dates are the project's. Only once it is one:
        // making it one is on Settings, beside the dates it takes.
        ...(data.exam !== null ? [{ id: 'exam', label: 'Exam' }] : []),
        ...(data.project.can_edit ? [{ id: 'settings', label: 'Settings' }] : []),
      ]
    : [{ id: 'overview', label: 'Overview' }]);
  const tab = $derived(tabOf(page.url, tabs));
  const times = $derived([
    ['available_after', 'Opens', p.available_after],
    ['deadline', 'Deadline', p.deadline],
    ['closes_at', 'Closes', p.closes_at],
  ] as const);
  // A student's own times in their exam (start shift and extra time included), while it is upcoming or running for
  // them; the project's dates are someone else's. The page shows these instead, wherever it shows the dates to them:
  // the start and their deadline, two cards with the day said once above them when both fall on it (a sitting is a
  // day and its hours), and the close only in a quiet line under them, a margin for a slow upload rather than a
  // second deadline to plan for.
  const mine = $derived(data.myExam);
  const myTimes = $derived.by(() => {
    if (mine === null) return null;
    const start = new Date(mine.start);
    const deadline = new Date(mine.deadline);
    const oneDay = sameDay(start, deadline, viewer.zone);
    return { start, deadline, closesAt: new Date(mine.closesAt), oneDay, shown: (d: Date) => (oneDay ? timeOf(d, viewer.zone) : when(d, viewer.zone)) };
  });
  const deadline = $derived(mine === null ? p.deadline : new Date(mine.deadline));
  const pastDeadline = $derived(deadline !== null && new Date(deadline).getTime() <= Date.now());
  // The exam, for staff while exams are on; null when the project is no exam. Its dates are the project's, and once it
  // is closed they say when it ran and no longer change (the database refuses), so the page offers no way to.
  const x = $derived(data.exam);
  const examClosed = $derived(x !== null && x.closed_at !== null);
  const datesEditable = $derived(p.can_edit && !examClosed);
  // Staff see one line per student, including those who sent nothing.
  const lines = $derived(handInsOf(data.students, data.submissions));
  const handedIn = $derived(lines.filter((l) => l.latest !== null).length);
  const late = $derived(lines.filter((l) => l.standing === 'late').length);

  // What the Settings form would post, from the project as it is on screen now, with `change` instead: an inline edit
  // (#lib/InlineEdit) changes one value and posts the rest as they are. A time nobody changed goes with its instant, so
  // it is kept to the second whatever zone it is read in (#lib/wall-time).
  const updateFields = (change: Readonly<Record<string, string>>): Record<string, string> => {
    const fields: Record<string, string> = { title: p.title, zone: viewer.zone };
    for (const [name, , at] of times) {
      fields[name] = local(at, viewer.zone);
      fields[`${name}_was`] = at === null ? '' : new Date(at).toISOString();
    }
    return { ...fields, ...change };
  };

  // The settings form follows the project live until somebody types in it.
  // From then on changes from others are held back, so the form is never
  // rewritten under the cursor, and the page says that it is out of date;
  // saving replaces their change, discarding loads it.
  let editing = $state(false);
  // Tabs are links within one page, so the page survives switching tabs but
  // the form does not: edits left behind on another tab are gone, and must
  // not go on holding the page back.
  $effect(() => {
    if (tab !== 'settings') editing = false;
  });
  $effect(() => (editing ? hold() : undefined));
  // Saving is a plain form post: the page stays on screen until the answer
  // arrives, and the save's own broadcast usually arrives first. It is news
  // about our change, not somebody else's, so while a save is on its way the
  // page does not say it is out of date. It used to, and every save flashed
  // the warning before "Saved.".
  let saving = $state(false);
  // The Save button says it worked, for two seconds, instead of a line above the form.
  let saved = $state(false);
  $effect(() => {
    if (form?.ok !== true) return;
    saved = true;
    const shown = setTimeout(() => (saved = false), 2000);
    return () => clearTimeout(shown);
  });
  // The clock the exam's status is read against: every 15 seconds on a page left open, and whenever the page reloads.
  let now = $state(new Date());
  $effect(() => {
    void data;
    now = new Date();
    const tick = setInterval(() => (now = new Date()), 15_000);
    return () => clearInterval(tick);
  });
  // The status reads the first participant's start and the last one's close, start shifts and extra time included.
  const clock = $derived(x === null ? null : { readyAt: x.ready_at, closedAt: x.closed_at, start: x.first_start, deadline: x.deadline, lastClosesAt: x.last_closes_at });
  const examStatus = $derived(clock === null ? null : examStatusOf(clock, now));
  const included = $derived(data.examStudents.filter((s) => s.included));
  // The Exam tab's two views: the exam itself, or every student with what they sit (`?tab=exam&view=participants`).
  const examView = $derived(page.url.searchParams.get('view') === 'participants' ? 'participants' : 'exam');
  const auto = $derived(data.submissions.filter((s) => s.trigger === 'auto').length);

  function discard(): void {
    editing = false;
    refresh();
  }

  // The Repository section (Releases tab), present only where the GitHub App is configured.
  const gh = $derived(data.github);
  // Whether to show the picker: an owner whose project has no link, or who asked to change it.
  const choosing = $derived(gh !== null && data.owner && (gh.link === null || gh.relink));
  // The command that publishes this project from a checkout.
  const cli = $derived(`$ yukibana publish --project ${p.project_id}`);
  // The person's GitHub, asked only while an owner is choosing a repository (#lib/github/access.svelte.ts).
  const github = new GitHubState();
  $effect(() => {
    return choosing ? github.watch() : undefined;
  });
  let repositoryMode = $state<'new' | 'existing'>('existing');
  let existing = $state('');
  let plan = $state<NewRepository | null>(null);
  let linkFailure = $state<string | null>(null);
  let waiting = $state<{ plan: NewRepository; url: string } | null>(null);
  const waitingAccount = $derived(waiting !== null && github.current?.connected ? github.current.accounts.find((a) => a.login === waiting?.plan.owner) : undefined);
  /** A new repository for this project: GitHub's new-repository page opens beside this one, filled in, and the page
   *  links the repository once the App sees it. */
  function createRepository(e: SubmitEvent): void {
    if (repositoryMode !== 'new') return;
    e.preventDefault();
    if (plan === null) return;
    const url = newRepositoryUrl(plan, p.title);
    openGitHubWindow(url);
    linkFailure = null;
    waiting = { plan, url };
  }
  async function linkFound(r: Pickable): Promise<void> {
    waiting = null;
    try {
      await postAction(actionIn('releases', 'linkRepository'), { repository_id: r.id });
      await goto('?tab=releases#repository', { invalidateAll: true });
    } catch (err) {
      linkFailure = `Linking ${r.fullName} failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  // The ways this person may publish, the recommended first. A link needs the GitHub App, a token an owner, the CLI
  // someone who may edit the edition's projects.
  const methods = $derived([
    ...(gh !== null ? [{ id: 'github', title: 'GitHub repository', blurb: 'Link the repository; its GitHub Actions workflow publishes with no secret to store.' }] : []),
    ...(data.owner ? [{ id: 'token', title: 'Project token', blurb: 'Store a token as a secret in any CI, GitHub Actions included.' }] : []),
    ...(p.can_edit ? [{ id: 'cli', title: 'CLI', blurb: 'Publish from a checkout on your computer, signed in as staff.' }] : []),
  ]);
  // Which card the choice starts on: what the address asks (`?method=token`), so a link can open a choice and a token
  // form's answer comes back to the token panel; else the first. A token just made is on the token panel whatever the
  // address says, since its secret is shown there once.
  const method = $derived.by(() => {
    const asked = form?.token ? 'token' : page.url.searchParams.get('method');
    return methods.find((m) => m.id === asked)?.id ?? methods[0]?.id ?? '';
  });
  // A form on the token panel posts to an address that comes back to it (#lib/tabs `actionIn`, with `method`).
  const inMethod = (m: string, action: string): string => `?tab=releases&method=${m}&/${action}`;
  // The workflow for publishing with a token from GitHub Actions; `${{ }}` built here, not in the markup.
  const tokenWorkflow = $derived(`name: Publish to Yukibana
on:
  push:
    tags: ['*']
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Yukibana-Ed/Yukibana/action@main
        with:
          url: ${data.origin}
          project: \${{ vars.YUKIBANA_PROJECT }}
          token: \${{ secrets.YUKIBANA_TOKEN }}
          label: \${{ github.ref_name }}`);
  // The workflow a linked repository needs, to paste into .github/workflows/. Built here rather than written in the
  // markup, where its `${{ }}` would be read as Svelte.
  const workflow = $derived(`name: Publish to Yukibana
on:
  push:
    tags: ['*']
permissions:
  contents: read
  id-token: write
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Yukibana-Ed/Yukibana/action@main
        with:
          url: ${data.origin}
          label: \${{ github.ref_name }}`);
</script>

<div class="head">
  <nav class="crumbs" aria-label="Breadcrumb">
    <a href="/">Courses</a>
    <a href="/editions/{p.edition_id}">{p.course_code} {p.edition_label}</a>
    <span>{p.title}</span>
  </nav>
  <h1>
    {#if p.can_edit}
      <InlineEdit label="title" value={p.title} required action={actionIn('overview', 'update')} fields={(title) => updateFields({ title })}>{p.title}</InlineEdit>
    {:else}{p.title}{/if}
  </h1>
  <p class="row">
    <Chip tone="info">{p.kind}</Chip>
    {#if data.staff && p.available_after === null}<Chip tone="draft">draft</Chip>{/if}
    {#if x !== null && examStatus !== null}<Chip tone="info">exam</Chip> <ExamStatusChip status={examStatus} />{:else if mine !== null}<Chip tone="info">exam</Chip>{/if}
    {#if p.archived_at !== null}<Chip tone="warn">archived</Chip>{/if}
    <!-- Not on an exam for staff: each student has their own deadline, and the exam's status chip says where it stands. -->
    {#if pastDeadline && x === null}<Chip tone="late">past the deadline</Chip>{/if}
  </p>
</div>

<Tabs {tabs} current={tab} />

{#if tab === 'overview'}
  {#if data.staff && p.archived_at !== null}
    <div class="archived-banner" role="status">
      <p>Archived {when(p.archived_at, viewer.zone)}. Restore it by {when(p.deleted_on, viewer.zone)}, or it is deleted permanently.</p>
      {#if p.can_edit}
        <form method="POST" action={actionIn('overview', 'archive')} class="inline">
          <input type="hidden" name="archived" value="false" />
          <button class="yk-btn yk-btn--secondary">Restore</button>
        </form>
      {/if}
    </div>
  {/if}
  {#if form?.submitted}
    <p class="ok">Submission received: {kb(form.submitted.byteSize)}, SHA-256 {form.submitted.sha256.slice(0, 16)}…</p>
  {/if}
  <section>
    <h2>
      Dates
      {#if x !== null}
        <Hint label="the exam's dates">
          These are the exam's dates. A student's start shift moves their whole window, and their extra time moves their
          deadline and close; each student's own times are on the Exam tab, under Participants.
        </Hint>
      {/if}
      {#if mine !== null}
        <Hint label="your times">Your own times for this exam, with any extra time you were given: from the start to your deadline. Work submitted after your deadline is marked late.</Hint>
      {/if}
    </h2>
    {#if myTimes !== null}
      {#if myTimes.oneDay}<h3>{day(myTimes.start, viewer.zone)}</h3>{/if}
      <div class="stats">
        {#each [['Starts', myTimes.start], ['Your deadline', myTimes.deadline]] as const as [label, at] (label)}
          <div>
            <strong title={whenFull(at, viewer.zone)}>{myTimes.shown(at)}</strong>
            <span>{label}</span>
          </div>
        {/each}
      </div>
      {#if myTimes.closesAt.getTime() > myTimes.deadline.getTime()}
        <p class="note" title={whenFull(myTimes.closesAt, viewer.zone)}>Late submissions may be considered until {when(myTimes.closesAt, viewer.zone)}.</p>
      {/if}
    {:else}
      <div class="stats">
        {#each times as [name, label, at] (name)}
          {@const shown = at === null && name === 'closes_at' ? 'Never' : when(at, viewer.zone)}
          <div>
            <strong title={at === null ? undefined : whenFull(at, viewer.zone)}>
              {#if datesEditable}
                <InlineEdit label={label.toLowerCase()} type="datetime-local" value={local(at, viewer.zone)} action={actionIn('overview', 'update')} fields={(typed) => updateFields({ [name]: typed })}>{shown}</InlineEdit>
              {:else}{shown}{/if}
            </strong>
            <span>{label}</span>
          </div>
        {/each}
      </div>
      {#if x !== null && examClosed}
        <p class="note">The exam is closed, so these dates no longer change.</p>
      {:else if submissions}
        <p class="note">Late submissions are accepted until the project closes.</p>
      {/if}
    {/if}
  </section>

  {#if data.staff && submissions}
    <section>
      <h2>
        Submissions <span class="count">{handedIn} of {lines.length} students{late > 0 ? ` · ${late} late` : ''}{x !== null && auto > 0 ? ` · ${auto} sent automatically` : ''}</span>
        {#if x !== null}<Hint label="these marks">“Late” is against each student's own deadline, start shift and extra time included. “auto” is what the IDE sent by itself at the deadline; “manual” is what the student sent.</Hint>{/if}
      </h2>
      {#if lines.length === 0}
        <Empty title="No students yet">Submissions appear here, one row per student, once students are enrolled.</Empty>
      {:else}
        <HandInsTable {lines} releases={data.allReleases} slug={p.slug} triggers={x !== null} />
      {/if}
    </section>
  {/if}

  <section>
    <h2>{data.staff ? 'Starter' : 'Work on it'}</h2>
    {#if p.ready}
      <p class="row">
        <a class="yk-btn yk-btn--primary" href={ideUrl(p.project_id)}>Open in Yukibana IDE</a>
        <a class="yk-btn yk-btn--secondary" href="/api/projects/{p.project_id}/starter">Download {p.slug}.tar.gz</a>
      </p>
      {#if !data.staff}<p class="note">The IDE opens the project, downloading it if needed. Without the IDE, download the starter and work in that folder.</p>{/if}
    {:else}
      <Empty title="Nothing released yet">{data.staff ? 'Publish a release from the project’s repository; the Releases tab says how.' : 'The starter appears here once the teacher releases it.'}</Empty>
    {/if}
  </section>

  {#if !data.staff && p.ready}
    <section id="submit">
      <h2>Submit your solution</h2>
      {#if p.can_submit}
        {#if pastDeadline}<p class="error">The deadline has passed: a submission now is recorded as late.</p>{/if}
        <form method="POST" action={actionIn('overview', 'submit')} enctype="multipart/form-data" class="stack">
          <label>Your solution as .tar.gz
            <input class="yk-input" type="file" name="archive" accept=".gz,.tgz,application/gzip" required />
          </label>
          <!-- Secondary: the IDE is the way in (Open in Yukibana IDE, above) and submits for the student; this is the by-hand way. -->
          <button class="yk-btn yk-btn--secondary">Submit</button>
        </form>
        <p class="note">
          You can submit as many times as you like. Every version is kept; the latest version is the one assessed.
          The IDE's submit button sends the right archive for you; to make one by hand, run <code>yukibana pack</code> in the project folder.
        </p>
      {:else}
        <Empty title="Not accepting submissions">This project is not accepting submissions from you now.</Empty>
      {/if}
    </section>
  {/if}

  {#if !data.staff && submissions}
    <section>
      <h2>My submissions</h2>
      {#if data.submissions.length === 0}
        <Empty title="No submissions yet">Every version you submit is listed here.</Empty>
      {:else}
        <div class="scroll">
          <table class="yk-table">
            <thead>
              <tr><th>Submitted</th><th>Size</th><th>SHA-256</th><th></th></tr>
            </thead>
            <tbody>
              {#each data.submissions as s (s.submissionId)}
                <tr>
                  <td>{when(s.submittedAt, viewer.zone)}{#if s.late} <Chip tone="late">late</Chip>{/if}</td>
                  <td>{kb(s.byteSize)}</td>
                  <td><code>{s.sha256.slice(0, 12)}</code></td>
                  <td><a href="/api/submissions/{s.submissionId}">Download</a></td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>
  {/if}
{:else if tab === 'releases'}
  {#if data.releases.length > 0}
    <section>
      <h2>Releases</h2>
      <div class="scroll">
        <table class="yk-table">
          <thead>
            <tr><th>Uploaded</th><th>Label</th><th>Commit</th><th>By</th><th>Starter</th><th>Teacher archive</th></tr>
          </thead>
          <tbody>
            {#each data.releases as r, i (r.release_id)}
              <tr>
                <td>{when(r.uploaded_at, viewer.zone)}{#if i === 0} <Chip tone="info">live</Chip>{/if}</td>
                <td>{r.label}</td>
                <!-- A release from a linked repository links its commit on GitHub: `published_from` is the repository's
                     owner/name as GitHub's token said it. The label is whatever the workflow passed, not surely a tag,
                     so only the commit is linked. -->
                <td>
                  {#if r.commit_sha === null}—{:else if r.published_from !== null}<a href="https://github.com/{r.published_from}/commit/{r.commit_sha}" target="_blank" rel="noreferrer"><code>{r.commit_sha.slice(0, 12)}</code></a>{:else}<code>{r.commit_sha.slice(0, 12)}</code>{/if}
                </td>
                <td>{r.uploader ?? ''}{#if r.via_token} <Chip>token</Chip>{/if}</td>
                <td><a href="/api/releases/{r.release_id}/starter">{kb(r.starter_size)}</a></td>
                <td><a href="/api/releases/{r.release_id}/teacher">{kb(r.teacher_size)}</a></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  {/if}

  <!-- How releases get here: a row of radio cards, one per way of publishing, which shows only the panel of the card
       chosen, by CSS (`:has`), so it works without JavaScript and nothing else is on screen. -->
  {#if p.can_edit || gh !== null}
    <section class="publishing">
      <h2>Publishing</h2>
      {#if data.releases.length === 0}
        <p class="note">
          No releases yet. A release is two archives built from the project's repository: the starter students get, and
          the whole project for staff.
        </p>
      {/if}

      <div class="panel" data-source="existing">
        <fieldset class="choices">
          <legend>Publish with</legend>
          {#each methods as m (m.id)}
            <label class="choice">
              <input type="radio" name="method" value={m.id} checked={method === m.id} />
              <b>{m.title}{#if m.id === 'github'} <Chip tone="info">recommended</Chip>{/if}</b>
              <span>{m.blurb}</span>
            </label>
          {/each}
        </fieldset>

        {#if gh !== null}
          <div class="panel" data-method="github" id="repository">
            {#if form?.linked}<p class="ok">Linked to {form.linked}. Push a tag there to publish a release.</p>{/if}
            {#if form?.unlinked}<p class="ok">Unlinked. Releases already published stay.</p>{/if}

            {#if gh.link !== null && !gh.relink}
              <div class="linked">
                <div>
                  <a href="https://github.com/{gh.link.repository}" target="_blank" rel="noreferrer"><code>{gh.link.repository}</code></a>
                  <p class="note">
                    Its GitHub Actions workflow publishes here. Linked{gh.link.linkedBy === null ? '' : ` by ${gh.link.linkedBy}`}, {when(gh.link.linkedAt, viewer.zone)}.
                    {#if gh.link.lastPublish === null}
                      Nothing published from it yet.
                    {:else}
                      Last published {when(gh.link.lastPublish.at, viewer.zone)}{gh.link.lastPublish.label === '' ? '' : ` as “${gh.link.lastPublish.label}”`}
                      from <code>{gh.link.lastPublish.from}</code>.
                    {/if}
                  </p>
                </div>
                {#if data.owner}
                  <div class="row">
                    <a class="yk-btn yk-btn--secondary" href="?tab=releases&relink#repository">Change</a>
                    <Confirm label="Unlink" title="Unlink {gh.link.repository}?" action={actionIn('releases', 'unlinkRepository')} fields={{}}>
                      The workflow in {gh.link.repository} stops publishing to this project. Releases already published stay.
                    </Confirm>
                  </div>
                {/if}
              </div>
              {#if !gh.link.ownerCurrent}
                <p class="error">
                  The person who linked this repository is no longer an owner of this edition, so it no longer publishes.
                  An owner must link it again.
                </p>
              {/if}
            {:else if !data.owner}
              <p class="note">No repository is linked. An owner of this edition who administers or maintains it on GitHub can link one.</p>
            {/if}

            {#if choosing}
              {#if gh.relink && gh.link !== null}
                <p>Choose the repository to link instead of <code>{gh.link.repository}</code>. <a href="?tab=releases#repository">Keep the current link</a></p>
              {:else}
                <p>
                  Link the repository and add the publishing workflow to it (a template already has it). The workflow proves
                  which repository it runs in with GitHub's own token, so there is no secret to store. Releases are
                  published from runs on a tag.
                </p>
              {/if}
              <form method="POST" action={actionIn('releases', 'linkRepository')} class="stack link" onsubmit={createRepository}>
                {#if gh.templates.length > 0}
                  <div class="yk-segmented" role="group" aria-label="Repository">
                    <button type="button" aria-pressed={repositoryMode === 'existing'} onclick={() => (repositoryMode = 'existing')}>Existing repository</button>
                    <button type="button" aria-pressed={repositoryMode === 'new'} onclick={() => (repositoryMode = 'new')}>New repository</button>
                  </div>
                {/if}
                <RepositoryChoice {github} templates={gh.templates.toSorted((a, b) => Number(b.kind === p.kind) - Number(a.kind === p.kind))} suggested={p.slug} install={gh.install} mode={repositoryMode} bind:existing bind:plan />
                {#if linkFailure !== null}<p class="error">{linkFailure}</p>{/if}
                {#if waiting !== null}
                  <WaitForRepository fullName="{waiting.plan.owner}/{waiting.plan.name}" url={waiting.url} account={waitingAccount} onfound={(r) => void linkFound(r)} oncancel={() => (waiting = null)} />
                {:else if github.current?.connected && github.current.failed === null}
                  <button class="yk-btn yk-btn--primary" disabled={repositoryMode === 'new' ? plan === null : existing === ''}>{repositoryMode === 'new' ? 'Create and link' : 'Link'}</button>
                {/if}
              </form>
            {/if}

            <div class="more">
              <details>
                <summary>Set up the workflow</summary>
                <div class="body">
                  <p class="note">
                    Put this in <code>.github/workflows/publish.yml</code> (a template already has it). It needs no secret
                    (<code>id-token: write</code> lets it prove where it runs) and publishes to every project linked to the
                    repository; to publish only to some, give the Action <code>projects:</code>, their ids separated by
                    commas. Anyone who can push a tag can publish; protect tags with a ruleset where your plan allows it.
                  </p>
                  <CodeBlock code={workflow} language="yaml" title=".github/workflows/publish.yml" />
                </div>
              </details>
            </div>
          </div>
        {/if}

        {#if data.owner}
          <div class="panel" data-method="token">
            <p>
              Make a token and store it as a secret in your CI. It publishes to this project and nothing else, from any
              branch or tag, and works in any CI, GitHub Actions included.
            </p>
            {#if form?.token}
              <p class="ok">Token “{form.token.label}” created. Copy it now; it is not shown again.</p>
              <CodeBlock code={form.token.secret} />
            {/if}
            <form method="POST" action={inMethod('token', 'createToken')} class="row pick">
              <label class="sr-only" for="token-label">Label</label>
              <input id="token-label" class="yk-input" name="label" placeholder="Label, like “gitlab ci”" />
              <button class="yk-btn yk-btn--primary">Create a token</button>
            </form>
            {#if data.tokens.length > 0}
              <div class="scroll">
                <table class="yk-table">
                  <thead><tr><th>Token</th><th>Created</th><th>Last used</th><th></th></tr></thead>
                  <tbody>
                    {#each data.tokens as t (t.token_id)}
                      <tr>
                        <td>{t.label}</td>
                        <td>{when(t.created_at, viewer.zone)}</td>
                        <td>{#if t.revoked_at}<Chip>revoked</Chip>{:else}{when(t.last_used_at, viewer.zone)}{/if}</td>
                        <td>
                          {#if !t.revoked_at}
                            <Confirm label="Revoke" title="Revoke “{t.label}”?" action={inMethod('token', 'revokeToken')} fields={{ token_id: t.token_id }}>
                              CI that publishes with this token stops working at once. A revoked token cannot be restored; make a new one instead.
                            </Confirm>
                          {/if}
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
            <div class="more">
              <details>
                <summary>Set up the workflow</summary>
                <div class="body">
                  <p class="note">
                    Store the token as the secret <code>YUKIBANA_TOKEN</code> and the project id as the variable
                    <code>YUKIBANA_PROJECT</code> (<code>{p.project_id}</code>). On GitHub Actions, this in
                    <code>.github/workflows/publish.yml</code> publishes every tag:
                  </p>
                  <CodeBlock code={tokenWorkflow} language="yaml" title=".github/workflows/publish.yml" />
                  <p class="note">
                    Another CI runs <code>yukibana publish</code> with <code>YUKIBANA_TOKEN</code>,
                    <code>YUKIBANA_PROJECT</code> and <code>YUKIBANA_URL</code> (<code>{data.origin}</code>) in its environment.
                  </p>
                </div>
              </details>
            </div>
          </div>
        {/if}

        {#if p.can_edit}
          <div class="panel" data-method="cli">
            <p>
              From a checkout of the project, logged in as staff, the CLI builds both archives and publishes them. There is
              no upload on this page: the release id has to travel inside the starter, and only the CLI puts it there.
            </p>
            <CodeBlock code={cli} language="shell" />
          </div>
        {/if}
      </div>
    </section>
  {/if}
{:else if tab === 'exam' && x !== null && clock !== null && examStatus !== null}
  {#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}
  {#if x.ready_at === null && !examClosed}
    <ReadyBanner title={p.title} start={x.first_start} release={p.newest_id === null ? null : (p.newest_label ?? '')} releasesHref="?tab=releases" {now} />
  {/if}

  {#if examView === 'participants'}
    <section>
      <p><a href="?tab=exam">← Exam</a></p>
      <h2>Participants <span class="count">{included.length} of {data.examStudents.length} students</span></h2>
      <ExamParticipants students={data.examStudents} closed={examClosed} />
    </section>
  {:else}
    <section>
      <h2>
        {statusLine(clock, now)}
        <Hint label="the exam's times">
          The exam runs on the project's dates, on the Overview. Students with a start shift or extra time have their
          own, under Participants{x.last_closes_at.getTime() > x.closes_at.getTime() ? `; the last one closes ${when(x.last_closes_at, viewer.zone)}` : ''}.
        </Hint>
      </h2>
      {#if x.release_id !== null}
        <p>
          Students get {x.release_label === '' || x.release_label === null ? 'an unlabelled release' : `release “${x.release_label}”`},
          locked in {when(x.ready_at, viewer.zone)}.
          <a href="/api/releases/{x.release_id}/starter">Starter</a> · <a href="/api/releases/{x.release_id}/teacher">Teacher archive</a>
        </p>
      {/if}
    </section>

    {#if data.proctoringConfigured && (x.telemetry || (x.ready_at === null && !examClosed))}
      <Proctoring
        on={x.telemetry}
        switchable={x.ready_at === null && !examClosed}
        state={data.proctoring?.state ?? 'waiting'}
        status={data.proctoring?.status ?? null}
        unreachable={data.proctoring?.unreachable ?? null}
      />
    {/if}

    {#if !examClosed}
      <section>
        <h2>Actions</h2>
        <ExamActions title={p.title} status={examStatus} />
      </section>
    {/if}

    <section>
      <h2>Participants</h2>
      <ParticipantsSummary students={data.examStudents} href="?tab=exam&view=participants" closed={examClosed} />
    </section>

    {#if x.ready_at === null}
      <section>
        <h2>Turn back into a project <Hint label="removing the exam">Only an exam that was never marked ready can be removed. Once ready, students may have downloaded it, so it is closed instead.</Hint></h2>
        <Confirm label="Remove the exam" title="Make “{p.title}” an ordinary project?" action={actionIn('exam', 'deleteExam')} fields={{}}>
          The exam settings and the list of participants are deleted. The project and its dates stay, and from then on
          every student of the edition sees it while it is open.
        </Confirm>
      </section>
    {/if}
  {/if}
{:else if tab === 'settings'}
  <section>
    <h2>Settings</h2>
    {#if editing && live.stale && !saving}
      <p class="error" role="alert">
        Somebody else changed this project while you were editing. Saving replaces their change.
        <button type="button" class="yk-btn yk-btn--secondary" onclick={discard}>Discard my edits and show theirs</button>
      </p>
    {/if}
    {#key p}
      <form method="POST" action={actionIn('settings', 'update')} class="stack" oninput={() => (editing = true)} onsubmit={() => (saving = true)}>
        <label>Title <input class="yk-input" name="title" value={p.title} required /></label>
        <ProjectDates dates={p} readonly={examClosed} required={x === null ? [] : ['available_after', 'deadline', 'closes_at']} />
        {#if x !== null}
          <p class="note">{examClosed ? 'These are the dates of a closed exam: they no longer change.' : 'These are the exam’s dates: all three are required, and changing them reaches the participants’ IDEs.'}</p>
        {/if}
        <button class="yk-btn yk-btn--primary" data-done={saved ? '' : undefined}>{saved ? '✓ Saved' : 'Save'}</button>
      </form>
    {/key}
    <p class="note">
      Without an opening date students cannot see the project at all. Between the deadline and the
      closing date, submissions are accepted and marked late; after closing, students no longer see
      the project. Without a closing date, late work is accepted indefinitely.
    </p>
  </section>

  {#if data.examsEnabled && x === null}
    <!-- Making it an exam takes the dates above as they are saved: there is nothing else to ask (auto-submit and the
         warnings are each person's IDE settings), so it is a button here rather than a form on a tab of its own. -->
    <section>
      <h2>
        Exam
        <Hint label="an exam">
          The project becomes an exam: its dates become the exam's, and every student of the edition starts as a
          participant. From then on students see it only as participants, once you mark it ready, and only between their own
          start and close. Students see it listed from the day before.
        </Hint>
      </h2>
      {#if p.archived_at !== null}
        <p class="note">This project is archived: restore it before making it an exam.</p>
      {:else if p.available_after === null || p.deadline === null}
        <p class="note">An exam needs an opening date and a deadline: set them above, save, then make it an exam.</p>
      {:else}
        <p class="note">
          It runs on the dates above, as saved{p.closes_at === null ? ', and closes five minutes after the deadline' : ''}.
          Its participants and actions are then on the Exam tab.
        </p>
        <form method="POST" action={actionIn('settings', 'makeExam')} class="stack">
          <input type="hidden" name="zone" value={viewer.zone} />
          {#each times as [name, , at] (name)}
            <input type="hidden" {name} value={local(at, viewer.zone)} />
            <input type="hidden" name="{name}_was" value={at === null ? '' : new Date(at).toISOString()} />
          {/each}
          <ProctoringChoice offered={data.proctoringConfigured} />
          <button class="yk-btn yk-btn--secondary" disabled={editing} title={editing ? 'Save or discard your edits first' : undefined}>Make this an exam</button>
        </form>
      {/if}
    </section>
  {/if}

  <section>
    <h2>{p.archived_at === null ? 'Archive' : 'Archived'}</h2>
    {#if p.archived_at === null}
      <p class="note">Students no longer see it. Restorable for 30 days, then deleted permanently with its submissions.</p>
      <form method="POST" action={actionIn('settings', 'archive')}>
        <input type="hidden" name="archived" value="true" />
        <button class="yk-btn yk-btn--secondary">Archive</button>
      </form>
    {:else}
      <p class="note">Restorable until {when(p.deleted_on, viewer.zone)}, then deleted permanently{p.submission_count === 0 ? '' : p.submission_count === 1 ? ' with its submission' : ` with its ${p.submission_count} submissions`}.</p>
      <div class="row">
        <form method="POST" action={actionIn('settings', 'archive')} class="inline">
          <input type="hidden" name="archived" value="false" />
          <button class="yk-btn yk-btn--secondary">Restore</button>
        </form>
        {#if p.may_delete}
          <Confirm label="Delete now" title="Delete “{p.title}” permanently?" action={actionIn('settings', 'delete')} fields={{}}>
            Its releases, tokens and {p.submission_count === 1 ? '1 submission' : `${p.submission_count} submissions`} are deleted with it. This cannot be undone. A linked GitHub repository is not touched.
          </Confirm>
        {/if}
      </div>
    {/if}
  </section>
{/if}
