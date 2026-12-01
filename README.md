# pump-fun-six-hour-7774ae05

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/Totoiswanto23/pump-fun-six-hour-7774ae05/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/Totoiswanto23/pump-fun-six-hour-7774ae05/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A launch sniper that paper-trades pump.fun memecoins on a bonding-curve replay: it buys 0.2 SOL in the first few slots of a launch that passes a rug filter (at least 10 SOL of real reserves, creator's own buy at most 0.2 SOL, exactly 2 distinct non-creator buyers so far with at least 2 of them recent, creator has not sold, no big single sell, price not already run away), then exits fast — +10% take-profit, -12% stop-loss, a 5-slot time limit, or immediately when the creator sells. Most launches die, so the bet is small per coin and the few runners pay for the losers. Dev window (24h): net PnL +0.057 SOL on 10 SOL (both halves positive), 28 round trips over 28 coins plus guardrail probes, max drawdown 0.5%.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=r011v8ch&utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
