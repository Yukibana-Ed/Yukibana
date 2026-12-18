<script lang="ts">
  import ExamFields from '#lib/exams/ExamFields.svelte';
  import Hint from '#lib/Hint.svelte';
  import type { ActionData, PageData } from './$types';

  /** New exam: a sitting of this project, with its title, its three times and how the IDE behaves at the deadline.
   *  Every student of the edition starts as a participant; the exam's page adjusts that before it is armed. */
  let { data, form }: { data: PageData; form: ActionData } = $props();
  const p = $derived(data.project);
</script>

<div class="head">
  <nav class="crumbs" aria-label="Breadcrumb">
    <a href="/">Courses</a>
    <a href="/editions/{p.edition_id}">{p.course_code} {p.edition_label}</a>
    <a href="/editions/{p.edition_id}/projects/{p.project_id}?tab=exams">{p.title}</a>
    <span>New exam</span>
  </nav>
  <h1>
    New exam
    <Hint label="an exam">
      One sitting of this project, with its own dates and participants. Every student of the edition starts as a
      participant. Students see it listed from the day before; they can open it only once you arm it, which locks in the
      project's newest release.
    </Hint>
  </h1>
</div>

<section>
  <form method="POST" action="?/create" class="stack">
    <ExamFields exam={null} />
    {#if form?.error}<p class="error">{form.error}</p>{/if}
    <button class="yk-btn yk-btn--primary">Create exam</button>
  </form>
</section>
