# Local verification

Use a separate LITTLEBIRD_DB for each rehearsal. Start with Reset demo. All email delivery is simulated in SQLite.

1. **Decisions** — compare Tuesday ($42) with Today ($48). Add the late memo and repeat. Confirm that Tuesday stays at $42. Compare billing terms to see both incompatible terms. Run 12 checks for the labeled cases.
2. **Feed** — personalize the introduction, move rollout to Monday and approve. Check for zero mock sends. Update the date only and confirm that the introduction remains. Approve again and verify one local send.
3. **Forget** — preview impact for the default meeting segment. Changing the selection must invalidate the plan. With the original selection restored, run a new preview and confirm. Check that both Chat and MCP return zero discount hits. Search for 250 seats to verify remaining evidence.
4. Run `npm run verify:mcp` to repeat the retrieval checks through independent HTTP and stdio clients using a temporary database.

Keyboard shortcuts outside text fields are 1, 2 and 3 for navigation and M for theme.
