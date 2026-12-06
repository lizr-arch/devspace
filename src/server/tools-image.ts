import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as z from "zod/v4";
import { fetch as undiciFetch, ProxyAgent, type Dispatcher } from "undici";
import type { ServerContext } from "./server-types.js";
import { registerAppTool, logToolCall, textBlock } from "./server-helpers.js";

/**
 * Outbound egress: chatgpt.com is unreachable directly from mainland China, so
 * the request must go through the local proxy. We deliberately use undici's own
 * fetch + ProxyAgent rather than global `fetch`: the Pi coding SDK installs its
 * own undici and replaces the global dispatcher/fetch with per-origin pools that
 * ignore HTTP(S)_PROXY, which made plain `fetch` connect directly and time out.
 */
const PROXY_URL =
  process.env.HTTPS_PROXY ??
  process.env.https_proxy ??
  process.env.HTTP_PROXY ??
  process.env.http_proxy;

let proxyDispatcher: Dispatcher | undefined;
function outboundDispatcher(): Dispatcher | undefined {
  if (!PROXY_URL) return undefined;
  proxyDispatcher ??= new ProxyAgent(PROXY_URL);
  return proxyDispatcher;
}

/**
 * Image generation through the user's ChatGPT/Codex OAuth session.
 *
 * No OPENAI_API_KEY is involved: the request goes to the Codex backend
 * (`chatgpt.com/backend-api/codex/responses`) with the OAuth access token from
 * `~/.codex/auth.json`, and the hosted `image_generation` tool does the work.
 *
 * Verified request shape (2026-12):
 *   host model            gpt-6-luna      (the only model this ChatGPT account exposes;
 *                                          gpt-5.5 / gpt-5.2-codex are rejected with
 *                                          model_not_in_accessible_catalog)
 *   reasoning.effort      none            ("minimal" is rejected for image_generation;
 *                                          "none" is the fastest accepted value)
 *   image tool model      gpt-image-2.5   (gpt-image-2 also works)
 *   stream                true            (results arrive as SSE deltas)
 *
 * Do NOT send `tool_choice`: the backend looks it up as a function name and
 * rejects every hosted-tool form.
 */

const CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex";
const CODEX_HOST_MODEL = "gpt-6-luna";
const DEFAULT_IMAGE_MODEL = "gpt-image-2.5";
const SUPPORTED_IMAGE_MODELS = ["gpt-image-2.5", "gpt-image-2"] as const;
const DEFAULT_SIZE = "1024x1024";
const SUPPORTED_SIZES = ["1024x1024", "1024x1536", "1536x1024"] as const;
const SUPPORTED_QUALITIES = ["low", "medium", "high"] as const;
const GENERATION_TIMEOUT_MS = 300_000;

interface CodexAuth {
  accessToken: string;
  accountId?: string;
}

function readCodexAuth(): CodexAuth {
  const authPath = join(homedir(), ".codex", "auth.json");
  if (!existsSync(authPath)) {
    throw new Error(
      "CODEX_AUTH_MISSING: ~/.codex/auth.json not found. Run `codex login` and retry.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(authPath, "utf8"));
  } catch (error) {
    throw new Error(
      `CODEX_AUTH_UNREADABLE: could not parse ~/.codex/auth.json (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  const tokens = (parsed as { tokens?: { access_token?: unknown } })?.tokens;
  const accessToken =
    typeof tokens?.access_token === "string" ? tokens.access_token : undefined;
  if (!accessToken) {
    throw new Error(
      "CODEX_AUTH_MISSING_TOKEN: ~/.codex/auth.json has no tokens.access_token. Run `codex login` and retry.",
    );
  }
  // The ChatGPT account id lives in the JWT claim; the backend requires it.
  let accountId: string | undefined;
  try {
    const parts = accessToken.split(".");
    if (parts.length === 3) {
      const payload = JSON.parse(
        Buffer.from(
          parts[1] + "=".repeat((4 - (parts[1].length % 4)) % 4),
          "base64url",
        ).toString("utf8"),
      ) as {
        "https://api.openai.com/auth"?: { chatgpt_account_id?: unknown };
        exp?: number;
      };
      const claim = payload["https://api.openai.com/auth"]?.chatgpt_account_id;
      if (typeof claim === "string") accountId = claim;
      if (typeof payload.exp === "number" && payload.exp * 1000 < Date.now()) {
        throw new Error(
          "CODEX_AUTH_EXPIRED: the Codex OAuth access token has expired. Run `codex login` and retry.",
        );
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("CODEX_AUTH_")) throw error;
    // A malformed token should surface as an auth failure rather than crash the tool.
  }
  return { accessToken, accountId };
}

function codexHeaders(auth: CodexAuth): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${auth.accessToken}`,
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "User-Agent": "devspace",
    originator: "devspace",
  };
  if (auth.accountId) headers["ChatGPT-Account-ID"] = auth.accountId;
  return headers;
}

interface GenerationRequest {
  prompt: string;
  size: string;
  quality: string;
  imageModel: string;
}

function buildPayload(request: GenerationRequest): Record<string, unknown> {
  return {
    model: CODEX_HOST_MODEL,
    store: false,
    instructions:
      "You are an image generation assistant. When the user asks for an image, you MUST call the image_generation tool.",
    reasoning: { effort: "none" },
    input: [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: request.prompt }],
      },
    ],
    tools: [
      {
        type: "image_generation",
        model: request.imageModel,
        size: request.size,
        quality: request.quality,
        output_format: "png",
        background: "opaque",
        partial_images: 0,
      },
    ],
    // No tool_choice: the backend resolves it as a function name and rejects
    // every hosted-tool shape. The instructions field does the nudging.
    stream: true,
  };
}

/** Pull `image_generation_call.result` out of any nested payload. */
function extractImageB64(node: unknown, sink: { value?: string }): void {
  if (Array.isArray(node)) {
    for (const child of node) extractImageB64(child, sink);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  if (
    record.type === "image_generation_call" &&
    typeof record.result === "string" &&
    record.result.length > 0
  ) {
    sink.value = record.result;
  }
  for (const child of Object.values(record)) extractImageB64(child, sink);
}

async function generateImageB64(
  auth: CodexAuth,
  request: GenerationRequest,
): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GENERATION_TIMEOUT_MS);
  try {
    let response: Awaited<ReturnType<typeof undiciFetch>>;
    try {
      response = await undiciFetch(`${CODEX_BASE_URL}/responses`, {
        method: "POST",
        headers: codexHeaders(auth),
        body: JSON.stringify(buildPayload(request)),
        signal: controller.signal,
        dispatcher: outboundDispatcher(),
      });
    } catch (error) {
      // Surface the underlying network cause (undici hides it behind
      // "fetch failed"): proxy misconfiguration, DNS, TLS, or abort.
      const cause = (error as { cause?: unknown })?.cause as
        | { code?: string; message?: string }
        | undefined;
      const detail = cause?.code ?? cause?.message ?? "";
      const aborted = controller.signal.aborted;
      throw new Error(
        `CODEX_IMAGE_NETWORK: ${
          aborted
            ? `request aborted after ${GENERATION_TIMEOUT_MS}ms`
            : error instanceof Error
              ? error.message
              : String(error)
        }${detail ? ` (${detail})` : ""}`,
      );
    }
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `CODEX_IMAGE_HTTP_${response.status}: ${text.slice(0, 400) || response.statusText}`,
      );
    }

    const decoder = new TextDecoder();
    const sink: { value?: string } = {};
    let buffer = "";
    let sawError: string | undefined;

    // response.body is a web ReadableStream; iterate its reader so the SSE
    // frames are consumed incrementally instead of buffering the whole stream.
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const event = JSON.parse(payload) as Record<string, unknown>;
          if (event.type === "error") {
            sawError = JSON.stringify(event).slice(0, 300);
          }
          extractImageB64(event, sink);
        } catch {
          // Ignore keep-alive or partial frames.
        }
      }
      if (sink.value) break;
    }

    if (!sink.value) {
      throw new Error(
        `CODEX_IMAGE_NO_RESULT: the model did not return an image${
          sawError ? ` (${sawError})` : ""
        }.`,
      );
    }
    return Buffer.from(sink.value, "base64");
  } finally {
    clearTimeout(timer);
  }
}

function defaultImagePath(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `generated_images/image-${stamp}-${randomUUID().slice(0, 8)}.png`;
}

export function registerImageGenerationTools(
  server: McpServer,
  ctx: ServerContext,
): void {
  const { config, workspaces } = ctx;

  if (config.readOnly) return;

  registerAppTool(
    server,
    "generate_image",
    {
      title: "Generate image",
      description:
        "Generate a PNG image from a text prompt and save it into the open workspace. Uses the user's ChatGPT/Codex OAuth session (no OpenAI API key required) with the gpt-image-2.5 image model. Returns the image inline for display plus the saved workspace path.",
      inputSchema: {
        workspaceId: z
          .string()
          .describe("Workspace identifier returned by open_workspace."),
        prompt: z
          .string()
          .min(1)
          .describe("What the image should contain. Be specific about subject, style, and framing."),
        path: z
          .string()
          .optional()
          .describe(
            "Destination .png path relative to the workspace root. Defaults to generated_images/image-<timestamp>-<id>.png.",
          ),
        size: z
          .enum(SUPPORTED_SIZES)
          .optional()
          .describe("Image size. Defaults to 1024x1024."),
        quality: z
          .enum(SUPPORTED_QUALITIES)
          .optional()
          .describe("Rendering quality. Defaults to medium; use low for fast iteration."),
        model: z
          .enum(SUPPORTED_IMAGE_MODELS)
          .optional()
          .describe("Image model. Defaults to gpt-image-2.5."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Defaults to false. Set true only to replace an existing PNG."),
      },
      // No Workspace App widget: the result is returned as an inline image
      // content block, which every MCP client renders natively.
      _meta: {},
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ workspaceId, prompt, path, size, quality, model, overwrite }) => {
      const startedAt = performance.now();
      const workspace = workspaces.getWorkspace(workspaceId);
      const relativePath = path ?? defaultImagePath();
      if (!relativePath.toLowerCase().endsWith(".png")) {
        throw new Error("INVALID_PATH: the destination must end in .png.");
      }
      const destination = workspaces.resolvePath(workspace, relativePath);
      if (existsSync(destination) && !overwrite) {
        throw new Error(
          `PATH_EXISTS: ${relativePath} already exists. Pass overwrite=true to replace it, or choose another path.`,
        );
      }

      const auth = readCodexAuth();
      const bytes = await generateImageB64(auth, {
        prompt,
        size: size ?? DEFAULT_SIZE,
        quality: quality ?? "medium",
        imageModel: model ?? DEFAULT_IMAGE_MODEL,
      });

      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, bytes);

      const base64 = bytes.toString("base64");
      const result = `Generated ${relativePath} (${bytes.length} bytes) with ${model ?? DEFAULT_IMAGE_MODEL} via ChatGPT/Codex OAuth.`;

      logToolCall(config, {
        tool: "generate_image",
        workspaceId,
        path: relativePath,
        success: true,
        durationMs: Math.round(performance.now() - startedAt),
      });

      return {
        content: [
          textBlock(result),
          { type: "image", data: base64, mimeType: "image/png" },
        ],
        _meta: {
          tool: "generate_image",
        },
        structuredContent: {
          result,
          workspaceId,
          path: relativePath,
          bytes: bytes.length,
          size: size ?? DEFAULT_SIZE,
          quality: quality ?? "medium",
          model: model ?? DEFAULT_IMAGE_MODEL,
          mimeType: "image/png",
        },
      };
    },
  );
}
