<script lang="ts">
  import Chip, { type ChipTone } from '../Chip.svelte';
  import type { ExamStatus } from '../exam-times';

  /** An exam's status (#lib/exam-times `ExamStatus`) as a chip, the same on every page that lists exams. */
  let { status }: { status: ExamStatus } = $props();
  const TONE: Record<ExamStatus, ChipTone> = { draft: 'draft', armed: 'info', running: 'open', ended: 'warn', closed: 'done' };
</script>

<Chip tone={TONE[status]}>{status}</Chip>
