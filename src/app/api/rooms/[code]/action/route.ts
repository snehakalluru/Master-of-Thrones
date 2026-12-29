import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
function admin() { const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null; }
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params; const db = admin(); if (!db) return NextResponse.json({ error: "Supabase is not configured" }, { status: 503 });
  try { const body = await req.json(); const { data, error } = await db.rpc("submit_room_action", { p_code: code, p_round: body.round, p_player_id: body.playerId, p_move: body.move, p_target_id: body.targetId ?? null }); if (error) throw error; return NextResponse.json(data); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Move could not be locked" }, { status: 409 }); }
}
