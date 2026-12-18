<script lang="ts">
  import Confirm from '../Confirm.svelte';
  import Hint from '../Hint.svelte';
  import Icon from '../Icon.svelte';
  import { when } from '../format';
  import { viewer } from '../viewer.svelte';
  import { inWords } from '../exam-times';
  import { actionIn } from '../tabs';

  /** The banner at the head of a project's Exam tab while the exam is not armed, with the Arm button: arming is the one step an exam cannot
   *  run without, and it used to be a button among others that said nothing of that.
   *
   *  - `start`: the exam's start; from then on students are waiting, and the banner says so.
   *  - `release`: the label of the release arming would pin ('' for an unlabelled one), or null when the project has
   *    none, when arming is refused and the banner sends staff to publish one (`releasesHref`).
   *  - `now`: the page's clock. */
  let {
    title,
    start,
    release,
    releasesHref,
    now,
  }: { title: string; start: Date; release: string | null; releasesHref: string; now: Date } = $props();

  const left = $derived(new Date(start).getTime() - now.getTime());
  const pinned = $derived(release === null ? '' : release === '' ? 'the newest release' : `the newest release, “${release}”`);
</script>

<div class="yk-callout yk-callout--warn" role="status">
  <Icon name="alert" />
  <div class="body">
    <p>
      {#if left <= 0}
        <b>Students are waiting.</b> The exam was due to start {when(start, viewer.zone)}; arm it to let them in.
      {:else}
        <b>Not armed yet.</b> Students can't open this exam until you arm it{left < 2 * 3_600_000 ? ` (it starts in ${inWords(left)})` : ''}.
      {/if}
      <Hint label="arming">
        Arming locks in the release students get, {pinned || 'the newest release'}: releases published later don't change
        it. Until then students see the exam listed but cannot download it, and from the start they see “waiting for the
        teacher”. Arm any time before the start; you can still change dates and participants afterwards.
      </Hint>
    </p>
    {#if release !== null}
      <Confirm label="Arm" title="Arm “{title}”?" action={actionIn('exam', 'armExam')} fields={{}} primary>
        This locks in {pinned} for the exam. Students can download it from {when(start, viewer.zone)}. The release cannot be
        changed afterwards; a resit with a newer release is a new exam.
      </Confirm>
    {:else}
      <a class="yk-btn yk-btn--secondary" href={releasesHref}>Publish a release first</a>
    {/if}
  </div>
</div>

<style>
  .body {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
  }
  .body > p {
    margin: 0;
    flex: 1 1 20rem;
  }
  .yk-callout {
    margin-block: 12px;
  }
</style>
