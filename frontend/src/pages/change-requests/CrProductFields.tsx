import { Combobox } from '@/components/ui/combobox';
import { CR_LIST_ROWS } from './OptionSelect';
import type { CrProductOption } from './changeRequestMeta';

const NO_MODULE = '__none__';
const Req = () => <span className="text-destructive">*</span>;

/**
 * Product (required) and Module (optional) on both New Change Request forms
 * (client request). `products` is the client's CR-applicable products — from
 * `api/change-requests/products` or `api/my-change-requests/products`. A
 * product change clears the module; a re-pick of the current one is ignored
 * (the combobox emits on every click).
 */
export function CrProductFields({
  products, ready, productId, moduleId, onChange, emptyText,
}: {
  products: CrProductOption[];
  /** Whether the list has loaded — before that the empty hint would be a lie. */
  ready: boolean;
  productId: string;
  moduleId: string;
  onChange: (next: { productId: string; moduleId: string }) => void;
  emptyText: string;
}) {
  const product = products.find((p) => p.id === productId);
  const modules = product?.modules ?? [];
  return (
    <>
      <div className="min-w-0 space-y-1.5">
        <label className="text-sm font-medium">Product <Req /></label>
        <Combobox
          value={productId}
          options={products.map((p) => ({ value: p.id, label: p.name }))}
          onChange={(v) => { if (v && v !== productId) onChange({ productId: v, moduleId: '' }); }}
          placeholder={ready && !products.length ? 'No product available' : 'Select the product'}
          maxRows={CR_LIST_ROWS}
          className="w-full"
        />
        {ready && !products.length && <p className="text-xs text-amber-700">{emptyText}</p>}
      </div>
      <div className="min-w-0 space-y-1.5">
        <label className="text-sm font-medium">Module</label>
        <Combobox
          value={moduleId || (product && modules.length ? NO_MODULE : '')}
          options={[
            { value: NO_MODULE, label: 'No specific module' },
            ...modules.map((m) => ({ value: m.id, label: m.name })),
          ]}
          onChange={(v) => {
            const next = v === NO_MODULE ? '' : v;
            if (next !== moduleId) onChange({ productId, moduleId: next });
          }}
          placeholder={product ? 'This product has no modules' : 'Select the product first'}
          maxRows={CR_LIST_ROWS}
          className="w-full"
          disabled={!product || !modules.length}
        />
      </div>
    </>
  );
}
