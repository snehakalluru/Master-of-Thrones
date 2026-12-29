import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
function admin() { const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null; }
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params; const db = admin(); if (!db) return NextResponse.json({ error: "Supabase is not configured" }, { status: 503 });
  try { const body = await req.json(); const { data, error } = await db.rpc("advance_room_phase", { p_code: code, p_expected_version: body.version, p_expected_phase: body.from, p_next_phase: body.to }); if (error) throw error; return NextResponse.json(data); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Phase advance failed" }, { status: 409 }); }
}
