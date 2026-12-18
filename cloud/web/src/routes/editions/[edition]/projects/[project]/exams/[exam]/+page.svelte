<script lang="ts">
  import { page } from '$app/state';
  import Tabs from '#lib/Tabs.svelte';
  import Chip from '#lib/Chip.svelte';
  import Confirm from '#lib/Confirm.svelte';
  import Empty from '#lib/Empty.svelte';
  import ExamFields from '#lib/exams/ExamFields.svelte';
  import ExamStatusChip from '#lib/exams/ExamStatusChip.svelte';
  import ExamActions from '#lib/exams/ExamActions.svelte';
  import ArmBanner from '#lib/exams/ArmBanner.svelte';
  import Hint from '#lib/Hint.svelte';
  import HandInsTable from '#lib/hand-ins/HandInsTable.svelte';
  import { when } from '#lib/format.ts';
  import { viewer } from '#lib/viewer.svelte.ts';
  import { hold, live, refresh } from '#lib/live.svelte.ts';
  import { actionIn, tabOf, type Tab } from '#lib/tabs.ts';
  import { handInsOf, type EnrolledStudent } from '#lib/hand-ins.ts';
  import { examStatusOf, minutesOf, statusLine } from '#lib/exam-times.ts';
  import { trustId, type UserId } from '#lib/ids.ts';
  import type { ActionData, PageData } from './$types';

  /** One exam of a project, for staff: its status and the buttons that change it (Overview), who sits it and with how
   *  much extra time (Participants), what they handed in (Submissions), and its dates and settings (Settings). */
  let { data, form }: { data: PageData; form: ActionData } = $props();
  const p = $derived(data.project);
  const x = $derived(data.exam);
  const included = $derived(data.students.filter((s) => s.included));
  const tabs = $derived<Tab[]>([
    { id: 'overview', label: 'Overview' },
    { id: 'participants', label: 'Participants', count: included.length },
    { id: 'submissions', label: 'Submissions', count: data.submissions.length },
    { id: 'settings', label: 'Settings' },
  ]);
  const tab = $derived(tabOf(page.url, tabs));
  const base = $derived(`/editions/${p.edition_id}/projects/${p.project_id}`);

  // The status follows the clock on a page left open: every 15 seconds, and whenever the page reloads.
  let now = $state(new Date());
  $effect(() => {
    void data;
    now = new Date();
    const tick = setInterval(() => (now = new Date()), 15_000);
    return () => clearInterval(tick);
  });
  const clock = $derived({ armedAt: x.armed_at, closedAt: x.closed_at, start: x.start, deadline: x.deadline, lastClosesAt: x.last_closes_at });
  const status = $derived(examStatusOf(clock, now));
  const closed = $derived(x.closed_at !== null);
  const armed = $derived(x.armed_at !== null);

  // Submissions: one line per participant, and one more for anybody who submitted in the exam and no longer sits it.
  const participants = $derived(
    included.map((s): EnrolledStudent => ({ email: s.email, userId: s.user_id === null ? null : trustId<UserId>(s.user_id), fullName: s.full_name, githubLogin: s.github_login })),
  );
  const lines = $derived(handInsOf(participants, data.submissions));
  const handedIn = $derived(lines.filter((l) => l.latest !== null).length);
  const late = $derived(lines.filter((l) => l.standing === 'late').length);
  const auto = $derived(data.submissions.filter((s) => s.trigger === 'auto').length);

  // The Settings form follows the exam live until somebody types in it, as the project's Settings form does.
  let editing = $state(false);
  $effect(() => {
    if (tab !== 'settings') editing = false;
  });
  $effect(() => (editing ? hold() : undefined));
  let saving = $state(false);
  let saved = $state(false);
  $effect(() => {
    void form;
    saving = false;
  });
  $effect(() => {
    if (form?.ok !== true) return;
    saved = true;
    const shown = setTimeout(() => (saved = false), 2000);
    return () => clearTimeout(shown);
  });
  function discard(): void {
    editing = false;
    refresh();
  }

  const minutes = (sec: number): string => (sec === 0 ? '' : String(Math.round(sec / 60)));
  /** Submits the form an input is in, for the controls that save as they change (a checkbox). */
  const submitOwn = (e: Event & { currentTarget: HTMLInputElement }) => (e.currentTarget.form as HTMLFormElement).requestSubmit();
</script>

<div class="head">
  <nav class="crumbs" aria-label="Breadcrumb">
    <a href="/">Courses</a>
    <a href="/editions/{p.edition_id}">{p.course_code} {p.edition_label}</a>
    <a href="{base}?tab=exams">{p.title}</a>
    <span>{x.title}</span>
  </nav>
  <h1>{x.title}</h1>
  <p class="row">
    <Chip tone="info">exam</Chip>
    <ExamStatusChip {status} />
    {#if p.archived_at !== null}<Chip tone="warn">project archived</Chip>{/if}
  </p>
</div>

{#if !armed && !closed}
  <ArmBanner title={x.title} start={x.start} release={p.newest_id === null ? null : (p.newest_label ?? '')} releasesHref="{base}?tab=releases" {now} />
{/if}

<Tabs {tabs} current={tab} />

{#if form?.error}<p class="error" role="alert">{form.error}</p>{/if}

{#if tab === 'overview'}
  <section>
    <h2>{statusLine(clock, now)}</h2>
    <div class="stats">
      <div><strong>{when(x.start, viewer.zone)}</strong><span>Start</span></div>
      <div>
        <strong>{when(x.deadline, viewer.zone)}</strong>
        <span>Deadline <Hint label="the deadline">Work submitted after it is marked late. Students with extra time have a later one, shown on the Participants tab.</Hint></span>
      </div>
      <div>
        <strong>{when(x.closes_at, viewer.zone)}</strong>
        <span>Closes <Hint label="the close">After it, submissions are refused. Extra time moves it too{x.last_closes_at.getTime() > x.closes_at.getTime() ? `: the last student's close is ${when(x.last_closes_at, viewer.zone)}` : ''}.</Hint></span>
      </div>
      <div><strong>{included.length}</strong><span>Participants</span></div>
    </div>
    <p class="row">
      <Chip tone={x.auto_submit ? 'info' : 'plain'}>{x.auto_submit ? 'auto-submit at the deadline' : 'no auto-submit'}</Chip>
      <Chip tone={x.warn_before.length > 0 ? 'info' : 'plain'}>{x.warn_before.length > 0 ? `warnings ${minutesOf(x.warn_before)} min before` : 'no warnings'}</Chip>
    </p>
  </section>

  <section>
    <h2>
      Release
      <Hint label="the release">The starter students download for this exam. Arming locks in the project's newest release; anything published afterwards is for the project, not this exam.</Hint>
    </h2>
    {#if x.release_id !== null}
      <p>
        <strong>{x.release_label === '' || x.release_label === null ? 'Unlabelled release' : x.release_label}</strong>, locked in {when(x.armed_at, viewer.zone)}.
        <a href="/api/releases/{x.release_id}/starter">Starter</a> · <a href="/api/releases/{x.release_id}/teacher">Teacher archive</a>
      </p>
    {:else if p.newest_id !== null}
      <p>Not locked in yet. Arming will use <strong>{p.newest_label === '' ? 'the newest release (unlabelled)' : p.newest_label}</strong>.</p>
    {:else}
      <p class="error">The project has no release yet. <a href="{base}?tab=releases">Publish one</a> before arming.</p>
    {/if}
  </section>

  {#if !closed}
    <section>
      <h2>Actions</h2>
      <ExamActions title={x.title} {status} />
    </section>
  {/if}
{:else if tab === 'participants'}
  <section>
    <h2>Participants <span class="count">{included.length} of {data.students.length} students</span></h2>
    {#if data.students.length === 0}
      <Empty title="No students yet">The edition's students appear here once they are enrolled.</Empty>
    {:else}
      <div class="scroll">
        <table class="yk-table">
          <thead>
            <tr>
              <th>
                Sits it
                <Hint label="sitting an exam">
                  Unticking removes the student, also during the exam: they can no longer download or submit, and what
                  they already sent stays. A student can sit only one exam of a project at a time, so one already in an
                  overlapping exam can't be added.
                </Hint>
              </th>
              <th>Student</th>
              <th>Extra time <Hint label="extra time">Added to this student's deadline and close, never to the start.</Hint></th>
              <th>Own deadline</th>
            </tr>
          </thead>
          <tbody>
            {#each data.students as s (s.email)}
              <tr>
                <td>
                  {#if s.user_id === null}
                    <span class="muted small">not logged in yet</span>
                  {:else}
                    <form method="POST" action={actionIn('participants', 'include')} class="inline">
                      <input type="hidden" name="user_id" value={s.user_id} />
                      <input type="hidden" name="included" value={s.included ? 'false' : 'true'} />
                      <input class="yk-check" type="checkbox" checked={s.included} disabled={closed} aria-label="{s.full_name ?? s.email} sits this exam" onchange={submitOwn} />
                    </form>
                  {/if}
                </td>
                <td>
                  <strong>{s.full_name ?? s.github_login ?? s.email}</strong>
                  <div class="muted small">{s.github_login ? `@${s.github_login}` : s.email}</div>
                </td>
                <td>
                  {#if s.included}
                    <form method="POST" action={actionIn('participants', 'extraTime')} class="row inline">
                      <input type="hidden" name="user_id" value={s.user_id} />
                      <label class="sr-only" for="extra-{s.email}">Extra minutes for {s.email}</label>
                      <input id="extra-{s.email}" class="yk-input" name="extra_minutes" type="number" min="0" step="1" value={minutes(s.extra_sec)} placeholder="0" disabled={closed} />
                      <span class="muted small">min</span>
                      {#if !closed}<button class="yk-btn yk-btn--secondary">Set</button>{/if}
                    </form>
                  {:else}<span class="muted">—</span>{/if}
                </td>
                <td class="nowrap">
                  {#if s.own_deadline !== null}
                    {when(s.own_deadline, viewer.zone)}
                    {#if s.extra_sec > 0}<div class="muted small">closes {when(s.own_closes_at, viewer.zone)}</div>{/if}
                  {:else}<span class="muted">—</span>{/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
{:else if tab === 'submissions'}
  <section>
    <h2>
      Submissions
      <span class="count">{handedIn} of {participants.length} participants{late > 0 ? ` · ${late} late` : ''}{auto > 0 ? ` · ${auto} sent automatically` : ''}</span>
      <Hint label="these marks">“Late” is against each student's own deadline, extra time included. “auto” is what the IDE sent by itself at the deadline; “manual” is what the student sent.</Hint>
    </h2>
    {#if lines.length === 0}
      <Empty title="No participants">Submissions appear here, one row per participant.</Empty>
    {:else}
      <HandInsTable {lines} releases={data.releases} slug={p.slug} triggers />
    {/if}
  </section>
{:else if tab === 'settings'}
  <section>
    <h2>Settings</h2>
    {#if closed}
      <p class="note">This exam is closed: it can no longer change.</p>
    {:else}
      {#if editing && live.stale && !saving}
        <p class="error" role="alert">
          Somebody else changed this exam while you were editing. Saving replaces their change.
          <button type="button" class="yk-btn yk-btn--secondary" onclick={discard}>Discard my edits and show theirs</button>
        </p>
      {/if}
      {#key x}
        <form method="POST" action={actionIn('settings', 'update')} class="stack" oninput={() => (editing = true)} onsubmit={() => (saving = true)}>
          <ExamFields exam={x} />
          <button class="yk-btn yk-btn--primary" data-done={saved ? '' : undefined}>{saved ? '✓ Saved' : 'Save'}</button>
        </form>
      {/key}
    {/if}
  </section>

  {#if !armed}
    <section>
      <h2>Delete <Hint label="deleting">Only an exam that was never armed can be deleted. Once armed, students may have downloaded it, so it is closed instead.</Hint></h2>
      <Confirm label="Delete" title="Delete “{x.title}”?" action={actionIn('settings', 'delete')} fields={{}}>
        The exam and its list of participants are deleted. This cannot be undone.
      </Confirm>
    </section>
  {/if}
{/if}
