import "server-only";
import type { NextRequest } from "next/server";
import { z } from "zod";
import type { AskLanguage, AskResultItem } from "@/lib/ask-cmpri/types";
import { roomKey, roomStatusBadge } from "@/lib/room-availability";
import { formatWorkOrder } from "@/lib/work-order-reference.js";
import { runAskNativeRequest } from "./ask-cmpri-native";

const pageSchema = z.object({
  page: z.number().int().nonnegative(),
  page_size: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  work_orders: z.array(z.object({
    id: z.string().uuid(),
    display_id: z.string().nullable(),
    issue: z.string().nullable(),
    priority: z.string().nullable(),
    room: z.string().nullable(),
    room_status: z.string().nullable(),
    status: z.string().nullable(),
  })),
});

/** The same paged priority list and availability badges used by Work Order List. */
export async function readAvailableUrgentWorkOrders(request: NextRequest, language: AskLanguage) {
  const spanish = language === "es";
  const unavailable = spanish ? "No se pudo cargar la lista de órdenes de trabajo." : "The work-order list could not be loaded.";
  const rooms = new Set<string>();
  const items = new Map<string, AskResultItem>();
  const missingStatus = new Set<string>();
  for (let page = 0; ; page++) {
    request.signal.throwIfAborted();
    const read = await runAskNativeRequest(request, {
      operation: "work_orders.list",
      query: { filter: "priority", sort: "default", page: String(page) },
    });
    if (!read.ok) {
      if (read.status === 401) return { ok: false as const, status: 401, error: spanish ? "Vuelve a iniciar sesión para usar Ask CMPRI." : "Sign in again to use Ask CMPRI." };
      if (read.status === 403) return { ok: false as const, status: 403, error: spanish ? "Se requiere acceso a las órdenes de trabajo." : "Work-order access is required." };
      return { ok: false as const, status: 503, error: unavailable };
    }
    const payload = pageSchema.safeParse(read.data);
    if (!payload.success || payload.data.page !== page) return { ok: false as const, status: 503, error: unavailable };
    const { work_orders, page_size, total } = payload.data;
    for (const order of work_orders) {
      if (order.priority !== "Urgent") continue;
      const room = roomKey(order.room);
      if (!room || room === "MGR") continue;
      const badge = roomStatusBadge(order.room_status);
      if (!badge) missingStatus.add(room);
      if (!badge?.available) continue;
      rooms.add(room);
      const label = formatWorkOrder(order.display_id, spanish ? "Orden de trabajo" : "Work order");
      items.set(order.id, {
        id: "order:" + order.id,
        title: `${spanish ? "Habitación" : "Room"} ${room} · ${label}`,
        text: order.issue?.trim().slice(0, 700),
        record: { kind: "order", id: order.id, label },
        source: "CMPRI · Work orders",
        sourceType: "internal",
        facts: [
          { label: "Room availability", value: badge.label },
          { label: "Priority", value: order.priority },
          ...(order.status ? [{ label: "Ticket status", value: order.status }] : []),
        ],
      });
    }
    if ((page + 1) * page_size >= total) break;
    if (work_orders.length !== page_size) return { ok: false as const, status: 503, error: unavailable };
  }
  return { ok: true as const, rooms: [...rooms], items: [...items.values()], missingStatus: [...missingStatus].filter(room => !rooms.has(room)).length };
}
