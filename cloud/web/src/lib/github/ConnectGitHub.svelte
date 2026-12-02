<script lang="ts">
  import { openGitHubWindow, GITHUB_WINDOW, type GitHubState } from './access.svelte.ts';
  /** Connect GitHub: the form posts into a window of its own (`POST /auth/github/connect`), so this page keeps what was
   *  typed on it; that window ends on `/auth/github/done`, which tells this page to ask again. Somebody who authorised
   *  the App once is not asked again, and the window closes by itself. */
  let { github }: { github: GitHubState } = $props();
</script>

<form
  method="POST"
  action="/auth/github/connect"
  target={GITHUB_WINDOW}
  class="row"
  onsubmit={() => {
    openGitHubWindow();
    github.pollForAWhile();
  }}
>
  <button class="yk-btn yk-btn--primary">Connect GitHub</button>
  <span class="note">Requires admin or maintain access to the repository.</span>
</form>
