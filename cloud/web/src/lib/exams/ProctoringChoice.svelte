<script lang="ts">
  import Hint from '#lib/Hint.svelte';

  /** The telemetry choice in a form that makes a project an exam ("This is an exam" on New project, "Make this an
   *  exam" on Settings): a checkbox named `telemetry` where proctoring is configured (`offered`), and a hidden
   *  `false` where it is not, so that nothing about proctoring shows there. Once the exam is ready the choice no longer
   *  changes (the database refuses), so it is made here and nowhere else. */
  let { offered }: { offered: boolean } = $props();
</script>

{#if offered}
  <label class="row">
    <input class="yk-check" type="checkbox" name="telemetry" value="true" />
    Proctoring
    <Hint label="proctoring">
      Students' IDEs send live telemetry to the collector while they sit the exam, after asking for their consent, and
      you follow them on its dashboard, opened from the Exam tab. Decided now: it cannot change once the exam is ready.
    </Hint>
  </label>
{:else}
  <input type="hidden" name="telemetry" value="false" />
{/if}
