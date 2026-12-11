<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tick } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import Icon from './Icon.svelte';
  import { postAction } from './action';
  import { toast } from './toast.svelte';

  /** One value shown on a page, with a pencil beside it that turns it into a field in place: ✓ or Enter saves, ✗ or
   *  Esc puts the value back. Saving posts to a page's form action, the same one its Settings form posts to, and reloads
   *  the page's data; the field stays open with what was typed, and a toast says why, when the action refuses.
   *
   *  - `children`: the value as the page shows it (formatted, a chip, a heading's text).
   *  - `label`: what the value is, in lower case ("deadline"), for the pencil's and the field's names.
   *  - `value`: the value as the field holds it (for `datetime-local`, the wall time `local()` writes; '' for none).
   *  - `action`: the form action to post to, like `?tab=overview&/update`.
   *  - `fields`: every field that action needs, given what was typed. The action replaces the whole record, so the
   *    other fields are the values on screen now, which the page keeps current (#lib/live).
   *  - `required`: an empty field is refused by the browser before anything is sent. Without it, '' is a value
   *    (a date cleared).
   *
   *  Only shown to someone the action would accept: whether they may is the page's to decide, as the database's. */
  let {
    children,
    label,
    value,
    action,
    fields,
    type = 'text',
    required = false,
  }: {
    children: Snippet;
    label: string;
    value: string;
    action: string;
    fields: (typed: string) => Record<string, string>;
    type?: 'text' | 'datetime-local';
    required?: boolean;
  } = $props();

  let editing = $state(false);
  let draft = $state('');
  let busy = $state(false);
  let input = $state<HTMLInputElement>();
  let pencil = $state<HTMLButtonElement>();

  async function open(): Promise<void> {
    draft = value;
    editing = true;
    await tick();
    input?.focus();
    if (type === 'text') input?.select();
  }

  async function close(): Promise<void> {
    editing = false;
    await tick();
    pencil?.focus();
  }

  async function save(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    if (busy) return;
    if (draft === value) return close();
    busy = true;
    try {
      await postAction(action, fields(draft));
      await invalidateAll();
      await close();
    } catch (err) {
      toast(`The ${label} was not saved: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      busy = false;
    }
  }

  function onkeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    void close();
  }
</script>

{#if editing}
  <form class="inline-edit" onsubmit={save}>
    <input class="yk-input" {type} bind:value={draft} bind:this={input} {onkeydown} aria-label={label} {required} size={type === 'text' ? Math.max(8, draft.length + 2) : undefined} />
    <button class="yk-icon-btn" disabled={busy} aria-label="Save" title="Save · Enter">
      {#if busy}<span class="yk-spinner" aria-hidden="true"></span>{:else}<Icon name="check" />{/if}
    </button>
    <button type="button" class="yk-icon-btn" disabled={busy} aria-label="Cancel" title="Cancel · Esc" onclick={() => void close()}><Icon name="x" /></button>
  </form>
{:else}
  <span class="inline-value">{@render children()}<button type="button" class="yk-icon-btn" bind:this={pencil} aria-label="Edit {label}" title="Edit {label}" onclick={() => void open()}><Icon name="pencil" /></button></span>
{/if}
