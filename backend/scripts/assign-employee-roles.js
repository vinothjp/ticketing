/*
 * Gives roles to employees brought in through the Employee Master import — the
 * step between import pass 1 (employees) and pass 2 (Manager column), which
 * otherwise is done by hand on the Users screen:
 *
 *   1. everyone named in the file's Manager column gets Manager in place of
 *      Viewer (Manager carries every Viewer right; other roles are kept)
 *      (matched by full name; a name two active people share is skipped);
 *   2. every other employee in the file who has no role yet gets Viewer.
 *
 * It only ADDS roles: a role a user already has is kept, and anyone not in the
 * file is never touched. Re-running it changes nothing.
 *
 * Run inside the backend container (it has Node and the xlsx package):
 *
 *   docker cp "Employees - pass 2 (with manager).xlsx" <backend-container>:/tmp/employees.xlsx
 *   docker cp backend/scripts/assign-employee-roles.js <backend-container>:/tmp/roles.js
 *   docker exec -e ADMIN_USER=<admin> -e ADMIN_PASS='<password>' [-e DRY_RUN=1] \
 *     <backend-container> node /tmp/roles.js /tmp/employees.xlsx
 *
 * ADMIN_USER / ADMIN_PASS: a tenant Admin of the organization being imported.
 * DRY_RUN=1 prints what it would do and changes nothing. API defaults to
 * http://localhost:3000 (the backend itself, from inside its container).
 */
const XLSX = require(require.resolve('xlsx', { paths: ['/app/node_modules', process.cwd()] }));

const API = process.env.API || 'http://localhost:3000';
const DRY = process.env.DRY_RUN === '1';
const file = process.argv[2];

const norm = (v) => (v == null ? '' : String(v)).trim().toLowerCase();

async function main() {
  if (!file) throw new Error('Usage: node roles.js <employees.xlsx>');
  if (!process.env.ADMIN_USER || !process.env.ADMIN_PASS) throw new Error('Set ADMIN_USER and ADMIN_PASS');

  // The file: Employee ID + Manager columns (template headers, or SSP's own).
  const wb = XLSX.readFile(file);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  const pick = (r, ...names) => {
    for (const k of Object.keys(r)) if (names.includes(norm(k))) return String(r[k]).trim();
    return '';
  };
  const codes = new Set(rows.map((r) => pick(r, 'employee id', 'employee code')).filter(Boolean));
  const managerNames = [...new Set(rows.map((r) => pick(r, 'manager', 'reportingmanager')).filter(Boolean))].sort();
  console.log(`File: ${rows.length} rows, ${codes.size} employee IDs, ${managerNames.length} distinct managers${DRY ? ' — DRY RUN, nothing is changed' : ''}`);

  const login = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: process.env.ADMIN_USER, password: process.env.ADMIN_PASS }),
  });
  const { accessToken } = await login.json();
  if (!accessToken) throw new Error(`Login failed (${login.status})`);
  const H = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' };

  const roles = await (await fetch(`${API}/api/roles`, { headers: H })).json();
  const roleId = (name) => roles.find((r) => r.name === name)?.id;
  const viewer = roleId('Viewer');
  const manager = roleId('Manager');
  if (!viewer || !manager) throw new Error('The Viewer and Manager roles must both exist');

  const users = await (await fetch(`${API}/api/users`, { headers: H })).json();
  const roleIds = (u) => (u.userRoles || []).map((x) => x.role?.id || x.roleId).filter(Boolean);
  const roleNames = (u) => (u.userRoles || []).map((x) => x.role?.name).filter(Boolean);
  const give = async (u, ids) => {
    if (!DRY) {
      const r = await fetch(`${API}/api/users/${u.id}/roles`, { method: 'POST', headers: H, body: JSON.stringify({ roleIds: ids }) });
      if (!r.ok) throw new Error(`${u.username}: ${r.status} ${await r.text()}`);
    }
    // Keep the local copy current (a dry run too), so step 2 sees what step 1 gave.
    u.userRoles = ids.map((id) => ({ roleId: id, role: roles.find((x) => x.id === id) }));
    return true;
  };

  // 1. Managers — by full name; between two people of one name, the active one.
  const out = { managersGiven: [], managersAlready: [], notFound: [], ambiguous: [], viewerGiven: 0, viewerAlready: 0, failed: [] };
  for (const name of managerNames) {
    let hits = users.filter((u) => norm(u.name) === norm(name));
    if (hits.length > 1) { const act = hits.filter((u) => u.isActive); if (act.length === 1) hits = act; }
    if (!hits.length) { out.notFound.push(name); continue; }
    if (hits.length > 1) { out.ambiguous.push(`${name} (${hits.map((u) => u.employeeId || u.username).join(', ')})`); continue; }
    const u = hits[0];
    if (roleNames(u).includes('Manager')) { out.managersAlready.push(name); continue; }
    try { await give(u, [...new Set([...roleIds(u).filter((id) => id !== viewer), manager])]); out.managersGiven.push(name); }
    catch (e) { out.failed.push(String(e.message)); }
  }

  // 2. Everyone else in the file with no role yet — Viewer.
  for (const u of users.filter((x) => x.employeeId && codes.has(String(x.employeeId).trim()))) {
    if (roleIds(u).length) { out.viewerAlready += 1; continue; }
    try { await give(u, [viewer]); out.viewerGiven += 1; } catch (e) { out.failed.push(String(e.message)); }
  }

  console.log(`Managers given Manager:          ${out.managersGiven.length}`);
  console.log(`Managers who already had it:     ${out.managersAlready.length}`);
  console.log(`Managers not found:              ${out.notFound.length}${out.notFound.length ? ' — ' + out.notFound.join('; ') : ''}`);
  console.log(`Managers ambiguous (skipped):    ${out.ambiguous.length}${out.ambiguous.length ? ' — ' + out.ambiguous.join('; ') : ''}`);
  console.log(`Employees given Viewer:          ${out.viewerGiven}`);
  console.log(`Employees who already had a role: ${out.viewerAlready}`);
  if (out.failed.length) console.log(`FAILED (${out.failed.length}):\n  ${out.failed.join('\n  ')}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
