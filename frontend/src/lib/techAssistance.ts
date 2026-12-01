import { useQuery } from '@tanstack/react-query';
import api from './api';

export const TECH_CATEGORY_LIST = 'technicalAssistanceCategory';

export interface TechCategory { value: string; label: string }
export interface TechAssignment { category: string; userIds: string[] }

/** Whether the organization has Technical Assistance Categories switched on. */
export function useTechAssistanceEnabled(): boolean {
  // The header's own query and cache entry.
  const { data } = useQuery<{ techAssistanceEnabled?: boolean } | null>({
    queryKey: ['my-client'],
    queryFn: async () => (await api.get('/api/auth/me/client')).data,
  });
  return !!data?.techAssistanceEnabled;
}

/** The tenant's active categories, as managed on the Option List screen. */
export function useTechCategories(enabled: boolean): TechCategory[] {
  const { data = [] } = useQuery<TechCategory[]>({
    queryKey: ['tech-categories'],
    queryFn: async () => {
      // Opening the Option List registry is what seeds a tenant's system lists
      // (Admin only — anyone else simply reads what is already there).
      await api.get('/api/option-lists').catch(() => null);
      const rows: { value: string; label: string; isActive?: boolean }[] =
        (await api.get('/api/picklist-options', { params: { listKey: TECH_CATEGORY_LIST } })).data;
      return rows.filter((r) => r.isActive !== false).map((r) => ({ value: r.value, label: r.label || r.value }));
    },
    enabled,
  });
  return data;
}
