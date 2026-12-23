<script lang="ts">
  import { viewer } from './viewer.svelte';
  import { local } from './wall-time';

  /** The project's three dates as a form writes them: opens, deadline, closes, in the viewer's zone, with the zone and
   *  the instants they were written from, so a time nobody changed is kept to the second (#lib/wall-time). One
   *  component for every form that sets them, the project's Settings and New project ("This is an exam"), since an
   *  exam's dates are the project's: they read the same wherever they are typed. The server reads them with
   *  `timesOf` (Settings) or `examFormOf` (#lib/server/exams), which both take these names.
   *
   *  `dates`: the project's as they are (null for none, as on a project not made yet). `required`: the fields a form
   *  must have, as an exam needs its opening and deadline. `readonly`: a closed exam's, which no longer change. */
  let {
    dates = { available_after: null, deadline: null, closes_at: null },
    required = [],
    readonly = false,
  }: {
    dates?: { readonly available_after: Date | null; readonly deadline: Date | null; readonly closes_at: Date | null };
    required?: readonly ('available_after' | 'deadline' | 'closes_at')[];
    readonly?: boolean;
  } = $props();
  const fields = $derived([
    ['available_after', 'Opens', dates.available_after],
    ['deadline', 'Deadline', dates.deadline],
    ['closes_at', 'Closes', dates.closes_at],
  ] as const);
</script>

<input type="hidden" name="zone" value={viewer.zone} />
{#each fields as [name, label, at] (name)}
  <input type="hidden" name="{name}_was" value={at === null ? '' : new Date(at).toISOString()} />
  <label>{label} <input class="yk-input" type="datetime-local" {name} value={local(at, viewer.zone)} {readonly} required={required.includes(name)} /></label>
{/each}
<p class="note">Times are in {viewer.zone}{viewer.zone === 'UTC' ? '' : ', this browser’s time zone'}.</p>
