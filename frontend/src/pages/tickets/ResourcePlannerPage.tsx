import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import ResourcePlannerDialog from '@/components/resource-planner/ResourcePlannerDialog';
import { useCloseTab, useIsTabActive } from '@/components/workTabsContext';

/**
 * The sidebar's Resource Planner (client request): its own screen and tab,
 * showing the same planner the Tickets list's button opens (every open ticket on
 * the right, customer / module filters) over the whole window under the tab row.
 * While its tab is on view the sidebar and top bar step aside (index.css,
 * html[data-focus-screen]); another tab, or closing it (its ✕ or the tab's),
 * brings the app back to normal.
 */
export default function ResourcePlannerPage() {
  const qc = useQueryClient();
  const active = useIsTabActive();
  const close = useCloseTab();
  useEffect(() => {
    if (!active) return;
    document.documentElement.dataset.focusScreen = '1';
    return () => { delete document.documentElement.dataset.focusScreen; };
  }, [active]);
  return (
    <ResourcePlannerDialog
      open
      inline
      ticketPicker
      onOpenChange={(o) => { if (!o) close(); }}
      onChanged={() => qc.invalidateQueries({ queryKey: ['tickets'] })}
    />
  );
}
