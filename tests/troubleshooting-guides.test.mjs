import "./helpers/resolve-ts.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const { FRONT_DESK_GUIDES, FRONT_DESK_GUIDES_TAB, frontDeskGuideForPath } = await import("../src/lib/dashboard/front-desk-guides.ts");
const { dashboardMenuGroups } = await import("../src/lib/dashboard/menu-groups.ts");
const { anchoredHeaderLayoutForGroups } = await import("../src/lib/header-layout.ts");

const component = readFileSync(new URL("../src/components/TroubleshootingGuideDropdown.tsx", import.meta.url), "utf8");
const viewer = readFileSync(new URL("../src/components/useTroubleshootingGuideViewer.tsx", import.meta.url), "utf8");
const workOrderForm = readFileSync(new URL("../src/app/work-orders/page.tsx", import.meta.url), "utf8");

test("guide printing hides dashboard content only while a guide portal is open", () => {
  const styles = readFileSync(new URL("../src/components/TroubleshootingGuideDropdown.module.css", import.meta.url), "utf8");
  assert.match(styles, /@media print\s*\{\s*:global\(body\):has\(> \.printRoot\) > :not\(\.printRoot\)\s*\{\s*display: none !important/);
  assert.doesNotMatch(styles, /:global\(body\)\s*>\s*:not\(\.printRoot\)/);
});

test("Troubleshooting Guide menu has exactly the three requested guide choices", () => {
  assert.deepEqual(Array.from(FRONT_DESK_GUIDES, guide => guide.label), [
    "Enseo TV Troubleshooting Guide",
    "Dormakaba LED Visual Guide",
    "Guest Room Troubleshooting Guide",
  ]);
});

test("only the four requested desktop roles receive the dedicated guide group", () => {
  const otherAction = { key: "sign-out", label: "Sign Out" };
  const actions = [otherAction, ...FRONT_DESK_GUIDES];
  for (const role of ["Front Desk", "Front Desk Manager", "Assistant General Manager", "Maintenance Technician"]) {
    const groups = dashboardMenuGroups(role, actions);
    const guides = groups.find(group => group.label === FRONT_DESK_GUIDES_TAB);
    assert.equal(guides.label, "Front Desk Troubleshooting Guides");
    assert.deepEqual(Array.from(guides.items), Array.from(FRONT_DESK_GUIDES));
    assert.equal(groups.find(group => group.label === "Account").items[0], otherAction);
    assert.equal(dashboardMenuGroups(role, [otherAction]).some(group => group.label === FRONT_DESK_GUIDES_TAB), false);
  }
  for (const role of ["manager", "engineer", "chief_engineer", "housekeeping", "senior_management", "system_admin", "unknown"]) {
    assert.equal(dashboardMenuGroups(role, actions).some(group => group.label === FRONT_DESK_GUIDES_TAB), false);
  }
  assert.equal(frontDeskGuideForPath("/guides/other.pdf"), undefined);
});

test("saved layouts cannot mix guide buttons with other actions", () => {
  const note = { key: "/notepad", label: "Notepad" };
  const groups = dashboardMenuGroups("front_desk", [note, ...FRONT_DESK_GUIDES]);
  const { groups: restored } = anchoredHeaderLayoutForGroups({
    positions: { [FRONT_DESK_GUIDES_TAB]: 40 },
    buttons: {
      "Safety & Logs": ["/guides/dormakaba.pdf::Dormakaba LED Visual Guide"],
      [FRONT_DESK_GUIDES_TAB]: ["/notepad::Notepad", "/guides/other.pdf::Unknown guide"],
    },
  }, groups, "front_desk");
  assert.deepEqual(Array.from(restored.find(group => group.label === FRONT_DESK_GUIDES_TAB).items), Array.from(FRONT_DESK_GUIDES));
  assert.deepEqual(Array.from(restored.find(group => group.label === "Safety & Logs").items), [note]);
});

test("Dormakaba guide retains all 22 source entry identifiers in the three sections", () => {
  const codes = [...component.matchAll(/code: "(N\d{2}|S\d{2}|I\d{2})"/g)].map((match) => match[1]);
  assert.deepEqual(codes, [
    "N01", "N02", "N03", "N04", "N05", "N06", "N07",
    "S01", "S02", "S03", "S04", "S05", "S06",
    "I01", "I02", "I03", "I04", "I05", "I06", "I07", "I08", "I09",
  ]);
  assert.match(component, /Source notes:[\s\S]*S04 does not separately define the Yellow count or timing/);
  assert.match(component, /Reused signals:[\s\S]*I04 and I06 have the same pattern and different meanings/);
});

test("Guest Room guide includes English and Spanish and the guides are rendered as HTML", () => {
  assert.match(component, /className=\{styles\.eyebrow\} lang="en">English/);
  assert.match(component, /className=\{styles\.eyebrow\}>Español/);
  assert.match(component, /Guía de Resolución de Problemas para Habitaciones de Huéspedes/);
  assert.match(viewer, /<GuidePdfViewer key=\{selected.id\} src=\{selected.key\}/);
});

test("all required timing and numeric details are present in the HTML guide content", () => {
  for (const value of [
    "866-717-3075",
    "1-866-717-3075",
    "5-second delay",
    "30 seconds",
    "7 minutes",
    "20 seconds",
    "65°F",
    "80°F",
    "1–2 minutes",
    "HDMI 1",
    "12 flashes",
  ]) {
    assert.ok(component.includes(value), `missing ${value}`);
  }
});

test("work-order technical guidance never falls back to generic checks", () => {
  assert.match(workOrderForm, /guideRulesForIssue\(trustedTroubleshootingKnowledge, troubleshootingEvidence\)/);
  assert.doesNotMatch(workOrderForm, /A fault code is not required/);
  assert.doesNotMatch(workOrderForm, /GENERAL_TROUBLESHOOTING_CHECKS|Generic troubleshooting/);
});

test("creation guidance keeps its single source link above steps without Copy or page links", () => {
  const start = workOrderForm.indexOf('aria-label={tx("Troubleshooting Guide")}');
  const end = workOrderForm.indexOf('</section>', start);
  assert.ok(start >= 0 && end > start);
  const guide = workOrderForm.slice(start, end);
  assert.equal((guide.match(/\{tx\("Source:"\)\}/g) || []).length, 1);
  assert.ok(guide.indexOf('{tx("Source:")}') < guide.indexOf('troubleshootingSteps.map'));
  assert.doesNotMatch(guide, /CopyButton|#page=|Manual p\.|Open Manual|Clear check/);
});

test("dashboards use only the dedicated tab for the three local guide PDFs", () => {
  for (const page of ["engineering", "technician", "front-desk"]) {
    const dashboard = readFileSync(new URL(`../src/app/${page}/page.tsx`, import.meta.url), "utf8");
    assert.doesNotMatch(dashboard, /TroubleshootingGuideDropdown|Front Desk Quick Guides|canAccessTroubleshootingGuides/);
    if (page !== "front-desk") assert.match(dashboard, /showFrontDeskGuidesTab && guideViewer/);
  }
  assert.doesNotMatch(component, /<select\b/);
  assert.match(component, /export function GuideContent/);
  assert.doesNotMatch(component + viewer, /window.open/);
  assert.match(viewer, /dialogRef.current.showModal\(\)/);
  assert.doesNotMatch(viewer, /Back to guides/); // One dismiss control in the viewer header.
  assert.match(viewer, /aria-label=\{t\("Close guide"\)\}/);
  assert.doesNotMatch(component, /aria-haspopup="menu"/);
  const manifest = JSON.parse(readFileSync(new URL("../public/guides/manifest.json", import.meta.url), "utf8"));
  for (const guide of FRONT_DESK_GUIDES) {
    const pdf = readFileSync(new URL(`../public${guide.key}`, import.meta.url));
    assert.equal(pdf.subarray(0,5).toString(), "%PDF-");
    assert.equal(createHash("sha256").update(pdf).digest("hex"), manifest.files.find(({ file }) => guide.key === `/guides/${file}`).sha256);
  }
});
