import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import type { Action, Team } from "@/lib/game";

type Decision = Partial<Action> & { playerId: string; team?: Team };

export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return NextResponse.json({ error: "Supabase is not configured" }, { status: 503 });

  const { round, phase, decisions } = await req.json() as { round: number; phase: string; decisions: Decision[] };
  if (!Array.isArray(decisions) || decisions.length > 100 || !["action", "alliance"].includes(phase)) {
    return NextResponse.json({ error: "Invalid bot decisions" }, { status: 400 });
  }
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { data: room } = await db.from("rooms").select("players(id,is_bot)")
    .eq("code", code).eq("round", round).eq("phase", phase).single();
  if (!room) return NextResponse.json({ error: "Phase closed" }, { status: 409 });

  const bots = new Set(room.players.filter(p => p.is_bot).map(p => p.id));
  const pending = decisions.filter(d => d && bots.delete(d.playerId));
  const confirmed: string[] = [];
  // Keep the room's existing transactional checks and bound simultaneous row-lock requests.
  async function worker() {
    while (pending.length) {
      const decision = pending.shift()!;
      const args = { p_code: code, p_round: round, p_player_id: decision.playerId };
      const { error } = phase === "action"
        ? await db.rpc("submit_room_action", { ...args, p_move: decision.move, p_target_id: decision.targetId ?? null })
        : await db.rpc("choose_room_team", { ...args, p_team: decision.team });
      if (!error) confirmed.push(decision.playerId);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, worker));
  return NextResponse.json({ confirmed });
}
