import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as bcrypt from 'bcryptjs';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

async function main() {
  // --- Platform level: Super Admin (no client) ---
  // Role.clientId is nullable, and Postgres doesn't enforce uniqueness across
  // NULLs, so the (clientId, name) unique constraint can't drive an upsert
  // here — find-or-create instead to stay idempotent.
  let superAdminRole = await prisma.role.findFirst({
    where: { clientId: null, name: 'SuperAdmin' },
  });
  if (!superAdminRole) {
    superAdminRole = await prisma.role.create({
      data: {
        name: 'SuperAdmin',
        description: 'Manages clients and licenses',
        clientId: null,
      },
    });
  }

  const superAdminPasswordHash = await bcrypt.hash('SuperAdmin@123', 12);
  const superAdminUser = await prisma.user.upsert({
    where: { email: 'superadmin@rbac.com' },
    update: {},
    create: {
      username: 'superadmin',
      email: 'superadmin@rbac.com',
      passwordHash: superAdminPasswordHash,
      clientId: null,
    },
  });

  await prisma.userRole.upsert({
    where: {
      userId_roleId: { userId: superAdminUser.id, roleId: superAdminRole.id },
    },
    update: {},
    create: { userId: superAdminUser.id, roleId: superAdminRole.id },
  });

  // --- Sample client: Acme Corp ---
  const client = await prisma.client.upsert({
    where: { code: 'ACME' },
    update: {},
    create: {
      name: 'Acme Corp',
      code: 'ACME',
      contactEmail: 'ops@acme.example',
      status: 'ACTIVE',
    },
  });

  await prisma.license.upsert({
    where: { clientId: client.id },
    update: {},
    create: {
      clientId: client.id,
      plan: 'Enterprise',
      maxUsers: 25,
      startDate: new Date(),
      expiryDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      status: 'ACTIVE',
    },
  });

  // Create admin role (scoped to Acme Corp)
  const adminRole = await prisma.role.upsert({
    where: { clientId_name: { clientId: client.id, name: 'Admin' } },
    update: {},
    create: {
      name: 'Admin',
      description: 'Full access to all forms',
      clientId: client.id,
    },
  });

  const viewerRole = await prisma.role.upsert({
    where: { clientId_name: { clientId: client.id, name: 'Viewer' } },
    update: {},
    create: {
      name: 'Viewer',
      description: 'Read-only access',
      clientId: client.id,
    },
  });

  // Create sample forms (global catalog)
  const forms = [
    'Users',
    'Roles',
    'Invoices',
    'Reports',
    'Settings',
    'TicketTemplates',
    'Tickets',
  ];
  const createdForms = [];
  for (const f of forms) {
    const form = await prisma.appForm.upsert({
      where: { name: f },
      update: {},
      create: { name: f, displayName: f, description: `${f} management form` },
    });
    createdForms.push(form);
  }

  // Admin gets full permissions on all forms
  for (const form of createdForms) {
    await prisma.formPermission.upsert({
      where: { roleId_formId: { roleId: adminRole.id, formId: form.id } },
      update: {},
      create: {
        roleId: adminRole.id,
        formId: form.id,
        canCreate: true,
        canUpdate: true,
        canView: true,
        canDelete: true,
        canExport: true,
        canImport: true,
      },
    });
  }

  // Viewer gets view only
  for (const form of createdForms) {
    await prisma.formPermission.upsert({
      where: { roleId_formId: { roleId: viewerRole.id, formId: form.id } },
      update: {},
      create: {
        roleId: viewerRole.id,
        formId: form.id,
        canCreate: false,
        canUpdate: false,
        canView: true,
        canDelete: false,
        canExport: false,
        canImport: false,
      },
    });
  }

  // Create tenant admin user
  const passwordHash = await bcrypt.hash('Admin@123', 12);
  const adminUser = await prisma.user.upsert({
    where: { email: 'svpcricket1995@gmail.com' },
    update: {},
    create: {
      username: 'admin',
      email: 'svpcricket1995@gmail.com',
      passwordHash,
      clientId: client.id,
    },
  });

  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: adminUser.id, roleId: adminRole.id } },
    update: {},
    create: { userId: adminUser.id, roleId: adminRole.id },
  });

  // --- Sample agent users (non-admin, Viewer role) — used as ticket technicians/task assignees ---
  const agentPasswordHash = await bcrypt.hash('Admin@123', 12);
  const agentIds: Record<string, string> = {};
  for (const name of ['agent1', 'agent2', 'agent3', 'agent4', 'agent5', 'agent6', 'agent7', 'agent8', 'agent9', 'agent10', 'agent11', 'agent12', 'agent13', 'agent14', 'agent15', 'agent16']) {
    const agent = await prisma.user.upsert({
      where: { email: `${name}@acme.example` },
      update: {},
      create: {
        username: name,
        email: `${name}@acme.example`,
        passwordHash: agentPasswordHash,
        clientId: client.id,
      },
    });
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: agent.id, roleId: viewerRole.id } },
      update: {},
      create: { userId: agent.id, roleId: viewerRole.id },
    });
    agentIds[name] = agent.id;
  }

  // --- Ticketing master data (Acme Corp) — values per the Support Ticket spec ---
  const priorityOptions = [
    { value: 'critical', label: 'Critical' },
    { value: 'high', label: 'High' },
    { value: 'medium', label: 'Medium' },
    { value: 'low', label: 'Low' },
  ];
  const statusOptions = [
    { value: 'Open', label: 'Open' },
    { value: 'On Hold', label: 'On Hold' },
    { value: 'In Progress', label: 'In Progress' },
    { value: 'Awaiting Vendor Update', label: 'Awaiting for Customer Action' },
    { value: 'Awaiting End-user Response', label: 'Awaiting End-user Response' },
    { value: 'Assigned', label: 'Assigned' },
    { value: 'Approval Pending', label: 'Approval Pending' },
    { value: 'Resolved', label: 'Resolved' },
    { value: 'Closed', label: 'Closed' },
    { value: 'Rejected', label: 'Rejected' },
  ];
  const departmentOptions = [
    { value: 'it', label: 'IT' },
    { value: 'hr', label: 'HR' },
    { value: 'finance', label: 'Finance' },
    { value: 'operations', label: 'Operations' },
  ];
  const categoryOptions = [
    { value: 'OS', label: 'OS' },
    { value: 'Networking', label: 'Networking' },
    { value: 'Software', label: 'Software' },
    { value: 'Downtime', label: 'Downtime' },
    { value: 'Security', label: 'Security' },
  ];
  const subCategoryOptions = [
    { value: 'Windows', label: 'Windows', parentValue: 'OS' },
    { value: 'Linux', label: 'Linux', parentValue: 'OS' },
    { value: 'LAN / WAN', label: 'LAN / WAN', parentValue: 'Networking' },
    { value: 'VPN', label: 'VPN', parentValue: 'Networking' },
    { value: 'Email', label: 'Email', parentValue: 'Software' },
    { value: 'ERP', label: 'ERP', parentValue: 'Software' },
    { value: 'Server', label: 'Server', parentValue: 'Downtime' },
    { value: 'Access', label: 'Access', parentValue: 'Security' },
    { value: 'Malware', label: 'Malware', parentValue: 'Security' },
  ];
  const requestTypeOptions = [
    { value: 'Service Request', label: 'Service Request' },
    { value: 'Incident', label: 'Incident' },
    { value: 'Issue', label: 'Issue' },
    { value: 'Preventive Maintenance', label: 'Preventive Maintenance' },
    { value: 'Doubt Clarification', label: 'Doubt Clarification' },
  ];
  const resolutionCodeOptions = [
    { value: 'Fixed', label: 'Fixed' },
    { value: 'Workaround', label: 'Workaround Provided' },
    { value: 'Not Reproducible', label: 'Not Reproducible' },
    { value: 'Duplicate', label: 'Duplicate' },
    { value: 'No Action Needed', label: 'No Action Needed' },
  ];
  // Knowledge Base taxonomy (dropdowns in the KB editor).
  const kbModuleOptions = [
    { value: 'Email', label: 'Email' },
    { value: 'Network', label: 'Network' },
    { value: 'ERP', label: 'ERP' },
    { value: 'Hardware', label: 'Hardware' },
    { value: 'Security', label: 'Security' },
  ];
  const kbCategoryOptions = [
    { value: 'Software', label: 'Software' },
    { value: 'Hardware', label: 'Hardware' },
    { value: 'Account', label: 'Account' },
    { value: 'Networking', label: 'Networking' },
  ];
  const kbSubCategoryOptions = [
    { value: 'Installation', label: 'Installation', parentValue: 'Software' },
    { value: 'Configuration', label: 'Configuration', parentValue: 'Software' },
    { value: 'Printer', label: 'Printer', parentValue: 'Hardware' },
    { value: 'Laptop', label: 'Laptop', parentValue: 'Hardware' },
    { value: 'Password Reset', label: 'Password Reset', parentValue: 'Account' },
    { value: 'Access Request', label: 'Access Request', parentValue: 'Account' },
    { value: 'VPN', label: 'VPN', parentValue: 'Networking' },
    { value: 'WiFi', label: 'WiFi', parentValue: 'Networking' },
  ];

  const picklists: {
    listKey: string;
    value: string;
    label: string;
    parentValue?: string;
  }[] = [
    ...priorityOptions.map((o) => ({ listKey: 'priority', ...o })),
    ...statusOptions.map((o) => ({ listKey: 'ticketStatus', ...o })),
    ...departmentOptions.map((o) => ({ listKey: 'department', ...o })),
    ...categoryOptions.map((o) => ({ listKey: 'ticketCategory', ...o })),
    ...subCategoryOptions.map((o) => ({ listKey: 'subCategory', ...o })),
    ...requestTypeOptions.map((o) => ({ listKey: 'requestType', ...o })),
    ...resolutionCodeOptions.map((o) => ({ listKey: 'resolutionCode', ...o })),
    ...kbModuleOptions.map((o) => ({ listKey: 'kbModule', ...o })),
    ...kbCategoryOptions.map((o) => ({ listKey: 'kbCategory', ...o })),
    ...kbSubCategoryOptions.map((o) => ({ listKey: 'kbSubCategory', ...o })),
  ];

  // Replace the picklist master so values match the spec exactly (dev data).
  await prisma.picklistOption.deleteMany({ where: { clientId: client.id } });
  await prisma.picklistOption.createMany({
    data: picklists.map((p, i) => ({ clientId: client.id, sortOrder: i, ...p })),
  });

  // --- SLA master (Priority -> resolution hours) ---
  const slaPolicies = [
    { priority: 'critical', resolutionHours: 4, responseHours: 1 },
    { priority: 'high', resolutionHours: 8, responseHours: 2 },
    { priority: 'medium', resolutionHours: 24, responseHours: 4 },
    { priority: 'low', resolutionHours: 72, responseHours: 8 },
  ];
  for (const s of slaPolicies) {
    await prisma.slaPolicy.upsert({
      where: { clientId_priority: { clientId: client.id, priority: s.priority } },
      update: { resolutionHours: s.resolutionHours, responseHours: s.responseHours },
      create: { clientId: client.id, ...s },
    });
  }

  // --- Ticket templates (Acme Corp) ---
  type FieldSpec = {
    fieldKey?: string;
    isCustom?: boolean;
    label?: string;
    dataType?: string;
    group?: string;
    placeholder?: string;
    options?: { value: string; label: string }[];
    requirement?: 'MANDATORY' | 'OPTIONAL';
  };
  type TemplateSpec = {
    name: string;
    category: string;
    icon: string;
    color: string;
    descriptionGuidance?: string;
    fields: FieldSpec[];
  };

  const optSlug = (label: string) =>
    label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const opts = (...labels: string[]) =>
    labels.map((label) => ({ value: optSlug(label), label }));
  // Change Management's own option values (value = label), so a Change Request
  // ticket's answer is the CR list's value as it stands.
  const crOpts = (...labels: string[]) => labels.map((label) => ({ value: label, label }));
  const sys = (fieldKey: string, requirement: 'MANDATORY' | 'OPTIONAL' = 'OPTIONAL'): FieldSpec => ({
    fieldKey,
    isCustom: false,
    requirement,
  });
  const cf = (
    label: string,
    dataType: string,
    extra: Partial<FieldSpec> = {},
  ): FieldSpec => ({
    isCustom: true,
    label,
    dataType,
    group: 'ticket_detail',
    requirement: 'OPTIONAL',
    ...extra,
  });

  const templateSpecs: TemplateSpec[] = [
    {
      name: 'IT Incident',
      category: 'Incident',
      icon: 'alert-triangle',
      color: '#e11d48',
      descriptionGuidance:
        'Describe the issue, what you were doing when it happened, and any error messages you saw.',
      fields: [
        sys('subject', 'MANDATORY'),
        sys('description', 'MANDATORY'),
        sys('attachments'),
        sys('requestType', 'MANDATORY'),
        sys('department'),
        sys('ticketCategory'),
        sys('subCategory'),
        sys('priority', 'MANDATORY'),
        cf('Impact', 'SELECT', { group: 'ticket_info', requirement: 'MANDATORY', options: opts('High', 'Medium', 'Low') }),
        cf('Urgency', 'SELECT', { group: 'ticket_info', options: opts('High', 'Medium', 'Low') }),
        sys('customerConfirmation'),
        sys('rootCauseCategory'),
        sys('rootCauseDescription'),
        sys('correctionAction'),
        sys('preventionAction'),
        sys('lessonsLearned'),
      ],
    },
    {
      name: 'IT Service Request',
      category: 'Service Request',
      icon: 'settings',
      color: '#2563eb',
      descriptionGuidance: 'Tell us what you need and why.',
      fields: [
        sys('subject', 'MANDATORY'),
        sys('description'),
        sys('department'),
        cf('Request category', 'SELECT', { group: 'ticket_info', requirement: 'MANDATORY', options: opts('Hardware', 'Software', 'Access') }),
        cf('Item needed', 'TEXT', { placeholder: 'e.g. Dell 27" monitor' }),
        cf('Needed by', 'DATE', { group: 'ticket_info' }),
        sys('priority'),
      ],
    },
    {
      name: 'Bug Report',
      category: 'Problem',
      icon: 'bug',
      color: '#d97706',
      descriptionGuidance: 'A clear, reproducible bug report helps us fix it faster.',
      fields: [
        sys('subject', 'MANDATORY'),
        sys('attachments'),
        cf('Steps to reproduce', 'TEXTAREA', { requirement: 'MANDATORY', placeholder: '1. …\n2. …\n3. …' }),
        cf('Expected result', 'TEXTAREA'),
        cf('Actual result', 'TEXTAREA'),
        cf('Environment', 'SELECT', { group: 'ticket_info', requirement: 'MANDATORY', options: opts('Production', 'Staging', 'Development') }),
        cf('Severity', 'SELECT', { group: 'ticket_info', requirement: 'MANDATORY', options: opts('Critical', 'Major', 'Minor', 'Trivial') }),
      ],
    },
    {
      name: 'Change Request',
      category: 'Change Request',
      icon: 'refresh-cw',
      color: '#7c3aed',
      descriptionGuidance: 'Describe the change, its purpose, and its expected effect.',
      fields: [
        // Mirrors Change Management's New Change Request form: the ticket
        // registers a CR there (tickets/change-request-register.ts).
        sys('subject', 'MANDATORY'),
        sys('description', 'MANDATORY'),
        sys('priority'),
        cf('Change type', 'SELECT', { group: 'ticket_info', options: crOpts('Emergency', 'Major', 'Minor', 'Standard') }),
        cf('Change group', 'SELECT', { group: 'ticket_info', options: crOpts('Infrastructure', 'Software') }),
        cf('CR type', 'SELECT', { group: 'ticket_info', options: crOpts('New Feature', 'Enhancement', 'Bug Fix', 'Config Change') }),
        cf('Objective', 'TEXTAREA', { requirement: 'MANDATORY' }),
        cf('Reason for the change', 'TEXTAREA', { requirement: 'MANDATORY' }),
        cf('Benefit to the customer', 'TEXTAREA'),
      ],
    },
    {
      name: 'Employee Onboarding',
      category: 'HR',
      icon: 'user-plus',
      color: '#0d9488',
      descriptionGuidance: 'Everything needed to get a new hire set up on day one.',
      fields: [
        sys('description'),
        cf('Employee name', 'TEXT', { group: 'ticket_info', requirement: 'MANDATORY' }),
        cf('Start date', 'DATE', { group: 'ticket_info', requirement: 'MANDATORY' }),
        sys('department'),
        cf('Role / title', 'TEXT', { group: 'ticket_info' }),
        cf('Reporting manager', 'TEXT', { group: 'ticket_info' }),
        cf('Equipment needed', 'MULTI_SELECT', { options: opts('Laptop', 'Monitor', 'Phone', 'Headset', 'Docking station') }),
        cf('Access needed', 'TEXTAREA', { placeholder: 'Email, VPN, ERP, shared drives…' }),
      ],
    },
    {
      name: 'Access / Password Reset',
      category: 'Access',
      icon: 'lock',
      color: '#4f46e5',
      descriptionGuidance: 'Request access to a system or a password reset.',
      fields: [
        cf('User', 'TEXT', { group: 'ticket_info', requirement: 'MANDATORY' }),
        cf('System / application', 'SELECT', { group: 'ticket_info', requirement: 'MANDATORY', options: opts('Email', 'VPN', 'ERP', 'CRM', 'Active Directory') }),
        cf('Access level', 'SELECT', { group: 'ticket_info', options: opts('Read', 'Write', 'Admin') }),
        cf('Manager approval obtained', 'BOOLEAN'),
        sys('priority'),
      ],
    },
    {
      name: 'General Inquiry',
      category: 'General',
      icon: 'message-circle',
      color: '#64748b',
      descriptionGuidance: 'Ask us anything — we’ll route it to the right team.',
      fields: [
        sys('subject', 'MANDATORY'),
        sys('description', 'MANDATORY'),
        sys('ticketCategory'),
        sys('priority'),
      ],
    },
  ];

  for (const [i, spec] of templateSpecs.entries()) {
    const template = await prisma.template.upsert({
      where: { clientId_name: { clientId: client.id, name: spec.name } },
      update: {
        category: spec.category,
        icon: spec.icon,
        color: spec.color,
        descriptionGuidance: spec.descriptionGuidance,
        sortOrder: i,
      },
      create: {
        clientId: client.id,
        name: spec.name,
        category: spec.category,
        icon: spec.icon,
        color: spec.color,
        descriptionGuidance: spec.descriptionGuidance,
        sortOrder: i,
      },
    });

    // Rebuild the field set from the spec (idempotent).
    await prisma.templateField.deleteMany({ where: { templateId: template.id } });
    await prisma.templateField.createMany({
      data: spec.fields.map((f, idx) => ({
        templateId: template.id,
        fieldKey: f.isCustom
          ? `cf_${optSlug(f.label!)}`
          : f.fieldKey!,
        isCustom: !!f.isCustom,
        label: f.isCustom ? f.label : null,
        dataType: f.isCustom ? f.dataType : null,
        group: f.isCustom ? (f.group ?? 'ticket_detail') : null,
        placeholder: f.isCustom ? (f.placeholder ?? null) : null,
        options: f.isCustom && f.options ? f.options : undefined,
        visibility: 'VISIBLE' as const,
        requirement: (f.requirement ?? 'OPTIONAL') as 'MANDATORY' | 'OPTIONAL',
        sortOrder: idx,
      })),
    });
  }

  // --- Sample tickets + cross-agent tasks (dev/demo data; every subject prefixed [SAMPLE]) ---
  // Rebuilt on each seed run; only touches [SAMPLE] rows, never hand-made tickets.
  const SAMPLE_PREFIX = '[SAMPLE]';
  const allTemplates = await prisma.template.findMany({
    where: { clientId: client.id },
    select: { id: true, name: true },
  });
  const tplId = (name: string) =>
    (allTemplates.find((t) => t.name === name) ?? allTemplates[0]).id;

  await prisma.ticket.deleteMany({
    where: { clientId: client.id, subject: { startsWith: SAMPLE_PREFIX } },
  });

  // --- Sample customer companies + contact logins (Phase 7 demo) ---
  const customerRole = await prisma.role.upsert({
    where: { clientId_name: { clientId: client.id, name: 'Customer' } },
    update: {},
    create: { name: 'Customer', description: 'External customer contact (employee)', clientId: client.id },
  });
  // A customer company's own admin — manages their employees (self-service) and
  // sees all of that company's tickets. Employees ('Customer') see only their own.
  const customerAdminRole = await prisma.role.upsert({
    where: { clientId_name: { clientId: client.id, name: 'CustomerAdmin' } },
    update: {},
    create: { name: 'CustomerAdmin', description: 'Customer company administrator', clientId: client.id },
  });
  const companySpecs = [
    { name: 'Globex Ltd', code: 'GLX', contacts: [
      { username: 'globex_amy', email: 'amy@globex.example', role: 'admin' as const },
      { username: 'globex_bob', email: 'bob@globex.example', role: 'employee' as const },
    ] },
    { name: 'Initech Inc', code: 'INI', contacts: [
      { username: 'initech_ivan', email: 'ivan@initech.example', role: 'admin' as const },
      { username: 'initech_emp', email: 'emp@initech.example', role: 'employee' as const },
    ] },
  ];
  const companyIds: Record<string, string> = {};
  for (const cs of companySpecs) {
    // Client names are no longer unique (only the company code is), so this
    // finds the seeded client by name rather than upserting on a name key.
    const found = await prisma.customerCompany.findFirst({ where: { clientId: client.id, name: cs.name } });
    const company = found
      ? await prisma.customerCompany.update({ where: { id: found.id }, data: { code: cs.code } })
      : await prisma.customerCompany.create({ data: { clientId: client.id, name: cs.name, code: cs.code, maxContacts: 5 } });
    companyIds[cs.name] = company.id;
    for (const ct of cs.contacts) {
      const existing = await prisma.user.findUnique({ where: { email: ct.email } });
      if (!existing) {
        await prisma.user.create({
          data: {
            username: ct.username,
            email: ct.email,
            passwordHash: agentPasswordHash, // Admin@123
            clientId: client.id,
            customerCompanyId: company.id,
            userRoles: { create: [{ roleId: ct.role === 'admin' ? customerAdminRole.id : customerRole.id }] },
          },
        });
      }
    }
  }

  // --- Predefined project templates (WBS blueprints) ---
  const projectTemplates = [
    { name: 'Software Delivery', description: 'Discovery to Go-Live for a software build.', category: 'Software', blueprint: { milestones: [
      { name: 'Discovery', tasks: [{ title: 'Requirements gathering', wbsType: 'TASK', durationDays: 5 }, { title: 'Stakeholder interviews', wbsType: 'TASK', durationDays: 3 }] },
      { name: 'Design', tasks: [{ title: 'Solution architecture', wbsType: 'TASK', durationDays: 5 }, { title: 'UI/UX design', wbsType: 'TASK', durationDays: 7 }] },
      { name: 'Development', tasks: [{ title: 'Backend build', wbsType: 'PHASE', durationDays: 15 }, { title: 'Frontend build', wbsType: 'PHASE', durationDays: 15 }] },
      { name: 'Testing', tasks: [{ title: 'System testing', wbsType: 'TASK', durationDays: 7 }, { title: 'UAT', wbsType: 'TASK', durationDays: 5 }] },
      { name: 'Go Live', tasks: [{ title: 'Deployment', wbsType: 'TASK', durationDays: 2 }, { title: 'Hypercare', wbsType: 'TASK', durationDays: 10 }] },
    ] } },
    { name: 'ERP Implementation', description: 'Standard ERP rollout phases.', category: 'Implementation', blueprint: { milestones: [
      { name: 'Requirement', tasks: [{ title: 'Business requirements', wbsType: 'TASK', durationDays: 10 }, { title: 'Gap analysis', wbsType: 'TASK', durationDays: 5 }] },
      { name: 'Blueprint', tasks: [{ title: 'Process design', wbsType: 'TASK', durationDays: 10 }] },
      { name: 'Realization', tasks: [{ title: 'Configuration', wbsType: 'PHASE', durationDays: 20 }, { title: 'Custom development', wbsType: 'PHASE', durationDays: 15 }] },
      { name: 'Testing', tasks: [{ title: 'Integration testing', wbsType: 'TASK', durationDays: 10 }, { title: 'UAT', wbsType: 'TASK', durationDays: 10 }] },
      { name: 'Go Live', tasks: [{ title: 'Cutover', wbsType: 'TASK', durationDays: 3 }, { title: 'Hypercare', wbsType: 'TASK', durationDays: 14 }] },
    ] } },
    { name: 'Marketing Campaign', description: 'Plan, create, launch and review a campaign.', category: 'Marketing', blueprint: { milestones: [
      { name: 'Planning', tasks: [{ title: 'Campaign brief', wbsType: 'TASK', durationDays: 3 }, { title: 'Budget approval', wbsType: 'TASK', durationDays: 2 }] },
      { name: 'Creative', tasks: [{ title: 'Content creation', wbsType: 'TASK', durationDays: 7 }, { title: 'Design assets', wbsType: 'TASK', durationDays: 5 }] },
      { name: 'Launch', tasks: [{ title: 'Go live', wbsType: 'TASK', durationDays: 1 }] },
      { name: 'Review', tasks: [{ title: 'Performance analysis', wbsType: 'TASK', durationDays: 5 }] },
    ] } },
  ];
  for (let i = 0; i < projectTemplates.length; i++) {
    const pt = projectTemplates[i];
    await prisma.projectTemplate.upsert({
      where: { clientId_name: { clientId: client.id, name: pt.name } },
      update: {},
      create: { clientId: client.id, name: pt.name, description: pt.description, category: pt.category, sortOrder: i, blueprint: pt.blueprint },
    });
  }

  // --- Products, modules & consultant assignments (ticket auto-routing) ---
  // Every slot is a distinct specialist — one person per (product, module, track,
  // rank). A technical consultant isn't functional; a module specialist doesn't
  // cross modules. 16 distinct consultants: B1 = agent1-4, S/4HANA = agent5-16.
  const agentByName = async (name: string) => (await prisma.user.findUnique({ where: { username: name } }))!.id;
  const A = await Promise.all(
    Array.from({ length: 16 }, (_, i) => `agent${i + 1}`).map(agentByName),
  ); // A[0]=agent1 … A[15]=agent16
  const addAgent = async (moduleId: string, track: string, userId: string, isPrimary: boolean, sortOrder: number) => {
    await prisma.moduleConsultant.upsert({
      where: { moduleId_track_userId: { moduleId, track, userId } },
      update: { isPrimary, sortOrder }, create: { moduleId, track, userId, isPrimary, sortOrder },
    });
  };
  const upsertProduct = async (name: string, code: string, autoAssign: boolean, sortOrder: number) =>
    prisma.product.upsert({ where: { clientId_name: { clientId: client.id, name } }, update: {}, create: { clientId: client.id, name, code, autoAssign, sortOrder } });
  const upsertModule = async (productId: string, name: string, sortOrder: number) => {
    const existing = await prisma.productModule.findFirst({ where: { productId, name } });
    return existing ?? prisma.productModule.create({ data: { productId, name, sortOrder } });
  };
  // Seed each module's lists from four distinct consultants: the first in each
  // track's list is the primary, the second a fallback. [techPrimary, techNext, funcPrimary, funcNext].
  const fillModule = async (moduleId: string, [tp, ts, fp, fs]: string[]) => {
    await addAgent(moduleId, 'TECHNICAL', tp, true, 0); await addAgent(moduleId, 'TECHNICAL', ts, false, 1);
    await addAgent(moduleId, 'FUNCTIONAL', fp, true, 0); await addAgent(moduleId, 'FUNCTIONAL', fs, false, 1);
  };

  const b1 = await upsertProduct('SAP Business One', 'B1', true, 0);
  const b1m = await upsertModule(b1.id, 'Business One', 0);
  await fillModule(b1m.id, A.slice(0, 4)); // agent1-4

  const s4 = await upsertProduct('SAP S/4HANA', 'S4HANA', true, 1);
  const s4mods = ['FI (Finance)', 'MM (Materials)', 'SD (Sales)'];
  for (let i = 0; i < s4mods.length; i++) {
    const mod = await upsertModule(s4.id, s4mods[i], i);
    await fillModule(mod.id, A.slice(4 + i * 4, 8 + i * 4)); // FI=agent5-8, MM=agent9-12, SD=agent13-16
  }
  await upsertProduct('Others', 'OTHERS', false, 2);

  const now = new Date();
  const thisMonth = (day: number, h = 10) => new Date(now.getFullYear(), now.getMonth(), day, h);
  const lastMonth = (day: number, h = 10) => new Date(now.getFullYear(), now.getMonth() - 1, day, h);
  const twoMonthsAgo = (day: number, h = 10) => new Date(now.getFullYear(), now.getMonth() - 2, day, h);
  const hoursFromNow = (h: number) => new Date(now.getTime() + h * 3600 * 1000);

  type SampleTask = { title: string; assignee: string; status?: 'OPEN' | 'IN_PROGRESS' | 'DONE' };
  type SampleTicket = {
    subject: string; template: string; priority: string; status: string; technician: string;
    createdAt: Date; dueDate?: Date; resolution?: string; resolvedBy?: string;
    department?: string; category?: string; company?: string; tasks?: SampleTask[];
  };

  const sampleTickets: SampleTicket[] = [
    {
      subject: `${SAMPLE_PREFIX} Printer offline in Finance`,
      template: 'IT Incident', priority: 'high', status: 'In Progress', technician: 'agent1',
      createdAt: thisMonth(now.getDate(), 9), dueDate: hoursFromNow(2), department: 'finance', category: 'Downtime', company: 'Globex Ltd',
      tasks: [
        { title: 'Replace toner cartridge', assignee: 'agent2' },
        { title: 'Check printer drivers', assignee: 'agent3' },
      ],
    },
    {
      subject: `${SAMPLE_PREFIX} VPN access for new contractor`,
      template: 'IT Service Request', priority: 'medium', status: 'Open', technician: 'agent2',
      createdAt: thisMonth(Math.max(1, now.getDate() - 1), 14), dueDate: hoursFromNow(30), department: 'it', category: 'Networking', company: 'Globex Ltd',
      tasks: [{ title: 'Approve VPN access request', assignee: 'agent1' }],
    },
    {
      subject: `${SAMPLE_PREFIX} New laptop request`,
      template: 'IT Service Request', priority: 'medium', status: 'Open', technician: 'agent3',
      createdAt: thisMonth(Math.max(1, now.getDate() - 2), 10), dueDate: hoursFromNow(40), department: 'it', category: 'Software', company: 'Initech Inc',
    },
    {
      subject: `${SAMPLE_PREFIX} Email not syncing on mobile`,
      template: 'IT Incident', priority: 'critical', status: 'Open', technician: 'agent4',
      createdAt: lastMonth(18, 11), dueDate: lastMonth(19, 11), department: 'operations', category: 'Software', company: 'Initech Inc',
      tasks: [{ title: 'Investigate mailbox on server', assignee: 'agent5' }],
    },
    {
      subject: `${SAMPLE_PREFIX} Laptop replacement`,
      template: 'IT Service Request', priority: 'low', status: 'Resolved', technician: 'agent3',
      createdAt: lastMonth(6, 9), resolution: 'Provided a new Dell laptop and migrated the user data.', resolvedBy: 'agent3',
      department: 'hr', category: 'Software',
    },
    {
      subject: `${SAMPLE_PREFIX} Annual software license renewal`,
      template: 'General Inquiry', priority: 'medium', status: 'Resolved', technician: 'agent1',
      createdAt: twoMonthsAgo(10, 10), resolution: 'Renewed the annual license and shared the new key with the team.', resolvedBy: 'agent1',
      department: 'it', category: 'Software',
    },
    {
      subject: `${SAMPLE_PREFIX} Onboarding — prepare new hire`,
      template: 'General Inquiry', priority: 'high', status: 'Assigned', technician: 'agent5',
      createdAt: twoMonthsAgo(22, 13), dueDate: hoursFromNow(48), department: 'hr', category: 'Software',
      tasks: [
        { title: 'Prepare workstation & peripherals', assignee: 'agent4' },
        { title: 'Create AD + email accounts', assignee: 'agent2', status: 'DONE' },
      ],
    },
  ];

  for (const s of sampleTickets) {
    const seq = await prisma.client.update({
      where: { id: client.id },
      data: { ticketSequence: { increment: 1 } },
    });
    const ticketNumber = `TCK-${String(seq.ticketSequence).padStart(6, '0')}`;
    const resolved = s.status === 'Resolved';

    await prisma.ticket.create({
      data: {
        clientId: client.id,
        ticketNumber,
        templateId: tplId(s.template),
        subject: s.subject,
        description: `${s.subject.replace(SAMPLE_PREFIX, '').trim()} — sample ticket for feature verification.`,
        ticketStatus: s.status,
        priority: s.priority,
        department: s.department,
        ticketCategory: s.category,
        customerCompanyId: s.company ? companyIds[s.company] : null,
        customerName: s.company ?? null,
        requestorName: 'Sample Requester',
        requestorEmail: 'requester@customer.example',
        createdAt: s.createdAt,
        updatedAt: s.createdAt,
        dueDate: s.dueDate ?? null,
        ...(resolved
          ? {
              resolution: s.resolution,
              resolvedAt: s.createdAt,
              resolvedById: s.resolvedBy ? agentIds[s.resolvedBy] : null,
              closedDate: s.createdAt,
            }
          : {}),
        technicians: { create: [{ userId: agentIds[s.technician] }] },
        tasks: s.tasks?.length
          ? {
              create: s.tasks.map((t, i) => ({
                title: t.title,
                assigneeUserId: agentIds[t.assignee],
                assigneeName: t.assignee,
                status: t.status ?? 'OPEN',
                sortOrder: i,
                completedAt: t.status === 'DONE' ? s.createdAt : null,
                createdBy: agentIds[s.technician],
              })),
            }
          : undefined,
      },
    });
  }

  console.log('Seed complete!');
  console.log(
    'Super Admin login: username=superadmin, password=SuperAdmin@123',
  );
  console.log(
    'Client (Acme Corp) Admin login: username=admin, password=Admin@123',
  );
  console.log(
    'Agents: username=agent1..agent5, password=Admin@123',
  );
  console.log(`Sample tickets seeded: ${sampleTickets.length} (subjects prefixed "${SAMPLE_PREFIX}")`);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
