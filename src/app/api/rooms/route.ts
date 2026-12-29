import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
export const runtime = "nodejs";
function admin() { const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null; }
function code() { return String(Math.floor(1000 + Math.random() * 9000)); }
export async function POST(req: NextRequest) {
  try {
    const body = await req.json(); const db = admin();
    if (!db) return NextResponse.json({ error: "Supabase is not configured. Set server and public Supabase environment variables." }, { status: 503 });
    const roomCode = code(); const now = new Date().toISOString();
    const { data: room, error } = await db.from("rooms").insert({ code: roomCode, status: "lobby", round: 0, phase: "lobby", host_id: body.playerId ?? crypto.randomUUID(), tournament: !!body.tournament, created_at: now, updated_at: now }).select("id").single();
    if (error) throw error;
    if (body.playerId && body.name) { const { error: playerError } = await db.from("players").insert({ id: body.playerId, room_id: room.id, name: String(body.name).slice(0, 18), avatar: body.avatar ?? "👑", diamonds: 100, team: "free" }); if (playerError) throw playerError; }
    return NextResponse.json({ code: roomCode, id: room.id });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Room creation failed" }, { status: 500 }); }
}
