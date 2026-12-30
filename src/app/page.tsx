"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import confetti from "canvas-confetti";
import { QRCodeSVG } from "qrcode.react";
import { Crown, Copy, Eye, Gem, LoaderCircle, LogIn, Plus, RotateCcw, Shield, Swords, Users, Volume2, VolumeX } from "lucide-react";
import { AVATARS, resolveRound, type Action, type Alliance, type GameEvent, type Move, type Phase, type Player } from "@/lib/game";
import { chooseBotMove, makeBots } from "@/lib/bots";
import { supabase } from "@/lib/supabase";

const phaseSeconds: Record<string, number> = { alliance: 20, action: 15, resolution: 10 };
function GameGuide() {
  return <div className="space-y-4 text-sm leading-relaxed text-slate-300">
    <p>Everyone starts with <b className="text-amber-200">100 diamonds</b>. Finish round 5 with the most diamonds to win.</p>
    <div>
      <h4 className="font-bold text-amber-200">Form a squad · 20 seconds</h4>
      <p>Invite up to two players or play solo. Humans choose whether to join. Bots accept immediately. Your squad stays together until someone betrays it.</p>
    </div>
    <div className="space-y-2">
      <h4 className="font-bold text-amber-200">Lock one secret move · 15 seconds</h4>
      <p><b className="text-red-300">Attack</b> an opponent to take 40% of their diamonds. Raiders split the loot. Allies who raid together each get a 15% bonus on their share.</p>
      <p><b className="text-blue-300">Defend</b> to block every hit and take up to 20 diamonds from each raider. You defend automatically if time runs out.</p>
      <p><b className="text-rose-300">Betray</b> an ally to take 50%. If they defend, you pay them up to 30 instead. Either way, the squad splits up.</p>
    </div>
    <div>
      <h4 className="font-bold text-amber-200">Check the results · 10 seconds</h4>
      <p>Moves resolve together. If two allies raid a player with 100 diamonds, each gets 20 plus a 3-diamond bonus. Reach zero before the last round and you get 15 for a comeback.</p>
    </div>
    <div>
      <h4 className="font-bold text-amber-200">Choose a side from round 2</h4>
      <p>The leader becomes Master and gets 50 diamonds in round 2. The Army gives 10% of its loot to the Master and earns 25 if the Master keeps the Crown. Rebels who raid the Master successfully split up to 30 extra diamonds.</p>
    </div>
  </div>;
}
const phaseTitle: Record<Phase, string> = { lobby: "The Great Hall", alliance: "Choose your allies", action: "Lock in your move", resolution: "The realm reacts", finished: "The Crown is claimed" };

let audioContext: AudioContext | null = null;
function armAudio() { try { const Ctx = window.AudioContext || (window as any).webkitAudioContext; if (Ctx) { audioContext ??= new Ctx(); void audioContext.resume(); } } catch {} }
function playTone(kind: "chime" | "clash" | "shield" | "win") {
  try { armAudio(); const ctx = audioContext; if (!ctx) return; const osc = ctx.createOscillator(); const gain = ctx.createGain(); osc.connect(gain); gain.connect(ctx.destination); osc.type = kind === "clash" ? "sawtooth" : "sine"; osc.frequency.value = kind === "shield" ? 520 : kind === "win" ? 880 : kind === "clash" ? 145 : 660; gain.gain.setValueAtTime(.0001, ctx.currentTime); gain.gain.exponentialRampToValueAtTime(.11, ctx.currentTime + .025); gain.gain.exponentialRampToValueAtTime(.0001, ctx.currentTime + (kind === "win" ? .65 : .22)); osc.start(); osc.stop(ctx.currentTime + .7); } catch {}
}
function haptic() { try { if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(50); } catch {} }
function sorted(players: Player[]) { return [...players].sort((a, b) => b.diamonds - a.diamonds || a.name.localeCompare(b.name)); }
function roomCode() { return String(Math.floor(1000 + Math.random() * 9000)); }
type Invite = { id: string; from_player_id: string; to_player_id: string; round: number; status?: string; local?: boolean };
type GameOps = {
  expireAction: () => Promise<void>;
  advanceAlliance: () => Promise<void>;
  nextRound: () => Promise<void>;
  resolve: (actions: Action[]) => Promise<void>;
};

export default function Home() {
  const [name, setName] = useState(""); const [avatar, setAvatar] = useState<string>(AVATARS[0]); const [joinCode, setJoinCode] = useState("");
  const [me, setMe] = useState<Player | null>(null); const [players, setPlayers] = useState<Player[]>([]); const [alliances, setAlliances] = useState<Alliance[]>([]);
  const [actions, setActions] = useState<Action[]>([]); const [events, setEvents] = useState<GameEvent[]>([]); const [phase, setPhase] = useState<Phase>("lobby"); const [round, setRound] = useState(0);
  const [version, setVersion] = useState(0); const [phaseDeadline, setPhaseDeadline] = useState<string | null>(null); const [invites, setInvites] = useState<Invite[]>([]); const [hostId, setHostId] = useState("");
  const [code, setCode] = useState(""); const [busy, setBusy] = useState(false); const [selectedTarget, setSelectedTarget] = useState(""); const [timer, setTimer] = useState(0);
  const [spectator, setSpectator] = useState(false); const [tournament, setTournament] = useState(false); const [sound, setSound] = useState(true);
  const [tournamentCode, setTournamentCode] = useState(""); const [tournamentLookup, setTournamentLookup] = useState(""); const [bracket, setBracket] = useState<any>(null); const [impact, setImpact] = useState(false);
  const [copied, setCopied] = useState(false); const roomChannel = useRef<any>(null); const roomDbId = useRef(""); const restored = useRef(false); const resolvedKey = useRef(""); const roomLink = useMemo(() => code && typeof window !== "undefined" ? `${window.location.origin}/?room=${code}` : "", [code]);
  const musicGain = useRef<GainNode | null>(null);
  const musicNodes = useRef<OscillatorNode[]>([]);
  const musicTimer = useRef<number | null>(null);
  const musicStep = useRef(0);
  const gameOps = useRef<GameOps>({ expireAction: async () => {}, advanceAlliance: async () => {}, nextRound: async () => {}, resolve: async () => {} });
  const ranking = useMemo(() => sorted(players), [players]);
  const leader = ranking[0];
  const myAction = actions.find(a => a.playerId === me?.id);
  const isCoordinator = !supabase || me?.id === hostId;
  const phaseRef = useRef({ code, round, phase, version });
  phaseRef.current = { code, round, phase, version };
  const myAlliance = alliances.find(a => a.memberIds.includes(me?.id ?? ""));
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [locking, setLocking] = useState(false);
  const refreshSequence = useRef(0);
  const squad = players.filter(p => myAlliance?.memberIds.includes(p.id));
  const currentPlayer = players.find(p => p.id === me?.id);
  const opponents = players.filter(p => p.id !== me?.id && !p.eliminated);
  const protectedTarget = (p: Player) =>
    (currentPlayer?.team === "loyalist" && p.isMaster) || (currentPlayer?.isMaster && p.team === "loyalist");
  const allies = opponents.filter(p => myAlliance?.memberIds.includes(p.id) && !protectedTarget(p));
  const enemies = opponents.filter(p => !myAlliance?.memberIds.includes(p.id) && !protectedTarget(p));
  const betrayTarget = allies.find(p => p.id === selectedTarget) ?? (!selectedTarget && allies.length === 1 ? allies[0] : undefined);
  const attackTarget = enemies.find(p => p.id === selectedTarget) ?? (!selectedTarget ? enemies[0] : undefined);
  const incoming = invites.filter(i => i.round === round && i.to_player_id === me?.id && !myAlliance &&
    !alliances.some(a => a.memberIds.includes(i.from_player_id) && a.memberIds.length >= 3));
  const available = opponents.filter(p => !alliances.some(a => a.memberIds.includes(p.id)) &&
    !incoming.some(i => i.from_player_id === p.id));

  const stopMusic = useCallback(() => {
    if (musicTimer.current !== null) {
      window.clearInterval(musicTimer.current);
      musicTimer.current = null;
    }
    for (const node of musicNodes.current) {
      try { node.stop(); } catch {}
    }
    musicNodes.current = [];
    if (musicGain.current && audioContext) {
      musicGain.current.gain.cancelScheduledValues(audioContext.currentTime);
      musicGain.current.gain.setTargetAtTime(.0001, audioContext.currentTime, .08);
      const gain = musicGain.current;
      window.setTimeout(() => gain.disconnect(), 300);
    }
    musicGain.current = null;
  }, []);

  const startMusic = useCallback((force = false) => {
    if (!sound && !force) return;
    armAudio();
    const ctx = audioContext;
    if (!ctx || musicGain.current) return;

    const master = ctx.createGain();
    master.gain.setValueAtTime(.0001, ctx.currentTime);
    master.gain.exponentialRampToValueAtTime(.028, ctx.currentTime + 1.2);
    master.connect(ctx.destination);
    musicGain.current = master;

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 900;
    filter.Q.value = 1;
    filter.connect(master);

    for (const [frequency, volume] of [[55, .32], [82.41, .18], [110, .10]] as const) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.value = volume;
      oscillator.connect(gain);
      gain.connect(filter);
      oscillator.start();
      musicNodes.current.push(oscillator);
    }

    const melody = [220, 261.63, 329.63, 293.66, 196, 246.94, 329.63, 261.63];
    const playNote = () => {
      if (!musicGain.current || ctx.state !== "running") return;
      const now = ctx.currentTime;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "triangle";
      oscillator.frequency.value = melody[musicStep.current % melody.length];
      musicStep.current++;
      gain.gain.setValueAtTime(.0001, now);
      gain.gain.exponentialRampToValueAtTime(.09, now + .08);
      gain.gain.exponentialRampToValueAtTime(.0001, now + 1.35);
      oscillator.connect(gain);
      gain.connect(master);
      oscillator.start(now);
      oscillator.stop(now + 1.4);
    };
    playNote();
    musicTimer.current = window.setInterval(playNote, 1700);
  }, [sound]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("mot-sound");
      if (saved !== null) setSound(saved !== "off");
    } catch {}
  }, []);

  useEffect(() => {
    try { localStorage.setItem("mot-sound", sound ? "on" : "off"); } catch {}
    if (sound) startMusic();
    else stopMusic();
  }, [sound, startMusic, stopMusic]);

  useEffect(() => () => stopMusic(), [stopMusic]);

  useEffect(() => {
    setSelectedTarget("");
    setInviteError("");
  }, [code, phase, round]);

  const refreshCurrentRoom = useCallback(async () => {
    if (!supabase || !code) return;
    const sequence = ++refreshSequence.current;
    const response = await fetch(`/api/rooms/${code}`, { signal: AbortSignal.timeout(6000) });
    if (!response.ok) return;
    const room = await response.json();
    if (sequence !== refreshSequence.current || code !== phaseRef.current.code ||
        room.round_version < phaseRef.current.version) return;
    roomDbId.current = room.id;
    setPlayers((room.players ?? []).map((p: any) => ({ id: p.id, name: p.name, avatar: p.avatar, diamonds: p.diamonds, team: p.team, isMaster: p.is_master, crown: p.crown, isBot: p.is_bot })));
    setAlliances((room.alliances ?? []).map((a: any) => ({ id: a.id, memberIds: a.member_ids })));
    const incomingActions: Action[] = (room.actions ?? []).map((a: any) => ({
      playerId: a.player_id, move: a.move, targetId: a.target_id ?? undefined, locked: true,
    }));
    // A move can be confirmed while an older snapshot is travelling back.
    const sameActionPhase = room.phase === "action" && phaseRef.current.phase === "action" &&
      phaseRef.current.round === room.round;
    setActions(current => sameActionPhase
      ? [...incomingActions, ...current.filter(a => !incomingActions.some(b => a.playerId === b.playerId))]
      : incomingActions);
    setEvents(room.latest_events ?? []);
    setInvites(room.pending_invites ?? []);
    setPhase(room.phase);
    setRound(room.round);
    setVersion(room.round_version ?? 0);
    setPhaseDeadline(room.phase_deadline);
    setHostId(room.host_id);
    if (room.tournament_code) setTournamentCode(room.tournament_code);
  }, [code]);

  useEffect(() => { const query = new URLSearchParams(location.search).get("room"); if (query) setJoinCode(query); }, []);
  useEffect(() => {
    if (restored.current) return; restored.current = true;
    try {
      const raw = localStorage.getItem("mot-session"); if (!raw) return; const saved = JSON.parse(raw);
      if (saved.roomCode && saved.playerId && supabase) {
        void fetch(`/api/rooms/${saved.roomCode}?playerId=${encodeURIComponent(saved.playerId)}`).then(async response => { if (!response.ok) throw new Error("No saved room"); let room = await response.json(); if (room.redirectCode) { saved.roomCode = room.redirectCode; const movedResponse = await fetch(`/api/rooms/${saved.roomCode}?playerId=${encodeURIComponent(saved.playerId)}`); if (!movedResponse.ok) throw new Error("Tournament room could not be restored"); room = await movedResponse.json(); } const rawMe = room.players?.find((p: any) => p.id === saved.playerId); if (!rawMe) throw new Error("Player no longer in room");
          roomDbId.current = room.id; setMe({ id: rawMe.id, name: rawMe.name, avatar: rawMe.avatar, diamonds: rawMe.diamonds, team: rawMe.team, isMaster: rawMe.is_master, crown: rawMe.crown }); setCode(room.code); setPlayers((room.players ?? []).map((p: any) => ({ id: p.id, name: p.name, avatar: p.avatar, diamonds: p.diamonds, team: p.team, isMaster: p.is_master, crown: p.crown, isBot: p.is_bot }))); setAlliances((room.alliances ?? []).map((a: any) => ({ id: a.id, memberIds: a.member_ids }))); setActions((room.actions ?? []).map((a: any) => ({ playerId: a.player_id, move: a.move, targetId: a.target_id ?? undefined, locked: true }))); setEvents(room.latest_events ?? []); setInvites(room.pending_invites ?? []); setPhase(room.phase); setRound(room.round); setVersion(room.round_version ?? 0); setPhaseDeadline(room.phase_deadline); setHostId(room.host_id); setTournamentCode(room.tournament_code ?? saved.tournamentCode ?? "");
        }).catch(() => localStorage.removeItem("mot-session"));
      } else if (saved.snapshot) { const s = saved.snapshot; setMe(s.me); setHostId(s.me.id); setCode(s.code); setPlayers(s.players); setAlliances(s.alliances); setActions(s.actions); setEvents(s.events); setPhase(s.phase); setRound(s.round); setVersion(s.version ?? 0); setPhaseDeadline(s.phaseDeadline ?? null); }
    } catch { try { localStorage.removeItem("mot-session"); } catch {} }
  }, []);
  const savedSession = useRef("");
  useEffect(() => {
    if (!me || !code) {
      savedSession.current = "";
      return;
    }
    try {
      const snapshot = supabase ? undefined : { me, code, players, alliances, actions, events, phase, round, version, phaseDeadline };
      const session = JSON.stringify({ playerId: me.id, roomCode: code, snapshot, tournamentCode });
      if (session === savedSession.current) return;
      localStorage.setItem("mot-session", session);
      savedSession.current = session;
    } catch {}
  }, [me, code, players, alliances, actions, events, phase, round, version, phaseDeadline, tournamentCode]);
  useEffect(() => {
    refreshSequence.current++;
    if (!code || !supabase) return;
    const client = supabase;
    const channel = client.channel(`room:${code}`);
    roomChannel.current = channel;
    let disposed = false;
    let running = false;
    let pending = false;
    let scheduled: number | undefined;
    const refresh = () => {
      if (disposed) return;
      if (running) {
        pending = true;
        return;
      }
      if (scheduled !== undefined) return;
      scheduled = window.setTimeout(async () => {
        scheduled = undefined;
        running = true;
        try {
          await refreshCurrentRoom();
        } catch {
          // Reconnect and visibility events request a fresh snapshot.
        } finally {
          running = false;
          if (pending) {
            pending = false;
            refresh();
          }
        }
      }, 120);
    };
    const onVisible = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", refresh);
    channel.on("broadcast", { event: "room-state" }, refresh);
    channel.on("broadcast", { event: "tournament-start" }, ({ payload }) => { const assignment = payload.assignments?.find((item: any) => item.playerId === me?.id); if (assignment) { roomDbId.current = assignment.roomId; setTournamentCode(payload.tournamentCode); setCode(assignment.code); setPlayers(assignment.players); setPhase("alliance"); setRound(1); setVersion(1); setPhaseDeadline(new Date(Date.now() + 20000).toISOString()); } });
    channel.on("postgres_changes", { event: "*", schema: "public", table: "rooms", filter: roomDbId.current ? `id=eq.${roomDbId.current}` : undefined }, refresh)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "players", filter: roomDbId.current ? `room_id=eq.${roomDbId.current}` : undefined }, refresh)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "actions", filter: roomDbId.current ? `room_id=eq.${roomDbId.current}` : undefined }, ({ new: row }: any) => {
        if (disposed || row.room_id !== roomDbId.current || row.round !== phaseRef.current.round || phaseRef.current.phase !== "action") return;
        setActions(current => current.some(a => a.playerId === row.player_id) ? current :
          [...current, { playerId: row.player_id, move: row.move, targetId: row.target_id ?? undefined, locked: true }]);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "pending_alliances", filter: roomDbId.current ? `room_id=eq.${roomDbId.current}` : undefined }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "alliances", filter: roomDbId.current ? `room_id=eq.${roomDbId.current}` : undefined }, refresh)
      .subscribe(status => { if (status === "SUBSCRIBED") refresh(); });
    return () => {
      disposed = true;
      clearTimeout(scheduled);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onVisible);
      roomChannel.current = null;
      void client.removeChannel(channel);
    };
  }, [code, me?.id, refreshCurrentRoom]);
  useEffect(() => {
    if (!code || phase === "lobby" || phase === "finished") return;
    const deadline = phaseDeadline ? Date.parse(phaseDeadline) : Date.now() + phaseSeconds[phase] * 1000;
    const tick = () => setTimer(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const interval = window.setInterval(tick, 500);
    // Give the host first chance to advance. Other clients take over if it disconnects.
    const grace = isCoordinator ? 150 : 1700 + Math.random() * 1600;
    let disposed = false;
    let timeout: number;
    const advance = async () => {
      try {
        if (phase === "alliance") await gameOps.current.advanceAlliance();
        if (phase === "action") await gameOps.current.expireAction();
        if (phase === "resolution") await gameOps.current.nextRound();
      } catch {
        // The next attempt rechecks the authoritative phase after a network failure.
      }
      if (!disposed && supabase) timeout = window.setTimeout(advance, 2500);
    };
    timeout = window.setTimeout(advance, Math.max(0, deadline - Date.now()) + grace);
    return () => {
      disposed = true;
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [phase, round, code, phaseDeadline, isCoordinator]);
  const botPhase = useRef("");
  useEffect(() => {
    if (!isCoordinator || !code || (phase !== "action" && phase !== "alliance")) return;
    if (phase === "alliance" && round === 1) return;
    const key = `${code}:${round}:${phase}`;
    if (botPhase.current === key) return;
    const bots = players.filter(p => p.isBot && (phase === "action" ? !actions.some(a => a.playerId === p.id) : !p.isMaster));
    if (!bots.length) return;
    botPhase.current = key;
    const masterId = players.find(p => p.isMaster)?.id;
    const moves = phase === "action" ? bots.map(bot => chooseBotMove(bot, players, alliances, round, masterId)) : [];
    const teams = new Map<string, "loyalist" | "rebel">();
    if (phase === "alliance") {
      for (const bot of bots) teams.set(bot.id, Math.random() < .55 ? "loyalist" : "rebel");
    }

    const apply = (ids: Set<string>) => {
      if (phaseRef.current.code !== code || phaseRef.current.round !== round || phaseRef.current.phase !== phase) return;
      if (phase === "alliance") {
        setPlayers(current => current.map(p => ids.has(p.id) ? { ...p, team: teams.get(p.id) } : p));
      } else {
        setActions(current => [...current, ...moves.filter(move =>
          ids.has(move.playerId) && !current.some(a => a.playerId === move.playerId))]);
      }
    };
    if (!supabase) {
      apply(new Set(bots.map(p => p.id)));
      return;
    }
    const decisions = phase === "action" ? moves : Array.from(teams, ([playerId, team]) => ({ playerId, team }));
    void fetch(`/api/rooms/${code}/bots`, {
      method: "POST", signal: AbortSignal.timeout(12000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ round, phase, decisions }),
    }).then(async response => {
      if (!response.ok) return;
      const { confirmed } = await response.json();
      apply(new Set(confirmed));
    }).catch(() => {
      // The server defends for any bot whose move missed the deadline.
    });
  }, [phase, players, alliances, actions, round, code, isCoordinator]);
  async function expireAction() {
    const key = `${code}:${round}`;
    if (resolvedKey.current === key) return;
    resolvedKey.current = key;
    const complete = players.map(p => actions.find(a => a.playerId === p.id) ??
      { playerId: p.id, move: "DEFEND" as const, locked: true });
    await resolve(complete);
  }
  useEffect(() => { if (phase === "finished" && leader?.id) { void confetti({ particleCount: 140, spread: 85, origin: { y: .6 }, colors: ["#e8b94f", "#ffffff", "#c47c27"] }); } }, [phase, leader?.id]);
  const earlyResolution = useRef("");
  useEffect(() => {
    if (!isCoordinator || phase !== "action" || !players.length || actions.length < players.length) return;
    const key = `${code}:${round}`;
    if (earlyResolution.current === key || resolvedKey.current === key) return;
    earlyResolution.current = key;
    resolvedKey.current = key;
    void gameOps.current.resolve(actions);
  }, [actions, players.length, phase, round, code, isCoordinator]);
  useEffect(() => { if (!tournamentCode || !supabase) return; let stopped = false; const check = async () => { const response = await fetch(`/api/tournaments/${tournamentCode}`); if (!response.ok || stopped) return; const data = await response.json(); setBracket(data); if (data.finaleCode && data.finaleCode !== code && data.heats?.some((heat: any) => heat.winner?.id === me?.id)) { const finale = await fetch(`/api/rooms/${data.finaleCode}`); if (!finale.ok || stopped) return; const room = await finale.json(); if (room.players?.some((p: any) => p.id === me?.id)) { roomDbId.current = room.id; setCode(data.finaleCode); setPlayers((room.players ?? []).map((p: any) => ({ id: p.id, name: p.name, avatar: p.avatar, diamonds: p.diamonds, team: p.team, isMaster: p.is_master, crown: p.crown }))); setActions((room.actions ?? []).map((a: any) => ({ playerId: a.player_id, move: a.move, targetId: a.target_id ?? undefined, locked: true }))); setEvents(room.latest_events ?? []); setInvites(room.pending_invites ?? []); setHostId(room.host_id); setPhase(room.phase); setRound(room.round); setVersion(room.round_version); setPhaseDeadline(room.phase_deadline); } } }; void check(); const id = window.setInterval(() => void check(), 2500); return () => { stopped = true; clearInterval(id); }; }, [tournamentCode, me?.id, code]);
  const notifyState = useCallback(() => {
    if (supabase && roomChannel.current) void roomChannel.current.send({ type: "broadcast", event: "room-state", payload: {} });
  }, []);
  async function transition(next: Phase, from: Phase = phase) { if (supabase) { const response = await fetch(`/api/rooms/${code}/phase`, { method: "POST", signal: AbortSignal.timeout(6500), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version, from, to: next }) }); const data = await response.json(); if (phaseRef.current.code !== code || phaseRef.current.phase !== from || phaseRef.current.round !== round) return; if (!response.ok) { await refreshCurrentRoom(); throw new Error(data.error); } refreshSequence.current++; setVersion(data.version); setRound(data.round); setPhaseDeadline(data.deadline); setPhase(next); if (next === "alliance") { setActions([]); setEvents([]); } notifyState(); return data; } const nextRound = from === "lobby" ? 1 : from === "resolution" && next === "alliance" ? round + 1 : round; setVersion(version + 1); setRound(nextRound); setPhase(next); setPhaseDeadline(new Date(Date.now() + (phaseSeconds[next] ?? 0) * 1000).toISOString()); return { round: nextRound, version: version + 1 }; }
  async function createRoom() { if (!name.trim()) return; armAudio(); startMusic(); setBusy(true); const id = crypto.randomUUID(); let room = roomCode(); let dbId = ""; if (supabase) { try { const res = await fetch("/api/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ playerId: id, name: name.trim(), avatar, tournament }) }); const data = await res.json(); if (!res.ok) throw new Error(data.error); room = data.code; dbId = data.id; } catch (e) { alert(e instanceof Error ? e.message : "Could not create room"); setBusy(false); return; } } const p: Player = { id, name: name.trim().slice(0, 18), avatar, diamonds: 100, team: "free" }; roomDbId.current = dbId; setMe(p); setPlayers([p]); setHostId(id); setCode(room); setPhase("lobby"); setBusy(false); }
  async function joinRoom() { if (!name.trim() || joinCode.trim().length !== 4) return; armAudio(); startMusic(); const id = crypto.randomUUID(); if (supabase) { const res = await fetch(`/api/rooms/${joinCode.trim()}/players`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ playerId: id, name: name.trim(), avatar }) }); const data = await res.json(); if (!res.ok) { alert(data.error); return; } } const p: Player = { id, name: name.trim().slice(0, 18), avatar, diamonds: 100, team: "free" }; setMe(p); setCode(joinCode.trim()); if (supabase) { const res = await fetch(`/api/rooms/${joinCode.trim()}`); const room = await res.json(); roomDbId.current = room.id; const next = (room.players ?? []).map((x: any) => ({ id: x.id, name: x.name, avatar: x.avatar, diamonds: x.diamonds, team: x.team, isMaster: x.is_master, isBot: x.is_bot, crown: x.crown })); setPlayers(next); setAlliances((room.alliances ?? []).map((a: any) => ({ id: a.id, memberIds: a.member_ids }))); setActions((room.actions ?? []).map((a: any) => ({ playerId: a.player_id, move: a.move, targetId: a.target_id ?? undefined, locked: true }))); setInvites(room.pending_invites ?? []); setPhase(room.phase ?? "lobby"); setRound(room.round ?? 0); setVersion(room.round_version ?? 0); setPhaseDeadline(room.phase_deadline); setHostId(room.host_id); setTournamentCode(room.tournament_code ?? ""); } else setPlayers([p]); }
  async function addBots() { const count = Math.min(5, 100 - players.length); const bots = makeBots(count, players); if (supabase && code) { const res = await fetch(`/api/rooms/${code}/players`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ players: bots }) }); if (!res.ok) { alert((await res.json()).error); return; } } setPlayers(current => [...current, ...bots.filter(bot => !current.some(p => p.id === bot.id))]); notifyState(); }
  async function startGame() {
    armAudio();
    startMusic();
    if (tournament && players.length < 13) { alert("Tournament Mode needs at least 13 players. Add the office roster, then start."); return; }
    if (tournament && !supabase) { alert("Tournament Mode needs a configured Supabase project so players can move between heat rooms."); return; }
    if (tournament && players.length >= 13 && supabase) { try { const response = await fetch(`/api/rooms/${code}/start-tournament`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ playerId: me?.id }) }); const data = await response.json(); if (!response.ok) throw new Error(data.error); const assignments = data.heats.flatMap((heat: any) => heat.players.map((p: Player) => ({ playerId: p.id, code: heat.code, roomId: heat.roomId, players: heat.players }))); await roomChannel.current?.send({ type: "broadcast", event: "tournament-start", payload: { assignments, tournamentCode: data.tournamentCode } }); setTournamentCode(data.tournamentCode); setBracket(data); const mine = assignments.find((item: any) => item.playerId === me?.id); if (mine) { roomDbId.current = mine.roomId; setCode(mine.code); setPlayers(mine.players); setPhase("alliance"); setRound(1); setVersion(1); setPhaseDeadline(new Date(Date.now() + 20000).toISOString()); } return; } catch (e) { alert(e instanceof Error ? e.message : "Tournament could not start"); return; } }
    if (players.length < 2) return; try { await transition("alliance", "lobby"); } catch (e) { alert(e instanceof Error ? e.message : "Could not start game"); }
  }
  async function advanceAlliance() {
    try {
      await transition("action", "alliance");
    } catch {
      if (supabase) await refreshCurrentRoom().catch(() => {});
    }
  }
  async function updateInvite(playerId: string, reply?: { id: string; accept: boolean }) {
    if (!me || inviteBusy || phase !== "alliance") return;
    setInviteBusy(true);
    setInviteError("");
    try {
      if (!supabase) {
        if (reply || !players.some(p => p.id === playerId && p.isBot)) return;
        if (myAlliance && myAlliance.memberIds.length >= 3) return;
        if (myAlliance) {
          setAlliances(list => list.map(a => a.id === myAlliance.id
            ? { ...a, memberIds: [...a.memberIds, playerId] } : a));
        } else {
          setAlliances([...alliances, { id: crypto.randomUUID(), memberIds: [me.id, playerId] }]);
        }
        return;
      }

      const path = `/api/rooms/${code}/alliance-requests`;
      const response = await fetch(reply ? `${path}/${reply.id}` : path, {
        method: reply ? "PATCH" : "POST", signal: AbortSignal.timeout(7000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reply ? { playerId: me.id, accept: reply.accept }
          : { round, fromPlayerId: me.id, toPlayerId: playerId }),
      });
      if (!response.ok) setInviteError((await response.json()).error || "Invite unavailable.");
      notifyState();
      await refreshCurrentRoom();
    } catch {
      setInviteError("Couldn't confirm the invite. Check your connection and try again.");
    } finally {
      setInviteBusy(false);
    }
  }
  async function chooseTeam(team: "loyalist" | "rebel") { if (!me || players.find(p => p.id === me.id)?.isMaster) return; if (supabase) { const response = await fetch(`/api/rooms/${code}/team`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ playerId: me.id, round, team }) }); if (!response.ok) { alert((await response.json()).error); return; } } const next = players.map(p => p.id === me.id ? { ...p, team } : p); setPlayers(next); notifyState(); }
  async function resolve(submitted: Action[]) {
    const stillPlaying = () => phaseRef.current.code === code && phaseRef.current.round === round && phaseRef.current.phase === "action";
    let result;
    if (supabase) {
      try {
        const res = await fetch(`/api/rooms/${code}/resolve`, {
          method: "POST", signal: AbortSignal.timeout(8000),
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ round }),
        });
        const data = await res.json();
        if (!stillPlaying()) return;
        if (!res.ok || data.duplicate) {
          resolvedKey.current = "";
          await refreshCurrentRoom();
          return;
        }
        result = data;
        refreshSequence.current++;
        setVersion(data.version);
        setPhaseDeadline(data.deadline);
      } catch {
        if (stillPlaying()) {
          resolvedKey.current = "";
          await refreshCurrentRoom().catch(() => {});
        }
        return;
      }
    } else {
      result = resolveRound({ players, actions: submitted, alliances, round, masterId: players.find(p => p.isMaster)?.id });
      setPhaseDeadline(new Date(Date.now() + 10000).toISOString());
    }
    setPhase("resolution");
    setPlayers(result.players);
    setEvents(result.events);
    setAlliances(result.alliances);
    notifyState();
    const move = submitted.find(a => a.playerId === me?.id)?.move;
    if (sound) playTone(move === "DEFEND" ? "shield" : move ? "clash" : "chime");
    if (submitted.some(a => a.move === "BETRAY")) {
      haptic();
      setImpact(true);
      setTimeout(() => setImpact(false), 240);
    }
  }
  async function lockAction(action: Action) {
    if (supabase) {
      const res = await fetch(`/api/rooms/${code}/action`, {
        method: "POST", signal: AbortSignal.timeout(6000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ round, playerId: action.playerId, move: action.move, targetId: action.targetId }),
      });
      if (phaseRef.current.code !== code || phaseRef.current.round !== round || phaseRef.current.phase !== "action") return false;
      if (!res.ok) {
        await refreshCurrentRoom();
        return false;
      }
    }
    setActions(current => current.some(a => a.playerId === action.playerId) ? current : [...current, action]);
    return true;
  }
  async function submitMove(move: Move) {
    if (!me || locking || myAction || phase !== "action") return;
    const target = move === "BETRAY" ? betrayTarget : attackTarget;
    if (move !== "DEFEND" && !target) return;
    armAudio();
    startMusic();
    const action: Action = { playerId: me.id, move, targetId: move === "DEFEND" ? undefined : target?.id, locked: true };
    setLocking(true);
    try {
      if (!await lockAction(action)) return;
      if (sound) playTone(move === "DEFEND" ? "shield" : "clash");
      if (move !== "DEFEND") {
        haptic();
        setImpact(true);
        setTimeout(() => setImpact(false), 240);
      }
    } catch {
      void refreshCurrentRoom().catch(() => {});
    } finally {
      setLocking(false);
    }
  }
  async function nextRound() { if (!supabase) { setActions([]); setEvents([]); } if (round >= 5) { if (supabase) { try { await transition("finished", "resolution"); } catch {} } else { setPhase("finished"); notifyState(); } return; } if (supabase) { try { await transition("alliance", "resolution"); } catch {} } else { const nextRoundNum = round + 1; const master = sorted(players)[0]; const nextPlayers = players.map(p => ({ ...p, team: nextRoundNum >= 2 && p.id === master?.id ? "master" as const : p.team, isMaster: nextRoundNum >= 2 && p.id === master?.id })); setPlayers(nextPlayers); await transition("alliance", "resolution"); notifyState(); } }
  async function copyLink() { if (!roomLink) return; try { await navigator.clipboard.writeText(roomLink); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch {} }
  function reset() { refreshSequence.current++; resolvedKey.current = ""; botPhase.current = ""; try { localStorage.removeItem("mot-session"); } catch {} setMe(null); setPlayers([]); setActions([]); setEvents([]); setAlliances([]); setInvites([]); setPhase("lobby"); setRound(0); setVersion(0); setCode(""); setSpectator(false); setTournamentCode(""); setBracket(null); }
  gameOps.current = { expireAction, advanceAlliance, nextRound, resolve };

  return <main className="safe-page royal-bg noise min-h-[100dvh]">
    <div className="mx-auto max-w-5xl">
      <header className="mb-8 flex items-center justify-between"><div className="flex items-center gap-3"><span className="grid h-11 w-11 place-items-center rounded-2xl border border-amber-300/30 bg-amber-300/10 text-2xl shadow-gold">👑</span><div><p className="text-xs font-bold uppercase tracking-[.24em] text-amber-300">Office tournament</p><h1 className="text-lg font-black tracking-tight sm:text-xl">MASTER OF THRONES</h1></div></div><button onClick={() => { const next = !sound; setSound(next); if (next) { armAudio(); startMusic(true); } else stopMusic(); }} aria-label={sound ? "Mute sound and music" : "Enable sound and music"} className="glass rounded-xl p-3 text-slate-300">{sound ? <Volume2 size={18}/> : <VolumeX size={18}/>}</button></header>
      {!me && <section className="mx-auto max-w-2xl">
        <div className="mb-6 text-center"><div className="mb-3 text-6xl gold-glow">♛</div><h2 className="text-3xl font-black sm:text-5xl">Rule the break.</h2><p className="mt-3 text-slate-400">Collect the most diamonds in five rounds.</p></div>
        <details className="glass mb-4 rounded-2xl px-5">
          <summary className="cursor-pointer py-3 font-bold text-amber-200">How to play</summary>
          <div className="pb-5"><GameGuide /></div>
        </details>
        <div className="glass rounded-3xl p-5 sm:p-8"><label className="mb-2 block text-sm font-semibold text-slate-300">Your nickname</label><input maxLength={18} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. The Spreadsheet King" className="mb-5 w-full rounded-xl border border-slate-700 bg-slate-950/80 px-4 py-3 text-base outline-none transition focus:border-amber-400"/><p className="mb-2 text-sm font-semibold text-slate-300">Pick your crest</p><div className="mb-6 grid grid-cols-5 gap-2">{AVATARS.map(x => <button key={x} onClick={() => setAvatar(x)} className={`select-none rounded-xl border py-3 text-2xl transition ${avatar === x ? "border-amber-300 bg-amber-300/15 shadow-gold" : "border-slate-800 bg-slate-950/60 hover:border-slate-600"}`}>{x}</button>)}</div>
          <label className="mb-5 flex cursor-pointer items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={tournament} onChange={e => setTournament(e.target.checked)} className="accent-amber-400"/> Tournament mode <span className="text-slate-500">13–100+ players</span></label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><button disabled={!name.trim() || busy} onClick={() => void createRoom()} className="select-none flex items-center justify-center gap-2 rounded-xl bg-amber-300 px-4 py-3 font-bold text-slate-950 transition hover:bg-amber-200 disabled:opacity-40">{busy ? <LoaderCircle className="animate-spin" size={18}/> : <Plus size={18}/>} Create room</button><div className="flex gap-2"><input value={joinCode} onChange={e => setJoinCode(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" placeholder="Room code" className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 text-center text-base tracking-[.22em] outline-none focus:border-amber-400"/><button onClick={() => void joinRoom()} disabled={!name.trim() || joinCode.length !== 4} className="select-none flex items-center gap-2 rounded-xl border border-slate-700 px-4 font-bold hover:border-amber-300 disabled:opacity-40"><LogIn size={17}/> Join</button></div></div>
          <button onClick={async () => { const room = joinCode || roomCode(); setSpectator(true); setMe({ id: "spectator", name: "Office TV", avatar: "📺", diamonds: 0 }); setPlayers([{ id: "spectator", name: "Office TV", avatar: "📺", diamonds: 0 }]); setCode(room); if (supabase && joinCode) { const res = await fetch(`/api/rooms/${room}`); if (res.ok) { const data = await res.json(); setPlayers((data.players ?? []).map((x: any) => ({ id: x.id, name: x.name, avatar: x.avatar, diamonds: x.diamonds, team: x.team, isMaster: x.is_master }))); setPhase(data.phase ?? "lobby"); setRound(data.round ?? 0); } } }} className="mt-4 flex w-full items-center justify-center gap-2 py-2 text-sm text-slate-500 hover:text-slate-200"><Eye size={16}/> Open spectator / office TV view</button>
          <div className="mt-4 flex gap-2"><input value={tournamentLookup} onChange={e => setTournamentLookup(e.target.value.toUpperCase().replace(/[^A-F0-9]/g, "").slice(0, 8))} maxLength={8} placeholder="Tournament code" className="min-w-0 flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-base tracking-widest outline-none focus:border-blue-300"/><button onClick={async () => { const response = await fetch(`/api/tournaments/${tournamentLookup}`); const data = await response.json(); if (!response.ok) { alert(data.error); return; } setBracket(data); setTournamentCode(tournamentLookup); }} disabled={tournamentLookup.length !== 8} className="rounded-xl border border-slate-700 px-3 text-sm disabled:opacity-40">Office TV Bracket</button></div>
        </div><p className="mt-4 text-center text-xs text-slate-600">No account needed · Built for breaks · Under 10 minutes</p>
      </section>}
      {!me && bracket && <section className="glass mx-auto mt-6 max-w-2xl rounded-3xl p-5"><h2 className="text-xl font-black">Office TV · Tournament {tournamentCode}</h2><p className="mt-1 text-sm text-slate-400">Live heats and advancing Crown holders</p><div className="mt-4 grid gap-3 sm:grid-cols-2">{bracket.heats?.map((heat: any) => <div key={heat.heat} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3"><div className="flex justify-between text-sm font-bold"><span>Heat {heat.heat}</span><span className="text-amber-300">{heat.phase} · R{heat.round}/5</span></div><div className="mt-2 space-y-1">{heat.players?.map((p: any) => <p key={p.id} className="flex justify-between text-xs text-slate-400"><span>{p.avatar} {p.name}</span><span>{p.diamonds} 💎</span></p>)}</div>{heat.winner && <p className="mt-2 text-sm font-bold text-amber-300">👑 Advancing: {heat.winner.name}</p>}</div>)}</div>{bracket.finaleCode && <p className="mt-4 rounded-xl bg-amber-300/10 p-3 font-bold text-amber-200">Championship Finale · Room {bracket.finaleCode}</p>}</section>}

      {me && <motion.div
        key={phase}
        initial={{ y: 12 }}
        animate={{
          y: 0,
          x: impact ? [0, -4, 4, -2, 0] : 0,
        }}
        transition={{ duration: .14 }}
      >
        <section className="mb-5 flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-[.2em] text-amber-300">Room {code}</p><h2 className="text-2xl font-black sm:text-3xl">{spectator ? "Office TV" : phaseTitle[phase]}</h2></div><div className="flex items-center gap-2"><button onClick={() => setSpectator(!spectator)} className="glass flex items-center gap-2 rounded-xl px-3 py-2 text-sm"><Eye size={16}/>{spectator ? "Player view" : "Spectate"}</button><button onClick={reset} className="glass rounded-xl p-2.5 text-slate-400" aria-label="Leave game"><RotateCcw size={17}/></button></div></section>
        {phase === "lobby" && <div className="grid gap-5 lg:grid-cols-[1.35fr_.8fr]"><div className="glass rounded-3xl p-5 sm:p-7"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-sm text-slate-400">Share this room code</p><button onClick={copyLink} className="my-1 flex items-center gap-2 text-5xl font-black tracking-[.18em] gold-text gold-glow">{code}<Copy size={19} className="text-slate-500"/></button><p className="text-xs text-slate-500">{copied ? "Invite link copied!" : "Tap the code to copy the invite link"}</p></div><div className="rounded-xl bg-white p-2"><QRCodeSVG value={roomLink || `master-of-thrones:${code}`} size={94}/></div></div><div className="mt-6 flex items-center justify-between"><h3 className="font-bold"><Users className="mr-2 inline" size={17}/>Players <span className="text-slate-500">{players.length}/100+</span></h3>{!spectator && <button onClick={() => void addBots()} className="select-none rounded-lg border border-slate-700 px-3 py-2 text-xs font-bold text-slate-300 hover:border-amber-300">Add 5 Bots</button>}</div><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">{players.map(p => <div key={p.id} className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3"><span className="text-2xl">{p.avatar}</span><span className="truncate text-sm font-semibold">{p.name}{p.isBot && <small className="ml-1 text-slate-600">AI</small>}</span>{p.id === me.id && <span className="ml-auto text-[10px] text-amber-300">YOU</span>}</div>)}</div>{!spectator && <button onClick={() => void startGame()} disabled={me.id !== hostId || (tournament ? players.length < 13 : players.length < 2)} className="mt-5 w-full select-none rounded-xl bg-amber-300 py-3 font-black text-slate-950 hover:bg-amber-200 disabled:opacity-50">{tournament ? "Start Tournament · Create balanced heats" : "Start Game · ~5 minutes"}</button>}</div>
          <aside className="glass rounded-3xl p-5">
            <h3 className="mb-4 text-lg font-bold">How to play</h3>
            <GameGuide />
            {tournament && <p className="mt-4 rounded-xl bg-blue-400/10 p-3 text-sm text-blue-200">Win your heat to reach the final with 50 extra diamonds.</p>}
          </aside></div>}

        {phase !== "lobby" && <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_320px]"><section className="glass rounded-3xl p-5 sm:p-7"><div className="mb-5 flex items-center justify-between"><div><p className="text-xs uppercase tracking-widest text-slate-500">Round {Math.min(round, 5)} of 5</p><h3 className="text-xl font-black">{phase === "alliance" ? "Alliance phase" : phase === "action" ? "Secret action" : phase === "resolution" ? "Round results" : "Final standings"}</h3></div>{phase !== "finished" && <div className="grid h-14 w-14 place-items-center rounded-full border-2 border-amber-300/60 text-xl font-black gold-text">{timer}</div>}</div>
          {currentPlayer && !spectator && phase !== "finished" && <p className="mb-4 flex items-center justify-between rounded-xl bg-slate-950/60 px-3 py-2 text-sm">
            <span>You · Rank {ranking.findIndex(p => p.id === me.id) + 1} of {players.length}</span>
            <b className="text-amber-200">💎 {currentPlayer.diamonds}</b>
          </p>}
          {phase === "alliance" && !spectator && <div className="mb-5 space-y-4 rounded-xl border border-amber-300/15 bg-amber-300/5 p-4">
            {round >= 2 && !currentPlayer?.isMaster && <p className="text-sm text-slate-300">
              The Army protects the Master and earns 25 if they keep the Crown. Rebels can raid the Master for a share of 30 extra diamonds.
            </p>}
            {round >= 2 && (currentPlayer?.isMaster ? <p className="rounded-xl border border-amber-300/25 bg-amber-300/10 p-3 text-sm text-amber-200">👑 You hold the Crown. Everyone else can join the Army or rebel.</p> : <div className="flex gap-2"><button onClick={() => void chooseTeam("loyalist")} aria-pressed={currentPlayer?.team === "loyalist"} className={`select-none flex-1 rounded-lg border p-3 text-sm ${currentPlayer?.team === "loyalist" ? "border-blue-400 bg-blue-400/10 text-blue-200" : "border-slate-700"}`}>🛡️ Join Master&apos;s Army</button><button onClick={() => void chooseTeam("rebel")} aria-pressed={currentPlayer?.team === "rebel"} className={`select-none flex-1 rounded-lg border p-3 text-sm ${currentPlayer?.team === "rebel" ? "border-red-400 bg-red-400/10 text-red-200" : "border-slate-700"}`}>⚔️ Rebel</button></div>)}
            <div aria-live="polite">
              <h4 className="font-bold text-amber-200">Your squad · {squad.length || 1}/3</h4>
              <p className="mt-1 text-sm text-slate-300">{myAlliance
                ? squad.map(p => p.id === me.id ? "You" : p.name).join(" · ")
                : "Invite up to two allies. Bots accept immediately."}</p>
              <p className="mt-2 text-xs leading-5 text-slate-400">{myAlliance
                ? "Raid the same opponent for a 15% bonus each, or betray an ally and break up the squad."
                : "You can play solo. Unanswered invites expire when the timer ends."}</p>
              {inviteError && <p role="alert" className="mt-2 text-sm text-rose-300">{inviteError}</p>}
            </div>
            {incoming.map(invite => <div key={invite.id} className="rounded-xl bg-slate-950/60 p-3">
              <p className="text-sm font-bold">{players.find(p => p.id === invite.from_player_id)?.name} invited you to join their squad.</p>
              <div className="mt-2 flex gap-2">
                <button disabled={inviteBusy} onClick={() => void updateInvite(invite.from_player_id, { id: invite.id, accept: true })}
                  className="min-h-11 flex-1 rounded-lg bg-emerald-400 text-sm font-bold text-slate-950">Accept</button>
                <button disabled={inviteBusy} onClick={() => void updateInvite(invite.from_player_id, { id: invite.id, accept: false })}
                  className="min-h-11 flex-1 rounded-lg border border-slate-600 text-sm">Decline</button>
              </div>
            </div>)}
            {squad.length >= 3 ? <p className="text-sm text-amber-200">Squad full</p> :
              available.length ? <div className="max-h-64 space-y-2 overflow-y-auto">
                {available.map(player => {
                  const pending = invites.some(i => i.round === round && i.from_player_id === me.id && i.to_player_id === player.id);
                  return <div key={player.id} className="flex items-center gap-2 rounded-xl bg-slate-950/60 p-2">
                    <span>{player.avatar}</span>
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold">{player.name}
                      {player.isBot && <small className="block text-slate-400">Bot</small>}
                    </span>
                    <button aria-label={`${pending ? "Pending" : "Invite"} ${player.name}`}
                      disabled={inviteBusy || pending} onClick={() => void updateInvite(player.id)}
                      className="min-h-11 rounded-lg bg-amber-300 px-3 text-sm font-bold text-slate-950 disabled:opacity-60">
                      {pending ? "Pending" : "Invite"}
                    </button>
                  </div>;
                })}
              </div> : !incoming.length && <p className="text-sm text-slate-400">No free players to invite this round.</p>}
          </div>}
          {phase === "action" && !spectator && <div className="mb-5">
            {locking && !myAction ? <p role="status">Locking your move…</p> : myAction ? <p className="rounded-xl bg-blue-400/10 p-4 text-center text-blue-200">
              🔒 {myAction.move === "BETRAY" ? `Betray ${players.find(p => p.id === myAction.targetId)?.name}` : myAction.move} locked in
            </p> : <>
              <p className="mb-3 text-sm text-slate-300">Tap a name, then a move to lock it in. If time runs out, you defend.</p>
              <div className="mb-4 flex max-h-48 flex-wrap gap-2 overflow-y-auto">
                {[...allies, ...enemies].map(p => <button key={p.id} aria-pressed={selectedTarget === p.id}
                  onClick={() => setSelectedTarget(p.id)}
                  className={`min-h-11 rounded-lg border px-3 py-2 text-sm ${selectedTarget === p.id ? "border-amber-300 bg-amber-300/10" : "border-slate-700"}`}>
                  {p.avatar} {p.name} · {p.diamonds} 💎{p.isMaster && " 👑"}{myAlliance?.memberIds.includes(p.id) && " · Ally"}
                </button>)}
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <button onClick={() => void submitMove("BETRAY")} disabled={!betrayTarget}
                  className="rounded-xl border border-rose-400/30 bg-rose-500/10 p-3 text-left disabled:opacity-60">
                  <b className="block text-rose-200">🗡️ Betray {betrayTarget?.name}</b>
                  <small className="text-slate-300">{betrayTarget ? "Take up to 50%. Lose up to 30 if they defend. The squad breaks up."
                    : allies.length ? "Select an ally above." : myAlliance ? "Your allies are protected by Crown loyalty." : "Form a squad in the alliance phase."}</small>
                </button>
                <button onClick={() => void submitMove("ATTACK")} disabled={!attackTarget}
                  className="rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-left disabled:opacity-60">
                  <b className="block"><Swords className="mr-2 inline text-red-300" size={18}/>Attack {attackTarget?.name}</b>
                  <small className="text-slate-300">{attackTarget ? "Raiders split 40%. Raid with an ally for a 15% bonus." : enemies.length ? "Select an opponent above." : "No available opponents."}</small>
                </button>
                <button onClick={() => void submitMove("DEFEND")} className="rounded-xl border border-blue-400/30 bg-blue-500/10 p-3 text-left">
                  <b className="block"><Shield className="mr-2 inline text-blue-300" size={18}/>Defend</b>
                  <small className="text-slate-300">Block all hits. Take up to 20 per raid or 30 per betrayal.</small>
                </button>
              </div>
            </>}
          </div>}
          {phase === "resolution" && <div className="space-y-2">{events.length ? [...events].sort((a, b) => Number(b.playerIds.includes(me.id)) - Number(a.playerIds.includes(me.id))).map((e, i) => <motion.div initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i, 4) * .07 }} key={`${i}-${e.text}`} className={`rounded-xl border p-3 text-sm ${e.kind === "shield" ? "border-blue-400/25 bg-blue-400/10" : e.kind === "betrayal" ? "border-rose-400/25 bg-rose-400/10" : "border-amber-300/20 bg-amber-300/5"}`}><span className="mr-2">{e.kind === "shield" ? "🛡️" : e.kind === "betrayal" ? "🩸" : e.kind === "loyalty" ? "💙" : e.kind === "comeback" ? "✨" : "💰"}</span>{e.text}{e.kind === "betrayal" && <small className="mt-1 block">Squad disbanded. {round < 5 && "You can form a new one next round."}</small>}</motion.div>) : <p className="rounded-xl bg-slate-900 p-4 text-slate-400">The realm was quiet this round. Every player defended.</p>}{!spectator && me.id === hostId && <button onClick={nextRound} className="mt-3 w-full rounded-xl bg-amber-300 py-3 font-bold text-slate-950">{round >= 5 ? "See the champion" : "Next round →"}</button>}</div>}
          {phase === "finished" && <div className="mb-5 rounded-2xl border border-amber-300/30 bg-amber-300/5 p-5 text-center"><div className="text-6xl">👑</div><p className="mt-2 text-sm text-amber-200">MASTER OF THRONES</p><p className="text-2xl font-black">{leader?.avatar} {leader?.name}</p><p className="mt-1 text-slate-400">{leader?.diamonds} Diamonds</p></div>}
          {phase === "alliance" && !spectator && me.id === hostId && <button disabled={inviteBusy}
            onClick={() => void advanceAlliance()} className="w-full rounded-xl border border-slate-700 py-3 text-sm text-slate-300 disabled:opacity-50">
            Continue early →
          </button>}
        </section><aside className="glass rounded-3xl p-5"><h3 className="mb-4 flex items-center gap-2 font-bold"><Crown size={17} className="text-amber-300"/> Leaderboard</h3>{tournamentCode && bracket && <div className="mb-4 rounded-xl border border-blue-300/20 bg-blue-300/5 p-3"><p className="text-[10px] font-bold uppercase tracking-wider text-blue-200">Office TV tournament code</p><p className="mt-1 text-xl font-black tracking-[.18em] text-blue-100">{tournamentCode}</p><div className="mt-2 space-y-1">{bracket.heats?.map((heat: any) => <p key={heat.heat} className="flex justify-between text-xs text-slate-400"><span>Heat {heat.heat} · R{heat.round}/5</span><span>{heat.winner ? `👑 ${heat.winner.name}` : heat.status}</span></p>)}</div>{bracket.finaleCode && <p className="mt-2 text-xs font-bold text-amber-200">Finale · {bracket.finaleCode}</p>}</div>}<div className="space-y-2">{ranking.map((p, i) => <div key={p.id} className={`flex items-center gap-3 rounded-xl p-3 ${i === 0 ? "border border-amber-300/25 bg-amber-300/5" : "bg-slate-950/50"}`}><span className={`w-5 text-center text-sm font-bold ${i === 0 ? "text-amber-300" : "text-slate-600"}`}>{i + 1}</span><span className="text-xl">{p.avatar}</span><span className="min-w-0 flex-1 truncate text-sm font-semibold">{p.name}{p.id === me.id && <small className="ml-1 text-amber-200">You</small>}{p.isMaster && <span className="ml-1">👑</span>}{p.team === "loyalist" && <small className="ml-1 text-blue-300">Army</small>}{p.team === "rebel" && <small className="ml-1 text-red-300">Rebel</small>}</span><span className="flex items-center gap-1 text-sm font-bold gold-text"><Gem size={13}/>{p.diamonds}</span></div>)}</div>{phase === "finished" && <button onClick={reset} className="mt-4 w-full rounded-xl border border-slate-700 py-3 text-sm">Play again</button>}</aside></div>}
      </motion.div>}
    </div>
  </main>;
}
