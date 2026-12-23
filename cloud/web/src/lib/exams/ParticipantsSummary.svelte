<script lang="ts">
  import Chip from '../Chip.svelte';
  import { when } from '../format';
  import { viewer } from '../viewer.svelte';

  /** The participants as the Exam tab shows them: how many of the edition's students sit the exam, then only the
   *  students who differ from the rest (left out, extra time, a start shift), at most `LISTED` of them, and a link to
   *  the participants view where all of them are changed (#lib/exams/ExamParticipants). The full table used to be on
   *  the tab, and with a whole edition it buried everything under it. */
  let {
    students,
    href,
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
    }[];
    /** The participants view. */
    href: string;
    /** Whether the exam is closed: the link then only shows them. */
    closed: boolean;
  } = $props();

  const LISTED = 8;
  const included = $derived(students.filter((s) => s.included));
  const extra = $derived(included.filter((s) => s.extra_sec > 0).length);
  const shifted = $derived(included.filter((s) => s.shift_sec !== 0).length);
  // Left out: students who could sit it (they have logged in) but do not. Those who never logged in are counted apart.
  const leftOut = $derived(students.filter((s) => !s.included && s.user_id !== null));
  const unknown = $derived(students.filter((s) => s.user_id === null).length);
  const different = $derived([...leftOut, ...included.filter((s) => s.extra_sec > 0 || s.shift_sec !== 0)]);
  const mins = (sec: number): number => Math.round(Math.abs(sec) / 60);
</script>

<p class="summary">
  <strong>{included.length} of {students.length} students</strong>
  {#if extra > 0}<span>· {extra} with extra time</span>{/if}
  {#if shifted > 0}<span>· {shifted} with a start shift</span>{/if}
  {#if unknown > 0}<span class="muted">· {unknown} not logged in yet</span>{/if}
</p>
{#if different.length > 0}
  <ul class="different">
    {#each different.slice(0, LISTED) as s (s.email)}
      <li>
        <span>{s.full_name ?? s.github_login ?? s.email}</span>
        {#if !s.included}
          <Chip>not sitting</Chip>
        {:else}
          {#if s.extra_sec > 0}<Chip tone="info">+{mins(s.extra_sec)} min</Chip>{/if}
          {#if s.shift_sec !== 0}<Chip tone="info">starts {when(s.own_start, viewer.zone)}</Chip>{/if}
        {/if}
      </li>
    {/each}
  </ul>
  {#if different.length > LISTED}<p class="muted small">and {different.length - LISTED} more</p>{/if}
{/if}
<a class="yk-btn yk-btn--secondary" {href}>{closed ? 'See all participants' : 'Manage participants'}</a>

<style>
  .summary {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 8px;
    margin: 0 0 8px;
  }
  .different {
    list-style: none;
    margin: 0 0 12px;
    padding: 0;
    display: grid;
    gap: 4px;
  }
  .different > li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
</style>
