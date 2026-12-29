# Master of Thrones

Mobile first multiplayer strategy for office breaks. A match has five rounds, with a 20 second alliance phase, 15 second secret action phase, and 10 second resolution window. Every player submits at most one move per round; unanswered turns safely defend.

## Project map

- `src/app/page.tsx` — onboarding, lobby, invite accept/decline, game phases, tournament board and Office TV.
- `src/lib/game.ts` — pure deterministic `resolveRound()` calculations against one round-start balance snapshot.
- `src/lib/bots.ts` — bot enrollment and move selection.
- `src/app/api/rooms` — server routes. Mutations invoke Postgres RPCs with the server-only service key.
- `supabase/schema.sql` — tables, Realtime publication, row-locked RPCs for alliance, action, phase, round and tournament writes.

## Architecture & Mobile Trade-offs

The game uses simultaneous turns instead of real-time combat so a room can play together across phones without reaction-time advantages, continuous sockets, or a game server. The server calculates round results from persisted actions; a Postgres row lock and `round_version` ensure a round is committed once. Action uniqueness prevents double-locking, and a unique `(room_id, round)` log makes retries idempotent. Realtime broadcasts room changes while Postgres remains the durable source of truth.

Tournament Mode makes balanced heat rooms of at most eight players. Heat sizes differ by at most one; for totals where all rooms cannot mathematically contain 6–8 people (for example 17), the closest balanced split is used. The last heat to finish creates the finale, moves each heat winner into it with a Crown badge and 50 diamonds, and retains heat winners for the bracket view. One extra room/code joins a tournament; the original lobby host starts the tournament and each participant is routed into their assigned heat.

The UI uses dynamic viewport height, safe-area padding, 16px form controls, and touch manipulation. Audio contexts are created/resumed from user gestures; vibration is optional and a short visual shake/flash is the fallback. Motion is reduced for users who request reduced motion. Browser checks can verify compilation and server rendering; real iPhone and Android hardware should still be used for final touch, audio and address-bar checks.

## Setup

Use Node.js 20 or later. Create a Supabase project, then create `.env.local` in the project root with these exact values (replace the right-hand side with values from Supabase → Project Settings → API):

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY=YOUR_SUPABASE_SERVICE_ROLE_KEY
```

The service role key must stay server side. Do not add a `NEXT_PUBLIC_` prefix to it or commit `.env.local`.

1. In Supabase, open **SQL Editor → New query**.
2. Paste all of `supabase/schema.sql` and run it. This creates or upgrades the room tables, invite and tournament state, row-lock RPCs, read policies and Realtime publication entries.
3. In the project folder, run:

   ```sh
   npm install
   npm run dev
   ```

4. Open `http://localhost:3000`. To play across devices, use the configured Supabase project. Without credentials the app keeps a single-browser demo mode, but it has no cross-device persistence.

## Deploy to Vercel

1. Import the repository as a Next.js app.
2. Add the three variables above in **Project Settings → Environment Variables** for Production and Preview.
3. Run the SQL setup above in the linked Supabase project.
4. Deploy and share the room code. For a tournament, use the 8-character tournament code to open the Office TV bracket.

## Operational notes

No account is required. Room/player IDs act as session capabilities, so this is suited to private office rooms. For a public deployment, add rate limits and stronger participant capability checks before exposing the service-role-backed mutation routes broadly.
