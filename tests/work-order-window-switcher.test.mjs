import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

test('the dashboard uses the work-order list without a separate ticket dropdown', () => {
  const page = readFileSync('src/app/engineering/page.tsx', 'utf8');
  assert.doesNotMatch(page, /WorkOrderWindowSwitcher|Switch open work order/);
  assert.match(page, /<WorkOrderListWindow\b[\s\S]*?onOpenWorkOrder=\{\(order, opener\) => openWorkOrder\(order\.id, opener\)\}/);
});

test('the existing list menu raises a background list and retains active quick-toggle behavior', () => {
  const page = readFileSync('src/app/engineering/page.tsx', 'utf8');
  const ast = ts.createSourceFile('page.tsx', page, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let method = '';
  function findMethod(node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'launchWindow') method = node.getText(ast); ts.forEachChild(node, findMethod); }
  findMethod(ast);
  assert.ok(method);
  const code = ts.transpileModule(`${method}\nexports.launch = launchWindow;`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const calls = [];
  const context = {
    exports: {}, WORK_ORDER_LIST_KEY: 'work-order-list', WEATHER_PREVIEW_PATH: '/previews/cmpri-weather-preview.html',
    zOrder: ['work-order-list', '/staff-notes'], windowOpenedAtRef: { current: new Map([['work-order-list', 100]]) },
    windowsRef: { current: [{ key: 'work-order-list' }] }, LAUNCHER_CLOSE_WINDOW_MS: 5000,
    requestCloseWindow: key => calls.push(`close ${key}`),
  };
  vm.runInNewContext(code, context);
  context.exports.launch('work-order-list', 101, () => calls.push('raise'));
  context.zOrder = ['/staff-notes', 'work-order-list'];
  context.exports.launch('work-order-list', 102, () => calls.push('raise'));
  assert.deepEqual(calls, ['raise', 'close work-order-list']);
});

test('the cap and activation are shared synchronously across same-origin hosts', () => {
  const code = ts.transpileModule(readFileSync('src/lib/open-work-orders.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const top = { location: { origin: 'https://example.test' } };
  const host = () => {
    const exports = {};
    vm.runInNewContext(code, { exports, window: { top, location: { origin: 'https://example.test' } } });
    return exports;
  };
  const desktop = host(), modal = host(), raised = [];
  for (let i = 1; i <= 5; i++) assert.equal((i % 2 ? desktop : modal).claimWorkOrder(String(i), i % 2 ? 'desktop' : 'modal', () => raised.push(i)), 'claimed');
  assert.equal(modal.claimWorkOrder('6', 'modal', () => {}), 'limit');
  assert.equal(modal.claimWorkOrder('1', 'modal', () => {}), 'existing');
  assert.deepEqual(raised, [1]);
  modal.releaseWorkOrder('1', 'modal');
  assert.equal(modal.claimWorkOrder('6', 'modal', () => {}), 'limit', 'another host cannot release the owner’s ticket');
  desktop.releaseWorkOrder('1', 'desktop');
  assert.equal(modal.claimWorkOrder('6', 'modal', () => {}), 'claimed');
});
