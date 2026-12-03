// Reserve one layout step beyond the 2px hitbox gap when CSS positions round up.
const GAP = 2 + 1 / 64;
const TAIL = 8;
const ceil = value => Math.ceil(value * 64) / 64;
const floor = value => Math.floor(value * 64) / 64;
const round = value => Math.round(value * 64) / 64;

/** The raised part of the native outline; its wide content row is excluded. */
export function titleTabOutline(width) {
  return { left: 11, right: 11 + width + 6 };
}

function collisionLimits(tab, other, gap) {
  const title = [other.left - tab.width - gap, other.left + other.width + gap];
  if (!tab.row || !other.row) return [title];
  const rowLeft = other.left + other.row.left - tab.row.left;
  return [title, [rowLeft - tab.row.width - gap, rowLeft + other.row.width + gap]];
}

/**
 * Resolve title hitboxes and the separate band of expanded button rows.
 * Preferred positions are immutable, including on a scrolling rail.
 * @template T
 * @param {{item:T,left:number,width:number,minimum?:number,anchor?:boolean,row?:{left:number,width:number}}[]} tabs
 * @param {number} [gap]
 */
export function resolveTitleTabIntervals(tabs, gap = GAP) {
  const occupied = [], resolved = new Map();
  const ordered = tabs.map((tab, index) => ({ ...tab, index }))
    .sort((a, b) => Number(Boolean(b.anchor)) - Number(Boolean(a.anchor))
      || Number(Boolean(b.row)) - Number(Boolean(a.row)) || a.left - b.left || a.index - b.index);
  for (const tab of ordered) {
    const minimum = Math.max(0, tab.minimum || 0);
    const desired = Math.max(minimum, tab.left);
    const limits = occupied.flatMap(other => collisionLimits(tab, other, gap));
    const free = left => left >= minimum && limits.every(([before, after]) => left <= before || left >= after);
    const candidates = [ceil(desired), ceil(minimum), ...limits.flatMap(([before, after]) => [floor(before), ceil(after)])]
      .filter(free).sort((a, b) => Math.abs(a - desired) - Math.abs(b - desired) || a - b);
    const left = candidates[0];
    const placed = { ...tab, left };
    occupied.push(placed);
    resolved.set(tab.item, left);
  }
  return resolved;
}

function measureTitleTabs(bar) {
  const singleTab = bar.hasAttribute('data-single-tab');
  return [...bar.children].flatMap(field => {
    const title = field.querySelector(':scope > legend');
    const ask = field.hasAttribute('data-ask-launcher-tab');
    if (!title || ask && field.titleTabVisible === false) return [];
    const width = title.offsetWidth;
    if (width <= 0) return [];
    // Layout dimensions stay fixed during press transforms. offsetWidth rounds
    // to whole pixels, so reserve another half pixel for a fractional border box.
    let left = field.clientLeft + title.offsetLeft;
    let right = left + width + 0.5;
    const edge = field.querySelector(':scope > .tab-resize-edge');
    if (edge?.offsetWidth) {
      left = Math.min(left, field.clientLeft + edge.offsetLeft);
      right = Math.max(right, field.clientLeft + edge.offsetLeft + edge.offsetWidth);
    }
    if (field.querySelector(':scope > .group-outline')) {
      const cap = titleTabOutline(width);
      // Reserve the open outline's shoulders for closed tabs too. A tab can
      // then open in place without intruding into its neighbor's caption.
      left = Math.min(left, cap.left - 4.5);
      right = Math.max(right, cap.right + 4.5);
    }
    left = round(left);
    right = round(right);
    const rowWidth = singleTab || field.classList.contains('collapsed') ? 0 : Number.parseFloat(field.style.width);
    const content = ask ? field.askRow : rowWidth > 0 ? { left: 0, width: rowWidth + 1 } : undefined;
    const row = content ? { left: content.left - left, width: content.width } : undefined;
    const preferred = round(field.openingX ?? field.positionX ?? 0);
    return [{ item: field, left: preferred + left, inset: left, minimum: Math.max(0, left), width: right - left, anchor: ask, row }];
  });
}

const tabRight = tab => tab.row
  ? tab.inset + Math.max(tab.width, tab.row.left + tab.row.width)
  : tab.inset + tab.width + TAIL;

/** Find the first visible slot at or to the right of the clicked tab, keeping all neighbors fixed. */
export function findDashboardTabOpening(root, bar, field) {
  const tabs = measureTitleTabs(bar);
  const tab = tabs.find(entry => entry.item === field);
  if (!tab) return undefined;
  // CSS serializes fractional positions with fewer digits than layout uses.
  const paintedLeft = item => round(Number.parseFloat(item.style.left) || 0);
  const visibleStart = root.scrollLeft;
  const visibleEnd = visibleStart + root.clientWidth;
  const minimum = Math.max(visibleStart, paintedLeft(field)) + tab.inset;
  const maximum = visibleEnd - tabRight(tab) + tab.inset;
  const limits = tabs.filter(other => other !== tab).flatMap(other =>
    collisionLimits(tab, { ...other, left: paintedLeft(other.item) + other.inset }, GAP));
  const left = [ceil(minimum), ...limits.map(([, after]) => ceil(after))].sort((a, b) => a - b)
    .find(candidate => candidate >= minimum && candidate <= maximum
      && limits.every(([before, after]) => candidate <= before || candidate >= after));
  return left === undefined ? undefined : ceil(left - tab.inset);
}

function nominalWidth(root, tabs) {
  const viewport = root.clientWidth || root.getBoundingClientRect().width;
  return Math.ceil(Math.max(viewport, tabs.reduce((sum, tab) => sum + tab.width, 0)
    + Math.max(0, tabs.length - 1) * GAP + Math.max(0, ...tabs.map(tab => tab.inset)) + TAIL));
}

/** Stable movement bounds must not depend on a previous collision-expanded rail. */
export function titleTabRailWidth(root, bar) {
  return nominalWidth(root, measureTitleTabs(bar));
}

/** Both native menus and Ask use this same synchronous, idempotent placement. */
export function placeDashboardTitleTabs(root, bar) {
  const tabs = measureTitleTabs(bar);
  const positions = resolveTitleTabIntervals(tabs);
  let extent = Math.ceil(root.clientWidth || root.getBoundingClientRect().width), changed = false;
  for (const tab of tabs) {
    const left = positions.get(tab.item);
    const renderedLeft = ceil(left - tab.inset);
    const cssLeft = renderedLeft + 'px';
    if (tab.item.style.left !== cssLeft) {
      tab.item.style.left = cssLeft;
      changed = true;
    }
    extent = Math.max(extent, Math.ceil(renderedLeft + tabRight(tab)));
  }
  const minWidth = extent + 'px';
  if (bar.style.minWidth !== minWidth) {
    bar.style.minWidth = minWidth;
    changed = true;
  }
  return { changed, extent };
}
