import {
  createEditTool,
  createFindTool,
  createGrepTool,
  createLsTool,
  createReadTool,
  createWriteTool,
  type BashToolInput,
  type EditToolInput,
  type EditToolDetails,
  type FindToolInput,
  type GrepToolInput,
  type LsToolInput,
  type ReadToolInput,
  type WriteToolInput,
  type AgentToolResult,
} from "@earendil-works/pi-coding-agent";
import { resolveAllowedPath } from "./roots.js";
import { runShellCommand } from "./shell-exec.js";

type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };
export type ToolResponse<TDetails = unknown> = {
  content: McpContent[];
  details?: TDetails;
  isError?: boolean;
};

interface ToolContext {
  cwd: string;
  root: string;
  readRoots?: string[];
  writeRoots?: string[];
}

function toMcpContent(result: AgentToolResult<unknown>): McpContent[] {
  return result.content.map((content) => {
    if (content.type === "text") {
      return { type: "text", text: content.text };
    }

    return {
      type: "image",
      data: content.data,
      mimeType: content.mimeType,
    };
  });
}

function formatToolError(error: unknown): McpContent[] {
  const message = error instanceof Error ? error.message : String(error);
  return [{ type: "text", text: message }];
}

async function runTool<TInput, TDetails = unknown>(
  execute: (input: TInput) => Promise<AgentToolResult<TDetails>>,
  input: TInput,
  context: ToolContext,
): Promise<ToolResponse<TDetails>> {
  try {
    const result = await execute(input);
    return {
      content: toMcpContent(result),
      details: result.details,
    };
  } catch (error) {
    return { content: formatToolError(error), isError: true };
  }
}

export async function readFileTool(
  input: ReadToolInput,
  context: ToolContext,
): Promise<ToolResponse> {
  const path = resolveAllowedPath(
    input.path,
    context.cwd,
    context.readRoots ?? [context.root],
  );
  const tool = createReadTool(context.cwd);

  return runTool(
    (params) => tool.execute("read_file", params),
    {
      path,
      offset: input.offset,
      limit: input.limit,
    },
    context,
  );
}

export async function writeFileTool(
  input: WriteToolInput,
  context: ToolContext,
): Promise<ToolResponse> {
  const path = resolveAllowedPath(
    input.path,
    context.cwd,
    context.writeRoots ?? [context.root],
  );
  const tool = createWriteTool(context.cwd);

  return runTool(
    (params) => tool.execute("write_file", params),
    {
      path,
      content: input.content,
    },
    context,
  );
}

export async function editFileTool(
  input: EditToolInput,
  context: ToolContext,
): Promise<ToolResponse<EditToolDetails>> {
  const path = resolveAllowedPath(
    input.path,
    context.cwd,
    context.writeRoots ?? [context.root],
  );
  const tool = createEditTool(context.cwd);

  return runTool(
    (params) => tool.execute("edit_file", params),
    {
      path,
      edits: input.edits,
    },
    context,
  );
}

export async function grepFilesTool(
  input: GrepToolInput,
  context: ToolContext,
): Promise<ToolResponse> {
  const path = input.path
    ? resolveAllowedPath(
        input.path,
        context.cwd,
        context.readRoots ?? [context.root],
      )
    : undefined;
  const tool = createGrepTool(context.cwd);

  return runTool(
    (params) => tool.execute("grep_files", params),
    { ...input, path },
    context,
  );
}

export async function findFilesTool(
  input: FindToolInput,
  context: ToolContext,
): Promise<ToolResponse> {
  const path = input.path
    ? resolveAllowedPath(
        input.path,
        context.cwd,
        context.readRoots ?? [context.root],
      )
    : undefined;
  const tool = createFindTool(context.cwd);

  return runTool(
    (params) => tool.execute("find_files", params),
    { ...input, path },
    context,
  );
}

export async function listDirectoryTool(
  input: LsToolInput,
  context: ToolContext,
): Promise<ToolResponse> {
  const path = input.path
    ? resolveAllowedPath(
        input.path,
        context.cwd,
        context.readRoots ?? [context.root],
      )
    : undefined;
  const tool = createLsTool(context.cwd);

  return runTool(
    (params) => tool.execute("list_directory", params),
    { ...input, path },
    context,
  );
}

export async function runShellTool(
  input: BashToolInput,
  context: ToolContext,
  options?: { envPassThrough?: readonly string[] },
): Promise<ToolResponse> {
  // Runs through DevSpace's own executor rather than the SDK's bash tool: the
  // SDK inherits the entire process environment, which on this machine contains
  // OAuth and API credentials. The executor also owns the timeout so the whole
  // process group dies with the call.
  const result = await runShellCommand({
    command: input.command,
    cwd: context.cwd,
    timeoutSeconds: input.timeout,
    envPassThrough: options?.envPassThrough,
  });

  const notes: string[] = [];
  if (result.timedOut) {
    notes.push(
      "[timed out: the command and its process group were killed. Raise `timeout` (max 300s) or run it as a background job.]",
    );
  }
  if (!result.timedOut && result.exitCode !== undefined && result.exitCode !== 0) {
    notes.push(`[exit code ${result.exitCode}]`);
  }
  const text = [result.output, ...notes].join("\n");

  const response: ToolResponse = {
    content: [{ type: "text", text }],
    details: result,
  };
  if (result.timedOut) response.isError = true;
  return response;
}
