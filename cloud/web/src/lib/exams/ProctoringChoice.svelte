<script lang="ts">
  import Hint from '#lib/Hint.svelte';

  /** The telemetry choice in a form that makes a project an exam ("This is an exam" on New project, "Make this an
   *  exam" on Settings): a checkbox named `telemetry` where proctoring is configured (`offered`), and a hidden
   *  `false` where it is not, so that nothing about proctoring shows there. The Exam tab's Proctoring section changes it
   *  until the exam is ready; the database refuses from then on. */
  let { offered }: { offered: boolean } = $props();
</script>

{#if offered}
  <label class="row">
    <input class="yk-check" type="checkbox" name="telemetry" value="true" />
    Proctoring
    <Hint label="proctoring">
      Students' IDEs send live telemetry to the collector while they sit the exam, after asking for their consent, and
      you follow them on its dashboard, opened from the Exam tab. It can be changed on the Exam tab until the exam is marked
      ready.
    </Hint>
  </label>
{:else}
  <input type="hidden" name="telemetry" value="false" />
{/if}
