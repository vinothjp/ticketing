import { useEffect } from 'react';
import { Combobox } from '@/components/ui/combobox';
import PicklistSelect from '@/components/PicklistSelect';
import { DateField } from '@/components/ui/date-field';
import { CR_LIST_ROWS } from './OptionSelect';
import type { CrProductOption } from './changeRequestMeta';

const Req = () => <span className="text-destructive">*</span>;

/**
 * Product (required) and Priority on both New Change Request forms (client
 * request). A CR records no module — Priority sits where the Module used to.
 * `products` is the client's CR-applicable products — from
 * `api/change-requests/products` or `api/my-change-requests/products`. A
 * re-pick of the current product is ignored (the combobox emits on every
 * click); a single product is picked for you and shown as text. Priority is the
 * ticket priority list.
 */
export function CrProductFields({
  products, ready, productId, onProduct, priority, onPriority, emptyText, requiredBy,
}: {
  products: CrProductOption[];
  /** Whether the list has loaded — before that the empty hint would be a lie. */
  ready: boolean;
  productId: string;
  onProduct: (productId: string) => void;
  priority: string;
  onPriority: (priority: string) => void;
  emptyText: string;
  /** The customer's form only (client request): when they need it — informational, never enforced. */
  requiredBy?: { value: string; onChange: (v: string) => void };
}) {
  // One product to choose from: it is picked and shown as text, not a
  // dropdown (client request — as the New Ticket form does).
  const only = ready && products.length === 1 ? products[0] : null;
  useEffect(() => {
    if (only && productId !== only.id) onProduct(only.id);
  }, [only?.id, productId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="min-w-0 space-y-1.5">
        <label className="text-sm font-medium">Product <Req /></label>
        {only ? (
          <div title={only.name} className="flex h-9 w-full items-center truncate rounded-md border border-input bg-muted/40 px-3 text-sm text-foreground">
            {only.name}
          </div>
        ) : <Combobox
          value={productId}
          options={products.map((p) => ({ value: p.id, label: p.name }))}
          onChange={(v) => { if (v && v !== productId) onProduct(v); }}
          placeholder={ready && !products.length ? 'No product available' : 'Select the product'}
          maxRows={CR_LIST_ROWS}
          className="w-full"
        />}
        {ready && !products.length && <p className="text-xs text-amber-700">{emptyText}</p>}
      </div>
      <div className="min-w-0 space-y-1.5">
        <label className="text-sm font-medium">Priority</label>
        <PicklistSelect listKey="priority" value={priority} onChange={onPriority} placeholder="Select a priority" />
      </div>
      {requiredBy && (
        <div className="min-w-0 space-y-1.5">
          <label className="text-sm font-medium">Required by date</label>
          <DateField value={requiredBy.value} onChange={requiredBy.onChange} min={new Date().toLocaleDateString('en-CA')} />
        </div>
      )}
    </>
  );
}
