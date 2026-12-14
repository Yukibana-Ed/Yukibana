<script lang="ts">
  import { page } from '$app/state';
  import Tabs from '#lib/Tabs.svelte';
  import Chip from '#lib/Chip.svelte';
  import Confirm from '#lib/Confirm.svelte';
  import CodeBlock from '#lib/CodeBlock.svelte';
  import Empty from '#lib/Empty.svelte';
  import { when } from '#lib/format.ts';
  import { viewer } from '#lib/viewer.svelte.ts';
  import { actionIn, tabOf, type Tab } from '#lib/tabs.ts';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();
  const tabs = $derived<Tab[]>([
    { id: 'roles', label: 'Roles', count: data.staff.length },
    { id: 'invites', label: 'Invites', count: data.invites.length },
    { id: 'courses', label: 'Courses', count: data.courses.length },
    { id: 'audit', label: 'Audit log' },
  ]);
  const tab = $derived(tabOf(page.url, tabs));
</script>

<div class="head">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Courses</a><span>Administration</span></nav>
  <h1>Administration</h1>
  <p>Who may create courses, every course on the platform, and everything it has been asked to do.</p>
</div>

<Tabs {tabs} current={tab} />

{#if tab === 'roles'}
  <section>
    <h2>Change a platform role</h2>
    <form method="POST" action={actionIn('roles', 'setRole')} class="stack">
      <label>Address <input class="yk-input" name="email" type="email" required placeholder="teacher@school.example" /></label>
      <label>Role
        <select class="yk-input" name="role">
          <option value="teacher">teacher</option>
          <option value="user">user</option>
          <option value="admin">admin</option>
        </select>
      </label>
      <button class="yk-btn yk-btn--primary">Set role</button>
    </form>
    <p class="note">The person must have logged in once, so there is an account to change. For someone who has not, create an invite link in the Invites tab.</p>
  </section>

  <section>
    <h2>Teachers and admins</h2>
    {#if data.staff.length === 0}
      <Empty title="Nobody but you">Set a role above to make somebody a teacher or an admin.</Empty>
    {:else}
      <div class="scroll">
        <table class="yk-table">
          <thead><tr><th>Person</th><th>Role</th></tr></thead>
          <tbody>
            {#each data.staff as s (s.user_id)}
              <tr>
                <td>{s.full_name ?? ''} {#if s.github_login}<span class="muted">@{s.github_login}</span>{/if}</td>
                <td><Chip>{s.role}</Chip></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

{:else if tab === 'invites'}
  {#if form && 'invite' in form}
    <section>
      <h2>New invite link</h2>
      <p class="ok">Invite{form.invite.label === '' ? '' : ` for ${form.invite.label}`} created. Copy the link now: it will not be shown again.</p>
      <CodeBlock code={form.invite.link} />
    </section>
  {/if}
  <section>
    <h2>Invite a teacher</h2>
    <p>Everyone who accepts the link gets teacher rights and can create courses; it changes nothing for someone who already has them. If they have no account, they create one when they sign in. A link works for as many people as it reaches, until you remove it, so share it only with people you would make teachers.</p>
    <form method="POST" action={actionIn('invites', 'createInvite')} class="stack">
      <label>For <input class="yk-input" name="label" maxlength="200" placeholder="Computer science faculty, autumn 2026" /></label>
      <button class="yk-btn yk-btn--primary">Create invite link</button>
    </form>
  </section>

  <section>
    <h2>Invite links</h2>
    {#if data.invites.length === 0}
      <Empty title="No invite links">An invite link you create above is listed here until you remove it.</Empty>
    {:else}
      <div class="scroll">
        <table class="yk-table">
          <thead><tr><th>For</th><th>Teachers made</th><th>Created by</th><th>Created</th><th></th></tr></thead>
          <tbody>
            {#each data.invites as i (i.invite_id)}
              <tr>
                <td>{#if i.label === ''}<span class="muted">No label</span>{:else}{i.label}{/if}</td>
                <td>{i.uses}</td>
                <td>{i.created_by ?? ''}</td>
                <td>{when(i.created_at, viewer.zone)}</td>
                <td>
                  <Confirm label="Remove" title={i.label === '' ? 'Remove this invite?' : `Remove the invite for “${i.label}”?`} action={actionIn('invites', 'revokeInvite')} fields={{ invite_id: i.invite_id }}>
                    Its link stops working at once. The teachers it made stay teachers; change their role in the Roles tab. A removed invite cannot be restored; create a new one instead.
                  </Confirm>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

{:else if tab === 'courses'}
  <section>
    <h2>Courses and editions</h2>
    {#if data.courses.length === 0}
      <Empty title="No courses yet">A course a teacher creates is listed here, with each of its editions.</Empty>
    {:else}
      <div class="scroll">
        <table class="yk-table">
          <thead><tr><th>Code</th><th>Edition</th><th>Owners</th><th>Students</th></tr></thead>
          <tbody>
            {#each data.courses as c (c.edition_id ?? c.course_id)}
              <tr>
                <td>{c.code}</td>
                <td>
                  {#if c.edition_id === null}<span class="muted">No edition</span>
                  {:else}<a href="/editions/{c.edition_id}">{c.title} · {c.label}</a>{#if c.archived_at !== null} <Chip>archived</Chip>{/if}{/if}
                </td>
                <td>{#if c.owners === '' && c.edition_id !== null}<Chip>none</Chip>{:else}{c.owners}{/if}</td>
                <td>{c.edition_id === null ? '' : c.students}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
    <p class="note">An admin is owner and staff of every edition without being on its roster: open one to manage it as its owners do. Project tokens and repository links stay with the owners on the roster.</p>
  </section>

{:else}
  <section>
    <h2>Audit log</h2>
    {#if data.audit.length === 0}
      <Empty title="Nothing has happened yet">Every change anybody makes is listed here.</Empty>
    {:else}
      <div class="scroll">
        <table class="yk-table">
          <thead><tr><th>When</th><th>Action</th><th>Subject</th></tr></thead>
          <tbody>
            {#each data.audit as a, i (i)}
              <tr>
                <td>{when(a.at, viewer.zone)}</td>
                <td><Chip>{a.action}</Chip></td>
                <td><code>{a.subject}</code></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
{/if}
