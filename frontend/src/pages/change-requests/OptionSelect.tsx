import { useQuery } from '@tanstack/react-query';
import api from '../../lib/api';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { crOptionsQuery } from './changeRequestMeta';

// Every Change Management dropdown shows at most this many rows before it
// scrolls, and filters as you type.
export const CR_LIST_ROWS = 5;

// The typeable dropdown both selects render. The first row is the placeholder
// on an empty value, so a field can always be cleared back to "None". A re-pick
// of the current value is ignored — the combobox emits on every click, and some
// callers clear a dependent field on change (Category → Sub Category).
function CrCombobox({
  value, options, onChange, placeholder, className, disabled,
}: {
  value: string;
  options: ComboboxOption[];
  onChange: (v: string) => void;
  placeholder: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <Combobox
      value={value}
      options={[{ value: '', label: placeholder }, ...options]}
      onChange={(v) => { if (v !== value) onChange(v); }}
      placeholder={placeholder}
      disabled={disabled}
      maxRows={CR_LIST_ROWS}
      className={className}
    />
  );
}

// A dropdown bound to a CR option list. A stored value that is no longer in the
// active list is still shown so it isn't silently dropped.
export function OptionSelect({
  listKey, value, onChange, placeholder = 'None', className = 'w-full', disabled, parent, customer,
}: {
  listKey: string;
  value?: string | null;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  // Dependent lists (e.g. subcategory): when provided, restrict options to those
  // whose parentValue matches the chosen parent value.
  parent?: string | null;
  /** Rendered on the customer's own form — read the lists through their route. */
  customer?: boolean;
}) {
  const { data: opts = [] } = useQuery(crOptionsQuery(listKey, customer));
  const active = opts
    .filter((o) => o.isActive)
    .filter((o) => (parent === undefined ? true : (o.parentValue ?? '') === (parent ?? '')));
  const known = new Set(active.map((o) => o.value));
  const current = value ?? '';
  const options: ComboboxOption[] = [
    ...(current && !known.has(current) ? [{ value: current, label: current }] : []),
    ...active.map((o) => ({ value: o.value, label: o.label })),
  ];
  return (
    <CrCombobox value={current} options={options} onChange={onChange}
      placeholder={placeholder} className={className} disabled={disabled} />
  );
}

/**
 * The CR fields that name a record the app already owns — a user, a project, a
 * product module — read from the real thing, never from an editable option list.
 * A list of typed-in names would be a second, drifting copy of a screen that
 * already manages those records, and a value added to it could never become the
 * user/project/module it is pretending to be.
 *
 * The stored value is still the display name, exactly as when these came from an
 * option list, so existing change requests read back unchanged; a stored name
 * that no longer matches a live record is kept as an option so it is not
 * silently dropped.
 */
export type EntitySource = 'person' | 'project' | 'module';

const ENTITY_QUERIES: Record<EntitySource, { queryKey: unknown[]; queryFn: () => Promise<string[]> }> = {
  // Staff users; `/api/users` already excludes customer contacts.
  person: {
    queryKey: ['cr-entities', 'person'],
    queryFn: async () => {
      const users = (await api.get('/api/users')).data as {
        username: string; name?: string | null; isActive: boolean;
      }[];
      return users.filter((u) => u.isActive).map((u) => u.name?.trim() || u.username);
    },
  },
  project: {
    queryKey: ['cr-entities', 'project'],
    queryFn: async () => {
      const projects = (await api.get('/api/projects')).data as { name: string }[];
      return projects.map((p) => p.name);
    },
  },
  // Every product module the tenant has defined, flattened across products.
  module: {
    queryKey: ['cr-entities', 'module'],
    queryFn: async () => {
      const products = (await api.get('/api/products')).data as {
        modules?: { name: string }[];
      }[];
      return products.flatMap((p) => (p.modules ?? []).map((m) => m.name));
    },
  },
};

export function EntitySelect({
  source, value, onChange, placeholder = 'None', className = 'w-full', disabled,
}: {
  source: EntitySource;
  value?: string | null;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}) {
  const { data = [] } = useQuery(ENTITY_QUERIES[source]);
  const names = [...new Set(data.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const current = value ?? '';
  const options: ComboboxOption[] = [
    ...(current && !names.includes(current) ? [current] : []),
    ...names,
  ].map((n) => ({ value: n, label: n }));
  return (
    <CrCombobox value={current} options={options} onChange={onChange}
      placeholder={placeholder} className={className} disabled={disabled} />
  );
}
