import { ReadField } from './section';
import { usePriorityLabel } from '../crPriority';

type Text = string | null | undefined;

/**
 * A CR's details, read-only (client request: neat and professional) — the
 * short facts in one row, then the long text in full-width blocks. The title
 * is not repeated: it heads the page. Used by the customer's screen and by
 * staff who only hold a task on the CR.
 */
export default function CrDetailsView({ cr, extra = [] }: {
  cr: { productName?: Text; priority?: Text; description?: Text };
  /** Further short facts for this viewer (e.g. the functional agent). */
  extra?: { label: string; value: Text }[];
}) {
  const priorityLabel = usePriorityLabel();
  // The change group, project, CR type, objective, reason and benefit were
  // removed from the CR (client request); priority is the ticket list.
  const facts: { label: string; value: Text }[] = [
    // A CR records no module (client request) — Priority sits beside the Product.
    ...(cr.productName ? [{ label: 'Product', value: cr.productName }] : []),
    { label: 'Priority', value: priorityLabel(cr.priority) },
    ...extra,
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map((f) => <ReadField key={f.label} label={f.label}>{f.value?.trim()}</ReadField>)}
      </div>
      <ReadField label="Description">{cr.description?.trim()}</ReadField>
    </div>
  );
}
