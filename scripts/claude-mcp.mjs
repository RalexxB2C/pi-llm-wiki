#!/usr/bin/env node
// Claude Code MCP launcher for the llm-wiki plugin.
//
// Fast path: when the compiled runtime in the plugin data directory is
// current, start the stdio server in this process.
//
// Bootstrap path: on a first install (or after a dependency change) the
// runtime takes longer than Claude Code's 30-second connect timeout to
// install. Instead of making the user reconnect, the launcher answers the
// MCP handshake itself straight away with an empty tool list, starts the
// installer as a detached process, and once the runtime is ready spawns the
// real server, replays the handshake to it, proxies all traffic, and sends
// notifications/tools/list_changed so the 15 wiki tools appear on their own.
//
// Nothing but JSON-RPC may be written to stdout.
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { runtimeStatus, startBackgroundInstall, waitForRuntime } from "./claude-bootstrap.mjs";

// Resolve vaults against the project, not wherever Claude Code spawned us.
const projectDir = process.env.CLAUDE_PROJECT_DIR?.trim();
if (projectDir && !projectDir.includes("${")) {
  try {
    process.chdir(projectDir);
  } catch {
    // Keep the inherited working directory.
  }
}

const status = runtimeStatus();
if (status.ready) {
  await import(pathToFileURL(status.entry).href);
} else {
  runBootstrapProxy();
}

function runBootstrapProxy() {
  const PROXY_INIT_ID = "llm-wiki-bootstrap-init";
  let initializeParams;
  let clientInitialized = false;
  let child;
  let childReady = false;
  let installError;
  const queued = [];

  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
  const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

  const waitingText = () =>
    installError
      ? `LLM Wiki runtime install failed: ${installError}. It is retried on the next session start.`
      : "LLM Wiki is finishing its one-time runtime install. The wiki tools appear automatically in a minute; retry then.";

  function handleLocally(message) {
    const { id, method } = message;
    if (id === undefined) {
      if (method === "notifications/initialized") clientInitialized = true;
      return;
    }
    switch (method) {
      case "initialize":
        initializeParams = message.params;
        reply(id, {
          protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: "llm-wiki", version: "bootstrap" },
          instructions: waitingText(),
        });
        return;
      case "ping":
        reply(id, {});
        return;
      case "tools/list":
        reply(id, { tools: [] });
        return;
      case "resources/list":
        reply(id, { resources: [] });
        return;
      case "resources/templates/list":
        reply(id, { resourceTemplates: [] });
        return;
      case "prompts/list":
        reply(id, { prompts: [] });
        return;
      case "tools/call":
        reply(id, { content: [{ type: "text", text: waitingText() }], isError: true });
        return;
      default:
        fail(id, -32601, `Method not available while LLM Wiki is installing: ${method}`);
    }
  }

  function fromClient(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (childReady) child.stdin.write(`${line}\n`);
    else if (child) queued.push(line);
    else handleLocally(message);
  }

  function attachChild(entry) {
    child = spawn(process.execPath, [entry], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["pipe", "pipe", "inherit"],
    });
    child.on("exit", (code) => process.exit(code ?? 1));
    child.stdin.on("error", () => {});
    readLines(child.stdout, (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.id === PROXY_INIT_ID) {
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
        );
        childReady = true;
        for (const pending of queued.splice(0)) child.stdin.write(`${pending}\n`);
        send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
        return;
      }
      process.stdout.write(`${line}\n`);
    });
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: PROXY_INIT_ID,
        method: "initialize",
        params: initializeParams,
      })}\n`,
    );
  }

  readLines(process.stdin, fromClient, () => {
    child?.kill();
    process.exit(0);
  });

  startBackgroundInstall();
  waitForRuntime().then(
    (ready) => {
      // Hand over only once the client finished its own handshake.
      const handOver = () => {
        if (initializeParams && clientInitialized) attachChild(ready.entry);
        else setTimeout(handOver, 100);
      };
      handOver();
    },
    (err) => {
      installError = err?.message ?? String(err);
      process.stderr.write(`[llm-wiki] runtime install failed: ${installError}\n`);
    },
  );
}

function readLines(stream, onLine, onEnd) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) onLine(line);
      index = buffer.indexOf("\n");
    }
  });
  if (onEnd) stream.on("end", onEnd);
}
