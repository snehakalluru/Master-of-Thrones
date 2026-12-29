import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
function admin() { const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null; }
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params; const db = admin(); if (!db) return NextResponse.json({ error: "Supabase is not configured" }, { status: 503 });
  try { const body = await req.json(); const { data: room, error } = await db.from("rooms").select("id,status,phase").eq("code", code).single(); if (error || !room) return NextResponse.json({ error: "Room not found" }, { status: 404 }); if (room.status !== "lobby" || room.phase !== "lobby") return NextResponse.json({ error: "This game has already started" }, { status: 409 });
    const { data: players, error: listError } = await db.from("players").select("id").eq("room_id", room.id); if (listError) throw listError;
    const incoming: any[] = Array.isArray(body.players) ? body.players : [body]; if ((players?.length ?? 0) + incoming.length > 100) return NextResponse.json({ error: "Room is full" }, { status: 409 });
    const rows = incoming.map(p => ({ id: p.playerId ?? p.id, room_id: room.id, name: String(p.name ?? "Player").slice(0, 18), avatar: p.avatar ?? "👑", diamonds: 100, team: "free", is_bot: !!p.isBot }));
    const { error: insertError } = await db.from("players").insert(rows); if (insertError) throw insertError; return NextResponse.json({ ok: true });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Unable to join room" }, { status: 500 }); }
}
