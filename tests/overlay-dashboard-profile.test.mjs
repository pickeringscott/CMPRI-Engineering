import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openOverlay, closeTopOverlay, shouldLockScroll, topOverlay } from '../src/lib/ui/overlay-stack.ts';
import { filterKpiWorkOrders } from '../src/lib/dashboard/kpi-filters.ts';
import { disableProfileNotifications, normalizeProfilePreferences } from '../src/lib/profile-preferences.ts';
import { dashboardTitleForRole, roleDisplayName } from '../src/lib/account-display.ts';
import { assignableRoleLabels, canEditEquipment, canManageTargetRole, canReadEquipment, isFrontDesk, isRecognizedChiefEngineer, isSubmitOnlyRole, landingPath, profileHasRole, roleAllows, roleKey } from '../src/lib/server/roles.ts';
import { loadTs } from './helpers/load-ts.mjs';

test('overlay stack opens, unwinds top-first, and locks lower scrolling', () => {
  let stack = [];
  assert.equal(shouldLockScroll(stack), false);
  stack = openOverlay(stack, { id: 'list', kind: 'work-order-list' });
  stack = openOverlay(stack, { id: 'ticket', kind: 'work-order' });
  assert.equal(shouldLockScroll(stack), true);
  assert.deepEqual(topOverlay(stack), { id: 'ticket', kind: 'work-order' });
  stack = closeTopOverlay(stack);
  assert.deepEqual(topOverlay(stack), { id: 'list', kind: 'work-order-list' });
  stack = closeTopOverlay(stack);
  assert.equal(shouldLockScroll(stack), false);
});

test('KPI filters return only matching work orders', () => {
  const now = new Date('2026-09-25T12:00:00Z');
  const orders = [
    { id: 'open', status: 'Open', priority: 'Low', due_by: '2026-09-30' },
    { id: 'progress', status: 'In Progress', priority: 'Medium', due_by: '2026-09-30' },
    { id: 'urgent', status: 'Open', priority: 'Urgent', due_by: '2026-09-30' },
    { id: 'overdue', status: 'Open', priority: 'Low', due_by: '2026-09-20' },
    { id: 'closed', status: 'Closed', priority: 'High', due_by: '2026-09-20' },
  ];
  assert.deepEqual(filterKpiWorkOrders(orders, 'open', now).map((order) => order.id), ['open', 'progress', 'urgent', 'overdue']);
  assert.deepEqual(filterKpiWorkOrders(orders, 'progress', now).map((order) => order.id), ['progress']);
  assert.deepEqual(filterKpiWorkOrders(orders, 'priority', now).map((order) => order.id), ['urgent']);
  assert.deepEqual(filterKpiWorkOrders(orders, 'overdue', now).map((order) => order.id), ['overdue']);
});

test('equipment role visibility keeps technicians read-only', () => {
  assert.equal(canReadEquipment('Maintenance Technician'), true);
  assert.equal(canEditEquipment('Maintenance Technician'), false);
  assert.equal(canReadEquipment('Front Desk'), false);
  assert.equal(canEditEquipment('Chief Engineer'), true);
  assert.equal(landingPath('Front Desk'), '/front-desk');
  assert.equal(landingPath('Front Desk Manager'), '/engineering');
  assert.equal(landingPath('Lead Housekeeper'), '/engineering');
  assert.equal(landingPath('system_admin'), '/engineering');
  assert.equal(roleAllows('Front Desk Manager', 'submit'), true);
  assert.equal(roleAllows('Front Desk Manager', 'view_dashboard'), false);
  assert.equal(roleAllows('Front Desk Manager', 'manage_users'), false);
  assert.equal(roleAllows('Front Desk Manager', 'edit_tickets'), false);
  assert.equal(roleAllows('Front Desk Manager', 'view_work_orders'), true);
  assert.equal(roleAllows('Front Desk Manager', 'add_work_order_notes'), true);
  assert.equal(roleAllows('Front Desk Manager', 'view_pm'), false);
  assert.equal(isFrontDesk('Front Desk Manager'), true);
  assert.equal(isSubmitOnlyRole('Front Desk Manager'), false);
  assert.equal(isSubmitOnlyRole('Assistant General Manager'), false);
  assert.equal(landingPath('Assistant General Manager'), '/engineering');
  assert.equal(landingPath('Maintenance Technician'), '/technician');
  assert.equal(landingPath('Chief Engineer'), '/engineering');
  assert.equal(roleAllows('Assistant General Manager', 'view_work_orders'), true);
  assert.equal(roleAllows('Assistant General Manager', 'add_work_order_notes'), true);
  assert.equal(roleAllows('Assistant General Manager', 'view_pm'), false);
  assert.equal(roleAllows('General Manager', 'view_dashboard'), true);
  assert.equal(roleAllows('General Manager', 'view_pool_log'), true);
  assert.equal(roleAllows('General Manager', 'view_pm'), true);
  assert.equal(roleAllows('General Manager', 'manage_users'), false);
  for (const role of ['General Manager', 'Assistant General Manager', 'Front Desk Manager']) {
    for (const capability of ['edit_tickets', 'review_tickets', 'close_tickets', 'manage_assets', 'manage_rooms', 'manage_users', 'operate_integrations']) {
      assert.equal(roleAllows(role, capability), false, `${role} must not receive ${capability}`);
    }
    assert.equal(roleAllows(role, 'view_dashboard'), role === 'General Manager', `${role} dashboard access`);
    assert.equal(roleAllows(role, 'view_work_orders'), true);
    assert.equal(roleAllows(role, 'add_work_order_notes'), true);
  }
  assert.equal(roleAllows('Assistant General Manager', 'view_pool_log'), true);
  assert.equal(roleAllows('Front Desk Manager', 'view_pool_log'), true);
  const engineering = readFileSync(new URL('../src/app/engineering/page.tsx', import.meta.url), 'utf8');
  assert.match(engineering, /if \(!cmpriSession\) return;/);
  assert.match(engineering, /hasCapability\(session, "view_pool_log"\) && \{ key: "\/engineering\/pool-log"/);
  assert.match(engineering, /canOpenRoomOperations\(session.user\) && \{ key: "\/engineering\/room-operations"/);
  assert.match(engineering, /canOpenGss\(session.user\) && \{ key: "\/engineering\/gss", label: "GSS Reports"/);
  assert.match(engineering, /canOpenEnseo\(session.user\) && \{ key: "\/engineering\/enseo-assignments"/);
  assert.match(engineering, /chiefHeaderPresentation && \(hasCapability\(session, "manage_assets"\) \|\| canReadChiefOnlyModules\) && \{ key: "\/engineering\/purchasing", label: "PO"/);
  assert.doesNotMatch(engineering, /key: "\/engineering\/import-work-orders"/);
  assert.match(engineering, /hasCapability\(session, "view_work_orders"\) && \{ key: WORK_ORDER_LIST_KEY/);
  assert.match(engineering, /hasCapability\(session, "view_locations"\) && \{ key: "\/management\/rooms"/);
  assert.match(engineering, /\(hasCapability\(session, "manage_users"\) \|\| canReadChiefOnlyModules\) && \{ key: "\/management\/users"/);
  assert.equal(canManageTargetRole('General Manager', 'Front Desk Manager'), true);
  assert.equal(canManageTargetRole('General Manager', 'Assistant General Manager'), true);
  assert.ok(assignableRoleLabels('General Manager').includes('Front Desk Manager'));
  assert.ok(assignableRoleLabels('General Manager').includes('Assistant General Manager'));
  for (const capability of ['submit', 'view_dashboard', 'edit_tickets', 'review_tickets', 'manage_users', 'submit_feedback', 'view_profiles']) {
    assert.equal(roleAllows('Front Desk Manager', capability), roleAllows('Assistant General Manager', capability));
  }
  assert.equal(roleAllows('Lead Housekeeper', 'submit'), true);
  assert.equal(roleAllows('Lead Housekeeper', 'view_dashboard'), false);
});

test('dashboard titles and account labels match assigned roles', () => {
  assert.equal(dashboardTitleForRole('engineer'), 'Engineer Dashboard');
  assert.equal(dashboardTitleForRole('manager'), 'General Manager Dashboard');
  assert.equal(dashboardTitleForRole('Front Desk'), 'Front Desk Dashboard');
  assert.equal(dashboardTitleForRole('Front Desk Manager'), 'Front Desk Manager Dashboard');
  assert.equal(dashboardTitleForRole('housekeeping'), 'Lead Housekeeper Dashboard');
  assert.equal(dashboardTitleForRole('technician'), 'Maintenance Technician Dashboard');
  assert.equal(roleDisplayName('system_admin'), 'System Administrator');
  assert.equal(roleDisplayName('system_admin', ['engineer']), 'System Administrator + Engineer');
  assert.equal(profileHasRole({ role: 'system_admin', secondary_roles: ['engineer'] }, 'engineer'), true);
  assert.equal(profileHasRole({ role: 'system_admin' }, 'engineer'), false);
  assert.equal(profileHasRole({ role: 'system_admin/engineering' }, 'system_admin'), true);
  assert.equal(profileHasRole({ role: 'Engineer', secondary_roles: ['sys_admin'] }, 'system_admin'), true);
  assert.equal(roleAllows('sys_admin', 'view_dashboard'), true);
});

test('shared account summary shows only a large gold name for Front Desk and Housekeeping', () => {
  const source = readFileSync(new URL('../src/components/AccountSummary.tsx', import.meta.url), 'utf8');
  assert.match(source, /const submitOnly = \["Front Desk", "Front Desk Manager", "Lead Housekeeper"\]\.includes\(displayRole\)/);
  assert.match(source, /text-\[14pt\] font-semibold tracking-tight text-amber-400/);
  assert.match(source, /text-\[14pt\] font-semibold tracking-tight text-slate-100/);
  assert.match(source, /text-\[9pt\] font-medium text-sky-200\/90/);
  assert.match(source, /!submitOnly && user\.email/);
  assert.match(source, /!submitOnly && <span className="text-\[9pt\] font-medium text-sky-200\/90">/);
});

test('Engineering and Technician use the compact shared title bar with the existing identity and launchers', () => {
  const engineering = readFileSync(new URL('../src/app/engineering/page.tsx', import.meta.url), 'utf8');
  const technician = readFileSync(new URL('../src/app/technician/page.tsx', import.meta.url), 'utf8');
  const styles = readFileSync(new URL('../src/app/dashboard-title-bar.css', import.meta.url), 'utf8');
  const workOrders = readFileSync(new URL('../src/app/work-orders/page.tsx', import.meta.url), 'utf8');
  const engineeringHeader = engineering.match(/<DashboardTitleBar\b[\s\S]+?menu=\{<ApprovedDashboardMenus[^\n]+\/>\}\s*\/>/)?.[0];
  assert.ok(engineeringHeader, 'visible Engineering dashboard renders the shared title bar');
  assert.match(technician, /<DashboardTitleBar\b[\s\S]*?className="cmpri-dashboard-titlebar sticky top-0/);
  assert.match(engineeringHeader, /\{t\("CMPRI"\)\}/);
  assert.match(engineeringHeader, /\{frontDeskLayout \? t\("Front Desk"\) : isHousekeepingDashboard \? t\("Housekeeping"\) : t\("Engineering"\)\}/);
  assert.match(engineeringHeader, /data-dashboard-name[^>]*>\{displayName\}/);
  assert.match(engineeringHeader, /data-dashboard-role[^>]*>\{t\(displayRole\)\}/);
  assert.match(engineeringHeader, /utilities=\{<div className="cmpri-header-utilities"[\s\S]*?<PoolStatus controlOnly[\s\S]*?createWorkOrderLauncher && <DashboardLauncherButton/);
  assert.match(technician, /utilities=\{<div className="cmpri-header-utilities">[\s\S]*?<PoolStatus controlOnly[\s\S]*?className="cmpri-header-create"/);
  assert.match(styles, /padding:\s*0 calc\(var\(--dashboard-toggle-width\) \+ 4px\)/);
  assert.match(styles, /\.cmpri-chief-title-toggle\s*\{[^}]*inset-inline-end:\s*2px/);
  assert.match(styles, /data-cmpri-chief-header="collapsed"\] > \.cmpri-dashboard-menu-rail\s*\{\s*grid-area:\s*1 \/ 1/);
  assert.match(styles, /\.cmpri-header-utilities > :is\(\.cmpri-header-status-pill, \.cmpri-header-create\)\s*\{[^}]*block-size:\s*var\(--dashboard-tab-height\)[^}]*font-size:\s*var\(--dashboard-tab-text\)/);
  assert.match(engineering, /const canReviewTickets = hasCapability\(session, "review_tickets"\)/);
  assert.match(engineering, /const notificationCount = unreadCount \+ \(canReviewTickets \? approvalTotal : 0\)/);
  assert.doesNotMatch(engineeringHeader, /inbox\.length > 0\) &&/);
  const approvalsWindow = readFileSync(new URL('../src/components/desktop/WorkOrderApprovalsWindow.tsx', import.meta.url), 'utf8');
  assert.match(approvalsWindow, /canReview && \(/);
  const notificationBell = readFileSync(new URL('../src/components/DashboardNotificationBell.tsx', import.meta.url), 'utf8');
  assert.match(notificationBell, /registerApprovedNotificationBell/);
  assert.match(engineeringHeader, /<ApprovedDashboardMenus/);
  assert.doesNotMatch(engineeringHeader, /bg-purple-400|absolute -bottom-1 -right-1/);
  const launchers = engineering.slice(engineering.indexOf('const launchers'), engineering.indexOf('const availableLaunchers'));
  assert.ok(launchers.indexOf('label: "Manage Profile"') >= 0);
  assert.ok(launchers.indexOf('label: "Manage Profile"') < launchers.indexOf('label: "Connect ChatGPT"'));
  assert.match(engineering, /onLaunch\(launcher, Date\.now\(\), event\.currentTarget\)/);
  assert.match(engineering, /const LAUNCHER_CLOSE_WINDOW_MS = 5_000/);
  assert.match(engineering, /windowOpenedAtRef\.current\.set\(entry\.key, Date\.now\(\)\)/);
  assert.match(engineering, /clickedAt - openedAt <= LAUNCHER_CLOSE_WINDOW_MS\)\s*\{\s*requestCloseWindow\(key\)/);
  assert.match(engineering, /launchWindow\(key, clickedAt, \(\) => openRoute\(href/);
  assert.match(engineering, /launcher\.label\.replace/);
  assert.doesNotMatch(engineering, /dashboardTitleForRole\(session\.user\.role\)/);
  assert.match(workOrders, /text-\[14pt\] font-bold leading-none tracking-tight/);
  assert.doesNotMatch(workOrders, /dashboardTitleForRole\(cmpriSession\.user\.role\)/);
});

test('the shared title bar keeps controls available and remembers each eligible role’s state', () => {
  const saved = new Map();
  const element = (type, props) => ({ type, props });
  function mount(role, userId, topLevel = true) {
    let collapsed;
    const { default: TitleBar } = loadTs('src/components/desktop/DashboardTitleBar.tsx', {
      react: { useState: initialize => [collapsed ??= initialize(), next => { collapsed = next; }] },
      'react/jsx-runtime': { jsx: element, jsxs: element },
      '@/components/UiLanguageProvider': { useUiLanguage: () => ({ t: text => text }) },
      '@/lib/server/roles': { roleKey, isRecognizedChiefEngineer },
      '@/lib/ui/use-top-level-desktop': { useTopLevelDesktop: () => topLevel },
      './WeatherUtilities': { default: 'weather-utilities' },
    }, { window: { localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) } } });
    return () => TitleBar({ session: { hotelId: 'hotel', user: { id: userId, role } },
      className: 'cmpri-dashboard-titlebar', identity: 'identity', utilities: 'Pool and Work Order', menu: 'tabs' });
  }

  for (const [role, id, startsCollapsed] of [
    ['Chief Engineer', 'chief', true], ['General Manager', 'gm', false], ['Assistant General Manager', 'agm', false],
    ['Front Desk Manager', 'fdm', false], ['Maintenance Technician', 'technician', false], ['Front Desk', 'front-desk', false],
  ]) {
    const render = mount(role, id);
    const [shelf, rail, toggle] = render().props.children;
    const [identity, utilities] = shelf.props.children;
    assert.equal(identity.props.hidden, startsCollapsed, role);
    assert.equal(toggle.props['aria-expanded'], !startsCollapsed, role);
    assert.equal(toggle.props['aria-controls'], identity.props.id);
    assert.match(toggle.props['aria-label'], /dashboard title bar/);
    assert.equal(rail.props.children[0], 'tabs');
    assert.equal(utilities.props.children, 'Pool and Work Order');
    toggle.props.onClick();
    assert.equal(render().props['data-cmpri-chief-header'], startsCollapsed ? 'expanded' : 'collapsed');
    assert.equal(mount(role, id)().props['data-cmpri-chief-header'],
      role === 'Front Desk' || startsCollapsed ? 'expanded' : 'collapsed');
  }
  assert.equal(saved.has('cmpri:dashboard-title-bar:v1:hotel:front-desk'), false);
  assert.equal(mount('General Manager', 'gm', false)().props['data-cmpri-chief-header'], 'expanded');
});

test('all dashboard roles use approved groups with permission-filtered actions', () => {
  const engineering = readFileSync(new URL('../src/app/engineering/page.tsx', import.meta.url), 'utf8');
  const technician = readFileSync(new URL('../src/app/technician/page.tsx', import.meta.url), 'utf8');
  const workOrders = readFileSync(new URL('../src/app/work-orders/page.tsx', import.meta.url), 'utf8');

  assert.match(engineering, /groups=\{visibleLauncherGroups\}/);
  assert.match(engineering, /label: "\+ Work Order"/);
  assert.doesNotMatch(technician, /<details/);
  // The editor can disclose a retained conflicting draft; dashboard launchers
  // must still use the approved button groups rather than a details menu.
  const withoutRecoveryText = workOrders.replace(/<details\b[^>]*><summary\b[^>]*>\{tx\("Recovered Text"\)\}<\/summary>[\s\S]*?<\/details>/, "");
  assert.doesNotMatch(withoutRecoveryText, /<details/);
  assert.match(workOrders, /className="flex flex-wrap items-center justify-end gap-1"/);
  assert.match(workOrders, /<WorkOrderMediaControl/);
  assert.match(workOrders, /<WorkOrderMediaControl/);
});

test('sign-in More toggle reveals password access without exposing test account data', () => {
  const source = readFileSync(new URL('../src/app/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /More…/);
  assert.match(source, /aria-controls="password-access"/);
  assert.match(source, /aria-expanded=\{showPasswordAccess\}/);
  assert.match(source, /\{showPasswordAccess && \(/);
  assert.match(source, /id="password-access"/);
  assert.match(source, /aria-label=\{t\("Email"\)\}/);
  assert.match(source, /aria-label=\{t\("Password"\)\}/);
  assert.doesNotMatch(source, /test-account|TEST_ACCOUNT|Front Desk Demo/i);
});

test('profile preferences normalize and persist supported values', () => {
  const saved = normalizeProfilePreferences({
    language: 'es',
    appearance: 'light',
    notifications: { new_work_orders: false, status_changes: true, mentions: false },
  });
  assert.deepEqual(saved, {
    language: 'es',
    appearance: 'light',
    notification_mode: 'both',
    notifications: { new_work_orders: false, status_changes: true, mentions: false },
  });
  assert.equal(normalizeProfilePreferences({ language: 'fr' }).language, 'en');
  assert.deepEqual(disableProfileNotifications(saved), {
    ...saved,
    notification_mode: 'in_app',
    notifications: { new_work_orders: false, status_changes: false, mentions: false },
  });
});

test('profile save reports a blank display name instead of retaining stale success', () => {
  const source = readFileSync(new URL('../src/app/profile/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /if \(!preferences \|\| !draft\.current \|\| draft\.current\.stopped \|\| recoveryConflict\) return;\s*if \(!name\.trim\(\)\) \{\s*setMessage\("Enter a display name before saving\."\);\s*return;\s*\}/);
  assert.match(source, /\{message && <div role="status"[^>]*>\{tx\(message\)\}<\/div>\}/);
});

test('profile preferences use the same layout and submit-only users do not see ChatGPT connection controls', () => {
  const source = readFileSync(new URL('../src/app/profile/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /const isSubmitOnlyProfile = \["Front Desk", "Front Desk Manager", "Lead Housekeeper"\]/);
  assert.match(source, /const canManageChatgptConnection = !isSubmitOnlyRole\(data\?\.profile\.role\)/);
  assert.match(source, /\{canManageChatgptConnection && <section className="mt-6 rounded-2xl border border-slate-800 bg-slate-900 p-5">[\s\S]*?ChatGPT Connection[\s\S]*?<\/section>\}/);
  assert.match(source, /<section className="mt-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">\s*<h2 className="text-xl font-bold">\{tx\("Personal Preferences"/);
  assert.match(source, /<label className="grid gap-1 text-sm text-slate-300">\{tx\("Language"/);
  assert.match(source, /<label className="grid gap-1 text-sm text-slate-300">\{tx\("Appearance"/);
  assert.match(source, /!isSubmitOnlyProfile && <label[\s\S]*?Sign-in email/);
  assert.match(source, /href="\/profile\/ai-connection"/);
  assert.doesNotMatch(source, /setPersonalAiConnection|Disconnect AI|Connect AI/);
});

test('submit-only users get a modal close control and a full-size profile sign-out button', () => {
  const source = readFileSync(new URL('../src/app/profile/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /embedded && <button type="button" onClick=\{closeProfileModal\} aria-label=\{tx\("Close Manage Profile"/);
  assert.match(source, /type: "cmpri-modal-close"/);
  assert.match(source, /isSubmitOnlyProfile && <button type="button" onClick=\{\(\) => void signOut\(\)\} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-red-400\//);
  assert.match(source, /\{tx\("Sign Out", "Cerrar sesión"\)\}/);
  assert.match(source, /<section className="mt-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">/);
  assert.match(source, /!isSubmitOnlyProfile && <div/);
  assert.match(source, /!isSubmitOnlyProfile && <fieldset/);
  assert.match(source, /value=\{\(displayedRole \|\| "Unknown"\)\.split\(" \+ "\)\.map\(label => tx\(label\)\)\.join\(" \+ "\)\}/);
  const profileApi = readFileSync(new URL('../src/app/api/profile/route.ts', import.meta.url), 'utf8');
  assert.match(profileApi, /preferencesForRole\(auth\.principal\.profile\.role/);
  assert.match(profileApi, /return isSubmitOnlyRole\(role\) \? null : chatgptConnectionForUser\(admin, userId\)/);
  assert.match(profileApi, /profileChatgptConnection\(auth\.admin, auth\.principal\.identity\.id, auth\.principal\.profile\.role\)/);
  assert.match(profileApi, /preferencesForRole\(auth\.principal\.profile\.role/);
});

test('profile dashboard link returns each role to its dashboard landing', () => {
  const source = readFileSync(new URL('../src/app/profile/page.tsx', import.meta.url), 'utf8');
  const modalLink = readFileSync(new URL('../src/components/ModalDashboardLink.tsx', import.meta.url), 'utf8');
  assert.match(source, /const profileDashboardHref = landingPath\(data\?\.profile\.role\) \|\| "\/engineering"/);
  assert.match(source, /<ModalDashboardLink href=\{profileDashboardHref\}/);
  assert.match(modalLink, /<button type="button" data-cmpri-modal-dashboard="true"/);
  assert.doesNotMatch(modalLink, /<a\b/);
  assert.match(modalLink, /type: "cmpri-modal-dashboard"/);
});

test('authorized Housekeeping render replaces the Engineering fallback and shared dashboard no longer embeds an assistant', () => {
  const dashboard = readFileSync(new URL('../src/app/engineering/page.tsx', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../src/app/layout.tsx', import.meta.url), 'utf8');
  const styles = readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8');
  assert.match(dashboard, /if \(!cmpriSession\) return;/);
  assert.match(dashboard, /isHousekeepingDashboard \? t\("Housekeeping"\) : t\("Engineering"\)/);
  assert.match(dashboard, /<main data-cmpri-modal-ignore="true"[^>]*className="cmpri-desktop-root flex h-svh w-full min-w-0 flex-col overflow-hidden/);
  assert.match(dashboard, /lg:h-dvh/);
  assert.doesNotMatch(dashboard, /lg:w-\[66vw\]/);
  assert.doesNotMatch(layout, /DashboardAssistant/);
  assert.doesNotMatch(styles, /cmpri-dashboard-assistant/);
});

test('work-order dashboards use 66% desktop width except Front Desk and Housekeeping', () => {
  const source = readFileSync(new URL('../src/app/work-orders/page.tsx', import.meta.url), 'utf8');
  const roles = readFileSync(new URL('../src/lib/server/roles.ts', import.meta.url), 'utf8');
  assert.match(source, /const isSubmitOnlyUser = isSubmitOnlyRole\(currentRole\)/);
  assert.match(roles, /export const isSubmitOnlyRole = \(role: unknown\) =>\s*\[\s*"front_desk", "housekeeping"\s*\]\.includes\(roleKey\(role\)\)/);
  assert.match(source, /data-work-order-form-layout className="mx-auto w-full max-w-none lg:w-\[66vw\]"/);
});

test('work-order dashboards show the CMPRI Engineering title without a role-specific heading', () => {
  const source = readFileSync(new URL('../src/app/work-orders/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /cmpriSession && !embedded && \([\s\S]*?text-\[14pt\] font-bold leading-none tracking-tight/);
  assert.match(source, /<AccountSummary user=\{cmpriSession\.user\} \/>/);
  assert.doesNotMatch(source, /dashboardTitleForRole\(cmpriSession\.user\.role\)/);
});

test('work-order forms show inferred values for locked fields and a priority selector for Front Desk', () => {
  const source = readFileSync(new URL('../src/app/work-orders/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /!canSetEngineeringFields \? \(\s*<output[^>]*>\s*\{!locationId\s*\?\s*tx\("Select location first", "Selecciona la ubicación primero"\)\s*:\s*createAssetOptions\.find\(\(option\) => option\.value === assetId\)\?\.label\s*\?\?\s*tx\("No specific asset \/ equipment", "Sin equipo específico"\)\}\s*<\/output>\s*\) : \(\s*<SearchableSelect\s+value=\{assetId\}/);
  assert.match(source, /!canSetEngineeringFields \? \(\s*<output[^>]*>\s*\{isSpanish \? \(categoryLabelEs\[category\] \|\| category\) : category\}\s*<\/output>\s*\) : \(\s*<SearchableSelect\s+value=\{category\}/);
  assert.match(source, /const canChooseFrontDeskPriority = Boolean\(cmpriSession && profileHasRole\(cmpriSession\.user, "front_desk"\)\)/);
  assert.match(source, /const canChoosePriority = canSetEngineeringFields \|\| canChooseFrontDeskPriority/);
  assert.match(source, /!canChoosePriority \? \(\s*<output[^>]*>\s*\{isSpanish \? \(\{ Urgent: "Urgente", High: "Alta", Medium: "Media", Low: "Baja" \} as Record<string, string>\)\[priority\] : priority\}\s*<\/output>\s*\) : \(\s*<SearchableSelect\s+value=\{priority\}/);
});

test('work-order top bar shares split media controls and retains retry recovery', () => {
  const source = readFileSync(new URL('../src/app/work-orders/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /<WorkOrderMediaControl uploadInputRef=\{photoFileInputRef\}/);
  assert.match(source, /const selected = Array\.from\(files \|\| \[\]\)\.slice\(0, fromCamera \? 1 : undefined\)/);
  assert.match(source, /return \{ file, previewUrl, uploadId: crypto\.randomUUID\(\) \}/);
  assert.match(source, /setPhotoUploadError\(""\);\s+setCanReplacePhoto\(false\)/);
  assert.match(source, /canReplacePhoto && pendingPhotoUploads\.length > 0 && <><button type="button" onClick=\{chooseReplacementPhoto\}[^>]*>\{tx\("Choose a different photo"\)\}<\/button>/);
  assert.match(source, /onClick=\{continueWithoutPhoto\}[^>]*>\{tx\("Continue without photo"\)\}<\/button>/);
  assert.match(source, /\{photoUploadError && <div[\s\S]*pendingPhotoUploads\.length > 0 && !canReplacePhoto && <button type="button" onClick=\{\(\) => void retryPendingPhotoUploads\(\)\}/);
  assert.doesNotMatch(source, /onClick=\{\(\) => void signOut\(\)\}/);
});

test('profile exposes user management only through the shared capability policy', () => {
  const source = readFileSync(new URL('../src/app/api/profile/route.ts', import.meta.url), 'utf8');
  assert.match(source, /import \{ allows \} from "@\/lib\/server\/access"/);
  assert.equal((source.match(/can_manage_users: allows\(auth\.principal, "manage_users"\)/g) || []).length, 3);
  assert.doesNotMatch(source, /roleAllows/);
});
