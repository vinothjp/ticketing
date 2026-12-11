import { useQuery } from '@tanstack/react-query';
import api from '../../../lib/api';
import { type ChangeRequest } from '../changeRequestMeta';
import { docList, type CrDoc } from '../CustomerCommercial';
import CrAttachments from './CrAttachments';

/**
 * The provider's Documents tab, laid out as the customer's (client request):
 * three plain columns — the customer's requirement, the FSD last sent to them
 * (the copy kept on that send) and Others: the provider's own documents
 * (emails, minutes, …; entityType 'supportive', titled from `doc_title`).
 */
/** `canEdit`: may add or remove the provider's own documents — a handler (client request). */
export default function SupportiveDocumentsTab({ cr, canEdit = true }: { cr: ChangeRequest; canEdit?: boolean }) {
  const { data: requirement = [] } = useQuery<CrDoc[]>({
    queryKey: ['cr-attachments', cr.id, 'requirement'],
    queryFn: async () => (await api.get(`/api/change-requests/${cr.id}/attachments`, { params: { entityType: 'requirement' } })).data,
  });
  const { data: fsdSends = [] } = useQuery<{ id: string; files?: { fileName?: string | null; filePath?: string | null; url?: string | null }[] | null }[]>({
    queryKey: ['cr-approval-history', cr.id, 'FSD'],
    queryFn: async () => (await api.get(`/api/change-requests/${cr.id}/approval-history`, { params: { kind: 'FSD' } })).data,
  });
  const last = fsdSends[fsdSends.length - 1];
  const fsd: CrDoc[] = (last?.files ?? []).map((f, i) => ({ id: `${last.id}-${i}`, entityType: 'fsd', ...f }));

  return (
    <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
      <div className="min-w-0 space-y-2">
        <div className="text-sm font-semibold text-foreground">Customer's requirement</div>
        {docList(requirement)}
      </div>
      <div className="min-w-0 space-y-2">
        <div className="text-sm font-semibold text-foreground">Functional specification</div>
        {docList(fsd)}
      </div>
      <div className="min-w-0 space-y-2">
        <div className="text-sm font-semibold text-foreground">Others</div>
        <CrAttachments crId={cr.id} entityType="supportive" withTitle titleListKey="doc_title" canEdit={canEdit} />
      </div>
    </div>
  );
}
