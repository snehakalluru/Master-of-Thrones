import { NextRequest, NextResponse } from "next/server";
import { resolveRound, type Action, type Alliance, type Player } from "@/lib/game";
import { createClient } from "@supabase/supabase-js";
function admin() { const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null; }
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params; const db = admin(); if (!db) return NextResponse.json({ error: "Supabase is not configured" }, { status: 503 });
  try {
    const body = await req.json() as { round: number };
    const { data: room, error } = await db.from("rooms").select("*, players(*), alliances(*)").eq("code", code).single();
    if (error || !room) return NextResponse.json({ error: "Room not found" }, { status: 404 });
    if (body.round !== room.round || room.phase !== "action") return NextResponse.json({ error: "This round is not accepting resolution" }, { status: 409 });
    const { data: storedActions, error: actionError } = await db.from("actions").select("player_id,move,target_id").eq("room_id", room.id).eq("round", body.round);
    if (actionError) throw actionError;
    const present = new Set((storedActions ?? []).map(a => a.player_id));
    if (present.size < room.players.length && room.phase_deadline && new Date(room.phase_deadline).getTime() > Date.now()) return NextResponse.json({ error: "Waiting for the action deadline", retryAfter: new Date(room.phase_deadline).getTime() - Date.now() + 100 }, { status: 409 });
    let freshActions = storedActions;
    if (present.size < room.players.length) {
      const { error: defaultError } = await db.rpc("fill_missing_defends", { p_code: code, p_round: body.round });
      if (defaultError) throw defaultError;
      const updated = await db.from("actions").select("player_id,move,target_id").eq("room_id", room.id).eq("round", body.round);
      if (updated.error) throw updated.error;
      freshActions = updated.data;
    }
    const players: Player[] = room.players.map((p: any) => ({ id: p.id, name: p.name, avatar: p.avatar, diamonds: p.diamonds, team: p.team, isMaster: p.is_master, isBot: p.is_bot }));
    const actions: Action[] = (freshActions ?? []).map(a => ({ playerId: a.player_id, move: a.move, targetId: a.target_id ?? undefined, locked: true }));
    const alliances: Alliance[] = room.alliances.map((a: any) => ({ id: a.id, memberIds: a.member_ids }));
    const result = resolveRound({ players, actions, alliances, round: body.round, masterId: players.find(p => p.isMaster)?.id });
    const { data: committed, error: commitError } = await db.rpc("commit_room_round", { p_code: code, p_round: body.round, p_expected_version: room.round_version ?? 0, p_result: result, p_actions: actions });
    if (commitError) throw commitError;
    let finale = null;
    if (body.round === 5 && room.tournament_id && room.heat_number > 0) {
      const { data, error: finaleError } = await db.rpc("create_tournament_finale", { p_tournament_id: room.tournament_id });
      if (finaleError) throw finaleError; finale = data;
    }
    return NextResponse.json({ ...result, version: committed.version, deadline: committed.deadline, duplicate: committed.duplicate, finale });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Round resolution failed" }, { status: 500 }); }
}
