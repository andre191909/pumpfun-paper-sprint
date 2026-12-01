# pumpfun-paper-sprint

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/andre191909/pumpfun-paper-sprint/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/andre191909/pumpfun-paper-sprint/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A Solana trading bot for pump.fun memecoins, built for make.fun's "Six-Hour Pump.fun Paper Trading Sprint" bounty ($2 in USDC). It paper-trades bonding curves on a replay of fresh chain data: a two-tier early-momentum scalper. The core tier buys survivor coins (aged 250-600 slots) showing accelerating broad buy pressure and exits fast on take-profit, stop-loss, fade or a time limit; the breadth tier takes tiny positions in fresh launches so the entry stays above the 20-coin guardrail on a short final window. Deterministic, no network calls, no external state — every decision is a pure function of the replay batches.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` with the replay harness on stdin/stdout. `strategy.ts` holds the trading logic; `vendor/makefun-bot.ts` is the kit's SDK shim, vendored byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/?ref=8tg15t0t&utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
