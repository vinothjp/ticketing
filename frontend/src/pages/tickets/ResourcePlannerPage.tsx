import { useQueryClient } from '@tanstack/react-query';
import ResourcePlannerDialog from '@/components/resource-planner/ResourcePlannerDialog';

/**
 * The sidebar's Resource Planner (client request): its own screen, showing the
 * same planner the Tickets list's button opens (every open ticket on the right,
 * customer / module filters) — in the content area, under the tabs.
 */
export default function ResourcePlannerPage() {
  const qc = useQueryClient();
  return (
    <ResourcePlannerDialog
      open
      inline
      ticketPicker
      onOpenChange={() => {}}
      onChanged={() => qc.invalidateQueries({ queryKey: ['tickets'] })}
    />
  );
}
