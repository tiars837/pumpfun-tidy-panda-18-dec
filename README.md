# Pump.fun 6H Paper Trading Sprint entry

[![make.fun](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/tiars837/pumpfun-tidy-panda-18-dec/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/tiars837/pumpfun-tidy-panda-18-dec/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

A deterministic paper-trading bot for the make.fun pump.fun replay sprint.
It snipes fresh coin creations while the crowd is arriving but the price
has barely moved, cuts losers fast, trails winners, and loosens its entry
rules just enough to keep the round-trip pace the guardrail needs.

`main.ts` is the entrypoint; `vendor/makefun-bot.ts` is the kit SDK copied
unchanged. Decisions come only from the hello/batch/orders/slot state the
harness sends, so both verification runs produce identical orders.
