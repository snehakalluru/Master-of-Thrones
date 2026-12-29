import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
function admin() { const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null; }
export async function GET(_req: Request, { params }: { params: Promise<{ code: string }> }) { const { code } = await params; const db = admin(); if (!db) return NextResponse.json({ error: "Supabase is not configured" }, { status: 503 }); const { data, error } = await db.rpc("get_tournament", { p_code: code }); if (error || !data) return NextResponse.json({ error: error?.message ?? "Tournament not found" }, { status: 404 }); return NextResponse.json(data); }
