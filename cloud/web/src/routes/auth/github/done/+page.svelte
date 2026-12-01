<script lang="ts">
  import { onMount } from 'svelte';
  import { announceGitHub } from '#lib/github/access.svelte.ts';
  // The page that opened this window lists the repositories again on hearing it; this window has nothing left to do.
  onMount(() => {
    announceGitHub();
    window.close();
  });
</script>

<section class="login">
  <img class="mark" src="/logo-64.png" alt="" width="48" height="48" />
  <h1>GitHub is connected</h1>
  <p>Close this window and go back to Yukibana.</p>
</section>
