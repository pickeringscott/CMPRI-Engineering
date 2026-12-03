import { NextRequest, NextResponse } from "next/server";
import { allows } from "@/lib/server/access";
import { requireUser } from "@/lib/server/auth";
import { fetchAllPages } from "@/lib/server/paginated-query";
import { isRecognizedChiefEngineer } from "@/lib/server/roles";
import { RANK_HISTORY_PERIODS, roomRankHistory, type HistoryRoom, type RankHistoryTime, type RankNotice } from "@/lib/server/room-rank-history";

const headers = { "Cache-Control": "private, no-store" };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth) return NextResponse.json({ error: "Sign in is required." }, { status: 401, headers });
  if (!isRecognizedChiefEngineer(auth.principal.profile) || !allows(auth.principal, "view_work_orders")) {
    return NextResponse.json({ error: "Chief Engineer access is required." }, { status: 403, headers });
  }
  const room = request.nextUrl.searchParams.get("room")?.toLowerCase() ?? "all";
  const time = request.nextUrl.searchParams.get("time") ?? "day";
  const cursor = request.nextUrl.searchParams.get("before");
  const before = cursor === null ? undefined : Date.parse(cursor);
  const now = new Date();
  const validCursor = before === undefined || (Number.isFinite(before) && before < now.getTime() && new Date(before).toISOString() === cursor);
  if (!validCursor || (room !== "all" && !uuid.test(room)) || !Object.hasOwn(RANK_HISTORY_PERIODS, time)) {
    return NextResponse.json({ error: "Choose a room and a valid time period." }, { status: 400, headers });
  }
  const hotel = auth.principal.hotelId;
  try {
    const inventory = await fetchAllPages<HistoryRoom>((from, to) => auth.admin.from("locations")
      .select("id,room_number,created_at,updated_at").eq("hotel_id", hotel).eq("active", true)
      .eq("location_type", "Guest Room").order("id").range(from, to));
    if (inventory.error) throw Error("Room inventory unavailable.");
    const rooms = (inventory.data ?? []).filter(item => item.room_number);
    if (room !== "all" && !rooms.some(item => item.id === room)) {
      return NextResponse.json({ error: "Room not found." }, { status: 404, headers });
    }
    const history = await fetchAllPages<RankNotice>((from, to) => auth.admin.from("cmpri_dashboard_notifications")
      .select("notification_key,message,recorded_at").eq("hotel_id", hotel)
      .like("notification_key", "room-rank-change:%").eq("target_path", "/engineering/room-ranking")
      .is("work_order_id", null).lte("recorded_at", now.toISOString()).order("id").range(from, to));
    if (history.error) throw Error("Rank history unavailable.");
    return NextResponse.json(roomRankHistory(rooms, history.data ?? [], room, time as RankHistoryTime, now, before), { headers });
  } catch {
    return NextResponse.json({ error: "Room rank history could not be loaded. Please try again." }, { status: 503, headers });
  }
}
