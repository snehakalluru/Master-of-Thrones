import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
function admin() { const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null; }
export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const db = admin();
  if (!db) return NextResponse.json({ error: "Supabase is not configured" }, { status: 503 });
  const { data, error } = await db.from("rooms").select("*, players(*), alliances(*)").eq("code", code).single();
  if (error) return NextResponse.json({ error: error.message }, { status: 404 });
  const playerId = req.nextUrl.searchParams.get("playerId");
  if (playerId && !data.players.some((p: any) => p.id === playerId)) {
    const { data: moved } = await db.from("players").select("room_id").eq("id", playerId).maybeSingle();
    if (moved && moved.room_id !== data.id) {
      const { data: destination } = await db.from("rooms").select("code").eq("id", moved.room_id).maybeSingle();
      if (destination?.code) return NextResponse.json({ redirectCode: destination.code });
    }
  }
  const empty = Promise.resolve({ data: null });
  const [{ data: actions }, { data: invites }, { data: tournament }, { data: latestLog }] = await Promise.all([
    data.phase === "action" || data.phase === "resolution"
      ? db.from("actions").select("player_id,move,target_id,round").eq("room_id", data.id).eq("round", data.round) : empty,
    data.phase === "alliance"
      ? db.from("pending_alliances").select("id,from_player_id,to_player_id,round,status,expires_at")
          .eq("room_id", data.id).eq("round", data.round).eq("status", "pending") : empty,
    data.tournament_id ? db.from("tournaments").select("code").eq("id", data.tournament_id).maybeSingle() : empty,
    data.phase === "resolution" || data.phase === "finished"
      ? db.from("round_logs").select("events").eq("room_id", data.id).eq("round", data.round).maybeSingle() : empty,
  ]);
  return NextResponse.json({ ...data, actions: actions ?? [], pending_invites: invites ?? [],
    latest_events: latestLog?.events ?? [], tournament_code: tournament?.code ?? null });
}
