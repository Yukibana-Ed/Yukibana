<script lang="ts">
  import Confirm from '../Confirm.svelte';
  import Hint from '../Hint.svelte';
  import Icon from '../Icon.svelte';
  import { when } from '../format';
  import { viewer } from '../viewer.svelte';
  import { inWords } from '../exam-times';
  import { actionIn } from '../tabs';

  /** The banner at the head of a project's Exam tab while the exam is not ready: marking it ready is the one step an
   *  exam cannot run without, so it is asked for here rather than among the other actions. With a release to lock in,
   *  the banner holds the Mark ready button; without one, marking it ready is refused, and the banner says so and sends
   *  staff to publish one instead (the one place the page warns about a missing release).
   *
   *  - `start`: the exam's first start; from then on students are waiting, and the banner says so.
   *  - `release`: the label of the release marking it ready would lock in ('' for an unlabelled one), or null when the
   *    project has none.
   *  - `releasesHref`: the project's Releases tab.
   *  - `now`: the page's clock. */
  let {
    title,
    start,
    release,
    releasesHref,
    now,
  }: { title: string; start: Date; release: string | null; releasesHref: string; now: Date } = $props();

  const left = $derived(new Date(start).getTime() - now.getTime());
  const named = $derived(release === null || release === '' ? 'the newest release' : `the newest release, “${release}”`);
</script>

<div class="yk-callout yk-callout--warn banner" role="status">
  <Icon name="alert" />
  <div class="body">
    {#if release === null}
      <p>
        <b>No release yet.</b> Publish one before you mark the exam ready{left > 0 && left < 2 * 3_600_000 ? `: it starts in ${inWords(left)}` : ''}.
        <Hint label="the exam's release">
          Marking the exam ready locks in the project's newest release: that is what students download, whatever is
          published afterwards.
        </Hint>
      </p>
      <a class="yk-btn yk-btn--secondary" href={releasesHref}>Go to Releases</a>
    {:else}
      <p>
        {#if left <= 0}
          <b>Students are waiting.</b> The exam was due to start {when(start, viewer.zone)}; mark it ready to let them in.
        {:else}
          <b>Not ready yet.</b> Students can't open this exam until you mark it ready{left < 2 * 3_600_000 ? ` (it starts in ${inWords(left)})` : ''}.
        {/if}
        <Hint label="marking it ready">
          Marking it ready locks in the release students get, {named}: releases published later don't change it. Until
          then students see the exam listed but cannot download it, and from the start they see “waiting for the
          teacher”. Mark it ready any time before the start; you can still change dates and participants afterwards.
        </Hint>
      </p>
      <Confirm label="Mark ready" title="Mark “{title}” ready?" action={actionIn('exam', 'markReady')} fields={{}} primary>
        This locks in {named} for the exam. Students can download it from {when(start, viewer.zone)}. The release cannot be
        changed afterwards.
      </Confirm>
    {/if}
  </div>
</div>

<style>
  /* The icon in the middle of the banner, beside the text and the button: the design system's callout puts it on the
     first line of text, which sat above the text here once the button made the row taller and centred the text. */
  .banner {
    align-items: center;
    margin-block: 12px;
  }
  .banner > :global(svg) {
    margin-top: 0;
  }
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
</style>
