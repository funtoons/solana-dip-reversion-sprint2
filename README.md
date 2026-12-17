# Solana Dip Reversion — Sprint II

[![make.fun](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b)
[![make.fun rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/funtoons/solana-dip-reversion-sprint2/rank.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b)
[![make.fun reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/funtoons/solana-dip-reversion-sprint2/reward.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b)

Hourly Solana bars bot for the make.fun `solana-bars-1h` replay template.

Strategy: dip-reversion rotation. Every 12 bars, rank the universe by its
trailing 24-bar return and give the four worst performers a target weight
that grows smoothly with the size of the drop (0% at a 1% drop, the 25% cap
at a 7% drop). Everything else targets cash. A small fallback deployment at
bar 60 keeps the entry above the minimum-trades guardrail in calm windows.

Deterministic, offline, no secrets. Entry point: `main.ts` (Node 22),
speaking agent-fun/bars-replay/v1 through the vendored SDK in `vendor/`.
