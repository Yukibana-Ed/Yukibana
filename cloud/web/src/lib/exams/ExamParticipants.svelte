<script lang="ts">
  import Empty from '../Empty.svelte';
  import Hint from '../Hint.svelte';
  import { when } from '../format';
  import { viewer } from '../viewer.svelte';
  import { actionIn } from '../tabs';

  /** The Participants section of a project's Exam tab: every student of the edition, whether they sit the exam (a
   *  checkbox that saves as it changes), their extra time and start shift (whole minutes, the shift negative for
   *  earlier), and their own window as the database computes it (`app.exam_window_for`). `closed`: the exam is closed,
   *  and nothing here changes any more. Forms post to the project page's `include` and `participant` actions. */
  let {
    students,
    closed,
  }: {
    /** As `examStudents` (#lib/server/exams) reads them. */
    students: readonly {
      readonly email: string;
      readonly user_id: string | null;
      readonly full_name: string | null;
      readonly github_login: string | null;
      readonly included: boolean;
      readonly extra_sec: number;
      readonly shift_sec: number;
      readonly own_start: Date | null;
      readonly own_deadline: Date | null;
      readonly own_closes_at: Date | null;
    }[];
    closed: boolean;
  } = $props();

  const minutes = (sec: number): string => (sec === 0 ? '' : String(Math.round(sec / 60)));
  /** Submits the form an input is in, for the controls that save as they change (a checkbox). */
  const submitOwn = (e: Event & { currentTarget: HTMLInputElement }) => (e.currentTarget.form as HTMLFormElement).requestSubmit();
</script>

{#if students.length === 0}
  <Empty title="No students yet">The edition's students appear here once they are enrolled.</Empty>
{:else}
  <div class="scroll">
    <table class="yk-table">
      <thead>
        <tr>
          <th>
            Sits it
            <Hint label="sitting the exam">
              Unticking removes the student, also during the exam: they can no longer see, download or submit it,
              and what they already sent stays.
            </Hint>
          </th>
          <th>Student</th>
          <th>Extra time <Hint label="extra time">Added to this student's deadline and close, never to the start.</Hint></th>
          <th>Start shift <Hint label="the start shift">Moves this student's whole window, start, deadline and close, later (or earlier, negative), so they keep the exam's length.</Hint></th>
          <th>Own window</th>
        </tr>
      </thead>
      <tbody>
        {#each students as s (s.email)}
          <tr>
            <td>
              {#if s.user_id === null}
                <span class="muted small">not logged in yet</span>
              {:else}
                <form method="POST" action={actionIn('exam', 'include')} class="inline">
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
            {#if s.included}
              <td colspan="2">
                <form method="POST" action={actionIn('exam', 'participant')} class="row inline">
                  <input type="hidden" name="user_id" value={s.user_id} />
                  <label class="sr-only" for="extra-{s.email}">Extra minutes for {s.email}</label>
                  <input id="extra-{s.email}" class="yk-input minutes" name="extra_minutes" type="number" min="0" step="1" value={minutes(s.extra_sec)} placeholder="0" disabled={closed} />
                  <span class="muted small">min extra</span>
                  <label class="sr-only" for="shift-{s.email}">Start shift in minutes for {s.email}</label>
                  <input id="shift-{s.email}" class="yk-input minutes" name="shift_minutes" type="number" step="1" value={minutes(s.shift_sec)} placeholder="0" disabled={closed} />
                  <span class="muted small">min shift</span>
                  {#if !closed}<button class="yk-btn yk-btn--secondary">Set</button>{/if}
                </form>
              </td>
            {:else}
              <td><span class="muted">—</span></td>
              <td><span class="muted">—</span></td>
            {/if}
            <td class="nowrap">
              {#if s.own_deadline !== null}
                {#if s.shift_sec !== 0}<div class="muted small">starts {when(s.own_start, viewer.zone)}</div>{/if}
                {when(s.own_deadline, viewer.zone)}
                {#if s.extra_sec > 0 || s.shift_sec !== 0}<div class="muted small">closes {when(s.own_closes_at, viewer.zone)}</div>{/if}
              {:else}<span class="muted">—</span>{/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
<style>
  /* The extra-time and start-shift fields: a few digits each. */
  .minutes {
    width: 5.5rem;
  }
</style>
