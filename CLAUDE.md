# receipts.cafe

Anonymous messages printed as thermal receipts. Vercel API, a Redis queue, and a print worker on a separate always-on Mac. `README.md` has the full picture.

## Check before saying done
- `npm run check` and `npm test`. `npm run test:browser` for UI changes.
- `npm run dev` is the local preview. It uses stubs: no Redis, no printing, no credentials.

## Rules
- This repo is public. Keep hosts, IPs, machine paths, tokens and anything about the home network out of code, docs and commit messages. Use placeholders.
- Visitor messages and the archive (`archive/`, `archive-mirror/`) are private. Don't read them or copy them into fixtures; write made-up test messages.
- Pushing or merging to `main` deploys to receipts.cafe. Work on a branch and let David merge.
- Don't deploy, change env vars or move aliases from the Vercel CLI. Vercel deploys from Git and owns the production secrets.
- `scripts/receipt-drop-poller.py` is a source copy. Changing it doesn't update the printer worker; that is a separate deploy David does on the Mac.
- Rate limits, queue durability, worker auth and the CSP in `vercel.json` are production safety, not demo code. Don't loosen them to make something work.
- No direct path from the public site to the home network or printer.
