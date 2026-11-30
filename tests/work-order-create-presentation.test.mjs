import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadTs} from './helpers/load-ts.mjs';
const {keepCreateFormOpen}=loadTs('src/lib/work-order-create-presentation.ts');
test('only existing nontechnical submitters keep the successful form open',()=>{
 for(const role of ['front_desk','housekeeping','front_desk_manager','assistant_manager','manager']) {
  assert.equal(keepCreateFormOpen({role},true),true,role);
  assert.equal(keepCreateFormOpen({role},false),false,role);
 }
 for(const role of ['engineer','chief_engineer','technician','system_admin','senior_management','unknown']) assert.equal(keepCreateFormOpen({role},true),false,role);
 assert.equal(keepCreateFormOpen({role:'front_desk',secondary_roles:['engineer']},true),false);
});

test('new work orders keep the bordered verified-manual guide without extra AI controls',()=>{
 const page=readFileSync(new URL('../src/app/work-orders/page.tsx',import.meta.url),'utf8');
 const styles=readFileSync(new URL('../src/app/work-order-design.css',import.meta.url),'utf8');
 assert.doesNotMatch(page,/WorkOrderAi|aiFormVersion/);
 assert.match(page,/<section aria-label=\{tx\("Troubleshooting Guide"\)\} className="[^"\n]*rounded-xl border border-amber-500\/30/);
 assert.match(page,/<h2 className="[^"\n]*text-amber-300">\{tx\("Suggested Troubleshooting"\)\}/);
 assert.match(page,/<span className="font-semibold text-amber-400">\{index \+ 1\}\.<\/span>\s*<div className="min-w-0">\s*<span>\{step\}<\/span>/);
 assert.match(styles,/\.cmpri-troubleshooting-guide\s*\{color:#fff;text-shadow:none;-webkit-text-stroke:0\}/);
});
