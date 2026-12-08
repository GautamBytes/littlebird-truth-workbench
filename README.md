# Littlebird Truth Workbench

An **independent Littlebird-inspired local prototype** exploring one core problem: *work changes across meetings, email, chat, and reopened tabs—an assistant that follows through has to know which facts are still true before it acts, and show what happens when a source is forgotten.*

Everything runs strictly locally on **Node.js 22+** with `node:sqlite` (WAL mode + `BEGIN IMMEDIATE` atomic transactions), a mock email sender, locally bundled fonts (**Inter** and **JetBrains Mono**, SIL OFL licenses in [docs/licenses/](docs/licenses/)), and a real local **Model Context Protocol (MCP)** JSON-RPC 2.0 server (`POST /mcp` and stdio `dist/server/server/mcpStdio.js`). **All meetings, emails, chats, slides, and client renewal records are synthetic demo fixtures**—nothing makes live API calls or sends real emails.

## Quickstart (Node 22 + local SQLite)

```bash
node -v   # requires v22+
npm install
npm run build
npm start
```

Open `http://127.0.0.1:4190` (or configure `PORT` / `LITTLEBIRD_DB`). Click **Reset Demo** in the top bar at any time to restore the synthetic **Acme Corp Q3 Enterprise Renewal** workspace. For a repeatable 75–90 second local screen recording script, see [docs/demo-recording-runbook.md](docs/demo-recording-runbook.md).

### Verification Commands

```bash
npm run typecheck    # TypeScript check for client, server, and shared types
npm test             # 21 integration, bitemporal eval, Feed recheck, Forget, and MCP tests
npm run verify:mcp   # Separate standalone MCP client (stdio + HTTP JSON-RPC 2.0) before & after Forget
```

## The Three Features (One Unified Client-Renewal Story)

### 1. Project Decision History *(Lead Demo)*
- **Real text extraction:** Candidate decisions (`seat_price`, `rollout_date`, `seat_count`, `side_letter_discount`, `billing_terms`) are extracted deterministically from raw source text (not hardcoded lookups); expected answers live strictly in the labeled eval fixtures ([src/server/evalSuite.ts](src/server/evalSuite.ts)).
- **Explicit supersession rules:** Monday's kickoff call approves **`$42/seat`**, Wednesday's email from decision owner Claire Bennett confirms **`$48/seat`**, and Thursday someone reopens an old Monday pitch slide showing **`$42/seat`**. The UI keeps **`$48/seat`** current and explains why the reopened historical slide (`IGNORED_STALE_ARTIFACT`) and casual Slack brainstorming (`IGNORED_CASUAL_MENTION`) did not supersede Claire's confirmation.
- **Bitemporal "As of Tuesday" cutoff:** `"As of T"` evaluates strictly what Littlebird knew at `T` (`capturedAt <= T AND effectiveAt <= T`). Injecting a Monday memo (`$46/seat`) discovered late on Thursday proves later-discovered sources cannot leak backward into Tuesday's `$42/seat` answer.
- **Explicit abstention:** Injecting equal-authority `Net-30` (VP Sales) vs `Net-60` (VP Finance) confirmations switches `Billing Terms` to **`CONFLICT_ABSTAIN`** showing both accounts side by side.
- **Runnable labeled eval suite:** Click **Run Labeled Eval Suite (12 cases)** inside the Decisions screen (or run `npm test`) to inspect all 12 labeled cases (including rejected proposals, mixed rejection+confirmation clauses, conditional proposals, and unclear-wording abstention).

### 2. Feed Approval Recheck
- Every Feed approval card records exact `claimBindings` (value, decision version, line index, and supporting source IDs) and enforces an atomic `BEGIN IMMEDIATE` recheck on **Approve & Send**.
- **Untouched stale line:** Edit paragraph 2 (greeting/intro), inject **Rollout Friday → Monday**, and click **Approve & Send** → blocked (`409 STALE_FACT_CONFLICT`, **0 mock sends recorded**). Clicking **Update Stale Claim Line Only** updates only line 4 (`Friday, June 12 → Monday, June 15`) while preserving your manual edits verbatim.
- **User edited the stale line directly:** Edit line 4 itself before the owner moves rollout to Monday → blocked (`409 STALE_LINE_CONFLICT`, **0 mock sends**); blind auto-patch refuses to overwrite your text and presents both versions plus a manual conflict editor.
- **Noise resistance:** Capturing an unrelated `#brand-assets` SVG upload leaves pending approval cards ready and unblocked.

### 3. Forget Preview & Real Local MCP Verification
- Select **Pricing Side-Channel Segment (14:18–14:24 UTC)** (containing a confidential `15% side-letter discount` alongside `250 seats`) and click **Preview Forget Impact** (bound by an immutable `planHash`).
- Preview clearly distinguishes:
  - **Facts losing all support** (`15% side-letter discount` → purged),
  - **Facts retained via independent support** (`250 seats`, `$48/seat` → kept via remaining sources),
  - **Dependent pending Feed drafts** (`Side-Letter Concession Terms` → flagged & send-blocked),
  - **Retained Project Summary** (rebuilt from remaining sources — clicking **Rebuild Summary Now** afterward never brings forgotten text back), and
  - **Already-sent external emails** (`Mid-Week Executive Summary` → explicitly marked external/immutable).
- **Real Local MCP Tool (`search_memory`):** Exposed over both **HTTP JSON-RPC 2.0 (`POST /mcp`)** and **standalone stdio (`npm run mcp:stdio`)**. Verify before and after deletion via the in-app **Verify Chat + MCP** inspector or from a separate OS process via `npm run verify:mcp`.
