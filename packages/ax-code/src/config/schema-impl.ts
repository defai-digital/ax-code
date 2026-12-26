import z from "zod"
import { RoutePolicy } from "../provider/route-policy"
import { isRecord } from "@/util/record"
import { ModelsDev } from "../provider/models"
import { Log } from "../util/log"
import { LSPServer } from "@ax-code/ax-code-intel/server"
import { GITHUB_REPO_URL as REPO_URL } from "@/constants/project"
import { MCP_DEFAULT_TIMEOUT_MS } from "@/mcp/constants"
import * as WebMcpConfig from "@/mcp/webmcp-config"

const MODEL_SCHEMA_URL = "https://models.dev/model-schema.json#/$defs/Model"
const MCP_TIMEOUT_MS = MCP_DEFAULT_TIMEOUT_MS
const MCP_TIMEOUT_SECONDS = MCP_TIMEOUT_MS / 1000
const PROVIDER_TIMEOUT_MS = 300_000
const PROVIDER_TIMEOUT_MINUTES = 5
const TCP_PORT_MAX = 65_535
const RFC_DYNAMIC_CLIENT_REGISTRATION = "RFC 7591"

const ModelId = z.string().meta({ $ref: MODEL_SCHEMA_URL })
const SafeInteger = z.number().int().refine(Number.isSafeInteger, "must be a safe integer")
const PositiveInteger = SafeInteger.positive()
const NonNegativeInteger = SafeInteger.min(0)
const McpLocalCommand = z
  .array(z.string())
  .min(1, "Command must include an executable")
  .refine((command) => command[0]?.trim().length > 0, {
    message: "Command executable must be a non-empty string",
    path: [0],
  })
const McpRemoteUrl = z.string().refine(
  (value) => {
    try {
      const url = new URL(value)
      return url.protocol === "http:" || url.protocol === "https:"
    } catch {
      return false
    }
  },
  { message: "Remote MCP URL must be a valid HTTP(S) URL" },
)

const McpTimeout = PositiveInteger.optional().describe(
  `Timeout in ms for MCP server requests. Defaults to ${MCP_TIMEOUT_MS} (${MCP_TIMEOUT_SECONDS} seconds) if not specified.`,
)

export const McpLocal = z
  .object({
    type: z.literal("local").describe("Type of MCP server connection"),
    command: McpLocalCommand.describe("Command and arguments to run the MCP server"),
    environment: z
      .record(z.string(), z.string())
      .optional()
      .describe("Environment variables to set when running the MCP server"),
    enabled: z.boolean().optional().describe("Enable or disable the MCP server on startup"),
    timeout: McpTimeout,
    webmcp: WebMcpConfig.Configuration.optional().describe(
      "Experimental pinned WebMCP bridge policy; requires explicit enablement and interactive approval for every call",
    ),
  })
  .strict()
  .meta({
    ref: "McpLocalConfig",
  })

export const McpOAuth = z
  .object({
    clientId: z
      .string()
      .optional()
      .describe(
        `OAuth client ID. If not provided, dynamic client registration (${RFC_DYNAMIC_CLIENT_REGISTRATION}) will be attempted.`,
      ),
    clientSecret: z.string().optional().describe("OAuth client secret (if required by the authorization server)"),
    scope: z.string().optional().describe("OAuth scopes to request during authorization"),
  })
  .strict()
  .meta({
    ref: "McpOAuthConfig",
  })
export type McpOAuth = z.infer<typeof McpOAuth>

export const McpRemote = z
  .object({
    type: z.literal("remote").describe("Type of MCP server connection"),
    url: McpRemoteUrl.describe("URL of the remote MCP server"),
    allowLoopback: z
      .boolean()
      .optional()
      .describe(
        "Opt in to localhost, 127.0.0.1, or [::1] HTTP(S) MCP on the configured origin only. Defaults to false; project entries still require trust.",
      ),
    enabled: z.boolean().optional().describe("Enable or disable the MCP server on startup"),
    headers: z.record(z.string(), z.string()).optional().describe("Headers to send with the request"),
    oauth: z
      .union([McpOAuth, z.literal(false)])
      .optional()
      .describe("OAuth authentication configuration for the MCP server. Set to false to disable OAuth auto-detection."),
    timeout: McpTimeout,
  })
  .strict()
  .meta({
    ref: "McpRemoteConfig",
  })

export const Mcp = z.discriminatedUnion("type", [McpLocal, McpRemote]).describe(
  // The permission system identifies each MCP tool by `<server>_<tool>`
  // (non-alphanumeric chars in either are replaced with `_`). Use that
  // form — with wildcards if you like — in the top-level `permission`
  // map to allow / deny MCP tools, e.g.
  //   { "permission": { "github_*": "deny", "github_search_repos": "allow" } }
  // The same rule shape works inside `agent.<name>.permission` to scope
  // MCP tools per agent.
  "MCP server config. Tools surface as permission keys `<server>_<tool>` — use the top-level `permission` map (with wildcards) to allow / deny them, or scope them per agent via `agent.<name>.permission`.",
)
export type Mcp = z.infer<typeof Mcp>

export const PermissionAction = z.enum(["ask", "allow", "deny"]).meta({
  ref: "PermissionActionConfig",
})
export type PermissionAction = z.infer<typeof PermissionAction>

export const PermissionObject = z.record(z.string(), PermissionAction).meta({
  ref: "PermissionObjectConfig",
})
export type PermissionObject = z.infer<typeof PermissionObject>

export const PermissionRule = z.union([PermissionAction, PermissionObject]).meta({
  ref: "PermissionRuleConfig",
})
export type PermissionRule = z.infer<typeof PermissionRule>

// Capture original key order before zod reorders, then rebuild in original order
const permissionPreprocess = (val: unknown) => {
  if (isRecord(val)) {
    return { __originalKeys: Object.keys(val), ...val }
  }
  return val
}

type PermissionSettings = Record<string, PermissionRule | boolean> & { auto_accept?: boolean }

const permissionTransform = (x: unknown): PermissionSettings => {
  if (typeof x === "string") return { "*": x as PermissionAction }
  const obj = x as { __originalKeys?: string[] } & Record<string, unknown>
  const { __originalKeys, ...rest } = obj
  if (!__originalKeys) return rest as PermissionSettings
  const result: PermissionSettings = {}
  for (const key of __originalKeys) {
    if (key in rest) result[key] = rest[key] as PermissionRule | boolean
  }
  return result
}

export const IsolationMode = z.enum(["read-only", "workspace-write", "full-access"]).meta({
  ref: "IsolationMode",
})
export type IsolationMode = z.infer<typeof IsolationMode>

export const IsolationBackend = z.enum(["app", "os", "auto"]).meta({
  ref: "IsolationBackend",
})
export type IsolationBackend = z.infer<typeof IsolationBackend>

export const IsolationNetworkPolicy = z
  .object({
    allowed_domains: z
      .array(z.string())
      .optional()
      .describe(
        "Hosts sandboxed bash may reach through the loopback egress proxy. Each entry is an exact host or a *.suffix wildcard",
      ),
    denied_domains: z
      .array(z.string())
      .optional()
      .describe("Hosts the egress proxy always refuses. Evaluated before allowed_domains and wins over it"),
  })
  .strict()
  .meta({ ref: "IsolationNetworkPolicy" })
export type IsolationNetworkPolicy = z.infer<typeof IsolationNetworkPolicy>

export const Isolation = z
  .object({
    // Keep defaults out of the per-source schema. Config files are parsed
    // independently before they are merged, so materializing a mode here
    // would let a higher-precedence partial object accidentally replace an
    // explicit lower-precedence isolation policy. Isolation.resolve owns the
    // runtime default instead.
    mode: IsolationMode.optional().describe(
      "Isolation mode: read-only blocks all mutations, workspace-write allows writes inside workspace only, full-access disables isolation. Defaults to full-access (sandbox off)",
    ),
    network: z
      .union([IsolationNetworkPolicy, z.boolean()])
      .optional()
      .describe(
        "Allow network access from tools. A boolean turns all network on or off. An object opts in to a loopback egress proxy that permits only allowed_domains (denied_domains always win). Defaults to enabled in full-access and disabled in read-only and workspace-write modes",
      ),
    protected: z
      .array(z.string())
      .optional()
      .describe(
        "Additional paths relative to workspace root that are protected from writes. .git and .ax-code are always protected",
      ),
    // Optional in config input; Isolation.resolve / OsSandbox.resolveBackend
    // default to "app". Using .default() would make z.infer require backend on
    // every hand-written config object (routes, tests, partial updates).
    backend: IsolationBackend.optional().describe(
      "Isolation enforcement backend: app (portable tool checks, default), os (kernel sandbox for bash when available), auto (prefer os with app fallback)",
    ),
  })
  .strict()
  .meta({ ref: "IsolationConfig" })
// Config objects are written partially; defaults apply at resolve/parse time.
// z.input keeps mode/network/backend optional for callers that only set what they change.
export type Isolation = z.input<typeof Isolation>

export const Permission = z
  .preprocess(
    permissionPreprocess,
    z
      .object({
        __originalKeys: z.string().array().optional(),
        auto_accept: z.boolean().optional().describe("Opt in to project auto-accept for ordinary local edits and bash"),
        read: PermissionRule.optional(),
        edit: PermissionRule.optional(),
        glob: PermissionRule.optional(),
        grep: PermissionRule.optional(),
        list: PermissionRule.optional(),
        bash: PermissionRule.optional(),
        task: PermissionRule.optional(),
        external_directory: PermissionRule.optional(),
        todowrite: PermissionAction.optional(),
        todoread: PermissionAction.optional(),
        question: PermissionAction.optional(),
        webfetch: PermissionAction.optional(),
        websearch: PermissionAction.optional(),
        codesearch: PermissionAction.optional(),
        lsp: PermissionRule.optional(),
        doom_loop: PermissionAction.optional(),
        skill: PermissionRule.optional(),
      })
      .catchall(PermissionRule)
      .or(PermissionAction),
  )
  .transform(permissionTransform)
  .meta({
    ref: "PermissionConfig",
  })
export type Permission = z.infer<typeof Permission>

export const Command = z.object({
  template: z.string(),
  description: z.string().optional(),
  agent: z.string().optional(),
  model: ModelId.optional(),
  subtask: z.boolean().optional(),
  workflow: z.string().optional(),
  location: z.string().optional(),
  sourceTool: z.enum(["ax-code", "agents", "opencode", "claude", "builtin", "config"]).optional(),
  scope: z.enum(["project", "user", "config"]).optional(),
  warnings: z
    .array(
      z.object({
        code: z.string(),
        message: z.string(),
        severity: z.enum(["info", "warn", "error"]),
      }),
    )
    .optional(),
  allowShell: z.boolean().optional(),
})
export type Command = z.infer<typeof Command>

export const Skills = z.object({
  paths: z.array(z.string()).optional().describe("Additional paths to skill folders"),
  urls: z
    .array(z.string())
    .optional()
    .describe("URLs to fetch skills from (e.g., https://example.com/.well-known/skills/)"),
})
export type Skills = z.infer<typeof Skills>

export const Agent = z
  .object({
    model: ModelId.optional(),
    variant: z
      .string()
      .optional()
      .describe("Default model variant for this agent (applies only when using the agent's configured model)."),
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    prompt: z.string().optional(),
    tools: z.record(z.string(), z.boolean()).optional().describe("@deprecated Use 'permission' field instead"),
    disable: z.boolean().optional(),
    description: z.string().optional().describe("Description of when to use the agent"),
    mode: z.enum(["subagent", "primary", "all"]).optional(),
    hidden: z
      .boolean()
      .optional()
      .describe("Hide this subagent from the @ autocomplete menu (default: false, only applies to mode: subagent)"),
    tier: z
      .enum(["core", "specialist", "internal"])
      .optional()
      .describe(
        "Agent visibility tier: core (always shown in picker), specialist (expandable, accessed via @-mention), internal (hidden)",
      ),
    options: z.record(z.string(), z.any()).optional(),
    color: z
      .union([
        z.string().regex(/^#[0-9a-fA-F]{6}$/, "Invalid hex color format"),
        z.enum(["primary", "secondary", "accent", "success", "warning", "error", "info"]),
      ])
      .optional()
      .describe("Hex color code (e.g., #FF5733) or theme color (e.g., primary)"),
    steps: PositiveInteger.optional().describe(
      "Maximum number of agentic iterations before forcing text-only response",
    ),
    maxSteps: PositiveInteger.optional().describe("@deprecated Use 'steps' field instead."),
    permission: Permission.optional(),
  })
  .catchall(z.any())
  .transform((agent, _ctx) => {
    const knownKeys = new Set([
      "name",
      "model",
      "variant",
      "prompt",
      "description",
      "temperature",
      "top_p",
      "mode",
      "hidden",
      "tier",
      "color",
      "steps",
      "maxSteps",
      "options",
      "permission",
      "disable",
      "tools",
    ])

    // Extract unknown properties into options
    const options: Record<string, unknown> = { ...agent.options }
    for (const [key, value] of Object.entries(agent)) {
      if (!knownKeys.has(key)) options[key] = value
    }

    // Convert legacy tools config to permissions
    const legacyPerms: Permission = {}
    for (const [tool, enabled] of Object.entries(agent.tools ?? {})) {
      const action = enabled ? "allow" : "deny"
      // write, edit, patch, multiedit all map to edit permission
      if (tool === "write" || tool === "edit" || tool === "patch" || tool === "multiedit") {
        legacyPerms.edit = action
      } else {
        legacyPerms[tool] = action
      }
    }
    const permission: Permission = { ...legacyPerms, ...agent.permission }

    // Convert legacy maxSteps to steps
    const steps = agent.steps ?? agent.maxSteps

    return { ...agent, options, permission, steps } as typeof agent & {
      options?: Record<string, unknown>
      permission?: Permission
      steps?: number
    }
  })
  .meta({
    ref: "AgentConfig",
  })
export type Agent = z.infer<typeof Agent>

// ADR-218: user-authorised models the task/task_parallel `model` parameter
// may select from. Entries arrive as an array of {alias, model, hint} or as
// a record keyed by alias; the transform normalizes both to one array.
const ModelPoolEntry = z.object({
  alias: z
    .string()
    .min(1)
    .optional()
    .describe("Pool alias (required in the array form; the record key supplies it otherwise)"),
  model: ModelId.describe('Model in "provider/model" format, e.g. anthropic/claude-sonnet-5'),
  hint: z.string().optional().describe("Short usage hint listed next to the alias in the task tool schema"),
})

export const ModelPool = z
  .object({
    default: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Alias used when a task call omits the model parameter. An agent's own model pin still wins over this default.",
      ),
    models: z
      .union([z.array(ModelPoolEntry), z.record(z.string(), ModelPoolEntry)])
      .describe("Pool entries as an array of {alias, model, hint} or a record keyed by alias"),
  })
  .superRefine((pool, context) => {
    const entries: Array<{ alias: string | undefined; model: string; key: string | number }> = Array.isArray(
      pool.models,
    )
      ? pool.models.map((entry, position) => ({ alias: entry.alias, model: entry.model, key: position }))
      : Object.entries(pool.models).map(([alias, entry]) => ({
          alias: entry.alias ?? alias,
          model: entry.model,
          key: alias,
        }))
    const seen = new Set<string>()
    for (const entry of entries) {
      const path = ["models", entry.key]
      if (!entry.alias) {
        context.addIssue({ code: "custom", message: "Pool entries in the array form require an alias", path })
        continue
      }
      const slash = entry.model.indexOf("/")
      if (slash <= 0 || slash === entry.model.length - 1) {
        context.addIssue({
          code: "custom",
          message: `Model must be in "provider/model" format, got "${entry.model}"`,
          path: [...path, "model"],
        })
      }
      if (seen.has(entry.alias)) {
        context.addIssue({ code: "custom", message: `Duplicate pool alias: ${entry.alias}`, path })
      }
      seen.add(entry.alias)
    }
    if (pool.default !== undefined && !seen.has(pool.default)) {
      context.addIssue({
        code: "custom",
        message: `default alias "${pool.default}" does not match any pool entry`,
        path: ["default"],
      })
    }
  })
  .transform(
    (
      pool,
    ): {
      default?: string
      models: Array<{ alias: string; model: string; hint?: string }>
    } => ({
      default: pool.default,
      models: Array.isArray(pool.models)
        ? pool.models.map((entry) => ({ alias: entry.alias!, model: entry.model, hint: entry.hint }))
        : Object.entries(pool.models).map(([alias, entry]) => ({
            alias: entry.alias ?? alias,
            model: entry.model,
            hint: entry.hint,
          })),
    }),
  )
  .describe(
    "User-authorised models the task/task_parallel model parameter can select from (ADR-218). Without a pool the tools offer no model parameter.",
  )
export type ModelPool = z.output<typeof ModelPool>

export const Keybinds = z
  .object({
    leader: z.string().optional().default("ctrl+x").describe("Leader key for keybind combinations"),
    app_exit: z.string().optional().default("ctrl+c,ctrl+d,<leader>q").describe("Exit the application"),
    editor_open: z.string().optional().default("<leader>e").describe("Open external editor"),
    theme_list: z.string().optional().default("<leader>t").describe("List available themes"),
    sidebar_toggle: z.string().optional().default("<leader>b").describe("Toggle sidebar"),
    scrollbar_toggle: z.string().optional().default("none").describe("Toggle session scrollbar"),
    username_toggle: z.string().optional().default("none").describe("Toggle username visibility"),
    status_view: z.string().optional().default("<leader>s").describe("View status"),
    session_export: z.string().optional().default("<leader>x").describe("Export session to editor"),
    session_new: z.string().optional().default("<leader>n").describe("Create a new session"),
    session_list: z.string().optional().default("<leader>l").describe("List all sessions"),
    session_timeline: z.string().optional().default("<leader>g").describe("Show session timeline"),
    session_search: z.string().optional().default("<leader>f").describe("Search transcript messages"),
    session_fork: z.string().optional().default("none").describe("Fork session from message"),
    session_rename: z.string().optional().default("ctrl+r").describe("Rename session"),
    session_delete: z.string().optional().default("ctrl+d").describe("Delete session"),
    stash_delete: z.string().optional().default("ctrl+d").describe("Delete stash entry"),
    model_provider_list: z.string().optional().default("ctrl+a").describe("Open provider list from model dialog"),
    model_favorite_toggle: z.string().optional().default("ctrl+f").describe("Toggle model favorite status"),
    session_interrupt: z.string().optional().default("escape").describe("Interrupt current session"),
    project_auto_accept: z.string().optional().default("none").describe("Toggle auto-accept for this project"),
    session_compact: z.string().optional().default("<leader>c").describe("Compact the session"),
    session_pin_toggle: z.string().optional().default("ctrl+f").describe("Pin or unpin session in the session list"),
    session_diff_view: z.string().optional().default("<leader>d").describe("View session diff"),
    session_quick_switch_1: z.string().optional().default("<leader>1").describe("Switch to session in quick slot 1"),
    session_quick_switch_2: z.string().optional().default("<leader>2").describe("Switch to session in quick slot 2"),
    session_quick_switch_3: z.string().optional().default("<leader>3").describe("Switch to session in quick slot 3"),
    session_quick_switch_4: z.string().optional().default("<leader>4").describe("Switch to session in quick slot 4"),
    session_quick_switch_5: z.string().optional().default("<leader>5").describe("Switch to session in quick slot 5"),
    session_quick_switch_6: z.string().optional().default("<leader>6").describe("Switch to session in quick slot 6"),
    session_quick_switch_7: z.string().optional().default("<leader>7").describe("Switch to session in quick slot 7"),
    session_quick_switch_8: z.string().optional().default("<leader>8").describe("Switch to session in quick slot 8"),
    session_quick_switch_9: z.string().optional().default("<leader>9").describe("Switch to session in quick slot 9"),
    messages_page_up: z.string().optional().default("pageup,ctrl+alt+b").describe("Scroll messages up by one page"),
    messages_page_down: z
      .string()
      .optional()
      .default("pagedown,ctrl+alt+f")
      .describe("Scroll messages down by one page"),
    messages_line_up: z.string().optional().default("ctrl+alt+y").describe("Scroll messages up by one line"),
    messages_line_down: z.string().optional().default("ctrl+alt+e").describe("Scroll messages down by one line"),
    messages_half_page_up: z.string().optional().default("ctrl+alt+u").describe("Scroll messages up by half page"),
    messages_half_page_down: z.string().optional().default("ctrl+alt+d").describe("Scroll messages down by half page"),
    messages_first: z.string().optional().default("ctrl+g").describe("Navigate to first message"),
    messages_last: z.string().optional().default("ctrl+alt+g").describe("Navigate to last message"),
    messages_next: z.string().optional().default("none").describe("Navigate to next message"),
    messages_previous: z.string().optional().default("none").describe("Navigate to previous message"),
    messages_last_user: z.string().optional().default("none").describe("Navigate to last user message"),
    messages_copy: z.string().optional().default("<leader>y").describe("Copy message"),
    messages_undo: z.string().optional().default("<leader>u").describe("Undo message"),
    messages_redo: z.string().optional().default("<leader>r").describe("Redo message"),
    messages_toggle_conceal: z
      .string()
      .optional()
      .default("<leader>h")
      .describe("Toggle code block concealment in messages"),
    tool_details: z.string().optional().default("none").describe("Toggle tool details visibility"),
    model_list: z.string().optional().default("<leader>m").describe("List available models"),
    model_cycle_recent: z.string().optional().default("f2").describe("Next recently used model"),
    model_cycle_recent_reverse: z.string().optional().default("shift+f2").describe("Previous recently used model"),
    model_cycle_favorite: z.string().optional().default("none").describe("Next favorite model"),
    model_cycle_favorite_reverse: z.string().optional().default("none").describe("Previous favorite model"),
    command_list: z.string().optional().default("ctrl+p").describe("List available commands"),
    agent_list: z.string().optional().default("<leader>a").describe("List agents"),
    agent_cycle: z.string().optional().default("tab").describe("Next agent"),
    agent_cycle_reverse: z.string().optional().default("shift+tab").describe("Previous agent"),
    variant_cycle: z.string().optional().default("ctrl+t").describe("Cycle model effort / thinking level"),
    input_clear: z.string().optional().default("ctrl+c").describe("Clear input field"),
    input_paste: z.string().optional().default("ctrl+v").describe("Paste from clipboard"),
    input_submit: z.string().optional().default("return").describe("Submit input"),
    input_submit_steer: z.string().optional().default("ctrl+s").describe("Send now into the running turn (steer)"),
    input_newline: z
      .string()
      .optional()
      .default("shift+return,ctrl+return,alt+return,ctrl+j")
      .describe("Insert newline in input"),
    input_move_left: z.string().optional().default("left,ctrl+b").describe("Move cursor left in input"),
    input_move_right: z.string().optional().default("right,ctrl+f").describe("Move cursor right in input"),
    input_move_up: z.string().optional().default("up").describe("Move cursor up in input"),
    input_move_down: z.string().optional().default("down").describe("Move cursor down in input"),
    input_select_left: z.string().optional().default("shift+left").describe("Select left in input"),
    input_select_right: z.string().optional().default("shift+right").describe("Select right in input"),
    input_select_up: z.string().optional().default("shift+up").describe("Select up in input"),
    input_select_down: z.string().optional().default("shift+down").describe("Select down in input"),
    input_line_home: z.string().optional().default("ctrl+a").describe("Move to start of line in input"),
    input_line_end: z.string().optional().default("ctrl+e").describe("Move to end of line in input"),
    input_select_line_home: z.string().optional().default("ctrl+shift+a").describe("Select to start of line in input"),
    input_select_line_end: z.string().optional().default("ctrl+shift+e").describe("Select to end of line in input"),
    input_visual_line_home: z.string().optional().default("alt+a").describe("Move to start of visual line in input"),
    input_visual_line_end: z.string().optional().default("alt+e").describe("Move to end of visual line in input"),
    input_select_visual_line_home: z
      .string()
      .optional()
      .default("alt+shift+a")
      .describe("Select to start of visual line in input"),
    input_select_visual_line_end: z
      .string()
      .optional()
      .default("alt+shift+e")
      .describe("Select to end of visual line in input"),
    input_buffer_home: z.string().optional().default("home").describe("Move to start of buffer in input"),
    input_buffer_end: z.string().optional().default("end").describe("Move to end of buffer in input"),
    input_select_buffer_home: z
      .string()
      .optional()
      .default("shift+home")
      .describe("Select to start of buffer in input"),
    input_select_buffer_end: z.string().optional().default("shift+end").describe("Select to end of buffer in input"),
    input_delete_line: z.string().optional().default("ctrl+shift+d").describe("Delete line in input"),
    input_delete_to_line_end: z.string().optional().default("ctrl+k").describe("Delete to end of line in input"),
    input_delete_to_line_start: z.string().optional().default("ctrl+u").describe("Delete to start of line in input"),
    input_backspace: z.string().optional().default("backspace,shift+backspace").describe("Backspace in input"),
    input_delete: z.string().optional().default("ctrl+d,delete,shift+delete").describe("Delete character in input"),
    input_undo: z.string().optional().default("ctrl+-,super+z").describe("Undo in input"),
    input_redo: z.string().optional().default("ctrl+.,super+shift+z").describe("Redo in input"),
    input_word_forward: z
      .string()
      .optional()
      .default("alt+f,alt+right,ctrl+right")
      .describe("Move word forward in input"),
    input_word_backward: z
      .string()
      .optional()
      .default("alt+b,alt+left,ctrl+left")
      .describe("Move word backward in input"),
    input_select_word_forward: z
      .string()
      .optional()
      .default("alt+shift+f,alt+shift+right")
      .describe("Select word forward in input"),
    input_select_word_backward: z
      .string()
      .optional()
      .default("alt+shift+b,alt+shift+left")
      .describe("Select word backward in input"),
    input_delete_word_forward: z
      .string()
      .optional()
      .default("alt+d,alt+delete,ctrl+delete")
      .describe("Delete word forward in input"),
    input_delete_word_backward: z
      .string()
      .optional()
      .default("ctrl+w,ctrl+backspace,alt+backspace")
      .describe("Delete word backward in input"),
    history_previous: z.string().optional().default("up").describe("Previous history item"),
    history_next: z.string().optional().default("down").describe("Next history item"),
    session_child_first: z.string().optional().default("<leader>down").describe("Go to first child session"),
    // Plain arrows used to be the defaults, but global command handlers run
    // before the focused textarea — so in a child session they stole cursor
    // movement, history navigation, and permission-option selection from the
    // prompt. The <leader>+arrow family keeps tree navigation discoverable
    // (matching session_child_first) without squatting on single-key arrows.
    session_child_cycle: z.string().optional().default("<leader>right").describe("Go to next child session"),
    session_child_cycle_reverse: z.string().optional().default("<leader>left").describe("Go to previous child session"),
    session_parent: z.string().optional().default("<leader>up").describe("Go to parent session"),
    terminal_suspend: z.string().optional().default("ctrl+z").describe("Suspend terminal"),
    terminal_title_toggle: z.string().optional().default("none").describe("Toggle terminal title"),
    display_thinking: z.string().optional().default("none").describe("Toggle thinking blocks visibility"),
    permission_option_previous: z
      .string()
      .optional()
      .default("left,h")
      .describe("Select previous option in a permission prompt"),
    permission_option_next: z
      .string()
      .optional()
      .default("right,l")
      .describe("Select next option in a permission prompt"),
    permission_fullscreen_toggle: z
      .string()
      .optional()
      .default("ctrl+f")
      .describe("Toggle permission prompt fullscreen"),
  })
  .strict()
  .meta({
    ref: "KeybindsConfig",
  })

export const Server = z
  .object({
    port: PositiveInteger.max(TCP_PORT_MAX).optional().describe("Port to listen on"),
    hostname: z.string().optional().describe("Loopback hostname to listen on; network binds are disabled"),
    mdns: z.boolean().optional().describe("Deprecated; mDNS discovery is disabled"),
    mdnsDomain: z.string().optional().describe("Deprecated; mDNS discovery is disabled"),
    cors: z.array(z.string()).optional().describe("Additional loopback origins to allow for CORS"),
  })
  .strict()
  .meta({
    ref: "ServerConfig",
  })

export const Layout = z.enum(["auto", "stretch"]).meta({
  ref: "LayoutConfig",
})
export type Layout = z.infer<typeof Layout>

export const Provider = ModelsDev.Provider.partial()
  .extend({
    management: z.enum(["custom-api", "ax-trust"]).optional(),
    whitelist: z.array(z.string()).optional(),
    blacklist: z.array(z.string()).optional(),
    models: z
      .record(
        z.string(),
        ModelsDev.Model.partial().extend({
          // Server-side web search as declared by the endpoint's model card
          // (managed custom API / AX Trust discovery persists it here).
          websearch: z.boolean().optional(),
          variants: z
            .record(
              z.string(),
              z
                .object({
                  disabled: z.boolean().optional().describe("Disable this variant for the model"),
                })
                .catchall(z.any()),
            )
            .optional()
            .describe("Variant-specific configuration"),
        }),
      )
      .optional(),
    options: z
      .object({
        apiKey: z.string().optional(),
        baseURL: z.string().optional(),
        enterpriseUrl: z.string().optional().describe("GitHub Enterprise URL for copilot authentication"),
        setCacheKey: z.boolean().optional().describe("Enable promptCacheKey for this provider (default false)"),
        axTrust: z
          .boolean()
          .optional()
          .describe(
            "Send X-AX-Prompt-Cache-Key for AX Trust session affinity. AX Trust connections send it by default; set false to disable. Other providers send it only when true.",
          ),
        timeout: z
          .union([
            PositiveInteger.describe(
              `Timeout in milliseconds for requests to this provider. Default is ${PROVIDER_TIMEOUT_MS} (${PROVIDER_TIMEOUT_MINUTES} minutes). Set to false to disable timeout.`,
            ),
            z.literal(false).describe("Disable timeout for this provider entirely."),
          ])
          .optional(),
        chunkTimeout: PositiveInteger.optional().describe(
          "Timeout in milliseconds between streamed SSE chunks for this provider. If no chunk arrives within this window, the request is aborted.",
        ),
        toolProfile: z
          .enum(["core", "coding", "full"])
          .optional()
          .describe(
            'Tool surface: "coding" focuses on coding, delegation and verification; "full" exposes every enabled tool (cloud default). AX Engine defaults to the smaller "core" profile.',
          ),
        // ADR-247: per-provider compatibility knobs. Both fields are optional
        // and default to today's behavior. Unknown values fail config
        // validation because the inner enum is closed; empty / non-string
        // values are coerced to undefined so the field is silently omitted
        // rather than reported as an error.
        compatibility: z
          .object({
            cache_format: z
              .enum(["auto", "breakpoints", "none"])
              .optional()
              .describe(
                'Anthropic cache_control placement: "auto" uses the default heuristic, "breakpoints" forces breakpoints, "none" disables cache_control entirely. Default: "auto".',
              ),
            body_encoding: z
              .enum(["json", "gzip"])
              .optional()
              .describe(
                'Request body encoding: "json" sends a plain JSON body, "gzip" gzips the JSON body and adds content-encoding: gzip. Default: "json".',
              ),
          })
          .optional()
          .describe("Per-provider compatibility settings (ADR-247)."),
      })
      .catchall(z.any())
      .optional(),
  })
  .strict()
  .meta({
    ref: "ProviderConfig",
  })
export type Provider = z.infer<typeof Provider>

export const Info = z
  .object({
    $schema: z.string().optional().describe("JSON schema reference for configuration validation"),
    logLevel: Log.Level.optional().describe("Log level"),
    server: Server.optional().describe("Server configuration for ax-code serve and web commands"),
    command: z.record(z.string(), Command).optional().describe(`Command configuration, see ${REPO_URL}`),
    skills: Skills.optional().describe("Additional skill folder paths"),
    watcher: z
      .object({
        ignore: z.array(z.string()).optional(),
      })
      .optional(),
    directoryScope: z
      .object({
        enabled: z
          .boolean()
          .optional()
          .describe(
            "Warn before indexing an unusually broad directory (home, Desktop, Downloads, Documents, a filesystem root, or a very large top-level listing). Default: true.",
          ),
        maxTopLevelEntries: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Top-level entry count above which a directory is treated as broad. Default: 300."),
        extraDenylist: z.array(z.string()).optional().describe("Additional absolute paths always treated as broad."),
      })
      .optional()
      .describe("Controls the startup guard against launching ax-code in an overly broad directory."),
    plugin: z.string().array().optional(),
    // ADR-244: when a plugin name is listed under `session_admin`, the
    // host grants that plugin's `session.create / compact / remove` API
    // permission to act on sessions outside the plugin's own created set.
    // Without an entry, the API is restricted to sessions whose
    // `metadata.createdByPlugin` matches the caller.
    plugin_trust: z
      .object({
        session_admin: z
          .array(z.string())
          .optional()
          .describe(
            "Plugin names (matching the entry used in `plugin`) that may use the host session admin API on sessions other than their own.",
          ),
      })
      .optional(),
    snapshot: z
      .boolean()
      .optional()
      .describe(
        "Enable or disable snapshot tracking. When false, filesystem snapshots are not recorded and undoing or reverting will not undo/redo file changes. Defaults to true.",
      ),
    autoupdate: z
      .union([z.boolean(), z.literal("notify")])
      .optional()
      .describe(
        "Automatically update to the latest version. Set to true to auto-update, false to disable, or 'notify' to show update notifications",
      ),
    shell: z
      .string()
      .optional()
      .describe(
        "Default shell to use for terminal and bash tool (e.g. /bin/bash, /usr/bin/zsh). Overrides $SHELL environment variable.",
      ),
    bash: z
      .object({
        auto_background_on_timeout: z
          .boolean()
          .optional()
          .describe(
            "When a foreground bash command exceeds its timeout, keep it running by adopting the live process into the background shell registry instead of killing it (default: true). The tool result returns a shell id; output captured so far is preserved and stays readable via bash_output/waitfor. A user abort still kills the command regardless of this setting.",
          ),
      })
      .optional()
      .describe("Bash tool execution behavior"),
    tool_output: z
      .object({
        step_budget_bytes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Aggregate byte budget for the tool results of one model step. When the summed output exceeds it, the largest results spill to disk until the total fits; spilled results keep at least a 2 KB preview and error results are never spilled. Default: 35% of the model context window (~4 bytes per token), clamped to [32 KB, 400 KB].",
          ),
      })
      .optional()
      .describe("Tool result output handling"),
    language: z.literal("en").optional().describe("UI language (English only)"),
    disabled_providers: z.array(z.string()).optional().describe("Disable providers that are loaded automatically"),
    enabled_providers: z
      .array(z.string())
      .optional()
      .describe("When set, ONLY these providers will be enabled. All other providers will be ignored"),
    model: ModelId.describe("Model to use in the format of provider/model, eg openai/gpt-5").optional(),
    llm_routing: RoutePolicy.Configuration.optional().describe(
      "Explicit ordered recovery targets. Empty by default; only user-owned config grants targets.",
    ),
    small_model: ModelId.describe(
      "Auxiliary model in provider/model format for titles, recaps and complexity classification. Compaction does not use it; set agent.compaction.model instead. When omitted or unavailable, these tasks use the session model (classification is skipped).",
    ).optional(),
    default_agent: z
      .string()
      .optional()
      .describe(
        "Default agent to use when none is specified. Must be a primary agent. Falls back to 'build' if not set or if the specified agent is invalid.",
      ),
    username: z.string().optional().describe("Custom username to display in conversations instead of system username"),
    mode: z
      .object({
        build: Agent.optional(),
        plan: Agent.optional(),
      })
      .catchall(Agent)
      .optional()
      .describe("@deprecated Use `agent` field instead."),
    agent: z
      .object({
        // primary
        plan: Agent.optional(),
        build: Agent.optional(),
        // subagent
        general: Agent.optional(),
        explore: Agent.optional(),
        scout: Agent.optional(),
        // specialized
        title: Agent.optional(),
        summary: Agent.optional(),
        compaction: Agent.optional(),
      })
      .catchall(Agent)
      .optional()
      .describe(`Agent configuration, see ${REPO_URL}`),
    agents: z
      .object({
        model_pool: ModelPool.optional(),
        // ADR-231: opt-in worktree isolation for task_parallel. When true and
        // the project is git-based, two or more writer subagents run in
        // their own worktrees (one per writer) so the existing
        // multi-writer rejection is lifted. Read-only members still share
        // the main tree. Off by default — the strict-deny behaviour in
        // WriteIsolation.evaluateParallelAgents is the safer default for
        // unattended calls.
        task_parallel: z
          .object({
            worktree_isolation: z
              .boolean()
              .optional()
              .describe(
                "When true and the project is a git repo, two or more writer subagents in one task_parallel call each get their own worktree via Worktree.createReady. Read-only members still share the main tree. Per-writer branches, worktree paths and short diff summaries are reported back; nothing is merged. Off by default.",
              ),
          })
          .optional(),
      })
      .optional()
      .describe("Agent subsystem settings (subagent model selection pool, ADR-218; task_parallel options, ADR-231)"),
    provider: z.record(z.string(), Provider).optional().describe("Custom provider configurations and model overrides"),
    mcp: z
      .record(
        z.string(),
        z.union([
          Mcp,
          z
            .object({
              enabled: z.boolean(),
            })
            .strict(),
        ]),
      )
      .optional()
      .describe("MCP (Model Context Protocol) server configurations"),
    formatter: z
      .union([
        z.literal(false),
        z.record(
          z.string(),
          z.object({
            disabled: z.boolean().optional(),
            command: z.array(z.string()).optional(),
            environment: z.record(z.string(), z.string()).optional(),
            extensions: z.array(z.string()).optional(),
          }),
        ),
      ])
      .optional(),
    lsp: z
      .union([
        z.literal(false),
        z.record(
          z.string(),
          z.union([
            z.object({
              disabled: z.literal(true),
            }),
            z.object({
              command: z.array(z.string()).optional(),
              extensions: z.array(z.string()).optional(),
              languageId: z.string().optional(),
              disabled: z.boolean().optional(),
              semantic: z.boolean().optional(),
              priority: SafeInteger.optional(),
              concurrency: PositiveInteger.optional(),
              capabilities: z
                .object({
                  hover: z.boolean().optional(),
                  definition: z.boolean().optional(),
                  references: z.boolean().optional(),
                  implementation: z.boolean().optional(),
                  documentSymbol: z.boolean().optional(),
                  workspaceSymbol: z.boolean().optional(),
                  callHierarchy: z.boolean().optional(),
                })
                .optional(),
              env: z.record(z.string(), z.string()).optional(),
              initialization: z.record(z.string(), z.any()).optional(),
            }),
          ]),
        ),
      ])
      .optional()
      .refine(
        (data) => {
          if (!data) return true
          if (typeof data === "boolean") return true
          const serverIds = new Set(Object.values(LSPServer).map((s) => s.id))

          return Object.entries(data).every(([id, config]) => {
            if (config.disabled) return true
            if (serverIds.has(id)) return true
            return Boolean(config.command && config.extensions)
          })
        },
        {
          error: "For custom LSP servers, both 'command' and 'extensions' are required.",
        },
      ),
    instructions: z.array(z.string()).optional().describe("Additional instruction files or patterns to include"),
    layout: Layout.optional().describe("@deprecated Always uses stretch layout."),
    permission: Permission.optional(),
    autonomous: z.boolean().optional().describe("Enable autonomous mode (default: true)"),
    autonomy: z
      .object({
        profile: z
          .enum(["quick", "standard", "long", "goal", "custom"])
          .optional()
          .describe(
            "Named workload profile that seeds budget defaults: quick (tight), standard (shipped defaults), " +
              "long (multi-file batches), goal (goal-scale headroom), custom (no profile seeds). " +
              "Explicit autonomy.budget / session.* fields always win over the profile.",
          ),
        budget: z
          .object({
            model_turns: z
              .object({
                per_segment: SafeInteger.min(10)
                  .optional()
                  .describe("Outer-loop steps per auto-continuation segment (alias: session.max_steps; default 500)"),
                total: SafeInteger.min(10)
                  .optional()
                  .describe(
                    "Cumulative outer-loop steps across continuations, goals, and Super-Long " +
                      "(alias: session.max_total_steps)",
                  ),
              })
              .optional(),
            continuations: NonNegativeInteger.optional().describe(
              "Auto-continuations after a per-segment step limit (alias: session.max_continuations; default 3)",
            ),
            todo_retries: NonNegativeInteger.optional().describe(
              "Auto-continuations while todos remain pending (alias: session.max_todo_retries; default 10)",
            ),
            tool_calls: z
              .object({
                per_segment: PositiveInteger.optional().describe(
                  "Blast-radius tool-call ceiling per continuation (alias: experimental.autonomous_caps.steps; default 500)",
                ),
                rate: z
                  .object({
                    count: PositiveInteger.optional().describe(
                      "Max tool calls in a rolling window (default 30). Protects against parallel tool floods.",
                    ),
                    window_seconds: PositiveInteger.optional().describe(
                      "Rolling window length in seconds for the tool-call rate limit (default 10)",
                    ),
                  })
                  .optional(),
                per_tool: z
                  .record(z.string(), SafeInteger)
                  .optional()
                  .describe(
                    "Per-tool call-count caps (alias: experimental.autonomous_caps.perTool). 0 or negative disables.",
                  ),
              })
              .optional(),
            changes: z
              .object({
                files_total: PositiveInteger.optional().describe(
                  "Max distinct files changed in an autonomous run (alias: experimental.autonomous_caps.files)",
                ),
                lines_total: PositiveInteger.optional().describe(
                  "Max instrumented line-change total (alias: experimental.autonomous_caps.lines)",
                ),
                lines_exempt_paths: z
                  .array(z.string())
                  .optional()
                  .describe(
                    "Glob patterns whose writes count toward the file cap but not the line cap — lockfiles and " +
                      "generated snapshots by default (alias: experimental.autonomous_caps.linesExemptPaths)",
                  ),
                blocked_paths: z
                  .array(z.string())
                  .optional()
                  .describe("Glob patterns that refuse writes (alias: experimental.autonomous_caps.blockedPaths)"),
              })
              .optional(),
          })
          .optional()
          .describe(
            "First-class autonomy budgets. Takes precedence over session.* and experimental.autonomous_caps when set.",
          ),
        stall: z
          .object({
            tool_only_turns: PositiveInteger.optional().describe(
              "Hard stop after this many consecutive tool-only model finishes (default 35)",
            ),
            tool_only_nudge: PositiveInteger.optional().describe(
              "First synthesis checkpoint during a tool-only streak (default 15)",
            ),
            tool_only_final_nudge: PositiveInteger.optional().describe(
              "Final warning checkpoint before the hard stop (default max-5)",
            ),
            failed_mutation_attempts: PositiveInteger.optional().describe(
              "Segment-cumulative cap on failed mutating tool attempts (edit/write/multiedit/apply_patch/todowrite " +
                "that errored). Reset by a successful mutation or a text finish. Bounds fail -> read -> fail loops " +
                "that evade the consecutive all-error ladder (default 30).",
            ),
            max_consecutive_errors: PositiveInteger.optional().describe(
              "Hard stop after this many consecutive provider/tool errors in the outer loop (default 3). " +
                "Raise to tolerate flaky providers; lower for stricter failure handling.",
            ),
          })
          .optional()
          .describe("Stall / loop breakers that are independent of workload step ceilings"),
      })
      .optional()
      .describe(
        "Autonomous workload budgets and stall breakers. Prefer this over scattering limits across session and experimental keys. See /limits.",
      ),
    super_long: z
      .union([
        z.boolean(),
        z.object({
          enabled: z.boolean().optional().describe("Enable Super-Long supervised long-run mode"),
          duration_hours: z
            .number()
            .positive()
            .max(72)
            .optional()
            .describe("Runtime ceiling for a Super-Long run in hours (default and hard maximum: 72)"),
          pacing_grace_minutes: z
            .number()
            .min(0)
            .max(72 * 60)
            .optional()
            .describe(
              "Minutes from run start before provider request pacing engages (default 120). " +
                "The grace window keeps the productive early phase of an agentic run unthrottled; " +
                "0 paces from the first request.",
            ),
        }),
      ])
      .optional()
      .describe(
        "Enable Super-Long supervised long-run mode (default: on for models with a 64k+ context window, " +
          "thinking, and prompt caching — e.g. Qwen 3.7 Max/Plus; off otherwise)",
      ),
    code_mode: z
      .object({
        enabled: z.boolean().optional().describe("Opt in to the bounded Code Mode execute tool (default false)"),
        max_duration_ms: PositiveInteger.max(30000).optional(),
        max_tool_calls: PositiveInteger.max(200).optional(),
        max_steps: PositiveInteger.max(1000000).optional(),
        max_result_bytes: PositiveInteger.max(1048576).optional(),
        max_ast_depth: PositiveInteger.max(100).optional(),
        max_call_depth: PositiveInteger.max(64).optional(),
        max_collection_size: PositiveInteger.max(100000).optional(),
        max_string_bytes: PositiveInteger.max(1048576).optional(),
        max_source_bytes: PositiveInteger.max(1048576).optional(),
        max_heap_units: PositiveInteger.max(4000000).optional(),
      })
      .optional(),
    hooks: z
      .object({
        allow_input_rewrite: z.boolean().optional().describe("Allow trusted PreToolUse hooks to rewrite tool input"),
      })
      .optional(),
    isolation: Isolation.optional().describe("Execution isolation configuration"),
    webmcp: WebMcpConfig.Requirement.optional().describe(
      "Enterprise WebMCP requirement for the experimental chrome-devtools bridge. Managed config only — " +
        "ignored from project, user, remote and inline config so a repository cannot set or loosen it. " +
        "allow: false blocks the bridge; allowedOrigins narrows the exact origins admitted. A managed allow " +
        "never enables the bridge and never bypasses the per-call interactive webmcp approval.",
    ),
    tools: z.record(z.string(), z.boolean()).optional().describe("@deprecated Use 'permission' field instead"),
    mcp_security: z
      .object({
        osv_check: z
          .boolean()
          .optional()
          .describe(
            "ADR-230: query api.osv.dev for the npx/uvx/pnpm-dlx/bunx/pipx-run package before launching a local MCP " +
              "server. When set, the package name and version are sent to api.osv.dev. Advisories whose id starts with " +
              "MAL- block the launch; other advisories are logged. Network errors fail open. Default: false (opt-in).",
          ),
      })
      .optional()
      .describe(
        "MCP server launch security checks. All fields default to off and only send data off-machine when enabled.",
      ),
    mcp_sampling: z
      .object({
        enabled: z
          .boolean()
          .optional()
          .describe(
            "ADR-240: opt in to MCP sampling (sampling/createMessage) on every client. Off by default; each " +
              "request still asks the user for permission through the 'mcp_sampling' permission name. Server " +
              "messages and system prompts are untrusted text (hidden Unicode is stripped, ADR-206).",
          ),
        max_tokens: PositiveInteger.optional().describe(
          "ADR-240: default output cap (tokens) for an approved sampling call when the request omits one or " +
            "asks for more. Defaults to 2000; each call is bounded to min(request, max_tokens).",
        ),
      })
      .optional()
      .describe("MCP sampling (server-initiated LLM calls) configuration. All fields default to off."),
    session: z
      .object({
        ttl_days: SafeInteger.min(1).optional().describe("Auto-prune sessions older than this many days (default: 30)"),
        auto_prune: z.boolean().optional().describe("Automatically prune expired sessions on startup (default: true)"),
        max_steps: SafeInteger.min(10)
          .optional()
          .describe("Maximum agentic steps per session turn before stopping (default: 500)"),
        max_continuations: NonNegativeInteger.optional().describe(
          "In autonomous mode, how many times to auto-continue after hitting step limit (default: 3, 0 to disable)",
        ),
        max_total_steps: SafeInteger.min(10)
          .optional()
          .describe(
            "Hard ceiling on cumulative steps across ALL auto-continuations, including active goals and Super-Long runs " +
              "(default: max_steps × (max_continuations + 1); active-goal and Super-Long runs default: max_steps × 40). " +
              "When the ceiling ends an active-goal run, the goal is paused and resumable with /goal resume",
          ),
        max_todo_retries: NonNegativeInteger.optional().describe(
          "In autonomous mode, how many times to auto-continue when todos remain pending after the model stops (default: 10, 0 to disable)",
        ),
      })
      .optional()
      .describe("Session lifecycle management"),
    routing: z
      .object({
        disable: z
          .boolean()
          .optional()
          .describe("Disable automatic specialist agent routing based on message keywords. Default: false."),
        mode: z
          .enum(["off", "delegate", "switch"])
          .optional()
          .describe(
            "@deprecated Routing mode is no longer used. Field accepted for backwards compatibility but ignored.",
          ),
        auto_switch: z
          .boolean()
          .optional()
          .describe("@deprecated Use routing.disable instead. Field accepted for backwards compatibility but ignored."),
        llm: z
          .boolean()
          .optional()
          .describe(
            "Enable LLM-based message-complexity classification so simple queries use a small/fast model. Default: false unless the AX_CODE_SMART_LLM flag is set.",
          ),
      })
      .optional()
      .describe("Specialist agent auto-routing and message-complexity routing settings"),
    compaction: z
      .object({
        auto: z.boolean().optional().describe("Enable automatic compaction when context is full (default: true)"),
        prune: z.boolean().optional().describe("Enable pruning of old tool outputs (default: true)"),
        reserved: NonNegativeInteger.optional().describe(
          "Token buffer for compaction. Leaves enough window to avoid overflow during compaction.",
        ),
      })
      .optional(),
    browser: z
      .object({
        interceptOpen: z
          .boolean()
          .optional()
          .describe(
            "Intercept browser-open commands (open/xdg-open/start) targeting local HTML files or localhost URLs to prevent unexpected focus-steals during HTML development. Defaults to true.",
          ),
        // Plain z.string(): the endpoint may be http://host:port or a ws:// URL,
        // and zod's .url() is needlessly strict about both.
        cdpUrl: z
          .string()
          .optional()
          .describe(
            "Attach to a running Chrome/Edge via CDP (e.g. http://localhost:9222, started with --remote-debugging-port) instead of launching a headless browser. browser_* tools then observe and act in the real browser.",
          ),
      })
      .optional()
      .describe("Browser integration settings"),
    computer: z
      .object({
        provider: z
          .enum(["cua", "axnative", "external"])
          .optional()
          .describe(
            'Computer-use backend, served by the ax-computer server (canonical AX Computer protocol): "axnative" (macOS) or "cua" (cross-platform) select the server backend; "external" treats computer.command as a complete canonical-protocol MCP server. All values require a resolvable server command (computer.command, AX_COMPUTER_COMMAND, or ax-computer on PATH). Unset = computer tools unavailable.',
          ),
        command: z
          .string()
          .optional()
          .describe(
            'Computer-use server command. Precedence: this config > AX_COMPUTER_COMMAND env > ax-computer on PATH. For aliases this is the ax-computer server; for "external" it is the full canonical-protocol server command.',
          ),
        args: z
          .array(z.string())
          .optional()
          .describe(
            'Server command arguments (default: ["mcp", "--backend", <provider>] for aliases, [] for external)',
          ),
        overrides: z
          .record(z.string(), z.enum(["cua", "axnative", "external"]))
          .optional()
          .describe(
            'Per-app provider overrides: map an application name (as observed by computer_snapshot) to "cua", "axnative", or "external". Observations and element acts against a matching app route to the named provider; everything else uses `provider`. Element ids are only valid against the provider that issued them — crossing providers requires a fresh observation.',
          ),
        grounder: z
          .object({
            model: z
              .string()
              .describe(
                'Vision model used to resolve natural-language action targets to screenshot coordinates (e.g. a UI-TARS endpoint), as "provider/model"',
              ),
          })
          .optional()
          .describe(
            "Grounder fallback for natural-language computer_action targets. Optional; unset = describe targets unavailable.",
          ),
      })
      .optional()
      .describe("Computer-use (desktop control) integration. Disabled unless provider is set."),
    ops: z
      .object({
        strict: z
          .boolean()
          .optional()
          .describe(
            "Cloud-operations strict mode (default: false). When true, destructive-classified bash commands are " +
              "denied outright — the interactive bash_destructive ask is replaced by a hard deny — and the model is " +
              "directed to the sanctioned ops workflow (ops_plan -> ops_diff -> ops_approve -> ops_apply with an " +
              "approved plan token). Set in trusted config only; untrusted project config cannot enable it.",
          ),
      })
      .optional()
      .describe("Cloud Operations mode settings (see docs/guides/cloud-operations.md)"),
    attachment: z
      .object({
        image: z
          .object({
            auto_resize: z
              .boolean()
              .optional()
              .describe("Automatically resize images that exceed limits before sending to the model (default: true)"),
            max_width: PositiveInteger.optional().describe("Maximum image width in pixels (default: 2000)"),
            max_height: PositiveInteger.optional().describe("Maximum image height in pixels (default: 2000)"),
            max_base64_bytes: PositiveInteger.optional().describe(
              "Maximum image size in base64 bytes (default: 5242880 = 5MiB)",
            ),
          })
          .optional(),
      })
      .optional()
      .describe("File attachment settings"),
    experimental: z
      .object({
        disable_paste_summary: z.boolean().optional(),
        batch_tool: z.boolean().optional().describe("Enable the batch tool"),
        context_recovery: z
          .boolean()
          .optional()
          .describe("Enable bounded current-session evidence recovery after compaction"),
        mcp_tool_discovery: z
          .boolean()
          .optional()
          .describe("Discover MCP tool schemas on demand while keeping built-in tools eager"),
        tail_reminders: z
          .boolean()
          .optional()
          .describe("Project changing task reminders after stable request history for cache experiments"),
        slim_prompt: z
          .boolean()
          .optional()
          .describe(
            "Use shorter common craft guidance while preserving model-family and required instructions (default: off)",
          ),
        disable_stale_todo_notice: z
          .boolean()
          .optional()
          .describe("Suppress only the periodic stale-todo soft reminder (default: off)"),
        read_only_recipes: z.boolean().optional().describe("Enable bounded declarative read-only tool recipes"),
        context_tools: z
          .boolean()
          .optional()
          .describe("Enable experimental context-introspection tools (context_status)"),
        openTelemetry: z
          .boolean()
          .optional()
          .describe("Enable OpenTelemetry spans for AI SDK calls (using the 'experimental_telemetry' flag)"),
        primary_tools: z
          .array(z.string())
          .optional()
          .describe("Tools that should only be available to primary agents."),
        continue_loop_on_deny: z.boolean().optional().describe("Continue the agent loop when a tool call is denied"),
        mcp_timeout: PositiveInteger.optional().describe(
          "Timeout in milliseconds for model context protocol (MCP) requests",
        ),
        autonomous_escalate_low_confidence: z
          .boolean()
          .optional()
          .describe(
            "When autonomous mode auto-answers a clarification question with low confidence, escalate to the user instead of guessing. Default: true.",
          ),
        autonomous_strict_permission: z
          .boolean()
          .optional()
          .describe(
            "When autonomous mode encounters a permission whose risk class is unknown, prompt instead of auto-approving. Default: true. Set false only to preserve legacy compatibility.",
          ),
        permission_idle_once: z
          .object({
            enabled: z
              .boolean()
              .optional()
              .describe(
                "Idle 'Allow once': auto-reply once after a countdown for allowlisted interactive permissions. Default: true; the autonomous + full-access posture is the opt-in. Set false to disable.",
              ),
            timeout_ms: PositiveInteger.min(5_000)
              .max(300_000)
              .optional()
              .describe("Deprecated: retained for config compatibility. Allow Once countdowns are fixed at 15000 ms."),
            permissions: z
              .string()
              .array()
              .optional()
              .describe(
                "Permissions that may auto-reply once. Default: every pending permission, including requireInteractive. Requires autonomous mode with full-access; WebMCP additionally requires its corresponding bridge to be connected.",
              ),
          })
          .optional()
          .describe(
            "ADR-138: narrow exception to the interactive-only permission contract. Only fires while running unattended (autonomous) with the sandbox off (full-access). Each session's oldest pending ask gets 15 seconds; queued asks get a fresh countdown when promoted. Live mode changes cancel ineligible countdowns. The ask carries autoOnceAt so clients can render the countdown; any human reply cancels the deadline.",
          ),
        autonomous_caps: z
          .object({
            steps: PositiveInteger.optional(),
            files: PositiveInteger.optional(),
            lines: PositiveInteger.optional(),
            blockedPaths: z.array(z.string()).optional(),
            linesExemptPaths: z
              .array(z.string())
              .optional()
              .describe("Glob patterns whose writes count toward the file cap but not the line cap."),
            perTool: z
              .record(z.string(), SafeInteger)
              .optional()
              .describe(
                "Per-tool call-count caps. 0 or negative disables the cap for that tool. Tools not listed are unrestricted at the per-tool layer.",
              ),
          })
          .optional()
          .describe(
            "Override the default autonomous-mode blast-radius caps. Any field omitted falls back to the constant default.",
          ),
        planner_architect_model: z
          .string()
          .optional()
          .describe(
            "Provider/model id used for plan generation and replanning when set; defaults to the executor model.",
          ),
      })
      .optional(),
    quality: z
      .object({
        critic_enabled: z
          .boolean()
          .optional()
          .describe("Run the autonomous-mode diff critic at every phase boundary. Default: false."),
      })
      .optional(),
    modes: z
      .object({
        default: z
          .enum(["local", "cloud", "hybrid", "arena", "council"])
          .optional()
          .describe(
            "Default execution mode. When unset: hybrid if local AX Engine is available, else cloud. Arena/council are typically invoked via tools rather than as the global default.",
          ),
        hybrid: z
          .object({
            preferLocalWhenAvailable: z
              .boolean()
              .optional()
              .describe("Prefer local placement when AX Engine (or configured local) is available. Default: true."),
            escalateOnHighComplexity: z
              .boolean()
              .optional()
              .describe("Route high-complexity work to cloud when hybrid is active. Default: true."),
            localProviderID: z
              .string()
              .optional()
              .describe("Provider id treated as local for hybrid placement. Default: ax-engine."),
          })
          .optional()
          .describe("Hybrid local/cloud placement policy"),
        council: z
          .object({
            enabled: z.boolean().optional().describe("Allow the council multi-provider advisory tool. Default: true."),
            maxMembers: PositiveInteger.optional().describe(
              "Maximum council members per invocation (default: 3, hard max: 6).",
            ),
            timeoutMs: PositiveInteger.optional().describe(
              "Per-member timeout in ms for council fan-out (default: 180000; reasoning models receive reasoningTimeoutScale times this budget).",
            ),
            reasoningTimeoutScale: z
              .number()
              .min(1)
              .max(10)
              .optional()
              .describe(
                "Timeout multiplier applied to members whose model declares reasoning capability (default: 3). Raise when slow reasoning members (e.g. DeepSeek V4 Pro on large contexts) time out.",
              ),
            memberTimeoutMs: z
              .record(z.string(), PositiveInteger)
              .optional()
              .describe(
                'Absolute per-member timeout overrides in ms, keyed by "providerID" or "providerID/modelID". Takes precedence over timeoutMs and reasoningTimeoutScale for matching members.',
              ),
            debateRounds: NonNegativeInteger.optional().describe(
              "Optional multi-round anonymous debate rounds (default: 0; Phase 3+).",
            ),
            chairman: z
              .boolean()
              .optional()
              .describe(
                "Append one blinded chairman synthesis call after aggregation (default: false). Deterministic tiering remains the primary output; the chairman receives anonymized findings only.",
              ),
            adaptive: z
              .boolean()
              .optional()
              .describe(
                "Adaptive fan-out (default: false): start council with two members and expand one at a time up to maxMembers while coverage is below quorum or dissent is material. Expansion triggers are harness-tunable constants.",
              ),
          })
          .optional()
          .describe("Multi-provider council (advisory review / design) settings"),
        arena: z
          .object({
            enabled: z
              .boolean()
              .optional()
              .describe("Enable arena multi-contestant mode tools. Default: false; opt in per project."),
            maxContestants: PositiveInteger.optional().describe("Maximum arena contestants (default: 3, hard max: 5)."),
            timeoutMs: PositiveInteger.optional().describe(
              "Per-member timeout in ms for arena fan-out (falls back to council timeout, then 60000).",
            ),
            reasoningTimeoutScale: z
              .number()
              .min(1)
              .max(10)
              .optional()
              .describe(
                "Timeout multiplier applied to contestants whose model declares reasoning capability (falls back to modes.council.reasoningTimeoutScale, then 3).",
              ),
            memberTimeoutMs: z
              .record(z.string(), PositiveInteger)
              .optional()
              .describe(
                'Absolute per-contestant timeout overrides in ms, keyed by "providerID" or "providerID/modelID" (falls back to modes.council.memberTimeoutMs). Exact model keys win over provider-wide keys.',
              ),
            judge: z
              .boolean()
              .optional()
              .describe(
                "Run one blinded rubric judge call to rank plan-mode proposals (default: true). The judge scores requirement coverage, feasibility, verification plan, and risk evidence; self-assessed risk remains display-only.",
              ),
            strategy: z
              .enum(["verify_first", "diversity", "hybrid_score"])
              .optional()
              .describe(
                "Ranking strategy for arena candidates. verify_first is the recommended default (never pure popularity).",
              ),
          })
          .optional()
          .describe("Arena best-of-N implementation comparison settings"),
        budget: z
          .object({
            maxEstimatedUsd: z
              .number()
              .nonnegative()
              .optional()
              .describe("Maximum estimated USD for an ensemble fan-out (fail-closed when exceeded)."),
            estimatedUsdPerMember: z
              .number()
              .nonnegative()
              .optional()
              .describe("Rough USD cost per council/arena member call used with maxEstimatedUsd to cap fan-out size."),
          })
          .optional()
          .describe("Ensemble cost budget controls"),
        ensembleLedger: z
          .boolean()
          .optional()
          .describe(
            "Append per-generation records to the local ensemble call ledger (default: true). Local JSONL with SHA-256 prompt hashes only — no prompt bodies, no egress; operational debug data, not AX Telemetry.",
          ),
      })
      .optional()
      .describe(
        "Execution modes: local, cloud, hybrid placement, multi-provider council, and arena ensemble (ADR-049).",
      ),
    wiki: z
      .object({
        localEmbeddings: z
          .boolean()
          .optional()
          .describe(
            "Opt in to rank idle Wiki evidence with an installed AX Engine on macOS arm64. Downloads a pinned local embedding model when needed. Default: false.",
          ),
        auto: z
          .boolean()
          .optional()
          .describe(
            "Maintain Wiki in the background after interactive project idle. Default: unset maintains an existing Wiki only; true also creates or repairs a missing Wiki automatically; false disables background maintenance. Explicit requests still run when false.",
          ),
        enabled: z
          .boolean()
          .optional()
          .describe(
            "When true (default), use existing Wiki artifacts for <repo_wiki> prompt injection and repo_wiki reads. Set false to disable Wiki generation, refresh, background maintenance, and prompt injection; existing snapshots remain viewable.",
          ),
        dir: z.string().optional().describe("AX Wiki directory relative to project root. Default: .ax-wiki."),
        model: z
          .string()
          .optional()
          .describe("Model used for wiki compilation as provider/model. Defaults to the AX Code model."),
        autoInjectAgents: z
          .boolean()
          .optional()
          .describe("Allow wiki ensure-agents / init --wiki to rewrite AX-WIKI marker blocks. Default: true."),
        touchClaudeMd: z
          .boolean()
          .optional()
          .describe("When ensuring markers, also update CLAUDE.md if it already exists. Default: true."),
        include: z.array(z.string()).optional().describe("Optional source glob allowlist for AX Wiki discovery."),
        exclude: z.array(z.string()).optional().describe("Additional source globs excluded from AX Wiki discovery."),
        maxPages: z.number().int().min(3).max(40).optional().describe("Maximum generated page count. Default: 12."),
        generationConcurrency: z
          .number()
          .int()
          .min(1)
          .max(2)
          .optional()
          .describe("Maximum simultaneous Wiki page calls. Default: 2 for cloud models, 1 for local and CLI models."),
        maxSourcesPerPage: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Maximum evidence files selected per page."),
        maxSourceBytes: z.number().int().min(1024).optional().describe("Maximum bytes read from one source file."),
        maxPageSourceBytes: z
          .number()
          .int()
          .min(4096)
          .optional()
          .describe("Maximum combined source evidence bytes per page."),
        instructions: z
          .string()
          .optional()
          .describe("Additional maintainer instructions applied during wiki compilation."),
        pages: z
          .array(
            z.object({
              path: z.string(),
              title: z.string(),
              purpose: z.string(),
              selectors: z.array(z.string()).min(1),
            }),
          )
          .optional()
          .describe("Optional explicit wiki page plan; must include quickstart.md."),
      })
      .optional()
      .describe(
        "Native source-backed AX Wiki. Complements structural ax-code index; does not replace code_intelligence.",
      ),
    code_intelligence: z
      .object({
        post_edit_dependents: z
          .boolean()
          .optional()
          .describe(
            "After edit, write, and apply_patch, list up to 5 files that import the edited file, using the code graph (ADR-217). Only reads a fresh graph; never triggers indexing. Default: false.",
          ),
      })
      .optional()
      .describe("Code graph / code-intelligence behavior."),
    image_generation: z
      .object({
        provider: z
          .enum(["openai", "stability", "custom"])
          .optional()
          .describe("Image generation provider. Defaults to openai if OPENAI_API_KEY is set."),
        options: z
          .object({
            apiKey: z.string().optional().describe("API key for the image generation provider."),
            baseURL: z.string().optional().describe("Custom base URL for the provider API."),
            model: z.string().optional().describe("Model to use (e.g. gpt-image-2, stable-diffusion-xl)."),
          })
          .catchall(z.any())
          .optional(),
      })
      .strict()
      .optional()
      .describe("Image generation provider configuration"),
  })
  .strict()
  .meta({
    ref: "Config",
  })

export type Info = z.output<typeof Info>
