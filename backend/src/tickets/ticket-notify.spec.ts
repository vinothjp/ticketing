import { planDelivery, recipientsInOrder, splitOneEmail } from './ticket-notify';

const agent = { id: 'agent-1', email: 'a1@provider.test' };
const client = { id: 'contact-1', email: 'ada@acme.test' };

describe('planDelivery — the Email Configuration rows, per person', () => {
  it('bells everyone in a row with Bell ticked except the helpdesk, which still gets the email', () => {
    const { deliveries, helpdesk } = planDelivery(
      [{ recipients: ['REQUESTOR', 'HELPDESK_EMAIL', 'ASSIGNED_AGENT'], email: true, bell: true }],
      { REQUESTOR: [client], ASSIGNED_AGENT: [agent] },
    );
    expect(helpdesk).toBe(true);
    expect(deliveries.map((d) => [d.person.id, d.email, d.bell])).toEqual([
      ['contact-1', true, true],
      ['agent-1', true, true],
    ]);
  });

  it('unions an event\'s rows, so one row can bell and another email the same person', () => {
    const { deliveries } = planDelivery(
      [
        { recipients: ['ASSIGNED_AGENT'], email: true, bell: false },
        { recipients: ['TENANT_ADMINS'], email: false, bell: true },
      ],
      { ASSIGNED_AGENT: [agent], TENANT_ADMINS: [agent] },
    );
    expect(deliveries).toHaveLength(1);
    // Told once, in the agent's wording rather than the admins'.
    expect(deliveries[0]).toEqual(expect.objectContaining({ role: 'ASSIGNED_AGENT', email: true, bell: true }));
  });

  it('never bells an address with no user behind it', () => {
    const { deliveries } = planDelivery(
      [{ recipients: ['REQUESTOR'], email: true, bell: true }],
      { REQUESTOR: [{ id: null, email: 'someone@acme.test' }] },
    );
    expect(deliveries[0]).toEqual(expect.objectContaining({ email: true, bell: false }));
  });

  it('puts client sends first and drops whoever is skipped', () => {
    const { deliveries, helpdesk } = planDelivery(
      [{ recipients: ['TENANT_ADMINS', 'REQUESTOR'], email: true, bell: false }],
      { TENANT_ADMINS: [{ id: 'admin-1', email: 'x@p.test' }, { id: 'admin-2', email: 'y@p.test' }], REQUESTOR: [client] },
      (p) => p.id === 'admin-1',
    );
    expect(helpdesk).toBe(false);
    expect(deliveries.map((d) => d.person.id)).toEqual(['contact-1', 'admin-2']);
  });
});

describe('splitOneEmail', () => {
  const rows = [
    { recipients: ['REQUESTOR', 'HELPDESK_EMAIL'], email: true, bell: true },
    { recipients: ['ASSIGNED_AGENT', 'TENANT_ADMINS'], email: true, bell: false },
  ];
  const people = {
    REQUESTOR: [{ id: 'contact-1', email: 'client@acme.test' }],
    TENANT_ADMINS: [{ id: 'admin-1', email: 'admin@p.test' }],
  };
  const mails = () => planDelivery(rows, people).deliveries;
  const order = recipientsInOrder(rows);

  it('sends separate emails when nothing is starred', () => {
    expect(splitOneEmail(mails(), null, order, null)).toBeNull();
  });

  it('puts the starred recipient in To and everyone else on CC', () => {
    const one = splitOneEmail(mails(), 'TENANT_ADMINS', order, null)!;
    expect(one.to.map((d) => d.person.id)).toEqual(['admin-1']);
    expect(one.cc.map((d) => d.person.id)).toEqual(['contact-1']);
  });

  it('falls to the next recipient down the row when the starred one names nobody', () => {
    // No agent on the ticket yet: the requestor (first in the row) takes To.
    const one = splitOneEmail(mails(), 'ASSIGNED_AGENT', order, null)!;
    expect(one.to.map((d) => d.person.id)).toEqual(['contact-1']);
    expect(one.cc.map((d) => d.person.id)).toEqual(['admin-1']);
  });

  it('can put the helpdesk address in To', () => {
    const one = splitOneEmail(mails(), 'HELPDESK_EMAIL', order, 'help@p.test')!;
    expect(one.helpdeskTo).toBe(true);
    expect(one.cc).toHaveLength(2);
  });
});
