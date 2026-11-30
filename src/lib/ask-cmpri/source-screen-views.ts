import type { AskResultItem } from "./types";

type Field = readonly [key: string, label: string];
export type AskScreenView = {
  title: string;
  layout: "rows" | "cards" | "table" | "work-orders" | "pool-log";
  fields?: readonly Field[];
};

const workOrders: AskScreenView = { title: "Work Order List", layout: "work-orders" };
const poolLog: AskScreenView = { title: "Pool Log", layout: "pool-log" };
const fields = (labels: Record<string, string>) => Object.entries(labels);

// Read-only display contracts for records already returned by the native screens.
const screenViews: Record<string, AskScreenView> = {
  "/work-orders": { title: "Work orders", layout: "rows", fields: fields({ status: "Status", room: "Room", technician_name: "Assigned to", created_at: "Created", updated_at: "Last updated" }) },
  "/management/rooms": { title: "Manage Rooms", layout: "rows", fields: fields({ room_number: "Room", location_type: "Location Type", area: "Area", floor: "Floor", active: "Active" }) },
  "/engineering/room-operations": { title: "Daily Room Ops", layout: "cards", fields: fields({ room: "Room", room_status: "Room Status", guest_name: "Current Guest", loyalty_tier: "Bonvoy Tier", checkout_date: "Departure", checkout_time: "Checkout time", incoming_name: "Incoming Guest", incoming_loyalty_tier: "Incoming Bonvoy tier", arrival_date: "Arrival", arrival_time: "Arrival time" }) },
  "/engineering/room-ranking": { title: "Room Ranker", layout: "rows", fields: fields({ number: "Room", rank: "Rank", status: "Status", issues: "Open Issues" }) },
  "/management/equipment": { title: "Equipment", layout: "rows", fields: fields({ asset_type: "Equipment Type", manufacturer: "Manufacturer", model_family: "Model Family", model_number: "Model Number", serial_number: "Serial Number", asset_tag: "Asset Tag", location: "Location", active: "Active", documentation_status: "Documentation" }) },
  "/engineering/parts": { title: "Parts Catalog", layout: "rows", fields: fields({ item_name: "Item", item_type: "Type", storage_location: "Storage location", vendor_sku: "SKU", quantity_on_hand: "On hand", quantity_reserved: "Reserved", available: "Available", unit_of_measure: "Unit", manufacturer: "Manufacturer", reorder_level: "Reorder at", suggested_order_quantity: "Order quantity", current_unit_cost: "Unit cost" }) },
  "/engineering/purchasing": { title: "Purchase Orders", layout: "rows", fields: fields({ supplier: "Supplier", po_number: "PO", order_date: "Order date", status: "Status", total: "Total", updated_at: "Last updated" }) },
  "/engineering/drive-po": { title: "Drive PO Intake", layout: "rows", fields: fields({ name: "File", status: "Status", created_at: "Created", updated_at: "Last updated" }) },
  "/engineering/preventive-maintenance": { title: "Preventive Maintenance", layout: "cards", fields: fields({ title: "Inspection", room: "Room", period_start: "Period", status: "Status", completed_at: "Completed", updated_at: "Last updated" }) },
  "/engineering/enseo-assignments": { title: "Enseo Assignments", layout: "table", fields: fields({ device: "Device", device_type: "Type", room: "Room", sub_location: "Sub-location", endpoint: "Endpoint", paired_device: "Paired device" }) },
  "/engineering/gss": { title: "GSS Reports", layout: "table", fields: fields({ period: "Period", property: "Property", sample_size: "Sample size", scores: "Scores", trend: "Trend" }) },
  "/engineering/pool-log": { title: "Pool Log", layout: "table", fields: fields({ log_date: "Date", test_period: "Test period", recorded_at: "Recorded at", ph: "pH", sanitizer: "Bromine", sample_location: "Sample location", flow_rate_gpm: "Flow rate (GPM)", temperature_f: "Water temp (°F)", remarks: "Remarks" }) },
  "/pool": { title: "Pool Status", layout: "cards", fields: fields({ closed: "Pool Status", closure_reason: "Closure / reason", reason: "Closure / reason", manual_closed: "Manual closure", hours_closed: "Outside pool hours", updated_at: "Last updated" }) },
  "/engineering/winter-preparedness": { title: "Winter Preparedness", layout: "rows", fields: fields({ title: "Task", completed: "Completed", completed_by: "Completed by", completed_at: "Completed at" }) },
  "/notepad": { title: "Notepad", layout: "rows", fields: fields({ title: "Title", author_name: "Author", updated_at: "Last updated", created_at: "Created" }) },
  "/engineering/hours-tracker": { title: "Hours Tracker", layout: "table", fields: fields({ day: "Day", schedule: "Schedule", start: "Start", end: "End", leave: "Leave", worked: "Worked" }) },
  "/profile": { title: "Manage Profile", layout: "cards", fields: fields({ name: "Name", email: "Email", role: "Role", language: "Language", appearance: "Appearance", time_format: "Time format" }) },
  "/management/users": { title: "Manage Users", layout: "rows", fields: fields({ name: "Name", email: "Email", role: "Role", secondary_roles: "Secondary roles", active: "Active" }) },
  "/engineering/employment": { title: "Candidate questionnaires", layout: "rows", fields: fields({ department: "Department", name: "Name", submitted_at: "Submitted", created_at: "Submitted" }) },
  "/feedback": { title: "Feedback", layout: "cards", fields: fields({ kind: "Type", status: "Status", created_at: "Submitted" }) },
  "/setup-guide": { title: "CMPRI Guide", layout: "rows" },
  "/previews/cmpri-weather-preview.html": { title: "Weather", layout: "cards", fields: fields({ temperature: "Temperature", time: "Time", wind_speed: "Wind speed", wind_direction: "Wind direction", precipitation: "Precipitation", humidity: "Humidity" }) },
};

const operationViews: Record<string, AskScreenView> = {
  "work_orders.notifications": { title: "Work order notifications", layout: "rows" },
  "work_orders.mentions": { title: "Work order mentions", layout: "rows" },
  "work_order_drafts.list": { title: "Work-order drafts", layout: "rows" },
  "troubleshooting.read": { title: "Suggested Troubleshooting", layout: "rows", fields: fields({ label: "Step", status: "Status", outcome: "Outcome", observation: "Observation" }) },
  "troubleshooting.ask": { title: "Suggested Troubleshooting", layout: "rows" },
  "manuals.list": { title: "Equipment documents", layout: "rows", fields: fields({ name: "Document", title: "Title", status: "Status", verified_at: "Verified" }) },
  "pool.supplies": { title: "Pool Pump Room", layout: "rows", fields: screenViews["/engineering/parts"].fields },
  "notifications.read": { title: "Notifications", layout: "rows", fields: fields({ title: "Title", created_at: "Received", read_at: "Read" }) },
  "phone_notifications.read": { title: "Phone notifications", layout: "cards" },
  "ai_connection.status": { title: "Connect ChatGPT", layout: "cards" },
  "layout.read": { title: "Dashboard layout", layout: "cards" },
  "willard.flights": { title: "Willard Airport", layout: "table", fields: fields({ flight: "Flight", airline: "Airline", origin: "Origin", destination: "Destination", scheduled: "Scheduled", status: "Status" }) },
  "willard.tracker": { title: "Willard flight tracker", layout: "table" },
  "willard.layout": { title: "Willard Airport layout", layout: "cards" },
  "weather.astronomy": { title: "Astronomy", layout: "cards" },
  "football.line": { title: "Football scoreboard", layout: "cards" },
};

const collections: Record<string, Record<string, AskScreenView>> = {
  "engineering_catalog.read": {
    vendors: { title: "Vendors", layout: "rows", fields: fields({ company_name: "Vendor", services: "Services", main_phone: "Phone", email: "Email", website: "Website", approved: "Approved" }) },
    contacts: { title: "Vendor contacts", layout: "rows", fields: fields({ name: "Contact", role_title: "Role", phone: "Phone", mobile_phone: "Mobile", email: "Email" }) },
    ideas: { title: "Order ideas", layout: "rows", fields: fields({ item_text: "Item", quantity: "Quantity", status: "Status", notes: "Notes" }) },
  },
  "purchase_orders.read": {
    cmpri_po_lines: { title: "Items & receiving", layout: "table", fields: fields({ description: "Item / catalog", sku: "SKU", uom: "Unit", ordered: "Ordered", received: "Received", outstanding: "Outstanding", unit_price: "Price per", line_total: "Total" }) },
    cmpri_po_receipts: { title: "Receipt history", layout: "rows", fields: fields({ quantity: "Quantity", received_date: "Receipt date", note: "Note" }) },
    cmpri_po_shipments: { title: "Shipments", layout: "cards", fields: fields({ supplier_shipment_id: "Shipment", carrier: "Carrier", tracking: "Tracking", eta: "ETA", status: "Status" }) },
  },
  "enseo.read": {
    assignments: { title: "Enseo Assignments", layout: "table", fields: fields({ asset_name: "Device", device_type: "Type", room_number: "Room", sub_location: "Sub-location", endpoint_code: "Endpoint", paired_asset_name: "Paired device" }) },
    history: { title: "Move History", layout: "cards", fields: fields({ asset_name: "Device", from_room_number: "From room", from_sub_location: "Previous sub-location", to_room_number: "To room", to_sub_location: "Destination sub-location", reason: "Reason", created_at: "Date" }) },
  },
};

export function askScreenKey(label: string) {
  return label.trim().replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "");
}

export function askScreenFactLabel(view: AskScreenView, label: string) {
  const key = askScreenKey(label);
  return view.fields?.find(([field]) => field === key)?.[1] || (/^[a-z\d_.-]+$/.test(label)
    ? key.replaceAll("_", " ").replace(/\b(?:id|sku|po|eta|gpm|ph|pdf)\b/gi, acronym => acronym === "ph" ? "pH" : acronym.toUpperCase()).replace(/^./, letter => letter.toUpperCase())
    : label);
}

export function askScreenView(item: AskResultItem): AskScreenView | undefined {
  if (item.sourceType !== "internal") return;
  if (item.record?.kind === "order") return workOrders;
  if (!item.screen) return;
  const { path, operation, collection = "" } = item.screen;
  if (operation === "pool.log" && (/^(?:history|log)$/.test(collection) || item.facts?.some(fact => /^(?:ph|sanitizer|sanitizer_band)_(?:am|pm)$/.test(askScreenKey(fact.label))))) return poolLog;
  return collections[operation]?.[collection.split(".").at(-1) || ""] || operationViews[operation] || screenViews[path];
}
