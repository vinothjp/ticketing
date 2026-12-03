import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { staffLabel } from '@/lib/staffLabel';

export type FieldDataType =
  | 'TEXT' | 'TEXTAREA' | 'NUMBER' | 'SELECT' | 'MULTI_SELECT' | 'RADIO'
  | 'MULTI_SELECT_USER' | 'DATE' | 'DATETIME' | 'BOOLEAN' | 'EMAIL_LIST'
  | 'PHONE' | 'FILE' | 'SYSTEM';

export interface FieldOption { value: string; label: string; }

export interface MergedTemplateField {
  id?: string;
  fieldKey: string;
  isCustom?: boolean;
  visibility: 'VISIBLE' | 'HIDDEN';
  requirement: 'MANDATORY' | 'OPTIONAL';
  readOnly: boolean;
  sortOrder: number;
  label: string;
  group: 'ticket_info' | 'ticket_detail' | 'root_cause';
  dataType: FieldDataType;
  picklistKey?: string | null;
  options?: FieldOption[] | null;
  placeholder?: string | null;
  systemManaged: boolean;
  storage?: 'column' | 'json';
  helperText: string;
}

interface Option { value: string; label: string; }
interface UserOption { id: string; username: string; name?: string | null; }

export default function DynamicTicketField({
  field,
  value,
  onChange,
  error,
  options,
  users,
  systemDisplayValue,
  files,
  onFilesChange,
  hideHelperText,
}: {
  field: MergedTemplateField;
  value: any;
  onChange: (v: any) => void;
  error?: string;
  options?: Option[];
  users?: UserOption[];
  systemDisplayValue?: string;
  files?: File[];
  onFilesChange?: (files: File[]) => void;
  /** The Create Ticket form suppresses per-field hints; the designer preview keeps them. */
  hideHelperText?: boolean;
}) {
  const required = field.requirement === 'MANDATORY';
  const disabled = field.readOnly;
  // Custom fields carry their own inline options; catalog selects get them via the `options` prop (picklist).
  const choiceOptions: Option[] = field.isCustom ? (field.options ?? []) : (options ?? []);

  // Attachment constraints: max 5 MB + allowed types (from the field's options).
  const MAX_FILE_MB = 5;
  const acceptTypes = (field.options ?? []).map((o) => o.value).join(',');
  const [fileError, setFileError] = useState('');
  const handleFiles = (list: FileList | null) => {
    const chosen = Array.from(list ?? []);
    const exts = acceptTypes ? acceptTypes.toLowerCase().split(',').map((s) => s.trim()) : null;
    const rejected: string[] = [];
    const valid = chosen.filter((f) => {
      if (f.size > MAX_FILE_MB * 1024 * 1024) { rejected.push(`${f.name} — over ${MAX_FILE_MB} MB`); return false; }
      if (exts) {
        const ext = '.' + (f.name.split('.').pop() ?? '').toLowerCase();
        if (!exts.includes(ext)) { rejected.push(`${f.name} — type not allowed`); return false; }
      }
      return true;
    });
    setFileError(rejected.length ? rejected.join('; ') : '');
    onFilesChange?.(valid);
  };

  return (
    <div className="space-y-1.5">
      <label className="text-sm font-medium text-foreground">
        {field.label}
        {required && !field.systemManaged && <span className="ml-0.5 text-destructive">*</span>}
      </label>

      {field.dataType === 'SYSTEM' && (
        <Input disabled value={systemDisplayValue ?? ''} />
      )}

      {field.dataType === 'TEXT' && (
        <Input value={value ?? ''} disabled={disabled} placeholder={field.placeholder ?? ''} onChange={(e) => onChange(e.target.value)} />
      )}

      {field.dataType === 'TEXTAREA' && (
        <Textarea rows={4} value={value ?? ''} disabled={disabled} placeholder={field.placeholder ?? ''} onChange={(e) => onChange(e.target.value)} />
      )}

      {field.dataType === 'NUMBER' && (
        <Input type="number" value={value ?? ''} disabled={disabled} placeholder={field.placeholder ?? ''} onChange={(e) => onChange(e.target.value)} />
      )}

      {field.dataType === 'PHONE' && (
        <Input type="tel" value={value ?? ''} disabled={disabled} placeholder={field.placeholder ?? '+1 555 010 0000'} onChange={(e) => onChange(e.target.value)} />
      )}

      {field.dataType === 'DATE' && (
        // Sized to a date, not the whole column (client request).
        <Input type="date" className="max-w-48" value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      )}

      {field.dataType === 'DATETIME' && (
        <Input
          type="datetime-local"
          className="max-w-64"
          value={value ?? ''}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      )}

      {field.dataType === 'BOOLEAN' && (
        <div>
          <Switch checked={!!value} disabled={disabled} onCheckedChange={onChange} />
        </div>
      )}

      {field.dataType === 'EMAIL_LIST' && (
        <Input
          value={value ?? ''}
          disabled={disabled}
          placeholder="alice@example.com, bob@example.com"
          onChange={(e) => onChange(e.target.value)}
        />
      )}

      {field.dataType === 'SELECT' && (
        <Select value={value || undefined} disabled={disabled} onValueChange={onChange}>
          <SelectTrigger className="w-full"><SelectValue placeholder="Select..." /></SelectTrigger>
          <SelectContent>
            {choiceOptions.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {field.dataType === 'RADIO' && (
        <RadioGroup value={value || undefined} disabled={disabled} onValueChange={onChange}>
          {choiceOptions.map((o) => (
            <label key={o.value} className="flex items-center gap-2 text-sm text-foreground">
              <RadioGroupItem value={o.value} />
              {o.label}
            </label>
          ))}
        </RadioGroup>
      )}

      {field.dataType === 'MULTI_SELECT' && (
        <div className="space-y-2 rounded-lg border p-3">
          {choiceOptions.length === 0 && <p className="text-sm text-muted-foreground">No options.</p>}
          {choiceOptions.map((o) => {
            const selected: string[] = value ?? [];
            return (
              <label key={o.value} className="flex items-center gap-2 text-sm text-foreground">
                <Checkbox
                  checked={selected.includes(o.value)}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    onChange(checked ? [...selected, o.value] : selected.filter((v) => v !== o.value))
                  }
                />
                {o.label}
              </label>
            );
          })}
        </div>
      )}

      {field.dataType === 'MULTI_SELECT_USER' && (
        <div className="space-y-2 rounded-lg border p-3">
          {(users ?? []).length === 0 && <p className="text-sm text-muted-foreground">No users available.</p>}
          {(users ?? []).map((u) => {
            const selected: string[] = value ?? [];
            return (
              <div key={u.id} className="flex items-center gap-2">
                <Checkbox
                  checked={selected.includes(u.id)}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    onChange(checked ? [...selected, u.id] : selected.filter((id) => id !== u.id))
                  }
                />
                <span className="text-sm text-foreground">{staffLabel(u)}</span>
              </div>
            );
          })}
        </div>
      )}

      {field.dataType === 'FILE' && (
        <div>
          <Input
            type="file"
            multiple
            disabled={disabled}
            accept={acceptTypes || undefined}
            onChange={(e) => handleFiles(e.target.files)}
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            Max {MAX_FILE_MB} MB{acceptTypes ? ` · ${(field.options ?? []).map((o) => o.label).join(', ')}` : ''}
          </p>
          {fileError && <p className="mt-1 text-xs text-destructive">{fileError}</p>}
          {!!files?.length && (
            <ul className="mt-1 text-xs text-muted-foreground">
              {files.map((f) => <li key={f.name}>{f.name}</li>)}
            </ul>
          )}
        </div>
      )}

      {error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : (
        !hideHelperText && field.helperText && <p className="text-xs text-muted-foreground">{field.helperText}</p>
      )}
    </div>
  );
}
