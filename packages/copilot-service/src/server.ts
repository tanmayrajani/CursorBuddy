import { createServer } from "node:http";
import { execSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CopilotClient } from "@github/copilot-sdk";
import { createCopilotChatService } from "./service";
import { createSdkCopilotRuntime, DEFAULT_COPILOT_MODEL } from "./sdk-runtime";

const port = Number(process.env.CURSOR_BUDDY_PORT || 4310);
const allowedOrigin =
  process.env.CURSOR_BUDDY_ALLOWED_ORIGIN || "http://localhost:3000";
const model = process.env.CURSOR_BUDDY_MODEL || DEFAULT_COPILOT_MODEL;
const currentDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = path.resolve(currentDir, "../../../");
const iifeBundlePath = path.join(repoRoot, "dist-lib", "cursor-buddy.iife.js");

function resolveCliPath(): string | undefined {
  if (process.env.COPILOT_CLI_PATH) {
    return process.env.COPILOT_CLI_PATH;
  }

  try {
    return execSync("command -v copilot", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

const client = new CopilotClient({
  cliPath: resolveCliPath(),
});

await client.start();

const service = createCopilotChatService(
  createSdkCopilotRuntime({
    client,
    model,
  })
);

function writeCorsHeaders(res: import("node:http").ServerResponse) {
  res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, sentry-trace, baggage"
  );
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
}

async function readJsonBody(
  req: import("node:http").IncomingMessage
): Promise<unknown> {
  const chunks: Buffer[] = [];

  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

const server = createServer(async (req, res) => {
  writeCorsHeaders(res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, model }));
    return;
  }

  if (req.method === "GET" && req.url === "/cursor-buddy.iife.js") {
    try {
      const source = await readFile(iifeBundlePath);
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(source);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Bundle not found.";
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(message);
    }
    return;
  }

  if (req.method === "POST" && req.url === "/api/chat") {
    try {
      const body = await readJsonBody(req);
      res.writeHead(200, {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
      });

      for await (const event of service.run(body)) {
        res.write(`${JSON.stringify(event)}\n`);
      }

      res.end();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Chat request failed.";
      if (!res.headersSent) {
        res.writeHead(500, {
          "Content-Type": "application/x-ndjson; charset=utf-8",
        });
      }
      res.end(`${JSON.stringify({ type: "error", error: message })}\n`);
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found");
});

server.listen(port, () => {
  console.log(
    `[cursorbuddy] Copilot service listening on http://localhost:${port}`
  );
});

async function shutdown() {
  server.close();
  await client.stop();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown();
});

process.on("SIGTERM", () => {
  void shutdown();
});
