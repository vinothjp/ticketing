import type { HelpEntry } from './types';

/** Help for the Clients and Products screens (and the customer's My Products). */
export const CLIENT_HELP: HelpEntry[] = [
  // ---- Clients ----
  {
    path: '/admin/customer-companies/new',
    guide: {
      title: 'New Client',
      intro: 'Add a client company whose people will log in and raise tickets.',
      steps: [
        '**Client details**: logo, name, short name and company code (the next free number is suggested), and the maximum number of contacts.',
        'Pick the **Client type**: **Implementation** (services only) or **AMC** (support contract).',
        'Fill in the contact person, email, phone and region.',
        '**Customer admin**: create the client’s admin login, or link an existing unlinked one. They are emailed a welcome with a temporary password.',
        'Click **Save**, then open **Products & consultants** to assign products and terms.',
      ],
      notes: [
        'Every client has exactly one customer admin — it is how the client logs in and manages their own people.',
        'The company code must be unique; client names may repeat.',
      ],
    },
  },
  {
    path: '/admin/customer-companies/:companyId/edit',
    guide: {
      title: 'Edit Client',
      intro: 'Change a client’s details, type, contact and customer admin.',
      steps: [
        'Edit the client details and contact, then click **Save**.',
        'The switch beside the name makes the client **Active** or **Inactive** — an inactive client can’t raise tickets or change requests.',
        'Changing the **Client type** asks to confirm first.',
        'The **Customer admin** card changes or unlinks the client’s admin; **People** shows everyone the client has added.',
        '**Products & consultants** opens the client’s products, terms and consultants.',
      ],
      notes: [
        'Switching a client to **Implementation** clears every AMC term (coverage, hours, visits, PO).',
        'The client’s own people are managed by their customer admin, on their **Team** screen.',
      ],
    },
  },
  {
    path: '/admin/clients/:companyId/assign',
    guide: {
      title: 'Assign a Product',
      intro: 'Add one of your products to this client.',
      steps: [
        'Choose the **Product**.',
        'For a per-product AMC client, set its coverage: **Warranty** or **AMC**, the dates, support hours and visits.',
        'Pick its consultants and, if technical assistance is used, its categories.',
        'For SAP S/4HANA, choose the deployment model.',
        'Click **Assign**.',
      ],
      notes: ['On a shared contract or an Implementation client, only the product (and its consultants) is added — the terms live on the client.'],
    },
  },
  {
    path: '/admin/clients/:companyId/products/:cpId',
    guide: (a) => ({
      title: 'Client Product',
      intro: 'One product as this client has it: its coverage, terms, consultants and project manager.',
      steps: [
        '**Coverage** shows how much of the term, support hours and site visits have been used.',
        ...(a === 'admin'
          ? [
              '**Terms**: warranty or AMC, dates, hours and visits; **Support hours settings** say how hours are counted. Click **Save terms**.',
              'Pick the **Project manager** — they follow this product’s tickets and decide reopen requests.',
              'Set the consultants per module and track, then **Save consultants**. The first in each cell is the primary.',
              'Switch modules off for this client if they don’t use them; every module off makes the product inactive for them.',
            ]
          : ['Read the terms, project manager and consultants. The client’s account manager and this product’s project manager change them as an Admin does (only an Admin picks the project manager); Managers may assign consultants.']),
      ],
      notes: [
        'The order of consultants is the auto-assignment order — the primary gets tickets first, then work spreads by load.',
        'Warranty is free, so it never carries a contract amount.',
      ],
    }),
  },
  {
    path: '/admin/clients/:companyId',
    guide: (a) => ({
      title: 'Products & Consultants',
      intro: 'A client’s workspace: their products, contract, consultants and ticket settings.',
      steps: [
        '**Products** lists what the client has — click one for its terms and consultants. **Assign a product** adds another.',
        'An AMC client has a **Contract type**: per product, or one shared customer contract.',
        '**Ticket assignment**: whether tickets are auto-assigned to the client’s consultants, and who may close their tickets.',
        '**Default consultants** are used for any product without its own.',
        ...(a === 'admin' ? ['Pick the client’s **Account manager** at the top.'] : []),
      ],
      notes: [
        'Changing the contract type clears the terms of the type being switched to — you re-enter them.',
        'The client’s account manager and its project managers edit this screen as an Admin does; only an Admin or the account manager assigns or removes a product.',
        'What the client pays is shown to Admins and to the client’s account manager and project managers.',
      ],
    }),
  },
  {
    path: '/admin/customer-companies',
    guide: (a) => ({
      title: 'Clients',
      intro: 'Every client company whose people can log in and raise tickets.',
      steps: [
        'Search by name or code, and filter by type, account manager, status and product.',
        a === 'admin' ? 'Click a client to edit it. The boxes icon opens its products and consultants.' : 'Click a client to open its products, terms and consultants. On a client you are the account manager or a project manager of, it opens Edit Client instead.',
        ...(a === 'admin'
          ? [
              '**New Client** adds one.',
              '**Import** / **Export** move clients, client products and consultants in and out by spreadsheet. **Send welcome emails** emails customer admins their login — tick the clients, or with none ticked it goes to the clients shown (search to narrow) not sent one yet; a send to more than one client asks you to confirm.',
            ]
          : []),
      ],
      notes: ['Drag a column heading’s edge to resize it; double-click to reset.'],
    }),
  },

  // ---- Products ----
  {
    path: '/admin/products/new',
    guide: {
      title: 'New Product',
      intro: 'Add a product you support.',
      steps: [
        'Give it a name, code and logo.',
        'Add its **modules**, and the tracks each one offers (Technical, Functional, Other).',
        'Choose **Assign consultants**: for the whole product, or per module.',
        'Click **Create**, then add consultants and technical assistance categories.',
      ],
    },
  },
  {
    path: '/admin/products/:id/edit',
    guide: (a) => ({
      title: 'Product',
      intro: 'A product’s modules, consultants and technical assistance.',
      steps: [
        ...(a === 'admin' ? ['Edit the name, code, logo and modules, then **Save**.'] : []),
        'Set the consultants for the product or for each module and track. The first is the primary.',
        'Pick the technical assistance categories that apply, and their consultants — the first is the category’s lead.',
      ],
      notes: [
        'These consultants are used when a client has none of their own for this product.',
        'Switching between whole-product and per-module consultants removes the other mode’s consultants (it asks first).',
      ],
    }),
  },
  {
    path: '/admin/product-requests',
    guide: {
      title: 'Product Requests',
      intro: 'Clients asking to start using one of your products.',
      steps: [
        'Read each request — who asked, for which product, and their note.',
        '**Grant** it to assign the product, setting its warranty or AMC terms.',
        '**Decline** it with a reason the client sees.',
      ],
      notes: ['A client’s account manager may decide their requests too.'],
    },
  },
  {
    path: '/admin/products',
    guide: (a) => ({
      title: 'Products',
      intro: 'The products you support, with their modules and consultants.',
      steps: [
        'Search by name.',
        a === 'admin' ? 'Click a product to edit its modules and consultants. **Add product** adds one.' : 'Click a product to see or assign its consultants.',
        '**Import** / **Export** move product consultants in and out by spreadsheet.',
      ],
    }),
  },

  // ---- Customer ----
  {
    path: '/my-products',
    guide: {
      title: 'My Products',
      intro: 'The products you use from your provider, with your coverage and the support left.',
      steps: [
        'Each card shows the coverage dates, support hours used and left, and site visits this month.',
        '**Request product** asks the provider to add another product — they’ll be in touch.',
      ],
      notes: ['When support hours run low, raising new tickets may be limited — speak to your account manager.'],
    },
  },
];
