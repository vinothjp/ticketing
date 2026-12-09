import { useQuery } from '@tanstack/react-query';
import { optionListQuery } from '@/lib/optionLists';

/**
 * A CR's priority is the ticket priority list (client request). Older CRs
 * carry labels from the CR module's own list — so a stored value is matched to
 * the ticket list by value or label, ignoring case, and shown as itself when it
 * matches neither.
 */
export function usePriorityLabel() {
  const { data = [] } = useQuery(optionListQuery('priority'));
  return (v?: string | null) => {
    const t = v?.trim().toLowerCase();
    if (!t) return v ?? null;
    return data.find((o) => o.value.toLowerCase() === t || o.label.toLowerCase() === t)?.label ?? v ?? null;
  };
}
