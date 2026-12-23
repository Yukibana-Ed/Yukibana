<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  /** A "?" beside a control or a heading that explains it on demand: on hover, on keyboard focus, or on a tap (which
   *  keeps it open until the next tap or Esc). For what a person needs to know only the first time, instead of a grey
   *  paragraph that everybody reads every time.
   *
   *  The text is a popover in the browser's top layer, so a table's scrolling box does not clip it, placed above the
   *  "?" (below when there is no room), and it describes the button for screen readers. `label` names what it explains
   *  ("marking it ready"), for the button's accessible name. */
  let { label, children }: { label: string; children: Snippet } = $props();

  const id = $props.id();
  let button = $state<HTMLButtonElement>();
  let tip = $state<HTMLElement>();
  // A tap pins it open; hover and focus show it only while they last.
  let pinned = $state(false);

  const GAP = 6;
  function place(): void {
    if (button === undefined || tip === undefined) return;
    const a = button.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const above = a.top - GAP - t.height;
    const top = above >= 0 ? above : a.bottom + GAP;
    const left = Math.max(8, Math.min(a.left + a.width / 2 - t.width / 2, window.innerWidth - t.width - 8));
    tip.style.top = `${top}px`;
    tip.style.left = `${left}px`;
  }
  function show(): void {
    if (tip === undefined || tip.matches(':popover-open')) return;
    tip.showPopover();
    place();
  }
  function hide(): void {
    if (!pinned) tip?.hidePopover();
  }
  function toggle(): void {
    pinned = !pinned;
    if (pinned) show();
    else tip?.hidePopover();
  }
  function onkeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    pinned = false;
    tip?.hidePopover();
  }
  // It would not follow the page, so it goes when the page scrolls.
  $effect(() => {
    const close = () => {
      pinned = false;
      tip?.hidePopover();
    };
    window.addEventListener('scroll', close, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', close, { capture: true });
  });
</script>

<button
  type="button"
  class="hint"
  bind:this={button}
  aria-label="What is {label}?"
  aria-describedby="{id}-tip"
  aria-expanded={pinned}
  onmouseenter={show}
  onmouseleave={hide}
  onfocus={show}
  onblur={() => ((pinned = false), tip?.hidePopover())}
  onclick={toggle}
  {onkeydown}
><Icon name="help" /></button>
<span class="tip" id="{id}-tip" role="tooltip" popover="manual" bind:this={tip}>{@render children()}</span>

<style>
  .hint {
    display: inline-grid;
    place-items: center;
    vertical-align: middle;
    padding: 0;
    margin-inline-start: 4px;
    border: 0;
    background: none;
    color: var(--yk-soft);
    cursor: help;
    line-height: 0;
  }
  .hint:hover,
  .hint:focus-visible,
  .hint[aria-expanded='true'] {
    color: var(--yk-ink);
  }
  .tip {
    position: fixed;
    inset: auto;
    margin: 0;
    max-width: min(22rem, calc(100vw - 16px));
    padding: 8px 12px;
    border: 1px solid var(--yk-line-strong);
    border-radius: var(--yk-radius-md);
    background: var(--yk-surface);
    color: var(--yk-ink);
    font-size: var(--yk-font-size-sm);
    font-weight: var(--yk-font-weight-regular);
    line-height: 1.45;
    text-align: start;
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.25);
  }
</style>
