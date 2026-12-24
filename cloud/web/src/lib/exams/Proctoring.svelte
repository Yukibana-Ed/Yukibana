<script lang="ts">
  import type { ExamSessionApi } from '@yukibana/telemetry-protocol';
  import Hint from '../Hint.svelte';
  import { actionIn } from '../tabs';
  import type { ProctoringState } from '../proctoring';

  /** The Exam tab's Proctoring section, shown only where proctoring is configured and the exam has telemetry: where
   *  it stands (#lib/proctoring `proctoringStateOf`), the collector's status read when the page loaded, Retry when a
   *  call to the collector failed, and Open dashboard once the exam session exists.
   *
   *  Open dashboard is a form (a POST, so a sibling page cannot make the browser mint a launch token), opened in a new
   *  tab: the action answers with a redirect to the dashboard, the token in its fragment. */
  let { state, status, unreachable }: { state: ProctoringState; status: ExamSessionApi.Status | null; unreachable: string | null } = $props();

  const STATES: Record<ExamSessionApi.State, string> = {
    scheduled: 'Scheduled',
    open: 'Open',
    ended: 'Ended',
    archived: 'Ended, journals archived',
  };
  const hasSession = $derived(state === 'behind' || state === 'in-step');
</script>

<section>
  <h2>
    Proctoring
    <Hint label="proctoring">
      Participants' IDEs send live telemetry to the collector from their start to their close, after asking for their
      consent. The collector's exam session is made when the exam is marked ready and follows every change made here, until
      it ends ten minutes after the last participant's close; after that it can no longer be reopened, even by a delay.
    </Hint>
  </h2>
  {#if state === 'waiting'}
    <p class="note">The collector's exam session is made when you mark the exam ready.</p>
  {:else if state === 'missing'}
    <p class="error" role="alert">
      Proctoring is not set up: the collector could not be reached when the exam was marked ready, so participants' IDEs
      get no telemetry until it is.
    </p>
  {:else if state === 'behind'}
    <p class="error" role="alert">Proctoring is out of date: the collector has not taken the last change to the exam.</p>
  {/if}

  {#if status !== null}
    <p>
      <strong>{STATES[status.state]}</strong>
      {#if status.state === 'scheduled' || status.state === 'open'}
        · {status.connected} of {status.expected} {status.expected === 1 ? 'student' : 'students'} connected
      {:else}
        · {status.expected} {status.expected === 1 ? 'student' : 'students'} expected
      {/if}
    </p>
  {:else if unreachable !== null}
    <p class="note">The collector did not answer, so its status is unknown: {unreachable}</p>
  {/if}

  <div class="row">
    {#if state === 'missing' || state === 'behind'}
      <form method="POST" action={actionIn('exam', 'retryProctoring')}>
        <button class="yk-btn yk-btn--secondary">Retry</button>
      </form>
    {/if}
    {#if hasSession}
      <form method="POST" action={actionIn('exam', 'openDashboard')} target="_blank">
        <button class="yk-btn yk-btn--primary">Open dashboard</button>
      </form>
    {/if}
  </div>
</section>

<style>
  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
</style>
