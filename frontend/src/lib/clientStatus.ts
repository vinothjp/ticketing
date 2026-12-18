import { useQuery } from '@tanstack/react-query';
import api from './api';

/** What an inactive client's people read on a greyed New ticket / New CR button. */
export const INACTIVE_CLIENT_HINT =
  'Your provider has made your account inactive, so you can’t raise new tickets or change requests. Please contact them.';

/**
 * Whether the signed-in customer contact's company has been made inactive by
 * the provider — read off the header's `['my-client']` query, so it costs no
 * extra request. Always false for staff. The server refuses the create anyway.
 */
export function useClientInactive() {
  const { data } = useQuery<{ customerCompany?: { status?: string } | null } | null>({
    queryKey: ['my-client'],
    queryFn: async () => (await api.get('/api/auth/me/client')).data,
  });
  const status = data?.customerCompany?.status;
  return !!status && status !== 'ACTIVE';
}

/** Hover text on a product greyed in a New Ticket / New CR product list. */
export const INACTIVE_PRODUCT_HINT =
  'This product is inactive — every one of its modules is switched off for this client, so new tickets and change requests can’t be raised on it.';

/**
 * Hover text on a module greyed in the New Ticket form's module list — worded
 * for the client's own people (client request), and for staff raising on their behalf.
 */
export const inactiveModuleHint = (customer: boolean) => customer
  ? 'Your provider has made this module inactive for you.'
  : 'This module is switched off for this client, so new tickets can’t be raised on it.';
