import { useDiagnosticObject } from 'react-game';
import type { ProductionJob } from './game';

function WorkbenchDiagnostic({ slot, job, now }:
  { slot: 0 | 1; job?: ProductionJob; now: number }) {
  useDiagnosticObject({
    id: slot === 0 ? 'workbench:primary' : 'workbench:secondary',
    kind: 'workbench',
    label: slot === 0 ? 'Workbench 1' : 'Workbench 2',
    properties: {
      slot: slot + 1,
      worldTarget: slot === 0 ? 'bench1' : 'bench2',
      unlocked: true,
      jobId: job?.id ?? null,
      recipeId: job?.recipeId ?? null,
      startedAt: job?.startedAt ?? null,
      completesAt: job?.completesAt ?? null,
      goodsProduced: job?.goodsProduced ?? null,
      ready: job !== undefined && now >= job.completesAt,
    },
    source: { file: 'src/WorkbenchDiagnostics.tsx' },
  });
  return null;
}

/** Observe the same bench slots as the harbor; diagnostic selection never acts on a job. */
export function WorkbenchDiagnostics({ jobs, secondWorkbench, now }:
  { jobs: readonly (ProductionJob | undefined)[]; secondWorkbench: boolean; now: number }) {
  return <>
    <WorkbenchDiagnostic slot={0} job={jobs[0]} now={now} />
    {secondWorkbench && <WorkbenchDiagnostic slot={1} job={jobs[1]} now={now} />}
  </>;
}
