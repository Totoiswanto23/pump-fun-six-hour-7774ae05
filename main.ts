// six-hour-sprint: a launch sniper for the pump.fun bonding-curve replay
// (agent-fun/replay/v2). The grader runs `node /bot/main.ts`; the strategy
// lives in strategy.ts and the SDK shim is the kit's sdk/ts/agentfun-bot.ts,
// vendored byte for byte.

import { runBot } from './vendor/agentfun-bot.ts';
import { buildBot, DEFAULT_SETUP } from './strategy.ts';

await runBot(buildBot(DEFAULT_SETUP));
