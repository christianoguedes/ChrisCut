# Plan: ChrisCut's AI with several vendors

Status (Dec 2026): **phases 0, 2, 3, 4, part of 5 and OpenCode from 6 are done.** The chat uses Codex, Gemini and OpenCode through their official CLIs over ACP (`src/server/acp.ts`, `chat-acp.ts`), with the editor's tools over MCP/HTTP; Claude stays on the Agent SDK. No CLI ships in the installer: they are detected or downloaded and checked with sha512 (`src/server/agents.ts`). Switching assistants hands over the last messages; there is a guided first-run setup (`web/onboarding.html`). Conversation history ("New conversation", "All projects", "Continue with…") is in place. Still missing: the `AgentBackend` interface (Claude is still a path of its own in `chat.ts`) and the evaluation battery (phase 7). Details in `docs/ARCHITECTURE.md` › Other assistants.

## 1. Where we are

- The chat runs **Claude Code** through the Agent SDK (`src/server/chat.ts`). The CLI binary comes inside the SDK's package (one per platform), so the user installs nothing.
- Claude Code is already a real local harness: it reads and writes files, runs commands, searches the web, and uses the editor's tools over MCP. Those tools run in process, with `createSdkMcpServer`.
- Brake: deleting files or touching anything outside the project asks for an OK in the panel (`canUseTool`).
- Sign-in with the user's subscription (`claude auth login`) or with an API key.
- One conversation per project (`.chris-cache/chat.json`, with the CLI's `sessionId` to resume). There is no session list.

What you asked for:

1. A harness that runs things on the local machine, not just API calls.
2. Talking to Claude, ChatGPT and Gemini, and maybe others.
3. Sessions: list, switch, and pick each vendor's model.
4. If possible, keep the conversation when switching vendors, as long as that does not make the harness worse.
5. Not bloating the installer with every CLI: detect what is already there or download it.
6. Something like Kimi CLI, which switches models, as long as tests prove it works as well as the vendors' own CLIs.

## 2. The key piece: ACP (Agent Client Protocol)

ACP is the protocol Zed created so that an editor can talk to any coding agent, as LSP did for languages:

- JSON-RPC over the stdin/stdout of a local process.
- Messages to open a session (`session/new`, `session/load`), send a message (`session/prompt`) and receive progress (`session/update`): text, reasoning, tool calls, diffs and plan.
- The agent asks the editor for permission (`session/request_permission`).
- The editor passes the agent the MCP servers it should use.

Agents that speak ACP today (official list at agentclientprotocol.com):

| Agent | Vendor / models | How it speaks ACP | Sign-in |
|---|---|---|---|
| Claude Code | Anthropic | Zed's adapter on the Agent SDK (`claude-code-acp`) | Claude subscription or key |
| Codex CLI | OpenAI | ACP adapter (`codex-acp`, from `@agentclientprotocol/codex-acp`; it replaced Zed's) | ChatGPT account or key |
| Gemini CLI | Google | native (`gemini --acp`) | Google account (free quota) or key |
| Kimi CLI | Moonshot + others (Anthropic, OpenAI-compatible) | native (`kimi acp`) | Kimi account or keys |
| OpenCode | any provider (75+, via models.dev) | native | keys (and some sign-ins) |
| Goose, Qwen Code, Copilot CLI, Cursor, Junie… | various | native or adapter | each its own |

In short: if ChrisCut becomes an **ACP client**, like Zed and JetBrains, each new CLI is just a line of configuration, and each one's harness stays the vendor's own. That answers items 1, 2 and 6 without us rewriting an agent.

## 3. Options

### Option A: one integration per vendor (native SDKs)

Claude through the Agent SDK (as today), Codex through `codex app-server` or its SDK, and Gemini through `--output-format stream-json`.

- **For:**
  - Each at its best: every feature and event of the official SDK.
  - Claude stays exactly as it is.
- **Against:**
  - Three different integrations (events, permissions, sessions and MCP), and each new vendor is another integration.
  - The chat code becomes a tangle of special cases.

### Option B: ChrisCut as an ACP client (recommended as the backbone)

A single integration (`AcpBackend`) talks to any ACP agent.

- **For:**
  - One integration for all.
  - An open standard, with Zed, JetBrains and Google behind it.
  - Permissions, diffs, plan and tool calls already come in a common format.
  - The editor's tools become an MCP server passed when each session opens.
- **Against:**
  - The Claude and Codex adapters are third-party (Zed) and may lag behind the CLI.
  - Parts of the protocol are still "unstable" and vary by agent: model choice, listing and resuming sessions, modes.
  - A CLI's exclusive features (for example Claude's `effort`) only pass through if the adapter exposes them.

### Option C: a ready-made multi-model harness (Kimi CLI, OpenCode or Goose)

A single agent that switches models inside.

- **For:**
  - Switching models mid-conversation is native: the same session carries on with another vendor (item 4 for real).
  - A single binary for every model.
- **Against:**
  - **Quality:** each model works best in the harness its own vendor tuned (prompts, tools, edit format). In a generic harness, GPT and Gemini usually fall below Codex and Gemini CLI.
  - **Subscriptions:** it almost always needs an API key, that is, paying per use. The Claude subscription (Pro/Max) **cannot** be used outside Claude Code under Anthropic's terms. ChatGPT's officially works in Codex.
  - **Dependencies:** Kimi CLI is Python (it needs `uv`), heavier to ship than a binary.

### Option D: our own harness (an agent loop + Vercel AI SDK or similar)

- **For:**
  - Full control, and a conversation portable across vendors by construction.
- **Against:**
  - It means rewriting a Claude Code.
  - Months to get close to the CLIs' quality: robust file editing, sandbox, context compaction, per-model prompts.
  - Endless maintenance.
- **Recommendation:** do not do it.

### Recommendation: B + C on top, keeping Claude native at first

```
                 ┌────────────── ChrisCut (chat panel, sessions) ─────────────────┐
                 │  AgentBackend (single interface: open/resume/send/cancel)      │
                 └───────┬───────────────────────────────┬───────────────────────┘
        ClaudeSdkBackend │ (today's, Agent SDK)           │ AcpBackend (generic)
                         │                                ├── codex-acp      → GPT
                         │                                ├── gemini --acp   → Gemini
                         │                                ├── claude-code-acp→ Claude (once on par with native)
                         │                                └── opencode/kimi  → "multi-model" (API keys)
                         └──────── MCP "editor" (local HTTP server with a token) ──────┘
```

- **Claude stays on the Agent SDK** while it is better than the ACP adapter. When the tests (section 8) show a tie, it can move to ACP and the code keeps a single path.
- **Codex and Gemini come in through ACP**, each in its own harness, with the user's sign-in (ChatGPT account, Google account).
- **A multi-model agent** (OpenCode or Kimi) is an "advanced" option for those who have keys and want to switch models in the same session, or use DeepSeek, Qwen, Kimi, Grok, Mistral or local models (Ollama).

## 4. Sessions

ChrisCut gets its own session index, per project: `.chris-cache/sessoes/<id>.json`.

```jsonc
{
  "id": "s_…", "title": "Interview cuts", "createdAt": …, "updatedAt": …,
  "agent": "codex",            // claude | codex | gemini | opencode | kimi | …
  "model": "gpt-5.x",          // whatever the agent accepts
  "native": { "sessionId": "…" }, // to resume in the agent itself
  "items": [ … ]               // what the panel shows (like today's chat.json)
}
```

(Implemented as `.chris-cache/chats/<id>.json` with a pointer in `chat.json`; see the architecture doc.)

- **List in the panel:** title (made from the first message, editable), vendor, model, date, search. Actions: open, rename, delete, duplicate.
- **Resume:** for Claude through the SDK's `resume` (as today); over ACP through `session/load` when the agent offers it. If it does not, the session opens read-only, with "continue in a new session", which carries the summary.
- **Pick a model:** each agent reports its models (through ACP session options, when exposed, or through a list of ours per agent) and we show them grouped by company: Anthropic › Opus / Sonnet / Haiku, OpenAI › …, Google › Gemini Pro / Flash.
- **Migration:** today's `chat.json` becomes the first session in the list.
- **Concurrency:** only one session at a time edits the project. The others can read; a warning shows if two try to write.

## 5. Switching vendors mid-conversation (item 4)

A native session does not move from one CLI to another: each keeps its history in its own format, with its own tool calls and results. Three levels:

1. **Hand-over (default):** "Continue with Gemini" opens a new session in the other agent with:
   - a summary made by the outgoing agent ("what was asked, what was done, what is left");
   - the last messages as text;
   - the project's current state, which already goes with every message.

   The new harness works at full strength: it loses nothing, it just does not "remember" the details of the old tools. The list shows both sessions linked ("continued from…").
2. **Same harness, another model:** in OpenCode or Kimi, the model switch happens in the session itself, with no loss. This is where item 4 is truly met, at the cost of the generic harness.
3. **Rewriting the history from one format into another:** do not do it. It is fragile (internal formats change every version) and gains little over level 1.

## 6. Binaries: detect or download (item 5)

The installer keeps shipping only Claude Code (it comes in the SDK). (Later change: no CLI ships at all; Claude Code is detected or downloaded too.) For the others:

- **Detect:** look for `codex`, `gemini`, `opencode`, `kimi` and the adapters on the PATH and in common places (npm global, Homebrew, `~/.local/bin`, `%APPDATA%\npm`). Read the version (`--version`) and check whether it is signed in.
- **Download on demand:** an "Install" button in the AI screen of Settings. It downloads into the app's folder (`%APPDATA%\ChrisCut\agentes\<name>\<version>`, or `~/Library/Application Support/ChrisCut/agentes` on the Mac), without touching the system and without needing Node installed:
  - **Codex:** a native (Rust) binary per platform, from the npm package or the GitHub release.
  - **Gemini CLI, `codex-acp`, `claude-code-acp`:** Node packages, run by Electron itself as Node (`ELECTRON_RUN_AS_NODE`, as we already do with HyperFrames).
  - **OpenCode:** a native binary per platform.
  - **Kimi:** needs Python. Install via `uv` (another binary) or only detect it.
- **Pinned, tested versions:** ChrisCut knows a range of versions that passed the tests. The "Update" button goes to the newest tested version; versions outside the range work with a warning.
- **Integrity:** check the hash (npm's sha512 or the release checksum) before use. On the Mac, remove the quarantine only from what we downloaded and checked.
- **Sign-in:** each agent uses its own. The screen shows "Sign in with ChatGPT", "Sign in with Google" and so on, and opens the CLI's own flow in the browser, as we already do with `claude auth login`. API keys live in the SecretStore (like Anthropic's) and reach the agent through an environment variable, never `settings.json`.

Installer size: unchanged. Each downloaded agent takes ~20 MB to ~150 MB in the app's folder, only if the user wants it.

## 7. The editor's tools for any agent

Today the "editor" MCP runs in process, and only the Agent SDK sees it. For the others:

- Serve the same set of tools as a local MCP server ("streamable" HTTP, on 127.0.0.1, random port, a per-session token in a header), passed to the agent in ACP's `session/new`. Every CLI listed accepts MCP over HTTP or stdio.
  - If one does not accept HTTP, there is a stdio bridge: a small script the agent runs that forwards to HTTP.
- The same tools keep working for Claude (it may even move to the HTTP server too, leaving a single path).
- **Instructions:** the system prompt with memories, context and the editor's rules goes through the SDK today. ACP has no standard field for it. It goes as the first context message and/or as an instructions file each CLI reads in the project folder (`AGENTS.md`, which Codex, OpenCode and others read; Gemini reads `GEMINI.md`).
  - Proposal: generate `.chris-cache/agente/AGENTS.md` and point each CLI at it through configuration, without cluttering the user's project folder.
- **Brake:** ACP permission requests land in the same OK panel as today. The current rules (deleting a file, outside the project) become a policy applied to any agent, plus each one's modes (Codex's sandbox, Gemini's approval modes).

## 8. Tests: how to prove it "works well" (item 6)

Three layers:

1. **Contract (CI, always):** a fake ACP agent (like today's `test/fake-agent.ts`), covering:
   - sessions: open, resume, cancel;
   - permissions, events and the editor's tools over MCP HTTP;
   - hand-over, detection and download of binaries (with a fake "registry");
   - no calls to a real vendor, as today.
2. **Real integration (manual or nightly, with test accounts, outside the public CI):** each real agent opens a session, calls an editor tool, asks permission and resumes. That catches CLI version breaks.
3. **Quality evaluation (the "proof"):** a battery of 20 to 30 real editor tasks, with automatic checks on the resulting `.chris`. Examples:
   - "cut the pauses longer than 2 s";
   - "put the lower third with name X at 3 s";
   - "create a title animation with sound";
   - "switch the subtitles to style Y";
   - "render a draft of this range".

   Each agent/model runs the battery. We measure accuracy, time, cost and how many permissions it asked for. The reference is today's Claude Code: an agent only gets the "recommended" badge if it comes close. That decides, with numbers, whether Claude moves to ACP and whether OpenCode/Kimi stay "advanced".

## 9. Negative scenarios and risks

| Risk | Likelihood | Effect | What to do |
|---|---|---|---|
| The Claude or Codex ACP adapter (Zed's) lags or breaks on a new version | medium | the agent stops or loses a feature | pinned, tested versions; Claude stays on the native SDK; nightly integration test |
| The ACP protocol changes (unstable parts: model, listing and resuming sessions) | medium | session code breaks | isolate it in `AcpBackend`; detect the capabilities each agent announces |
| Terms of use: the Claude subscription only in Claude Code; "unofficial" third-party sign-ins (e.g. a plugin that uses the ChatGPT account in OpenCode) | high, if ignored | the user's account blocked | use each subscription only in the official CLI; in multi-model, only API keys |
| Other vendors' models make more mistakes with the editor's tools | medium | bad edits to the project | the schema (zod) already refuses an invalid project; everything goes through undo; the evaluation battery shows who is "recommended" |
| Cost: API keys charge per use, and a long task can be expensive | medium | a scary bill | show tokens and cost per session (when the agent reports them); prefer subscription sign-ins |
| Quotas and limits (free Gemini, 5 h limits and so on) | high | the agent stops midway | a clear message; suggest continuing with another vendor (hand-over) |
| Windows: Codex and other CLIs historically better on WSL/Unix; paths and shell (PowerShell × bash) | medium | commands fail on Windows | test each agent on Windows before marking it "recommended"; the Windows CI already exists |
| Mac: Gatekeeper/quarantine on a downloaded binary; Windows Defender/SmartScreen | medium | "app is damaged", blocked | download from the official channel, check the hash, remove the quarantine only from what we checked; document it |
| A corporate proxy or blocked network prevents downloading and signing in | low/medium | install fails | accept an already-installed binary (detection); a manual path in Settings |
| Local execution = security risk (prompt injection in a downloaded file says to run a command) | medium | damage to the user's computer | the permission brake applies to all; the agent's sandbox where available; MCP only on 127.0.0.1 with a token |
| Two sessions editing the same project | low | edits trample each other | one session "owns" writing at a time |
| Maintenance: each vendor changes its CLI every month | high | ongoing work | ACP shrinks the surface; contract tests; a registry of tested versions updatable without a new app version (optional) |
| Kimi needs Python/uv | high | a heavier install | start with OpenCode (single binary) as the multi-model; Kimi joins if the evaluation justifies it |
| Hand-over loses detail | certain (limitation) | the new agent may redo something already tried | a good summary + project state + last messages; make it clear in the interface |

## 10. Phases

Sizes are orders of magnitude, for direct work (no subagents).

0. **ACP proof of concept (small):** a minimal ACP client in the server that opens `gemini --acp` and `codex-acp`, sends a message and shows the answer, with the editor's MCP over HTTP. **Decides:** does MCP over HTTP work in both? Can the model be picked? Does `session/load` exist? Measure latency and quality on three tasks.
1. **`AgentBackend` interface + sessions (medium):**
   - extract today's Claude into `ClaudeSdkBackend`;
   - create the session index, the list in the panel and migrate `chat.json`;
   - no new vendor yet: just the foundation, with Claude working the same.
2. **The editor's MCP over HTTP (small/medium):** the same set of tools, with a token, on 127.0.0.1, also used by Claude to validate it.
3. **`AcpBackend` + Codex and Gemini (medium/large):**
   - events and permissions in the panel, model choice grouped by company;
   - detection of the binaries and each one's sign-in;
   - contract tests with the fake ACP agent.
4. **Download on demand (medium):** a registry of tested versions, download with a hash check into the app's folder, Electron as Node for the JS packages, an update button.
5. **Hand-over between vendors (small/medium):** summary, linked session, a "Continue with…" interface.
6. **Advanced multi-model (medium):** OpenCode over ACP with API keys (SecretStore), model switching in the same session. Kimi later, if the evaluation shows a gain.
7. **Evaluation battery (medium, ongoing):** tasks and checkers, a report per agent/model; decides the "recommended" badge and whether Claude moves to ACP.

## 11. Decisions for you

1. **Backbone:** ACP client (recommended) or one integration per vendor?
2. **First wave of vendors:** Codex (ChatGPT) and Gemini? Any other (Copilot CLI, Qwen Code, Grok, local models through Ollama)?
3. **Multi-model:** OpenCode (single binary, 75+ providers, API keys only) or Kimi CLI (Python, native ACP, good with Kimi/DeepSeek)? Or leave it until after the evaluation?
4. **Switching vendors:** is the hand-over (a new session with a summary, full harness) enough as the default?
5. **Download:** download automatically the first time the user picks the vendor, or only through the button in Settings?
6. **Cost:** does showing tokens and cost per session matter to you?

## Sources

- [Agent Client Protocol: agents](https://agentclientprotocol.com/overview/agents) and [clients](https://agentclientprotocol.com/overview/clients)
- [Zed: ACP](https://zed.dev/acp), [progress report](https://zed.dev/blog/acp-progress-report), [Kimi CLI in Zed](https://zed.dev/acp/agent/kimi-cli)
- [Kimi CLI (MoonshotAI)](https://github.com/MoonshotAI/kimi-cli), [providers and models](https://moonshotai.github.io/kimi-cli/en/configuration/providers.html)
- [OpenCode: server](https://opencode.ai/docs/server/) and [SDK](https://opencode.ai/docs/sdk)
