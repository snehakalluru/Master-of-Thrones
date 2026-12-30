import { Action, Alliance, Player } from "@/lib/game";

export function chooseBotMove(bot: Player, players: Player[], alliances: Alliance[], round: number, masterId?: string): Action {
  const others = players.filter(p => p.id !== bot.id && !p.eliminated &&
    !(bot.team === "loyalist" && p.id === masterId) && !(bot.id === masterId && p.team === "loyalist"));
  const allyIds = alliances.find(a => a.memberIds.includes(bot.id))?.memberIds ?? [];
  const enemy = others.filter(p => !allyIds.includes(p.id));
  const ally = others.filter(p => allyIds.includes(p.id));
  const weak = [...enemy].sort((a, b) => a.diamonds - b.diamonds)[0];
  const threat = [...enemy].sort((a, b) => b.diamonds - a.diamonds)[0];
  const roll = Math.random();
  if (bot.team === "rebel" && enemy.some(p => p.id === masterId) && Math.random() < .62) return { playerId: bot.id, move: "ATTACK", targetId: masterId, locked: true };
  if (ally.length && roll < .23) return { playerId: bot.id, move: "BETRAY", targetId: ally[Math.floor(Math.random() * ally.length)].id, locked: true };
  if (!weak || (threat && roll < .31)) return { playerId: bot.id, move: "DEFEND", locked: true };
  return { playerId: bot.id, move: "ATTACK", targetId: weak?.id, locked: true };
}

export function makeBots(count: number, existing: Player[]): Player[] {
  const names = ["Rook", "Cinder", "Moth", "Pip", "Vex", "Moss", "Nova", "Byte", "Ash", "Echo"];
  const used = new Set(existing.map(p => p.name.toLowerCase()));
  return Array.from({ length: count }, (_, i) => {
    const base = names[i % names.length]; let name = base; let suffix = 2;
    while (used.has(name.toLowerCase())) name = `${base} ${suffix++}`;
    used.add(name.toLowerCase());
    return { id: `bot-${crypto.randomUUID()}`, name, avatar: ["🤖", "🦊", "🦁", "🥷"][i % 4], diamonds: 100, isBot: true, team: "free" as const };
  });
}
