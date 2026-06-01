import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// File↔chat tracer: git commit/branch checkpoints linked to Pi session leaf ids.
// Conservative by design: no automatic reset, no auto branch creation from normal turns,
// rate-limited agent checkpoint tool, user confirmation for destructive commands.

type RecordKind = "start" | "checkpoint" | "tree" | "promote" | "note";

type TraceRecord = {
  time: string;
  kind: RecordKind;
  cwd: string;
  sessionFile?: string;
  leafId?: string;
  branch?: string;
  commit?: string;
  name: string;
  idea?: string;
  reason?: string;
  mode?: string;
};

function stamp() { return new Date().toISOString(); }
function slug(s: string) {
  return (s || "trace")
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "trace";
}
function oneLine(s: string, n = 180) { return (s || "").replace(/\s+/g, " ").trim().slice(0, n); }

export default function (pi: ExtensionAPI) {
  const sessionCounts = new Map<string, number>();
  const MAX_AGENT_CHECKPOINTS_PER_SESSION = 8;

  async function git(args: string[]) {
    return await pi.exec("git", args);
  }

  async function isGitRepo() {
    const r = await git(["rev-parse", "--is-inside-work-tree"]);
    return r.code === 0 && r.stdout.trim() === "true";
  }

  async function currentBranch() {
    const r = await git(["branch", "--show-current"]);
    return r.stdout.trim() || "DETACHED";
  }

  async function headCommit() {
    const r = await git(["rev-parse", "--short", "HEAD"]);
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  async function fullHeadCommit() {
    const r = await git(["rev-parse", "HEAD"]);
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  async function statusPorcelain() {
    const r = await git(["status", "--porcelain"]);
    return r.code === 0 ? r.stdout : "";
  }

  async function tracerDir() {
    const r = await git(["rev-parse", "--git-dir"]);
    if (r.code === 0) return `${r.stdout.trim().replace(/\n/g, "")}/pi-tracer`;
    return ".pi-tracer";
  }

  async function appendRecord(rec: TraceRecord) {
    const dir = await tracerDir();
    await pi.exec("mkdir", ["-p", dir]);
    const line = JSON.stringify(rec).replace(/'/g, "'\\''");
    await pi.exec("bash", ["-lc", `printf '%s\\n' '${line}' >> '${dir}/records.jsonl'`]);
  }

  async function readRecords(): Promise<TraceRecord[]> {
    const dir = await tracerDir();
    const r = await pi.exec("bash", ["-lc", `test -f '${dir}/records.jsonl' && tail -n 500 '${dir}/records.jsonl' || true`]);
    return r.stdout.split("\n").filter(Boolean).map((x) => { try { return JSON.parse(x); } catch { return undefined; } }).filter(Boolean);
  }

  function leafId(ctx: any) {
    try { return ctx.sessionManager.getLeafEntry()?.id as string | undefined; } catch { return undefined; }
  }
  function sessionFile(ctx: any) {
    try { return ctx.sessionManager.getSessionFile?.() as string | undefined; } catch { return undefined; }
  }

  async function createCheckpoint(ctx: any, nameRaw: string, reasonRaw: string, kind: RecordKind = "checkpoint", allowEmpty = false) {
    if (!(await isGitRepo())) return { ok: false, message: "Not inside a git repository." };
    const name = slug(nameRaw);
    const reason = oneLine(reasonRaw || name);
    const status = await statusPorcelain();
    if (!status.trim() && !allowEmpty) return { ok: false, message: "No file changes; checkpoint skipped." };

    await git(["add", "-A"]);
    const msg = `trace: ${name}\n\nreason: ${reason}\npi-leaf: ${leafId(ctx) || "unknown"}\npi-session: ${sessionFile(ctx) || "unknown"}`;
    const commitArgs = allowEmpty ? ["commit", "--allow-empty", "-m", msg] : ["commit", "-m", msg];
    const cr = await git(commitArgs);
    if (cr.code !== 0) return { ok: false, message: cr.stderr || cr.stdout || "git commit failed" };
    const branch = await currentBranch();
    const commit = await fullHeadCommit();
    await appendRecord({ time: stamp(), kind, cwd: process.cwd(), sessionFile: sessionFile(ctx), leafId: leafId(ctx), branch, commit, name, reason });
    return { ok: true, message: `checkpoint ${name} -> ${branch}@${commit?.slice(0, 12)}`, branch, commit, name };
  }

  pi.on("before_agent_start", async (event, _ctx) => {
    const prompt = event.prompt.toLowerCase();
    const looksExploratory = /(explore|experiment|branch|checkpoint|skill|extension|agent|try|iterate|探索|实验|分支|回退|技能|扩展|迭代)/i.test(event.prompt);
    if (!looksExploratory) return;
    const extra = `\n\n[File-Chat Tracer]\nWhen doing risky exploration or designing skills/extensions, align conversation and files:\n- Prefer user command /trace-explore <idea> before large exploration.\n- Use tracer_checkpoint only at valuable milestones, not every turn.\n- Do not reset or switch git branches autonomously; ask the user.\n- At the end classify output as: keep code / keep only lesson / discard, and suggest merge, cherry-pick, or reset.\n- If the user later uses /tree, tracer records map tree nodes to git commits/branches.`;
    return { systemPrompt: event.systemPrompt + extra };
  });

  pi.on("session_before_tree", async (_event, ctx) => {
    const records = await readRecords();
    const recent = records.slice(-8).map(r => `- ${r.kind} ${r.name}: ${r.branch || "?"}@${(r.commit || "").slice(0, 12)} leaf=${r.leafId || "?"}`).join("\n");
    return { summary: { summary: `File-Chat Tracer recent git/chat anchors:\n${recent || "No tracer records yet."}\n\nUse these anchors to decide whether to keep current files, restore with git, or cherry-pick useful files after tree navigation.`, details: { tracerRecords: records.slice(-20) } } };
  });

  pi.on("session_tree", async (event, ctx) => {
    if (!(await isGitRepo())) return;
    const branch = await currentBranch();
    const commit = await fullHeadCommit();
    await appendRecord({ time: stamp(), kind: "tree", cwd: process.cwd(), sessionFile: sessionFile(ctx), leafId: event.newLeafId, branch, commit, name: "tree-navigation", reason: `oldLeaf=${event.oldLeafId || "?"}` });
    if (ctx.hasUI) ctx.ui.notify(`Tracer: tree leaf ${event.newLeafId?.slice(0, 8)} mapped to ${branch}@${commit?.slice(0, 12)}`, "info");
  });

  pi.on("session_before_fork", async (event, ctx) => {
    const records = await readRecords();
    const rec = [...records].reverse().find(r => r.leafId === event.entryId && r.commit);
    if (!rec || !ctx.hasUI) return;
    const choice = await ctx.ui.select(`Tracer found git anchor ${rec.branch}@${rec.commit?.slice(0, 12)} for this chat node.`, [
      "Continue without changing files",
      "Show restore command only",
    ]);
    if (choice?.startsWith("Show")) {
      ctx.ui.setWidget("file-chat-tracer", [`To restore files manually:`, `git switch ${rec.branch}`, `git reset --hard ${rec.commit}`]);
    }
  });

  pi.registerTool({
    name: "tracer_checkpoint",
    label: "Tracer Checkpoint",
    description: "Create a rate-limited git checkpoint linked to the current Pi conversation leaf. Use only at valuable milestones in exploration.",
    parameters: Type.Object({
      name: Type.String({ description: "Short checkpoint name, e.g. before-lbvs-redesign" }),
      reason: Type.String({ description: "Why this checkpoint is valuable" }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const key = sessionFile(ctx) || "ephemeral";
      const n = sessionCounts.get(key) || 0;
      if (n >= MAX_AGENT_CHECKPOINTS_PER_SESSION) {
        return { content: [{ type: "text", text: `Checkpoint refused: session limit ${MAX_AGENT_CHECKPOINTS_PER_SESSION} reached. Ask user before more checkpoints.` }], details: { ok: false } };
      }
      if (!params.reason || params.reason.length < 20) {
        return { content: [{ type: "text", text: "Checkpoint refused: reason too short. Explain the milestone value." }], details: { ok: false } };
      }
      const res = await createCheckpoint(ctx, params.name, params.reason, "checkpoint", false);
      if (res.ok) sessionCounts.set(key, n + 1);
      return { content: [{ type: "text", text: res.message }], details: res };
    },
  });

  pi.registerTool({
    name: "tracer_status",
    label: "Tracer Status",
    description: "Show current git branch/status and recent file-chat tracer anchors.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      if (!(await isGitRepo())) return { content: [{ type: "text", text: "Not inside a git repository." }], details: {} };
      const branch = await currentBranch();
      const commit = await headCommit();
      const status = await statusPorcelain();
      const records = (await readRecords()).slice(-10);
      const text = [`branch: ${branch}`, `HEAD: ${commit}`, `dirty files: ${status.trim() ? status.trim().split("\n").length : 0}`, `leaf: ${leafId(ctx) || "?"}`, "", "recent anchors:", ...records.map(r => `- ${r.time} ${r.kind} ${r.name} ${r.branch}@${(r.commit || "").slice(0, 12)} leaf=${r.leafId || "?"}`)].join("\n");
      return { content: [{ type: "text", text }], details: { branch, commit, dirty: status.trim(), records } };
    },
  });

  pi.registerCommand("trace-explore", {
    description: "Start an exploration branch and create a chat↔git anchor. Usage: /trace-explore idea-name",
    handler: async (args, ctx) => {
      if (!(await isGitRepo())) { ctx.ui.notify("Not inside a git repository", "error"); return; }
      const idea = slug(args || "explore");
      const status = await statusPorcelain();
      if (status.trim()) {
        const ok = await ctx.ui.confirm("Dirty repo", `There are uncommitted changes. Commit them as pre-explore checkpoint before creating exp/${idea}?`);
        if (!ok) return;
        await createCheckpoint(ctx, `pre-${idea}`, `pre-explore checkpoint before ${idea}`, "checkpoint", false);
      }
      const branch = `exp/${idea}`;
      const br = await git(["switch", "-c", branch]);
      if (br.code !== 0) { ctx.ui.notify(br.stderr || br.stdout || "branch creation failed", "error"); return; }
      const res = await createCheckpoint(ctx, `start-${idea}`, `start exploration branch ${branch}`, "start", true);
      ctx.ui.notify(res.ok ? `Tracer branch started: ${branch}` : res.message, res.ok ? "info" : "error");
    },
  });

  pi.registerCommand("trace-checkpoint", {
    description: "Create a manual tracer checkpoint. Usage: /trace-checkpoint name | reason",
    handler: async (args, ctx) => {
      const [name, reason] = (args || "manual-checkpoint | user requested checkpoint").split("|").map(s => s.trim());
      const res = await createCheckpoint(ctx, name || "manual-checkpoint", reason || "user requested manual checkpoint", "checkpoint", false);
      ctx.ui.notify(res.message, res.ok ? "info" : "warning");
    },
  });

  pi.registerCommand("trace-status", {
    description: "Show current tracer branch/commit and recent anchors.",
    handler: async (_args, ctx) => {
      const records = (await readRecords()).slice(-12);
      const branch = await currentBranch();
      const commit = await headCommit();
      const status = await statusPorcelain();
      ctx.ui.setWidget("file-chat-tracer", [`branch: ${branch}`, `HEAD: ${commit}`, `dirty files: ${status.trim() ? status.trim().split("\n").length : 0}`, "recent:", ...records.map(r => `${r.kind} ${r.name} ${r.branch}@${(r.commit || "").slice(0, 12)} leaf=${r.leafId || "?"}`)]);
    },
  });

  pi.registerCommand("trace-restore", {
    description: "Restore files to a recorded commit after confirmation. Usage: /trace-restore <commit>",
    handler: async (args, ctx) => {
      const target = (args || "").trim();
      if (!target) { ctx.ui.notify("Usage: /trace-restore <commit>", "warning"); return; }
      const ok = await ctx.ui.confirm("Destructive restore", `Run git reset --hard ${target}? Uncommitted changes will be lost.`);
      if (!ok) return;
      const r = await git(["reset", "--hard", target]);
      ctx.ui.notify(r.code === 0 ? `Restored to ${target}` : (r.stderr || r.stdout || "restore failed"), r.code === 0 ? "info" : "error");
    },
  });
}
