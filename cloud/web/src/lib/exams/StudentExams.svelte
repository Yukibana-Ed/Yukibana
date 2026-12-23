<script lang="ts">
  import { span, spanFull, when, whenFull } from '../format';
  import { viewer } from '../viewer.svelte';
  import { ideUrl } from '../ide';
  import { refresh } from '../live.svelte';
  import { trustId, type ProjectId } from '../ids';
  import type { ExamJson } from '../api';
  import { countdown, examCardOf, sittingStateOf, type SittingState } from '../exam-times';
  import { followRow } from '../row-link';
  import Chip from '../Chip.svelte';

  /** A student's upcoming and running exams (`app.my_exams`, times their own, extra time included), above their
   *  projects, as loud as they are close (#lib/exam-times `examCardOf`): until the last hour, one quiet line with the
   *  start; in the last hour, a card with a countdown; from the start, once staff have marked it ready, "Running" with
   *  their own deadline, Open in Yukibana and the download; at the start without marking it ready, "Waiting for the
   *  teacher".
   *
   *  The clock ticks every second while an exam is listed, and when it crosses a start or a close the page loads again,
   *  so the buttons appear when the exam starts, not when somebody reloads (the database's signals, #lib/live, cover
   *  what staff change; nothing signals the time passing). A running exam's card opens its project's page, as a row of a
   *  project list does (#lib/row-link). Only a running one: before it the student cannot see the project, and the link
   *  was a 404. The list is for pages outside the exam's project: on its own page the exam is the project.
   *
   *  The times read as one block, the start to the student's own deadline (#lib/format `span`: "tomorrow
   *  14:00–16:00"): a sitting is a day and its hours, not two dates to compare. The close is said only once the exam
   *  runs, only when it is later than the deadline, and quietly, on a line of its own under the hours: it is a margin
   *  for a slow upload, not an invitation to hand in late, so it reads as a footnote ("Late submissions may be
   *  considered until 16:05").
   *  `showCourse` adds the course, for a list across courses (the home page). */
  let { exams, showCourse = false }: { exams: readonly ExamJson[]; showCourse?: boolean } = $props();

  // One clock for everything on screen, set again whenever the exams are, so new times are read against the present.
  // The timer depends only on whether there is anything to count down: it used to restart with every reload, and a
  // reload every second (below) then kept it from ever firing.
  let now = $state(new Date());
  const counting = $derived(exams.length > 0);
  $effect.pre(() => {
    void exams;
    now = new Date();
  });
  $effect(() => {
    if (!counting) return;
    const tick = setInterval(() => (now = new Date()), 1000);
    return () => clearInterval(tick);
  });

  const at = (iso: string) => new Date(iso);
  const stateOf = (e: ExamJson): SittingState => sittingStateOf({ ready: e.ready, start: at(e.start), closesAt: at(e.closesAt) }, now);

  // Each exam's state at the last tick, kept outside Svelte's reactivity: the page reloads when one changes under the
  // same clock, which is the clock crossing a start or a close. It once compared against a state taken with a fresh
  // clock at load: "Start now" put the start between the two clocks, every reload differed again, and the page reloaded
  // in a loop with its countdown stuck at 00:00.
  const seen = new Map<string, SittingState>();
  $effect(() => {
    let crossed = false;
    for (const e of exams) {
      const s = stateOf(e);
      const before = seen.get(e.projectId);
      if (before !== undefined && before !== s) crossed = true;
      seen.set(e.projectId, s);
    }
    if (crossed) refresh();
  });
  const project = (e: ExamJson): ProjectId => trustId<ProjectId>(e.projectId);
</script>

<ul class="exams">
  {#each exams as e (e.projectId)}
    {@const card = examCardOf(stateOf(e), at(e.start), now)}
    {@const href = card === 'running' ? `/editions/${e.editionId}/projects/${e.projectId}` : undefined}
    {#if card === 'later'}
      <li class="later">
        <span>{e.title}</span>
        <span class="muted small" title={spanFull(at(e.start), at(e.deadline), viewer.zone)}>{showCourse ? `${e.courseCode} · ${e.courseTitle} · ` : ''}exam {span(at(e.start), at(e.deadline), viewer.zone, now)}</span>
      </li>
    {:else}
      <!-- The click is the pointer's larger target only: the title is the link a keyboard and a screen reader use. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
      <li class="exam" data-state={card} data-href={href} onclick={href === undefined ? undefined : followRow}>
        <div class="what">
          <strong>{#if href !== undefined}<a class="title" {href}>{e.title}</a>{:else}{e.title}{/if}</strong>
          {#if showCourse}<div class="muted small">{e.courseCode} · {e.courseTitle}</div>{/if}
          {#if card === 'soon'}
            <Chip tone="info">exam</Chip>
            <div class="when" title={spanFull(at(e.start), at(e.deadline), viewer.zone)}>{span(at(e.start), at(e.deadline), viewer.zone, now)}</div>
          {:else if card === 'waiting'}
            <Chip tone="warn">waiting for the teacher</Chip>
            <div class="muted small">It was due to start {when(at(e.start), viewer.zone)}. It starts as soon as the teacher opens it; this page updates by itself.</div>
          {:else if card === 'running'}
            <Chip tone="open">running</Chip>
            <div class="when" title={spanFull(at(e.start), at(e.deadline), viewer.zone)}>{span(at(e.start), at(e.deadline), viewer.zone, now)}</div>
            {#if at(e.closesAt).getTime() > at(e.deadline).getTime()}
              <div class="muted small" title={whenFull(at(e.closesAt), viewer.zone)}>Late submissions may be considered until {when(at(e.closesAt), viewer.zone, now)}.</div>
            {/if}
          {:else}
            <Chip>over</Chip>
          {/if}
        </div>
        <div class="actions">
          {#if card === 'soon'}
            <span class="countdown" aria-label="Time until the start">{countdown(at(e.start).getTime() - now.getTime())}</span>
          {:else if card === 'running'}
            <span class="countdown" aria-label="Time until your deadline">{countdown(at(e.deadline).getTime() - now.getTime())}</span>
          {/if}
        </div>
        {#if card === 'running'}
          <div class="buttons">
            <a class="yk-btn yk-btn--primary" href={ideUrl(project(e))}>Open in Yukibana</a>
            <a class="yk-btn yk-btn--secondary" href="/api/projects/{e.projectId}/starter">Download {e.projectSlug}.tar.gz</a>
          </div>
        {/if}
      </li>
    {/if}
  {/each}
</ul>

<style>
  .exams {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .exam {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    border: 1px solid var(--yk-line);
    border-radius: var(--yk-radius-md);
  }
  .exam[data-state='running'] {
    border-color: var(--yk-accent);
  }
  /* A card that opens its project answers the pointer all over, as a row that is a link does (app.css); its title is
     the real link, for the keyboard and a middle click, drawn as the title it is rather than as a link in a sentence. */
  .exam[data-href] {
    cursor: pointer;
  }
  .exam[data-href]:hover {
    background: var(--yk-sunken);
  }
  .title {
    color: inherit;
    text-decoration: none;
  }
  .exam[data-href]:hover .title {
    text-decoration: underline;
  }
  /* An exam more than an hour off: a line, not a card. */
  .later {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
    padding: 2px 0;
  }
  .what {
    display: grid;
    justify-items: start;
    gap: 4px;
  }
  /* A running exam's buttons: a row of their own along the bottom of the card, under its details and its countdown. */
  .buttons {
    flex-basis: 100%;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  /* The countdown, on the right of every card that has one: to the start, or to the deadline once it runs. */
  .actions {
    display: flex;
    align-items: center;
  }
  /* The sitting's hours: what the student reads first, after the title. */
  .when {
    font-variant-numeric: tabular-nums;
  }
  /* `span` is lowercase, for a sentence; on a line of its own it starts with a capital ("Today 14:00–16:00"). */
  .when::first-letter {
    text-transform: uppercase;
  }
  .countdown {
    font-variant-numeric: tabular-nums;
    font-weight: var(--yk-font-weight-bold);
    font-size: var(--yk-font-size-lg);
  }
</style>
