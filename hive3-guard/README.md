# 🛡️ hive3-guard

Open-source anti-phishing sentinel for the Hive blockchain, run by [@hive3.guard](/@hive3.guard) (downvotes by @pollenpatron, both operated by @hive3).

It only reacts to **confirmed** scam domains (`CONFIRMED_SCAM_DOMAINS`, a list edited by hand by a human). It never guesses and never adds domains on its own.

## How it works
Every hour it searches recent posts and comments (via HiveSQL) for the confirmed domains. For each new hit it:
1. posts a short warning reply (100% of its author rewards go to @null, so the bot earns nothing from it);
2. casts a downvote, with a weight that adapts to the size of the spam wave so the downvote pool is never exhausted.

## False-positive guards
- **Swarm accounts are never flagged** (`FAMILY`), plus anyone listed in `exclude-accounts.json`.
- **Warning posts are not scam posts**: if every mention of the domain sits next to warning words (fake, scam, phishing, watch out…):
  - named only in the text → ignored
  - with a live clickable link → written to `review-queue.json` for a human, never flagged automatically
- **Single posts** can be whitelisted in `exclude-posts.json` (`"author/permlink"`).
- **Undo**: put `"author/permlink"` in `unflag.json`; on the next run the warning is deleted (or replaced by a retraction if it can't be deleted) and the downvote is removed.

## Run
```bash
npm install @hiveio/dhive mssql
cp .env.example .env      # fill in your own values, never commit them
node test-detection.js    # quick check of the detection rules
set -a; . ./.env; set +a  # load your settings
node periodic-phishing-watch.js
```

Keys are read only from environment variables. Never put them in the code or in the repo.

## Report a false positive
Reply to the warning comment or contact @hive3: a human checks every report.

---
Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human.
