# btc-race-4h-makefun

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/akibaratakusei520-source/btc-race-4h-makefun/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/akibaratakusei520-source/btc-race-4h-makefun/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Scalp Peak — a cbBTC/USDC bar-replay bot for make.fun's "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours" ($100 in USDC). `main.ts` trades Coinbase Wrapped BTC against USDC on one-minute bars through the kit's TypeScript shim (`vendor/makefun-bars.ts`, the kit's own SDK copy, kept byte for byte under `vendor/`).

## Strategy

Two legs, one position, both long only. A full-size round trip pays about 26 bps in fees, modelled slippage and constant-product impact, and a $100 round trip about 15 bps, so the bot only trades moves several times that:

- **Core leg** — a slow trend leg: when the close is up ≥ +0.30% over the last 20 bars it buys 80% of cash in 5 slices, and exits on a trailing stop 3% under the peak close since entry, a +4.5% take-profit, or after 450 bars, selling the whole position in 5 slices.
- **Scalp legs** — up to 3 small legs of exactly $100 (the minimum notional): a leg opens when the last bar closed up ≥ +0.12%, and exits on a 0.20% trailing stop, a +1.0% take-profit, or after 40 bars, selling $110 worth so the fill always clears the $100 minimum. Legs may open while the core leg is open, so the bot keeps trading through the 4-hour race window instead of sitting in one core position — the race ranks entries that make at least 20 trades.

An offline study of the dev window's bars showed the fast 1-minute momentum that pays is the rare kind: entries need a move several times the cost of a round trip, so the scalp takes only the 1-bar jumps and lets them run to +1%, while the core waits for a real 20-bar trend. The bot is a pure function of the bars it has seen — no clock, no environment, no unseeded randomness — so its two graded executions agree byte for byte.

## Local result (dev window, kit grade-local)

- Net PnL **+14.70 USDC** (+1.47%) — passes the dev gate (must be > 0)
- 147 trades, max drawdown 1.52%, still +8.10 USDC with every fee doubled

## Run it

```sh
node main.ts
```

The grader runs `node main.ts`; locally, grade an entry with the kit's `node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=7w3nk9rv&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
