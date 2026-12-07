import { ReadField } from './section';

type Text = string | null | undefined;

/**
 * A CR's details, read-only (client request: neat and professional) — the
 * short facts in one row, then the long text in full-width blocks. The title
 * is not repeated: it heads the page. Used by the customer's screen and by
 * staff who only hold a task on the CR.
 */
export default function CrDetailsView({ cr, extra = [] }: {
  cr: {
    productName?: Text; moduleName?: Text; changeType?: Text; changeGroup?: Text; crType?: Text; projectName?: Text;
    description?: Text; objective?: Text; reasonForCr?: Text; benefitToCustomer?: Text;
  };
  /** Further short facts for this viewer (e.g. the functional agent). */
  extra?: { label: string; value: Text }[];
}) {
  const facts: { label: string; value: Text }[] = [
    ...(cr.productName ? [{ label: 'Product', value: cr.productName }, { label: 'Module', value: cr.moduleName }] : []),
    { label: 'Change type', value: cr.changeType },
    { label: 'Change group', value: cr.changeGroup },
    ...(cr.crType !== undefined ? [{ label: 'CR type', value: cr.crType }] : []),
    ...(cr.projectName ? [{ label: 'Project', value: cr.projectName }] : []),
    ...extra,
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {facts.map((f) => <ReadField key={f.label} label={f.label}>{f.value?.trim()}</ReadField>)}
      </div>
      <ReadField label="Description">{cr.description?.trim()}</ReadField>
      {(cr.objective !== undefined || cr.reasonForCr !== undefined) && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {cr.objective !== undefined && <ReadField label="Objective">{cr.objective?.trim()}</ReadField>}
          <ReadField label="Reason for the change">{cr.reasonForCr?.trim()}</ReadField>
        </div>
      )}
      {cr.benefitToCustomer !== undefined && <ReadField label="Benefit of the change">{cr.benefitToCustomer?.trim()}</ReadField>}
    </div>
  );
}
