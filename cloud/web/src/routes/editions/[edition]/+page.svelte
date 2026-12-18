<script lang="ts">
  import { page } from '$app/state';
  import Tabs from '#lib/Tabs.svelte';
  import Chip from '#lib/Chip.svelte';
  import Empty from '#lib/Empty.svelte';
  import StaffProjects from '#lib/StaffProjects.svelte';
  import StudentProjects from '#lib/StudentProjects.svelte';
  import StudentExams from '#lib/exams/StudentExams.svelte';
  import Confirm from '#lib/Confirm.svelte';
  import InlineEdit from '#lib/InlineEdit.svelte';
  import { when } from '#lib/format.ts';
  import { viewer } from '#lib/viewer.svelte.ts';
  import { actionIn, tabOf, type Tab } from '#lib/tabs.ts';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();
  const tabs = $derived<Tab[]>([
    { id: 'projects', label: 'Projects', count: data.projects.length },
    ...(data.staff ? [{ id: 'roster', label: 'Roster', count: data.roster.length }] : []),
    ...(data.owner ? [{ id: 'settings', label: 'Settings' }] : []),
  ]);
  const tab = $derived(tabOf(page.url, tabs));
  // What the Details form (Settings) would post, as the edition is on screen now, with `change` instead: an inline edit
  // in the heading (#lib/InlineEdit) changes one of the three and posts the other two as they are.
  const details = (change: Readonly<Record<string, string>>): Record<string, string> => ({
    label: data.edition.label,
    title: data.edition.title,
    code: data.edition.code,
    ...change,
  });
  const detailsAction = actionIn('projects', 'details');
</script>

<div class="head">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Courses</a><span>{data.edition.code} {data.edition.label}</span></nav>
  {#if data.owner}
    <h1>
      <InlineEdit label="course code" value={data.edition.code} required action={detailsAction} fields={(code) => details({ code })}>{data.edition.code}</InlineEdit>
      <span aria-hidden="true">·</span>
      <InlineEdit label="course name" value={data.edition.title} required action={detailsAction} fields={(title) => details({ title })}>{data.edition.title}</InlineEdit>
    </h1>
  {:else}
    <h1>{data.edition.code} · {data.edition.title}</h1>
  {/if}
  <p>
    {#if data.owner}
      <InlineEdit label="label" value={data.edition.label} required action={detailsAction} fields={(label) => details({ label })}><Chip>{data.edition.label}</Chip></InlineEdit>
    {:else}<Chip>{data.edition.label}</Chip>{/if}
    {#if data.edition.archived_at}<Chip>archived</Chip>{/if}
  </p>
</div>

<Tabs {tabs} current={tab} />

{#if tab === 'projects'}
  {#if !data.staff}
    {#if data.myExams.length > 0}
      <section>
        <h2>Exams</h2>
        <StudentExams exams={data.myExams} links />
      </section>
    {/if}
    <section>
      <h2>Projects</h2>
      <StudentProjects rows={data.mine} empty={{ title: 'Nothing open to you', text: 'Projects appear here once they open.' }} />
    </section>
  {:else}
    <section>
      <h2>Projects</h2>
      <StaffProjects rows={data.projects} editionId={data.edition.edition_id} reorder={data.canEdit} />
      <!-- Archived projects fold under the list, where projects are looked for, rather than in a tab beside it. Archiving
           a project comes back here with `?archived`, which opens the group. -->
      {#if data.archived.length > 0}
        <details class="archived" id="archived" open={page.url.searchParams.has('archived')}>
          <summary>Archived · {data.archived.length}</summary>
          <p class="note">Students do not see archived projects. Each is restorable for 30 days after archiving, then deleted permanently with its submissions.</p>
          <div class="scroll">
            <table class="yk-table">
              <thead>
                <tr><th>Project</th><th>Archived</th><th>Deleted on</th><th>Submissions</th><th></th></tr>
              </thead>
              <tbody>
                {#each data.archived as p (p.project_id)}
                  <tr>
                    <td><a href="/editions/{data.edition.edition_id}/projects/{p.project_id}">{p.title}</a> <Chip tone="info">{p.kind}</Chip></td>
                    <td class="nowrap">{when(p.archived_at, viewer.zone)}</td>
                    <td class="nowrap">{when(p.deleted_on, viewer.zone)}</td>
                    <td>{p.submissions}</td>
                    <td class="actions">
                      {#if data.canEdit}
                        <form method="POST" action={actionIn('projects', 'restore')} class="inline">
                          <input type="hidden" name="project" value={p.project_id} />
                          <button class="yk-btn yk-btn--secondary">Restore</button>
                        </form>
                      {/if}
                      {#if data.owner}
                        <Confirm label="Delete now" title="Delete “{p.title}” permanently?" action={actionIn('projects', 'delete')} fields={{ project: p.project_id }}>
                          Its releases, tokens and {p.submissions === 1 ? '1 submission' : `${p.submissions} submissions`} are deleted with it. This cannot be undone. A linked GitHub repository is not touched.
                        </Confirm>
                      {/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </details>
      {/if}
    </section>
  {/if}

  {#if data.canEdit}
    <p><a class="yk-btn yk-btn--primary" href="/editions/{data.edition.edition_id}/projects/new">New project</a></p>
  {/if}
{:else if tab === 'roster'}
  <section>
    <h2>Roster</h2>
    {#if data.roster.length === 0}
      <Empty title="Nobody enrolled yet">{data.owner ? 'Enrol students and staff by address below.' : 'The owners enrol students and staff by address.'}</Empty>
    {:else}
      <div class="scroll">
        <table class="yk-table">
          <thead>
            <tr>
              <th>Address</th><th>Person</th><th>Role</th><th>Status</th>{#if data.owner}<th></th>{/if}
            </tr>
          </thead>
          <tbody>
            {#each data.roster as r (r.email)}
              <tr>
                <td>{r.email}</td>
                <td>{r.full_name ?? ''} {#if r.github_login}<span class="muted">@{r.github_login}</span>{/if}</td>
                <td>
                  {#if data.owner}
                    <form method="POST" action={actionIn('roster', 'setRole')} class="inline">
                      <input type="hidden" name="email" value={r.email} />
                      <select class="yk-input" name="role" aria-label="Role of {r.email}" onchange={(e) => (e.currentTarget.form as HTMLFormElement).requestSubmit()}>
                        {#each ['student', 'assistant', 'owner'] as role (role)}<option value={role} selected={role === r.role}>{role}</option>{/each}
                      </select>
                    </form>
                  {:else}<Chip>{r.role}</Chip>{/if}
                </td>
                <td>
                  <Chip tone={r.linked ? 'done' : 'open'}>{r.linked ? 'logged in' : 'not yet'}</Chip>
                  {#if r.source !== 'manual'}<Chip>{r.source}</Chip>{/if}
                </td>
                {#if data.owner}
                  <td>
                    <!-- The design system removes at once and offers Undo, which needs the enrolment kept (soft
                         delete); app.unenrol deletes the row, so for now Remove stays as it was: at once, no Undo. -->
                    <form method="POST" action={actionIn('roster', 'unenrol')} class="inline">
                      <input type="hidden" name="email" value={r.email} />
                      <button class="yk-btn yk-btn--secondary yk-btn--remove">Remove</button>
                    </form>
                  </td>
                {/if}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

  {#if data.owner}
    <section>
      <h2>Enrol somebody</h2>
      <form method="POST" action={actionIn('roster', 'enrol')} class="stack">
        <label>Address <input class="yk-input" name="email" type="email" required placeholder="student@school.example" /></label>
        <label>As
          <select class="yk-input" name="role"><option value="student">student</option><option value="assistant">assistant</option><option value="owner">owner</option></select>
        </label>
        <button class="yk-btn yk-btn--primary">Enrol</button>
      </form>
      <p class="note">
        An address that has not logged in yet is linked the first time that person proves it: by a
        code mailed to it, or by a GitHub login that reports it as their primary verified email.
      </p>
    </section>
  {/if}
{:else if tab === 'settings'}
  <section>
    <h2>Details</h2>
    <form method="POST" action={actionIn('settings', 'details')} class="stack">
      <label>Label <input class="yk-input" name="label" value={data.edition.label} required /></label>
      <label>Course name <input class="yk-input" name="title" value={data.edition.title} required /></label>
      <label>Course code <input class="yk-input" name="code" value={data.edition.code} required /></label>
      <button class="yk-btn yk-btn--primary">Save</button>
    </form>
    <p class="note">
      The course name belongs to this course edition: other editions keep theirs, and the course is listed
      under the name of its latest one. The code is shared by every edition of the course.
    </p>
  </section>

  <section>
    <h2>Duplicate</h2>
    <form method="POST" action={actionIn('settings', 'duplicate')} class="stack">
      <label>New edition's label <input class="yk-input" name="label" placeholder="2027 autumn" required /></label>
      <button class="yk-btn yk-btn--secondary">Duplicate</button>
    </form>
    <p class="note">A duplicate carries the projects and the staff, not the students or the dates.</p>
  </section>

  <section>
    <h2>{data.edition.archived_at ? 'Unarchive' : 'Archive'}</h2>
    <p class="note">
      An archived edition stays readable to everyone in it and moves to the bottom of their lists.
      Archiving can be undone.
    </p>
    <form method="POST" action={actionIn('settings', 'archive')}>
      <input type="hidden" name="archived" value={data.edition.archived_at ? 'false' : 'true'} />
      <button class="yk-btn yk-btn--secondary">{data.edition.archived_at ? 'Unarchive' : 'Archive'} this edition</button>
    </form>
  </section>
{/if}
