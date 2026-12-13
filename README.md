# IPL Arena V11 — Intelligent Multiplayer Auction & Realistic Cricket Simulation Backend

Server-authoritative Node.js (`>=22.16.0`), Express 5, WebSocket (`ws`), SQLite (`node:sqlite`), and Worker-thread backend powering IPL Arena V11.

## Key V11 Upgrades
- **Historical Auction Market Intelligence (`auction-history.mjs`):** Integrates `ipl_auction_prices_2023_2026.json` (1,373 records across 2023–2026), deduplicates exact duplicates while preserving raw rows, flags conflicts, reconciles spelling variants via `player_aliases.json`, converts INR to integer lakhs, applies recency (`40/30/20/10`) and transaction-status (`1.00/0.95/0.65/0.60`) weighting, and computes confidence scores and comparable-player medians.
- **Independent Franchise Valuation & Gemini 15-Player Batch Strategist (`valuation.mjs`, `gemini.mjs`):** 10 independent franchise recruitment philosophies, 6-factor valuation, marginal XI improvement, bargain detection, 15-player synchronized Gemini strategy batches (initial lots `1–15`, prefetching `16–30` after lot `10` completes, etc.), strict JSON validation, and explicit host `Retry Gemini` / `Use Local Strategy` controls.
- **Standard (1×), Double (2×), and Triple (3×) Bidding (`engine.mjs`):** Full 6-bracket increment table with overlap-aware squad completion reserves.
- **14-Match League Rotation & Strongest Playoff XI (`rotation.mjs`, `playoff-xi.mjs`, `batting-order.mjs`):** Top-5 target 14 matches, Next-5 target 12 matches, equal backup rotation across remaining 24 slots, and joint strongest legal XI + bowling plan optimization for playoffs.
- **Historical Bowling Over Allocation & Ball-by-Ball Simulation (`bowling-profile.mjs`, `bowling-plan.mjs`, `historical.mjs`, `fallback.mjs`, `match-context.mjs`, `simulation.mjs`):** Data-driven 20-over suitability plans, optional adaptive captaincy, randomized over influence partitions (`K ∈ {1..6}` default or balanced `K ∈ {1..5}`), phase-specific striker/bowler historical sampling with exact 12-ball threshold statistical fallbacks (Batting SR 100 & 1/15 out; Bowling Econ 12 & 1/50 wicket), extras, free hits, runouts, Super Overs, and configurable advanced realism modes.
- **Post-Auction Evaluation & Tournament Awards (`evaluation.mjs`, `tournament-analysis.mjs`):** 0–100 squad strength score, Value-for-Money awards anchored to pre-sale fair values, and complete tournament leaderboards, awards, and optional Gemini narrative summary.

## Deploy on Render
1. Push this directory to a GitHub repository.
2. Create a new **Web Service** on Render (or use `render.yaml` Blueprint).
3. Settings:
   - **Runtime:** Node (`NODE_VERSION=22.16.0`)
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/healthz`
4. Set Environment Variables in Render Dashboard:
   - `GEMINI_API_KEY`: Your Google Gemini API key (automatically used for both Strategy and Evaluation unless overridden by `GEMINI_STRATEGY_API_KEY` / `GEMINI_EVALUATION_API_KEY`).
   - `ALLOWED_ORIGINS`: Your frontend origin (e.g., `https://your-username.github.io`), no trailing slash.

## Testing & Calibration (Node >= 22.16.0)
```bash
npm install
npm test
npm run calibrate:auctions
npm run calibrate:matches
```

## Known Limitations
- On Render's free tier, SQLite files at `./data/arena.sqlite` use ephemeral storage and reset when the service redeploys or spins down; attach a Render Persistent Disk for long-term persistence.
- `16 / 300` players in `players.json` do not appear in the 2023–2026 auction price dataset and are valued using comparable-player medians + rating bands (`estimated: true`).
