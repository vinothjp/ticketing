import { useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../../lib/api';
import type { TrTaskKind } from './transportMeta';
import type { TrRow } from './TrParts';

export interface TaskTrs { applies: boolean; trRequired: boolean; canAdd: boolean; rows: TrRow[] }

/** One task's TRs — the task windows' Transport Requests section. */
export function useTaskTransports(kind: TrTaskKind, taskId: string | null | undefined) {
  return useQuery<TaskTrs>({
    queryKey: ['task-transports', kind, taskId],
    queryFn: async () => (await api.get('/api/transports/task', { params: { kind, taskId } })).data,
    enabled: !!taskId,
  });
}

/** Every TR cache — the TR Review grid, the task windows' lists and the task grids' TR column. */
export function useTrInvalidate() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['transports'] });
    qc.invalidateQueries({ queryKey: ['task-transports'] });
    qc.invalidateQueries({ queryKey: ['ticket-tasks'] });
    // Adding the first TR marks the task TR required.
    qc.invalidateQueries({ queryKey: ['ticket-task'] });
    qc.invalidateQueries({ queryKey: ['cr-tasks'] });
  };
}
