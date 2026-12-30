import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
function admin() { const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null; }
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const db = admin();
  if (!db) return NextResponse.json({ error: "Supabase is not configured" }, { status: 503 });

  const { round, fromPlayerId, toPlayerId } = await req.json();
  const { data: recipient, error: lookupError } = await db.from("players")
    .select("is_bot").eq("id", toPlayerId).single();
  if (lookupError || !recipient) return NextResponse.json({ error: "Player unavailable" }, { status: 404 });

  const { data, error } = await db.rpc("request_alliance", {
    p_code: code, p_round: round, p_from: fromPlayerId, p_to: toPlayerId,
  });
  if (error) return NextResponse.json({ error: "Invite unavailable. Check the squad and phase." }, { status: 409 });
  if (!recipient.is_bot) return NextResponse.json(data);

  // Bot players have no browser to respond to their inbox.
  const { error: responseError } = await db.rpc("respond_alliance", {
    p_request_id: data.request_id, p_player_id: toPlayerId, p_accept: true,
  });
  if (responseError) return NextResponse.json({ error: "The bot could not join your squad." }, { status: 409 });
  return NextResponse.json({ ...data, accepted: true });
}
