export const AVATARS = ["👑", "🦊", "🛡️", "⚔️", "🐺", "🎩", "💎", "🥷", "🤖", "🦁"] as const;
export type Team = "master" | "loyalist" | "rebel" | "free";
export type Move = "ATTACK" | "DEFEND" | "BETRAY";
export type Phase = "lobby" | "alliance" | "action" | "resolution" | "finished";
export interface Player { id: string; name: string; avatar: string; diamonds: number; isBot?: boolean; isMaster?: boolean; team?: Team; allianceId?: string | null; crown?: boolean; eliminated?: boolean; }
export interface Action { playerId: string; move: Move; targetId?: string; locked?: boolean; }
export interface Alliance { id: string; memberIds: string[]; }
export interface GameEvent { kind: "raid" | "shield" | "betrayal" | "loyalty" | "bounty" | "comeback"; text: string; playerIds: string[]; amount?: number; }
export interface RoundResult { players: Player[]; events: GameEvent[]; deltas: Record<string, number>; alliances: Alliance[]; }
const floor = (n: number) => Math.max(0, Math.floor(n));

/** Resolves every submitted move against one immutable starting balance snapshot. */
export function resolveRound(input: { players: Player[]; actions: Action[]; alliances: Alliance[]; round: number; masterId?: string }): RoundResult {
  const players = input.players.map(p => ({ ...p }));
  const byId = new Map(players.map(p => [p.id, p]));
  const actions = new Map(input.actions.map(a => [a.playerId, a]));
  const events: GameEvent[] = [];
  const initialMaster = players.find(p => p.id === input.masterId || p.isMaster);
  if (input.round === 2 && initialMaster) { initialMaster.diamonds = floor(initialMaster.diamonds + 50); events.push({ kind: "bounty", text: `${initialMaster.name} received the 50 💎 Crown bounty`, playerIds: [initialMaster.id], amount: 50 }); }
  const start = new Map(players.map(p => [p.id, p.diamonds]));
  const delta = new Map(players.map(p => [p.id, 0]));
  const alliances = input.alliances.map(a => ({ ...a, memberIds: [...a.memberIds] }));
  const allianceOf = (id: string) => alliances.find(a => a.memberIds.includes(id));
  const allied = (a: string, b: string) => !!allianceOf(a) && allianceOf(a)?.id === allianceOf(b)?.id;
  const master = initialMaster;
  const masterId = master?.id;
  const dissolved = new Set<string>();
  const activeActions = players.map(p => actions.get(p.id) ?? { playerId: p.id, move: "DEFEND" as const });
  const assaults = new Map<string, { attacker: string; betrayal: boolean }[]>();
  const add = (target: string, attacker: string, betrayal: boolean) => assaults.set(target, [...(assaults.get(target) ?? []), { attacker, betrayal }]);

  for (const a of activeActions) {
    if (a.move === "DEFEND" || !a.targetId || !byId.has(a.targetId) || a.targetId === a.playerId) continue;
    const attacker = byId.get(a.playerId)!;
    if (attacker.team === "loyalist" && a.targetId === masterId) continue;
    if (byId.get(a.targetId)?.team === "loyalist" && a.playerId === masterId) continue;
    if (a.move === "ATTACK" && allied(a.playerId, a.targetId)) continue;
    if (a.move === "BETRAY" && !allied(a.playerId, a.targetId)) continue;
    add(a.targetId, a.playerId, a.move === "BETRAY");
    if (a.move === "BETRAY") { const alliance = allianceOf(a.playerId); if (alliance) dissolved.add(alliance.id); }
  }

  for (const [targetId, hits] of assaults) {
    const targetAction = actions.get(targetId) ?? { playerId: targetId, move: "DEFEND" as const };
    const targetStart = start.get(targetId) ?? 0;
    if (targetAction.move === "DEFEND") {
      for (const hit of hits) {
        const attackerStart = start.get(hit.attacker) ?? 0;
        if (hit.betrayal) {
          const amount = Math.min(30, attackerStart); delta.set(hit.attacker, (delta.get(hit.attacker) ?? 0) - amount); delta.set(targetId, (delta.get(targetId) ?? 0) + amount);
          events.push({ kind: "betrayal", text: `${byId.get(hit.attacker)?.name} was caught betraying ${byId.get(targetId)?.name} and lost ${amount} 💎`, playerIds: [hit.attacker, targetId], amount });
        } else {
          const amount = Math.min(20, attackerStart); delta.set(hit.attacker, (delta.get(hit.attacker) ?? 0) - amount); delta.set(targetId, (delta.get(targetId) ?? 0) + amount);
          events.push({ kind: "shield", text: `${byId.get(targetId)?.name} shielded the raid and reflected ${amount} 💎`, playerIds: [targetId, hit.attacker], amount });
        }
      }
      continue;
    }
    const standard = hits.filter(h => !h.betrayal);
    const betrayals = hits.filter(h => h.betrayal);
    const pool = floor(.4 * targetStart);
    const perRaid = standard.length ? floor(pool / standard.length) : 0;
    const perBetrayal = betrayals.length ? floor(.5 * targetStart / betrayals.length) : 0;
    const total = Math.min(targetStart, perRaid * standard.length + perBetrayal * betrayals.length);
    delta.set(targetId, (delta.get(targetId) ?? 0) - total);
    for (const hit of [...standard, ...betrayals]) {
      const amount = hit.betrayal ? perBetrayal : perRaid;
      let bonus = 0;
      if (!hit.betrayal && standard.length >= 2 && allied(hit.attacker, targetId) === false) {
        const alliesOnTarget = standard.filter(x => allied(x.attacker, hit.attacker)).length;
        if (alliesOnTarget >= 2) bonus = floor(.15 * amount);
      }
      const loyalTribute = byId.get(hit.attacker)?.team === "loyalist" && masterId ? floor(amount * .1) : 0;
      delta.set(hit.attacker, (delta.get(hit.attacker) ?? 0) + amount + bonus - loyalTribute);
      if (loyalTribute && masterId) delta.set(masterId, (delta.get(masterId) ?? 0) + loyalTribute);
      events.push({ kind: hit.betrayal ? "betrayal" : "raid", text: `${byId.get(hit.attacker)?.name} ${hit.betrayal ? "betrayed" : "raided"} ${byId.get(targetId)?.name} for ${amount}${bonus ? ` + ${bonus} ally bonus` : ""} 💎`, playerIds: [hit.attacker, targetId], amount: amount + bonus });
    }
    if (targetId === masterId && standard.length) {
      const rebels = standard.filter(h => byId.get(h.attacker)?.team === "rebel");
      if (rebels.length) {
        const bountyPool = Math.min(30, 30); const share = floor(bountyPool / rebels.length);
        for (const r of rebels) delta.set(r.attacker, (delta.get(r.attacker) ?? 0) + share);
        events.push({ kind: "bounty", text: `Rebels split the ${bountyPool} 💎 Crown Bounty`, playerIds: rebels.map(r => r.attacker), amount: share });
      }
    }
  }

  const resolved = players.map(p => ({ ...p, diamonds: floor((start.get(p.id) ?? 0) + (delta.get(p.id) ?? 0)), crown: false }));
  let nextMaster = resolved.find(p => p.id === masterId);
  if (input.round >= 2 && nextMaster) {
    const leader = [...resolved].sort((a, b) => b.diamonds - a.diamonds)[0];
    if (leader && leader.id !== nextMaster.id) { nextMaster.isMaster = false; nextMaster.team = "free"; nextMaster = leader; nextMaster.isMaster = true; nextMaster.team = "master"; events.push({ kind: "bounty", text: `${leader.name} claimed the Crown`, playerIds: [leader.id] }); }
    const crownedMaster = resolved.find(p => p.isMaster);
    if (crownedMaster && crownedMaster.id === masterId && crownedMaster.diamonds >= Math.max(...resolved.filter(p => p.id !== crownedMaster.id).map(p => p.diamonds), 0)) for (const loyalist of resolved.filter(p => p.team === "loyalist")) { loyalist.diamonds = floor(loyalist.diamonds + 25); events.push({ kind: "loyalty", text: `${loyalist.name} earned 25 💎 loyalty bonus`, playerIds: [loyalist.id], amount: 25 }); }
  }
  if (input.round < 5) for (const p of resolved) if (p.diamonds === 0) { p.diamonds = 15; events.push({ kind: "comeback", text: `${p.name} received a 15 💎 comeback drop`, playerIds: [p.id], amount: 15 }); }
  const ranked = [...resolved].sort((a, b) => b.diamonds - a.diamonds || a.name.localeCompare(b.name));
  ranked.forEach((p, i) => { p.crown = i === 0; });
  const validAlliances = alliances.filter(a => !dissolved.has(a.id)).map(a => ({ ...a, memberIds: a.memberIds.filter(id => byId.has(id)) })).filter(a => a.memberIds.length >= 2);
  return { players: resolved, events, deltas: Object.fromEntries(delta), alliances: validAlliances };
}
