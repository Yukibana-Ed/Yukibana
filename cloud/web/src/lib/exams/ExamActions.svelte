<script lang="ts">
  import Confirm from '../Confirm.svelte';
  import Hint from '../Hint.svelte';
  import { actionIn } from '../tabs';
  import type { ExamStatus } from '../exam-times';

  /** What staff can do to an exam that is not closed, on its Overview, one row each: a short title, a "?" that says
   *  what it does, and its control. Arming is not here: the banner above the tabs asks for it while it is needed.
   *
   *  - Start now and Delay by… shift all three times by the same amount (#lib/server/exams `shiftExam`), so the exam
   *    keeps its length; Start now only before the start.
   *  - Close ends it for everybody and cannot be undone, so it asks first.
   *
   *  Forms post to the exam page's own actions, on the Overview tab. */
  let { title, status }: { title: string; status: ExamStatus } = $props();
  const started = $derived(status === 'running' || status === 'ended');
</script>

<ul class="actions">
  {#if !started}
    <li>
      <div class="what">
        <strong>Start now</strong>
        <Hint label="starting now">
          Moves the start to now and keeps the exam's length, so the deadline and the close move earlier too. Use it when
          everyone is ready ahead of time.
        </Hint>
      </div>
      <form method="POST" action={actionIn('overview', 'startNow')}>
        <button class="yk-btn yk-btn--secondary">Start now</button>
      </form>
    </li>
  {/if}
  <li>
    <div class="what">
      <strong>Delay</strong>
      <Hint label="delaying">
        Moves the start, the deadline and the close later by the same amount. Works during the exam, and after it has
        ended (it then runs again until the new close). Students' IDEs pick up the new times within a minute.
      </Hint>
    </div>
    <form method="POST" action={actionIn('overview', 'delay')} class="delay">
      <label class="sr-only" for="delay-minutes">Minutes</label>
      <input id="delay-minutes" class="yk-input" name="minutes" type="number" min="1" max="10080" value="15" required />
      <span>min</span>
      <button class="yk-btn yk-btn--secondary">Delay</button>
    </form>
  </li>
  <li>
    <div class="what">
      <strong>Close the exam</strong>
      <Hint label="closing">
        Ends the exam for everyone, including students who still have extra time, and locks it: no more submissions, no
        more changes. Close it once everyone is done. It cannot be reopened.
      </Hint>
    </div>
    <Confirm label="Close" title="Close “{title}”?" action={actionIn('overview', 'close')} fields={{}}>
      {status === 'running' ? 'Students still working can no longer download or submit. ' : ''}A closed exam cannot be reopened or changed.
    </Confirm>
  </li>
</ul>

<style>
  /* A label column and a control column, both from the left: on a wide page the control stays beside its label. */
  .actions {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: max-content auto;
    justify-self: stretch;
    justify-content: start;
    column-gap: 24px;
  }
  .actions > li {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    align-items: center;
    justify-items: start;
    padding-block: 12px;
  }
  .actions > li + li {
    border-top: 1px solid var(--yk-line);
  }
  .what {
    display: flex;
    align-items: center;
  }
  .delay {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .delay .yk-input {
    width: 6rem;
  }
</style>
