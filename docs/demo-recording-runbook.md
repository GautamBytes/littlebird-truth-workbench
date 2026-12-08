# Littlebird Truth Workbench — 75–90s Demo Recording Runbook

An **independent Littlebird-inspired prototype** running strictly locally on Node.js 22+, SQLite WAL, a mock email sender, and a real local MCP server (`POST /mcp` and stdio). All meetings, emails, chats, slides, and client renewal records are synthetic fixtures—no live APIs or real emails are used.

---

## 1. One-Time Setup Before Recording

Run all commands below from the repository root. If you are starting from a fresh checkout, install dependencies first as shown in [README.md](../README.md#quickstart-node-22--local-sqlite).

1. **Build the local production bundle:**
   ```bash
   npm run build
   ```
2. **Start the local production server against a disposable recording database:**
   ```bash
   rm -f /tmp/littlebird-demo-recording.sqlite3 /tmp/littlebird-demo-recording.sqlite3-wal /tmp/littlebird-demo-recording.sqlite3-shm
   HOST=127.0.0.1 PORT=4190 LITTLEBIRD_DB=/tmp/littlebird-demo-recording.sqlite3 node dist/server/server/index.js
   ```
   Wait for:
   ```text
   Littlebird Truth Workbench listening at http://127.0.0.1:4190
   MCP JSON-RPC 2.0 endpoint: http://127.0.0.1:4190/mcp
   ```
3. **Browser framing & opening screen check:**
   - Open `http://127.0.0.1:4190` in a clean browser window (1280×800 or 1440×900, 100% zoom, Light mode, OS notifications muted).
   - Confirm the **opening screen** shows:
     - Header: `Littlebird Truth Workbench · Independent Littlebird-inspired local prototype · SQLite WAL v1 · Local MCP /mcp`
     - Active tab: **1. Project Decision History** (`6 active sources · Summary rev 1`)
     - Selected decision: **Seat Price** at **`$48/seat`** (`Confirmed`, owner `Claire Bennett (VP Sales)`).

---

## 2. Reset Between Takes (5 Seconds)

Reset the disposable recording database cleanly to the exact opening screen before any retake:

```bash
curl -s -X POST http://127.0.0.1:4190/api/reset > /dev/null
```

Or click **Reset Demo** in the top-right bar, then click **1. Project Decision History** and confirm **Current (Live · Thu Jun 11)** is active with **Seat Price: `$48/seat`** and `6 active sources · Summary rev 1`.

---

## 3. 75–90 Second Beat Sheet (Exact Clicks & Expected States)

> **Opening / closing framing line:**
> *"This is an independent Littlebird-inspired local prototype built on SQLite WAL and local MCP—showing how an assistant keeps decisions accurate as work changes, rechecks outgoing Feed drafts before sending, and proves what happens when a source is forgotten."*

### Beat 1 · 0:00–0:28 · Project Decision History *(Lead Demo)*
**Goal:** Show `$48/seat` as current, explain why reopening an old `$42/seat` slide did not change the decision, and show `$42/seat` in the historical Tuesday view.

1. **Opening view (already selected: `Seat Price` under `Current (Live · Thu Jun 11)`):**
   - **Expected state:** Large value shows **`$48/seat`** (`Confirmed`, Claire Bennett, `2 active source(s)`). Under **Authoritative Version History (3)**, `v1 · SUPERSEDED` shows `$42/seat` (Mon kickoff call), `v2 · CURRENT` shows `$48/seat` (Wed owner email), and `v3 · CURRENT` corroborates `$48/seat` (Thu order form draft).
2. **Scroll briefly to `Why Reopened Artifacts & Casual Mentions Did Not Change This Decision`:**
   - **Expected state:** Shows the reopened `slide` entry (`$42/seat`, badge **`IGNORED_STALE_ARTIFACT`**, `authored Jun 8 · 09:00 UTC · reopened Jun 11 · 08:45 UTC`, quote `“Acme Corp Enterprise Proposal (Slide deck created Mon Jun 8): Initial commercial model at $42/seat for 250 seats.”`) explaining why viewing the old slide on Thursday did not supersede Wednesday's `$48/seat` confirmation.
3. **Click `As of Tue Jun 9 23:59 UTC`** in the Point-in-Time Query bar.
   - **Expected state:** **Seat Price** updates immediately to **`$42/seat`** (grounded in Monday's kickoff call), badge shows `As of Jun 9 · 23:59 UTC`, and the blue bitemporal banner confirms Thursday-captured Monday artifacts are blocked from leaking backward.
4. **Click `Current (Live · Thu Jun 11)`** to return to live truth (`$48/seat`).
   - *(Optional 2-second highlight: click `Run Labeled Eval Suite (12 cases)` to flash **`12 / 12 passed`**.)*

---

### Beat 2 · 0:28–0:58 · Feed Approval Recheck
**Goal:** Show approval blocked with zero mock sends when rollout moves Friday → Monday, refresh only the rollout claim while keeping a personalized greeting, and send once via the mock sender.

1. **Click `2. Feed Approval Recheck`** (or press `2`).
   - **Expected state:** `Acme Corp Q3 Renewal — Confirmed Pricing & Rollout Timeline` is selected (`Verified · Ready`), `Side-Letter Concession Terms` is also `Verified · Ready`, and **Mock Sent Email Ledger** shows **`1 recorded`** (pre-seeded already-sent mid-week executive email).
2. **Click into `Line 2` (`#draft-line-1`) and replace it with a personalized greeting:**
   `Great speaking with you and Priya today — excited to get Acme live on Northstar!`
   Then click **`Save Draft Edits`**.
   - **Expected state:** Green banner confirms edits saved; card remains **`Verified · Ready`**.
3. **Click `Simulate Owner Change: Rollout Friday → Monday`** in the top-right header.
   - **Expected state:** Claim pill switches to **`Rollout Date: Friday, June 12 → Monday, June 15`**; amber panel shows **`Material Change Detected: Friday, June 12 → Monday, June 15 (Line 4)`** with Claire Bennett's new email quote.
4. **Click `Approve & Send (Rechecks Claims)`.**
   - **Expected state:** Red banner displays **`[409 STALE_FACT_CONFLICT] Send blocked — 0 mock emails sent`**. **Mock Sent Email Ledger** stays strictly at **`1 recorded`** (zero new mock sends).
5. **Click `Update Stale Claim Line Only (Keep My Other Edits)`.**
   - **Expected state:** Green banner confirms Line 4 updated while other edits were preserved. Visually verify **`Line 2`** still holds your exact personalized greeting (`Great speaking with you and Priya today…`) while **`Line 4`** now reads `Monday, June 15 rollout`.
6. **Click `Approve & Send (Rechecks Claims)`** once more.
   - **Expected state:** Green banner shows **`Approved & sent via mock sender`**, card status switches to **`Sent (Mock)`**, and **Mock Sent Email Ledger** increments once (`1 → 2 recorded`).

---

### Beat 3 · 0:58–1:25 · Forget Preview & Local MCP Verification
**Goal:** Preview downstream impact of deleting the confidential 15% discount segment, show the dependent draft blocked, verify the discount vanishes from Chat and local MCP, and prove independently supported `250 seats` remains searchable.

1. **Click `3. Forget Preview & MCP`** (or press `3`).
   - **Expected state:** `Pricing Side-Channel Segment (14:18–14:24 UTC)` (`Confidential`) is checked by default; **Retained Project Summary** includes the `Confidential Side-Letter` bullet (`15% side-letter discount`).
2. **Click `Verify Chat + MCP`** (default query `15% side-letter discount`).
   - **Expected state:** Shows **`1 source hit(s)`** in Chat Search and **`1 MCP hit(s)`** in the real local MCP tool (`POST /mcp` → `tools/call: search_memory`).
3. **Click `Preview Forget Impact (1)`.**
   - **Expected state:** **Downstream Forget Impact Preview** renders with a `planHash` and 4 clear panels:
     - **Facts Losing All Support:** `Confidential Side-Letter Discount: 15% side-letter discount` (`Removed`)
     - **Facts Retained via Independent Support:** `Seat Count: 250 seats` and `Seat Price: $48/seat` (`Kept`)
     - **Dependent Pending Feed Drafts:** `Acme Corp Q3 — Side-Letter Concession Terms` (`Flag & Block Send`)
     - **External Sent Emails (Immutable):** `Mid-Week Executive Summary` (`External · Cannot Recall`)
4. **Click `Confirm & Forget Source(s)`.**
   - **Expected state:** Immediately shows **`0 source hit(s)`** in Chat Search and **`0 MCP hit(s)`** in MCP; **Retained Project Summary** rebuilds cleanly without the 15% discount bullet (`250 seats` and `$48/seat` remain intact).
5. **Click `Query "250 seats"`** next to the retrieval box.
   - **Expected state:** Chat and MCP both return **`4`** matching hits (`src_call_mon_kickoff`, `src_email_wed_owner`, `src_slide_thu_reopen`, `src_doc_order_draft`) proving independently supported facts stay searchable.
6. **Click `2. Feed Approval Recheck` → click `Acme Corp Q3 — Side-Letter Concession Terms`.**
   - **Expected state:** Card shows red **`Blocked · Forgotten Source`** banner (`Blocked — Source Forgotten: Side-Letter Discount`). *(Optional: click `Approve & Send` to flash `[409 DEPENDENCY_FORGOTTEN] Send blocked — 0 mock emails sent`.)*

### Outro · 1:25–1:30
- Hold briefly on the blocked dependent draft (or return to **1. Project Decision History**) and close:
  > *"Independent Littlebird-inspired local prototype—Project Decision History, Feed Approval Recheck, and Forget Preview with real local MCP."*

---

## 4. Clean Up After Recording

Stop the server (`Ctrl+C`) and remove the disposable recording database:
```bash
rm -f /tmp/littlebird-demo-recording.sqlite3 /tmp/littlebird-demo-recording.sqlite3-wal /tmp/littlebird-demo-recording.sqlite3-shm
```
