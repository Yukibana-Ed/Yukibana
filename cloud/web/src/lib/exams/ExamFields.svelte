<script lang="ts">
  import { untrack } from 'svelte';
  import { viewer } from '../viewer.svelte';
  import Hint from '../Hint.svelte';
  import { instantOf, local } from '../wall-time';
  import { CLOSE_GRACE_MS, DEFAULT_WARNINGS_MIN, minutesOf } from '../exam-times';

  /** The fields of the "Make this an exam" and exam Settings forms, as `examFormOf` (#lib/server/exams) reads them: the three
   *  times (the project's window, which an exam's dates are) in the viewer's zone (with the zone and the instants they were written from, so a time nobody changed is kept
   *  to the second, #lib/wall-time), auto-submit, the warnings in minutes, and the exam's telemetry switch carried as it
   *  is (no page offers it before the collector exists).
   *
   *  The close follows the deadline (plus five minutes) until somebody types one, and on a new exam the deadline follows
   *  the start (plus two hours) the same way: the usual exam is typed as one time. `exam` is the exam as it is, or null
   *  for a new one; `dates`, for a new one, the project's window as it is, to start from (any of them null). */
  let {
    exam,
    dates = null,
  }: {
    exam: {
      readonly start: Date;
      readonly deadline: Date;
      readonly closes_at: Date;
      readonly auto_submit: boolean;
      readonly warn_before: readonly number[];
      readonly telemetry: boolean;
    } | null;
    dates?: { readonly start: Date | null; readonly deadline: Date | null; readonly closes_at: Date | null } | null;
  } = $props();
  // svelte-ignore state_referenced_locally
  const initial = exam ?? dates;

  const TWO_HOURS = 2 * 60 * 60_000;
  // Ids for the labels that hold a "?" (#lib/Hint): a button inside a label would otherwise be the control it names.
  const uid = $props.id();
  // The zone the three fields are written in, which is the zone the form says it posts them in. It starts as the
  // viewer's zone when the fields are made, which is UTC on a page the Worker rendered, and follows the browser's zone
  // once the layout knows it: the fields are rewritten then, typed text included, as the same instants. Posting the
  // viewer's zone with fields written in UTC once saved an exam an hour early.
  let writtenIn = $state(viewer.zone);
  // svelte-ignore state_referenced_locally
  let start = $state(local(initial?.start ?? null, writtenIn));
  // svelte-ignore state_referenced_locally
  let deadline = $state(local(initial?.deadline ?? null, writtenIn));
  // svelte-ignore state_referenced_locally
  let closes = $state(local(initial?.closes_at ?? null, writtenIn));
  $effect(() => {
    const zone = viewer.zone;
    untrack(() => {
      if (zone === writtenIn) return;
      const from = writtenIn;
      const move = (wall: string): string => {
        const r = instantOf(wall, from);
        return r.ok && r.at !== null ? local(r.at, zone) : wall;
      };
      start = move(start);
      deadline = move(deadline);
      closes = move(closes);
      writtenIn = zone;
    });
  });
  // An existing exam's dates are its own; only a new one's follow each other.
  // svelte-ignore state_referenced_locally
  let deadlineTouched = $state(initial !== null && initial.deadline !== null);
  // svelte-ignore state_referenced_locally
  let closesTouched = $state(
    initial !== null && initial.closes_at !== null && (initial.deadline === null || new Date(initial.closes_at).getTime() - new Date(initial.deadline).getTime() !== CLOSE_GRACE_MS),
  );

  /** `wall` moved by `ms`, as the field writes it, or '' when it is not a time. */
  const plus = (wall: string, ms: number): string => {
    const r = instantOf(wall, writtenIn);
    return r.ok && r.at !== null ? local(new Date(r.at.getTime() + ms), writtenIn) : '';
  };
  $effect(() => {
    if (!deadlineTouched && start !== '') deadline = plus(start, TWO_HOURS);
  });
  $effect(() => {
    if (!closesTouched && deadline !== '') closes = plus(deadline, CLOSE_GRACE_MS);
  });
  const was = (d: Date | null | undefined): string => (d === undefined || d === null ? '' : new Date(d).toISOString());
</script>

<input type="hidden" name="zone" value={writtenIn} />
<input type="hidden" name="start_was" value={was(initial?.start)} />
<input type="hidden" name="deadline_was" value={was(initial?.deadline)} />
<input type="hidden" name="closes_at_was" value={was(initial?.closes_at)} />
<input type="hidden" name="telemetry" value={exam?.telemetry ? 'true' : 'false'} />
<label>Start <input class="yk-input" type="datetime-local" name="start" bind:value={start} required /></label>
<label>Deadline <input class="yk-input" type="datetime-local" name="deadline" bind:value={deadline} oninput={() => (deadlineTouched = true)} required /></label>
<label for="{uid}-closes">
  <span>Closes <Hint label="the close">Submissions after the deadline are accepted and marked late until the close; after it they are refused. Five minutes after the deadline unless you change it. Extra time moves it too.</Hint></span>
  <input id="{uid}-closes" class="yk-input" type="datetime-local" name="closes_at" bind:value={closes} oninput={() => (closesTouched = true)} />
</label>
<p class="note">Times are in {writtenIn}.</p>
<label class="check" for="{uid}-auto">
  <input id="{uid}-auto" class="yk-check" type="checkbox" name="auto_submit" checked={exam?.auto_submit ?? true} />
  Submit automatically at each student's deadline
  <Hint label="automatic submission">The IDE submits the student's work by itself at their deadline, so nobody forgets. Needs Yukibana IDE with exam support.</Hint>
</label>
<label for="{uid}-warnings">
  <span>Warnings (minutes before the deadline) <Hint label="warnings">The IDE warns the student at each of these, like “15, 5, 1”. Leave it empty for no warnings.</Hint></span>
  <input id="{uid}-warnings" class="yk-input" name="warnings" value={minutesOf(exam?.warn_before ?? DEFAULT_WARNINGS_MIN.map((m) => m * 60))} placeholder="15, 5, 1" inputmode="numeric" />
</label>

<style>
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
  }
</style>
