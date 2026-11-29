import { Slug } from "@ax-code/util/slug"
import path from "path"
import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import { GlobalBus } from "@/bus/global"
import z from "zod"
import { type ProviderMetadata } from "ai"
import { Installation } from "../installation"

import { Database, NotFoundError, eq, and, gte, isNull, desc, inArray, lt, or, sql } from "../storage/db"
import type { SQL } from "../storage/db"
import { SessionTable, MessageTable, PartTable } from "./session.sql"
import { SessionGoal } from "./goal"
import { ProjectTable } from "../project/project.sql"
import { Storage } from "@/storage/storage"
import { Lock } from "@/util/lock"
import { Log } from "../util/log"
import { uniqueItems } from "../util/string-list"
import { MessageV2 } from "./message-v2"
import { MessageWrite } from "./message-write"
import { SessionExecutionContext } from "./execution-context"
import { SessionShard } from "./shard"
import { Instance } from "../project/instance"
import { SessionPrompt } from "./prompt"
import { SelfCorrection } from "./correction"
import { BlastRadius } from "./blast-radius"
import { BackgroundShell } from "../tool/bash-background"
import { BackgroundNotification } from "./background-notification"
import { SessionStatus } from "./status"
import { SessionMetadata } from "./metadata"
import { fn } from "@/util/fn"
import { Command } from "../command"
import { Snapshot } from "@/snapshot"
import { ProjectID } from "../project/schema"
import { SessionID, MessageID, PartID, SessionStop } from "./schema"

import type { Provider } from "@/provider/provider"
import { providerModelKey } from "@/provider/model-key"
import { ModelID, ProviderID } from "@/provider/schema"
import { isCliUsageModel } from "@/provider/context-usage"
import { usageContext, usageScope, usageSource } from "@/provider/usage"
import { TokenLedger } from "@/provider/token-ledger"
import { Permission } from "@/permission"
import { Global } from "@/global"
import type { LanguageModelV2Usage } from "@ai-sdk/provider"
import { Filesystem } from "@/util/filesystem"
import { NamedError } from "@ax-code/util/error"
import { SESSION_CREATE_BUSY_RETRY } from "@/constants/session-create"

export namespace Session {
  const log = Log.create({ service: "session" })
  export const CreationBusyError = NamedError.create("SessionCreationBusyError", z.object({ message: z.string() }))

  const parentTitlePrefix = "New session - "
  const childTitlePrefix = "Child session - "

  function createDefaultTitle(isChild = false) {
    return (isChild ? childTitlePrefix : parentTitlePrefix) + new Date().toISOString()
  }

  // Pre-compiled at module init. Previously `isDefaultTitle` built a
  // fresh RegExp on every call, which showed up in session list/route
  // hot paths.
  const DEFAULT_TITLE_RE = new RegExp(
    `^(${parentTitlePrefix}|${childTitlePrefix})\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$`,
  )

  export function isDefaultTitle(title: string) {
    return DEFAULT_TITLE_RE.test(title)
  }

  // Escape SQL LIKE metacharacters so a user search string containing
  // `%` or `_` matches those characters literally. Without this, a
  // search for `%` matches all sessions and `_` matches any single
  // character — not a SQL injection (Drizzle parameterizes the value)
  // but a semantic-injection bug that changes query behavior.
  function escapeLike(input: string) {
    return input.replace(/[\\%_]/g, "\\$&")
  }

  function titleMatchesSearch(input: string): SQL {
    return sql`${SessionTable.title} like ${`%${escapeLike(input)}%`} escape '\\'`
  }

  type SessionRow = typeof SessionTable.$inferSelect

  /** Upper bound for a stored recap's text. Storage contract for
   *  `Info.lastRecap`; `session/recap.ts` truncates generated text to the same
   *  bound before persisting. */
  export const LAST_RECAP_MAX_CHARS = 400

  export const LastRecap = z.object({
    text: z.string().min(1).max(LAST_RECAP_MAX_CHARS),
    time: z.number(),
    scope: z.enum(["turn", "conversation"]),
  })
  export type LastRecap = z.output<typeof LastRecap>

  /** ADR-226: hard caps for pinned messages, kept as storage/contract constants. */
  export const PIN_MAX_COUNT = 8
  export const PIN_MAX_CHARS = 4_000

  /**
   * A user-pinned message that survives compaction verbatim (ADR-226). The
   * text is captured at pin time so the block can be re-sent without re-reading
   * the message; `messageID` ties the pin to its source for revert/fork.
   */
  export const Pin = z.object({
    messageID: MessageID.zod,
    text: z.string().min(1).max(PIN_MAX_CHARS),
  })
  export type Pin = z.output<typeof Pin>

  function parseRow(row: SessionRow) {
    const summary =
      row.summary_additions !== null || row.summary_deletions !== null || row.summary_files !== null
        ? {
            additions: row.summary_additions ?? 0,
            deletions: row.summary_deletions ?? 0,
            files: row.summary_files ?? 0,
            diffs: row.summary_diffs ?? undefined,
          }
        : undefined
    const share = row.share_url ? { url: row.share_url } : undefined
    const revert = row.revert ?? undefined
    // A display hint must never hide an otherwise valid session: a legacy or
    // corrupt recap payload is dropped here instead of failing Info below.
    const lastRecap = row.last_recap ? LastRecap.safeParse(row.last_recap).data : undefined
    // ADR-226: same defensive read as lastRecap — a corrupt pins payload is
    // dropped rather than hiding the session; each surviving pin is validated.
    const pins = Array.isArray(row.pins)
      ? row.pins.flatMap((pin) => {
          const parsed = Pin.safeParse(pin)
          return parsed.success ? [parsed.data] : []
        })
      : undefined
    const next = Info.safeParse({
      id: row.id,
      slug: row.slug,
      projectID: row.project_id,
      directory: row.directory,
      parentID: row.parent_id ?? undefined,
      title: row.title,
      version: row.version,
      summary,
      share,
      revert,
      lastRecap,
      pins,
      permission: row.permission ?? undefined,
      metadata: row.metadata ?? undefined,
      time: {
        created: row.time_created,
        updated: row.time_updated,
        compacting: row.time_compacting ?? undefined,
        archived: row.time_archived ?? undefined,
      },
    })
    if (next.success) return next.data
    log.error("invalid session row — session will not appear in list views", {
      sessionID: row.id,
      issues: next.error.issues.map((i) => ({
        path: i.path.join("."),
        code: i.code,
        message: i.message,
      })),
    })
  }

  /** Count of sessions skipped due to schema validation failures in the most recent list call. */
  export let lastSkippedCount = 0

  export function fromRow(row: SessionRow): Info {
    const next = parseRow(row)
    if (next) return next
    throw new Error(`Invalid session row: ${row.id}`)
  }

  export function safe(row: SessionRow) {
    return parseRow(row)
  }

  export function toRow(info: Info) {
    return {
      id: info.id,
      project_id: info.projectID,
      parent_id: info.parentID,
      slug: info.slug,
      directory: info.directory,
      title: info.title,
      version: info.version,
      share_url: info.share?.url,
      summary_additions: info.summary?.additions,
      summary_deletions: info.summary?.deletions,
      summary_files: info.summary?.files,
      summary_diffs: info.summary?.diffs,
      revert: info.revert ?? null,
      permission: info.permission,
      metadata: info.metadata ?? null,
      last_recap: info.lastRecap ?? null,
      pins: info.pins ?? null,
      time_created: info.time.created,
      time_updated: info.time.updated,
      time_compacting: info.time.compacting,
      time_archived: info.time.archived,
    }
  }

  function getForkedTitle(title: string): string {
    const match = title.match(/^(.+) \(fork #(\d+)\)$/)
    if (match) {
      const base = match[1]
      const num = parseInt(match[2], 10)
      if (!Number.isSafeInteger(num)) return `${base} (fork #1)`
      return `${base} (fork #${num + 1})`
    }
    return `${title} (fork #1)`
  }

  export const Info = z
    .object({
      id: SessionID.zod,
      slug: z.string(),
      projectID: ProjectID.zod,
      directory: z.string(),
      parentID: SessionID.zod.optional(),
      summary: z
        .object({
          additions: z.number(),
          deletions: z.number(),
          files: z.number(),
          diffs: Snapshot.FileDiff.array().optional(),
        })
        .optional(),
      share: z
        .object({
          url: z.string(),
        })
        .optional(),
      title: z.string(),
      version: z.string(),
      time: z.object({
        created: z.number(),
        updated: z.number(),
        compacting: z.number().optional(),
        archived: z.number().int().min(0).optional(),
      }),
      permission: Permission.Ruleset.optional(),
      revert: z
        .object({
          messageID: MessageID.zod,
          partID: PartID.zod.optional(),
          snapshot: z.string().optional(),
          diff: z.string().optional(),
        })
        .optional(),
      // Durable display hint from the most recent recap generation (ADR-148).
      // Optional: sessions that never produced a usable recap carry none.
      lastRecap: LastRecap.optional(),
      // User-pinned messages (ADR-226): re-sent verbatim after a compaction.
      // Optional: sessions with no pins carry none.
      pins: Pin.array().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .meta({
      ref: "Session",
    })
  export type Info = z.output<typeof Info>
  export const Metadata = SessionMetadata.Metadata
  export type Metadata = SessionMetadata.Metadata
  export const ProductMetadata = SessionMetadata.Product
  export type ProductMetadata = SessionMetadata.Product

  export const ProjectInfo = z
    .object({
      id: ProjectID.zod,
      name: z.string().optional(),
      worktree: z.string(),
    })
    .meta({
      ref: "ProjectSummary",
    })
  export type ProjectInfo = z.output<typeof ProjectInfo>

  export const GlobalInfo = Info.extend({
    project: ProjectInfo.nullable(),
  }).meta({
    ref: "GlobalSession",
  })
  export type GlobalInfo = z.output<typeof GlobalInfo>

  export const Event = {
    Created: BusEvent.define(
      "session.created",
      z.object({
        info: Info,
      }),
    ),
    Updated: BusEvent.define(
      "session.updated",
      z.object({
        info: Info,
      }),
    ),
    Deleted: BusEvent.define(
      "session.deleted",
      z.object({
        info: Info,
      }),
    ),
    Diff: BusEvent.define(
      "session.diff",
      z.object({
        sessionID: SessionID.zod,
        diff: Snapshot.FileDiff.array(),
      }),
    ),
    Error: BusEvent.define(
      "session.error",
      z.object({
        sessionID: SessionID.zod.optional(),
        error: MessageV2.Assistant.shape.error,
        code: SessionStop.Code.optional(),
      }),
    ),
  }

  export function publishError(input: {
    sessionID?: SessionID
    error?: MessageV2.Assistant["error"]
    message?: string
    code?: SessionStop.Code
  }) {
    Bus.publishDetached(Event.Error, {
      ...(input.sessionID ? { sessionID: input.sessionID } : {}),
      error: input.error ?? new NamedError.Unknown({ message: input.message ?? "Unknown error" }).toObject(),
      ...(input.code ? { code: input.code } : {}),
    })
  }

  export const create = fn(
    z
      .object({
        id: SessionID.zod.optional(),
        parentID: SessionID.zod.optional(),
        title: z.string().optional(),
        permission: Info.shape.permission,
      })
      .optional(),
    async (input) => {
      const session = await createNext({
        id: input?.id,
        parentID: input?.parentID,
        directory: Instance.directory,
        title: input?.title,
        permission: input?.permission,
      })
      // User lifecycle hooks (SessionStart) — top-level sessions only;
      // subagent sessions already surface via SubagentStop. Observation-only
      // and fire-and-forget: hook failures must never break session creation.
      if (!input?.parentID) {
        fireLifecycleHook("SessionStart", session.id, {
          sessionID: session.id,
          title: session.title,
          time: session.time.created,
        })
      }
      return session
    },
  )

  // User lifecycle hooks (SessionStart / SessionEnd) — observation-only.
  // Fire-and-forget: the returned promise is deliberately not awaited so hook
  // latency can never block the session lifecycle path; failures are logged.
  function fireLifecycleHook(
    event: "SessionStart" | "SessionEnd",
    sessionID: SessionID,
    args: Record<string, unknown>,
  ) {
    void import("@/hooks/lifecycle")
      .then(({ LifecycleHooks }) => LifecycleHooks.runForWorkspace({ event, sessionID, args }))
      .catch((error) => log.warn(`${event} lifecycle hooks failed`, { sessionID, error }))
  }

  export const fork = fn(
    z.object({
      sessionID: SessionID.zod,
      messageID: MessageID.zod.optional(),
    }),
    async (input) => {
      const original = await get(input.sessionID)
      if (!original) throw new Error("session not found")
      const title = getForkedTitle(original.title)
      // Validate the cutoff before creating the child: a throw after
      // createNext would leave an empty, persisted fork behind.
      const msgs = await messages({ sessionID: input.sessionID })
      const cutoff = input.messageID ? msgs.findIndex((msg) => msg.info.id === input.messageID) : msgs.length
      if (cutoff === -1) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
      const session = await createNext({
        directory: Instance.directory,
        title,
        permission: original.permission,
      })
      const idMap = new Map<string, MessageID>()

      // Pre-compute all new IDs
      const filtered = msgs.slice(0, cutoff)
      for (const msg of filtered) {
        idMap.set(msg.info.id, MessageID.ascending())
      }

      // Pre-compute the full insert plan so we can commit every message and
      // every part without issuing one auto-commit write per message/part (the
      // original loop left an un-resumable half-fork on crash). Batches commit
      // independently to bound how long a single write transaction holds the
      // global DB lock — inserts are idempotent (onConflictDoUpdate with
      // preallocated stable IDs), so a batch can be re-run safely. If any
      // batch throws, the child session is deleted (FK cascade removes its
      // messages/parts) so no partial fork is left behind.
      const plan = filtered
        .filter((msg) => {
          if (msg.info.role === "assistant" && msg.info.parentID && !idMap.has(msg.info.parentID)) return false
          return true
        })
        .map((msg) => {
          const newID = idMap.get(msg.info.id)
          if (!newID) throw new Error(`message ${msg.info.id} missing from session fork id map`)
          const parentID = msg.info.role === "assistant" && msg.info.parentID ? idMap.get(msg.info.parentID) : undefined
          const info = {
            ...msg.info,
            sessionID: session.id,
            id: newID,
            ...(parentID && { parentID }),
          } as MessageV2.Info
          const parts = msg.parts.map(
            (part) =>
              ({
                ...part,
                id: PartID.ascending(),
                messageID: newID,
                sessionID: session.id,
              }) as MessageV2.Part,
          )
          return { info, parts }
        })

      const FORK_BATCH_SIZE = 250
      const partTime = Date.now()
      // The child session (`session.id`) was already created in the registry by
      // createNext, so storeFor resolves its project from the registry `session`
      // row. Backfill runs on this first shard write for the project.
      const store = SessionShard.storeFor(session.id, { write: true })
      const insertBatch = (batch: Array<{ info: MessageV2.Info; parts: MessageV2.Part[] }>) => {
        store.transaction((db) => {
          for (const { info } of batch) {
            const { id, sessionID, ...data } = info
            db.insert(MessageTable)
              .values({ id, session_id: sessionID, time_created: info.time.created, data })
              .onConflictDoUpdate({ target: MessageTable.id, set: { data } })
              .run()
          }
          for (const { parts } of batch) {
            for (const part of parts) {
              const { id, messageID, sessionID, ...data } = part
              db.insert(PartTable)
                .values({ id, message_id: messageID, session_id: sessionID, time_created: partTime, data })
                .onConflictDoUpdate({ target: PartTable.id, set: { data } })
                .run()
            }
          }
        })
      }

      try {
        for (let i = 0; i < plan.length; i += FORK_BATCH_SIZE) {
          insertBatch(plan.slice(i, i + FORK_BATCH_SIZE))
        }
      } catch (error) {
        // Compensating cleanup: drop the partially-populated child so a failed
        // fork never leaves a half-written session behind. This is a REGISTRY
        // op (deletes the `session` row); FK onDelete:cascade (session.sql.ts)
        // removes any registry-side rows. The shard copies' session_id FKs were
        // dropped, so delete them explicitly (Session.remove routing). The child
        // session's project is already known from `session` (no registry lookup
        // needed). Best-effort — a cleanup failure must not mask the original
        // error.
        let removed = false
        try {
          SessionShard.deleteSessions(session.projectID, [session.id])
          removed =
            Database.use((db) => db.delete(SessionTable).where(eq(SessionTable.id, session.id)).run()).changes > 0
        } catch {
          // Swallow: the original fork error is what the caller must see.
        }
        // createNext already published session.created. Mirror the successful
        // compensating delete so event-driven clients do not retain a ghost
        // session that no longer exists in the registry.
        if (removed) Bus.publishDetached(Event.Deleted, { info: session })
        throw error
      }

      // Publish events after all batches commit so subscribers never
      // observe a partial fork. Detached publishes match the compensating
      // delete above: awaiting each subscriber round-trip serializes O(n)
      // bus hops for large forks without adding any ordering guarantee —
      // the events themselves are published synchronously in commit order.
      for (const { info, parts } of plan) {
        Bus.publishDetached(MessageV2.Event.Updated, { info })
        for (const part of parts) {
          Bus.publishDetached(MessageV2.Event.PartUpdated, { part })
        }
      }

      // The fork inherits the message history, so it inherits the goal that
      // history was pursuing — otherwise a forked goal/Super-Long run loses
      // its objective and budget tracking. The fork itself is already
      // committed and its events published by this point, so a failure to
      // copy the goal (e.g. a lock-timeout in copyTo's transaction) must not
      // turn a successful fork into a rejected call that leaves an orphan
      // session behind — log and return the fork without the goal.
      await SessionGoal.copyTo({ from: input.sessionID, to: session.id }).catch((error) => {
        log.warn("failed to copy goal to forked session", {
          from: input.sessionID,
          to: session.id,
          error,
        })
      })

      // ADR-226: pins copy on fork. Remap each pin's source message id through
      // the fork's id map so a pin still points at its (copied) message, and
      // drop pins whose source fell outside the fork cutoff. Committed fork
      // events are already published above, so a copy failure must not fail
      // the fork — log and return the fork without pins.
      const originalPins = original.pins ?? []
      if (originalPins.length > 0) {
        const copied = originalPins.flatMap((pin) => {
          const mapped = idMap.get(pin.messageID)
          return mapped ? [{ messageID: mapped, text: pin.text }] : []
        })
        if (copied.length > 0) {
          try {
            updateAndPublish(session.id, { pins: copied })
          } catch (error) {
            log.warn("failed to copy pins to forked session", {
              from: input.sessionID,
              to: session.id,
              error,
            })
          }
        }
      }

      return session
    },
  )

  export const touch = fn(SessionID.zod, async (sessionID) => {
    const now = Date.now()
    Database.use((db) => {
      const row = db
        .update(SessionTable)
        .set({ time_updated: now })
        .where(eq(SessionTable.id, sessionID))
        .returning()
        .get()
      if (!row) throw new NotFoundError({ message: `Session not found: ${sessionID}` })
      const info = fromRow(row)
      Database.effect(() => Bus.publishDetached(Event.Updated, { info }))
    })
  })

  // Weak keys retain creation ownership only while that exact instance lives.
  // A shared Git root commit does not make another checkout a local owner.
  const createdInInstance = new WeakMap<object, Set<SessionID>>()

  export async function createNext(input: {
    id?: SessionID
    title?: string
    parentID?: SessionID
    directory: string
    permission?: Permission.Ruleset
  }) {
    const result: Info = {
      id: SessionID.descending(input.id),
      slug: Slug.create(),
      version: Installation.VERSION,
      projectID: Instance.project.id,
      directory: input.directory,
      parentID: input.parentID,
      title: input.title ?? createDefaultTitle(!!input.parentID),
      permission: input.permission,
      time: {
        created: Date.now(),
        updated: Date.now(),
      },
    }
    try {
      await Database.transactionWithBusyRetry((db) => {
        db.insert(SessionTable).values(toRow(result)).run()
        Database.effect(() =>
          Bus.publishDetached(Event.Created, {
            info: result,
          }),
        )
      }, SESSION_CREATE_BUSY_RETRY)
    } catch (error) {
      if (!Database.isBusyError(error)) throw error
      throw new CreationBusyError(
        {
          message: `Session creation could not acquire the local database write lock after ${SESSION_CREATE_BUSY_RETRY.attempts} attempts. Wait for another AX Code process to finish writing, then retry.`,
        },
        { cause: error },
      )
    }
    const owner = Instance.current
    const created = createdInInstance.get(owner) ?? new Set<SessionID>()
    created.add(result.id)
    createdInInstance.set(owner, created)
    log.info("created", result)
    // Event.Created already fired in the transaction above — skip redundant Updated
    return result
  }

  export function plan(input: { slug: string; time: { created: number } }) {
    const base = Instance.project.vcs
      ? path.join(Instance.worktree, ".ax-code", "plans")
      : path.join(Global.Path.data, "plans")
    const filename = [input.time.created, input.slug].join("-") + ".md"
    const result = path.join(base, filename)
    const resolved = path.resolve(result)
    const resolvedBase = path.resolve(base)
    if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
      throw new Error(`Invalid plan slug: "${input.slug}" escapes plans directory`)
    }
    return result
  }

  export const get = fn(SessionID.zod, async (id) => {
    const row = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, id)).get())
    if (!row) throw new NotFoundError({ message: `Session not found: ${id}` })
    const next = parseRow(row)
    if (!next) throw new NotFoundError({ message: `Session not found: ${id}` })
    return next
  })

  function updateAndPublish(sessionID: SessionID, fields: Record<string, unknown>, global = false): Info {
    return Database.use((db) => {
      const row = db.update(SessionTable).set(fields).where(eq(SessionTable.id, sessionID)).returning().get()
      if (!row) throw new NotFoundError({ message: `Session not found: ${sessionID}` })
      const info = fromRow(row)
      Database.effect(() => {
        if (global) {
          GlobalBus.emit("event", {
            directory: info.directory,
            payload: { type: Event.Updated.type, properties: { info } },
          })
        } else {
          Bus.publishDetached(Event.Updated, { info })
        }
      })
      return info
    })
  }

  export function isCompatibleWithCurrentProject(info: Pick<Info, "projectID" | "directory">) {
    if (info.projectID !== Instance.project.id) return false
    if (Filesystem.overlaps(Instance.directory, info.directory)) return true
    if (Instance.worktree === "/") return false
    return (
      Filesystem.contains(Instance.worktree, Instance.directory) &&
      Filesystem.contains(Instance.worktree, info.directory)
    )
  }

  export const setTitle = fn(z.object({ sessionID: SessionID.zod, title: z.string().min(1) }), async (input) =>
    updateAndPublish(input.sessionID, { title: input.title }),
  )

  export const setDirectory = fn(
    z.object({ sessionID: SessionID.zod, directory: z.string().trim().min(1) }),
    async (input) => updateAndPublish(input.sessionID, { directory: input.directory, time_updated: Date.now() }),
  )

  export const setArchived = fn(
    z.object({ sessionID: SessionID.zod, time: z.number().int().min(0).nullable().optional() }),
    async (input) => {
      const info = updateAndPublish(input.sessionID, { time_archived: input.time, time_updated: Date.now() })
      // User lifecycle hooks (SessionEnd, reason "archive") — fires only when
      // archiving (time set), not when unarchiving (time null/undefined).
      if (input.time != null) {
        fireLifecycleHook("SessionEnd", input.sessionID, { sessionID: input.sessionID, reason: "archive" })
      }
      return info
    },
  )

  // Portfolio housekeeping must work for removed worktrees and historical project
  // identities. This metadata-only operation never boots a project or runs hooks.
  export const setArchivedGlobally = fn(
    z.object({ sessionID: SessionID.zod, time: z.number().int().min(0).nullable() }),
    async (input) => updateAndPublish(input.sessionID, { time_archived: input.time, time_updated: Date.now() }, true),
  )

  export const setMetadata = fn(
    z.object({ sessionID: SessionID.zod, metadata: SessionMetadata.Metadata }),
    async (input) =>
      updateAndPublish(input.sessionID, {
        metadata: SessionMetadata.validate(input.metadata),
        time_updated: Date.now(),
      }),
  )

  /**
   * ADR-226: pin a user message so its text survives compaction verbatim.
   * Re-pinning the same message replaces the stored copy; the pin list is
   * capped at PIN_MAX_COUNT with the oldest pins evicted first, and each
   * text is capped at PIN_MAX_CHARS at write time.
   */
  export const setPin = fn(
    z.object({ sessionID: SessionID.zod, messageID: MessageID.zod, text: z.string().trim().min(1) }),
    async (input) => {
      using _lock = await Lock.write(`session:pins:${input.sessionID}`)
      const session = await get(input.sessionID)
      const existing = session.pins ?? []
      const text = input.text.slice(0, PIN_MAX_CHARS)
      const next = [
        ...existing.filter((pin) => pin.messageID !== input.messageID),
        { messageID: input.messageID, text },
      ]
      const pins = next.slice(-PIN_MAX_COUNT)
      return updateAndPublish(input.sessionID, { pins })
    },
  )

  /** ADR-226: remove a pin by its source message id. No-op when unpinned. */
  export const removePin = fn(z.object({ sessionID: SessionID.zod, messageID: MessageID.zod }), async (input) => {
    using _lock = await Lock.write(`session:pins:${input.sessionID}`)
    const session = await get(input.sessionID)
    const existing = session.pins ?? []
    const pins = existing.filter((pin) => pin.messageID !== input.messageID)
    if (pins.length === existing.length) return session
    return updateAndPublish(input.sessionID, { pins })
  })

  /**
   * ADR-226: drop pins whose source message is no longer present (a revert of
   * the pinned message). Called after a revert so a reverted message's pin
   * disappears with it — matches the "vanish on revert of that message" rule.
   */
  export async function prunePins(sessionID: SessionID, presentMessageIDs: ReadonlySet<string>): Promise<Info> {
    using _lock = await Lock.write(`session:pins:${sessionID}`)
    const session = await get(sessionID)
    const existing = session.pins ?? []
    const pins = existing.filter((pin) => presentMessageIDs.has(pin.messageID))
    if (pins.length === existing.length) return session
    return updateAndPublish(sessionID, { pins })
  }

  export const setProductMetadata = fn(
    z.object({
      sessionID: SessionID.zod,
      namespace: SessionMetadata.Namespace,
      value: z.unknown().optional(),
    }),
    async (input) => {
      // Serialize the read-merge-write: two concurrent setProductMetadata
      // calls for different namespaces on the same session would otherwise
      // both read the same base metadata and the second write would clobber
      // the first namespace's update (lost update).
      using _lock = await Lock.write(`session:metadata:${input.sessionID}`)
      const session = await get(input.sessionID)
      const metadata = SessionMetadata.mergeNamespace(session.metadata, input.namespace, input.value)
      return updateAndPublish(input.sessionID, { metadata, time_updated: Date.now() })
    },
  )

  export const setPermission = fn(
    z.object({ sessionID: SessionID.zod, permission: Permission.Ruleset }),
    async (input) => updateAndPublish(input.sessionID, { permission: input.permission, time_updated: Date.now() }),
  )

  /** Persist the last generated recap (ADR-148). Deliberately does NOT touch
   *  `time_updated`: a display hint must not reorder the session list or look
   *  like user activity to other clients. */
  export const setLastRecap = fn(z.object({ sessionID: SessionID.zod, recap: LastRecap.nullable() }), async (input) =>
    updateAndPublish(input.sessionID, {
      last_recap: input.recap,
      // Omission invokes the ORM's $onUpdate timestamp. Preserve the column in
      // the same UPDATE so concurrent activity cannot be overwritten by a read.
      time_updated: sql`${SessionTable.time_updated}`,
    }),
  )

  export const setRevert = fn(
    z.object({ sessionID: SessionID.zod, revert: Info.shape.revert, summary: Info.shape.summary }),
    async (input) =>
      updateAndPublish(input.sessionID, {
        revert: input.revert ?? null,
        // A recap describes work the rollback may have undone; drop it so the
        // picker never advertises reverted work (ADR-148). It regenerates
        // after the next settled turn.
        last_recap: input.revert ? null : undefined,
        summary_additions: input.summary?.additions,
        summary_deletions: input.summary?.deletions,
        summary_files: input.summary?.files,
        summary_diffs: input.summary?.diffs,
        time_updated: Date.now(),
      }),
  )

  export const clearRevert = fn(SessionID.zod, async (sessionID) =>
    updateAndPublish(sessionID, { revert: null, time_updated: Date.now() }),
  )

  export const setSummary = fn(z.object({ sessionID: SessionID.zod, summary: Info.shape.summary }), async (input) =>
    updateAndPublish(input.sessionID, {
      summary_additions: input.summary?.additions,
      summary_deletions: input.summary?.deletions,
      summary_files: input.summary?.files,
      summary_diffs: input.summary?.diffs,
      time_updated: Date.now(),
    }),
  )

  export const diff = fn(SessionID.zod, async (sessionID) =>
    Storage.read<Snapshot.FileDiff[]>(["session_diff", sessionID]).catch((err) => {
      // NotFound is expected — sessions without recorded diffs return [].
      if (Storage.NotFoundError.isInstance(err)) return []
      // Any other error (corrupt JSON, I/O, permission) must propagate so
      // the caller can decide how to handle it. Do NOT overwrite the file
      // with [] — that permanently destroys recoverable diff history on
      // transient errors.
      log.error("session diff read failed", { sessionID, err })
      throw err
    }),
  )

  export const messages = fn(
    z.object({
      sessionID: SessionID.zod,
      limit: z.number().int().positive().optional(),
    }),
    async (input) => {
      const result = [] as MessageV2.WithParts[]
      for await (const msg of MessageV2.stream(input.sessionID)) {
        if (input.limit !== undefined && result.length >= input.limit) break
        result.push(msg)
      }
      result.reverse()
      return result
    },
  )

  export function* list(input?: {
    directory?: string
    roots?: boolean
    start?: number
    search?: string
    limit?: number
  }) {
    const parsed = z
      .object({
        directory: z.string().optional(),
        roots: z.boolean().optional(),
        start: z.number().int().min(0).optional(),
        search: z.string().optional(),
        limit: z.number().int().positive().optional(),
      })
      .parse(input ?? {})
    const project = Instance.project
    const conditions = [eq(SessionTable.project_id, project.id)]
    if (parsed.directory) {
      conditions.push(eq(SessionTable.directory, parsed.directory))
    }
    if (parsed.roots) {
      conditions.push(isNull(SessionTable.parent_id))
    }
    if (parsed.start !== undefined) {
      conditions.push(gte(SessionTable.time_updated, parsed.start))
    }
    if (parsed.search) {
      conditions.push(titleMatchesSearch(parsed.search))
    }

    const limit = parsed.limit ?? 100

    const rows = Database.use((db) =>
      db
        .select()
        .from(SessionTable)
        .where(and(...conditions))
        .orderBy(desc(SessionTable.time_updated))
        .limit(limit)
        .all(),
    )
    let skipped = 0
    for (const row of rows) {
      const next = parseRow(row)
      if (next) yield next
      else skipped++
    }
    lastSkippedCount = skipped
    if (skipped > 0) {
      log.warn("sessions skipped due to schema validation failure", { skipped })
    }
  }

  export function* listGlobal(input?: {
    directory?: string
    roots?: boolean
    start?: number
    cursor?: number
    /**
     * Session id tiebreaker for the cursor. The list is ordered by
     * (time_updated DESC, id DESC), so a cursor built from `cursor` alone
     * silently drops every session sharing the boundary timestamp. Passing
     * the last-seen id resumes strictly after it.
     */
    cursorID?: string
    search?: string
    limit?: number
    archived?: boolean
  }) {
    const parsed = z
      .object({
        directory: z.string().optional(),
        roots: z.boolean().optional(),
        start: z.number().int().min(0).optional(),
        cursor: z.number().int().min(0).optional(),
        cursorID: SessionID.zod.optional(),
        search: z.string().optional(),
        limit: z.number().int().positive().optional(),
        archived: z.boolean().optional(),
      })
      .parse(input ?? {})
    const conditions: SQL[] = []

    if (parsed.directory) {
      conditions.push(eq(SessionTable.directory, parsed.directory))
    }
    if (parsed.roots) {
      conditions.push(isNull(SessionTable.parent_id))
    }
    if (parsed.start !== undefined) {
      conditions.push(gte(SessionTable.time_updated, parsed.start))
    }
    if (parsed.cursor !== undefined) {
      // Match the (time_updated DESC, id DESC) ordering: rows strictly
      // before the cursor timestamp, plus rows at the same timestamp whose
      // id sorts before the cursor id (the tiebreaker). Without the second
      // arm, sessions sharing the boundary timestamp are skipped.
      conditions.push(
        parsed.cursorID !== undefined
          ? or(
              lt(SessionTable.time_updated, parsed.cursor),
              and(eq(SessionTable.time_updated, parsed.cursor), lt(SessionTable.id, parsed.cursorID)),
            )!
          : lt(SessionTable.time_updated, parsed.cursor),
      )
    }
    if (parsed.search) {
      conditions.push(titleMatchesSearch(parsed.search))
    }
    if (!parsed.archived) {
      conditions.push(isNull(SessionTable.time_archived))
    }

    const limit = parsed.limit ?? 100

    const rows = Database.use((db) => {
      const query =
        conditions.length > 0
          ? db
              .select()
              .from(SessionTable)
              .where(and(...conditions))
          : db.select().from(SessionTable)
      return query.orderBy(desc(SessionTable.time_updated), desc(SessionTable.id)).limit(limit).all()
    })

    const ids = uniqueItems(rows.map((row) => row.project_id))
    const projects = new Map<string, ProjectInfo>()

    if (ids.length > 0) {
      const items = Database.use((db) =>
        db
          .select({ id: ProjectTable.id, name: ProjectTable.name, worktree: ProjectTable.worktree })
          .from(ProjectTable)
          .where(inArray(ProjectTable.id, ids))
          .all(),
      )
      for (const item of items) {
        projects.set(item.id, {
          id: item.id,
          name: item.name ?? undefined,
          worktree: item.worktree,
        })
      }
    }

    let skipped = 0
    for (const row of rows) {
      const next = parseRow(row)
      if (!next) {
        skipped++
        continue
      }
      const project = projects.get(row.project_id) ?? null
      yield { ...next, project }
    }
    lastSkippedCount = skipped
    if (skipped > 0) {
      log.warn("sessions skipped due to schema validation failure", { skipped })
    }
  }

  export const children = fn(SessionID.zod, async (parentID) => {
    const project = Instance.project
    const rows = Database.use((db) =>
      db
        .select()
        .from(SessionTable)
        .where(and(eq(SessionTable.project_id, project.id), eq(SessionTable.parent_id, parentID)))
        .all(),
    )
    return rows.flatMap((row) => {
      const next = parseRow(row)
      return next ? [next] : []
    })
  })

  export const descendants = fn(SessionID.zod, async (parentID) => {
    const project = Instance.project
    const rows = Database.use((db) =>
      db
        .select()
        .from(SessionTable)
        .where(eq(SessionTable.project_id, project.id))
        .orderBy(SessionTable.time_created, SessionTable.id)
        .all(),
    )
    const byParent = new Map<SessionID, SessionRow[]>()
    for (const row of rows) {
      if (!row.parent_id) continue
      const list = byParent.get(row.parent_id)
      if (list) list.push(row)
      else byParent.set(row.parent_id, [row])
    }

    const result: Info[] = []
    const pending = [parentID]
    const seen = new Set<SessionID>(pending)
    for (let index = 0; index < pending.length; index++) {
      for (const row of byParent.get(pending[index]) ?? []) {
        if (seen.has(row.id)) continue
        seen.add(row.id)
        pending.push(row.id)
        const next = parseRow(row)
        if (next) result.push(next)
      }
    }
    return result
  })

  export type RemovalSession = Pick<Info, "id" | "projectID" | "metadata">
  export type RemovalGuard = (subtree: readonly RemovalSession[]) => boolean
  export const RemovalGuardError = NamedError.create("SessionRemovalGuardError", z.object({ sessionID: SessionID.zod }))

  export const ArchivedRemovalConflictError = NamedError.create(
    "ArchivedSessionRemovalConflictError",
    z.object({ sessionID: SessionID.zod }),
  )

  async function removeInternal(
    sessionID: SessionID,
    options: {
      updatedBefore?: number
      guard?: RemovalGuard
      archivedOnly?: boolean
      directory?: string
      global?: boolean
    } = {},
  ): Promise<number> {
    const session = await get(sessionID)
    // Collect descendants and delete them inside the same transaction to
    // avoid a TOCTOU window where a new child session created between
    // collection and deletion becomes an orphan.
    const allDescendants: Info[] = []
    const allDescendantIDs = new Set<SessionID>()
    const retainedDescendants: Info[] = []
    let protectedByRecentSession = false
    let rootMissing = false
    Database.transaction((db) => {
      const root = db
        .select()
        .from(SessionTable)
        .where(and(eq(SessionTable.id, sessionID), eq(SessionTable.project_id, session.projectID)))
        .get()
      if (!root) {
        rootMissing = true
        return
      }
      // Archived-history cleanup must not delete a restored root. Check the
      // live rows in the same transaction as deletion, including a
      // directory move that raced the route's historical-identity check.
      if (
        options.archivedOnly &&
        (root.time_archived == null ||
          (options.directory !== undefined && Filesystem.resolve(root.directory) !== options.directory))
      ) {
        throw new ArchivedRemovalConflictError({ sessionID })
      }
      if (options.updatedBefore !== undefined && root.time_updated >= options.updatedBefore) {
        protectedByRecentSession = true
        return
      }

      // Use raw rows so an unrecoverable descendant cannot disappear from the guard.
      const subtree: RemovalSession[] = [
        { id: root.id, projectID: root.project_id, metadata: root.metadata ?? undefined },
      ]
      const ids = [sessionID]
      while (ids.length > 0) {
        const parentID = ids.pop()!
        const rows = db
          .select()
          .from(SessionTable)
          .where(and(eq(SessionTable.project_id, session.projectID), eq(SessionTable.parent_id, parentID)))
          .all()
        for (const row of rows) {
          if (allDescendantIDs.has(row.id)) continue
          // `== null`, not falsiness: 0 is a valid archive time (see list()).
          if (options.archivedOnly && row.time_archived == null) {
            // Keep active children and their subtrees. Reparent in the same
            // transaction instead of letting an archived ancestor delete them.
            const retained = db
              .update(SessionTable)
              .set({ parent_id: null, time_updated: Date.now() })
              .where(eq(SessionTable.id, row.id))
              .returning()
              .get()
            const info = retained && parseRow(retained)
            if (info) retainedDescendants.push(info)
            continue
          }
          allDescendantIDs.add(row.id)
          subtree.push({ id: row.id, projectID: row.project_id, metadata: row.metadata ?? undefined })
          // Automatic retention must treat a recent descendant as protection
          // for its whole ancestor chain. Otherwise pruning an expired parent
          // calls the normal cascading remove path and deletes an active child.
          // This check shares the delete transaction, so a concurrent child
          // creation/update cannot slip into the tree after validation.
          if (options.updatedBefore !== undefined && row.time_updated >= options.updatedBefore) {
            protectedByRecentSession = true
            return
          }
          const next = parseRow(row)
          if (next) allDescendants.push(next)
          // Traverse by the raw branded row id even when schema recovery
          // cannot parse the row, so its descendants are not orphaned.
          ids.push(row.id)
        }
      }
      if (protectedByRecentSession) return
      // This synchronous guard and the deletes share the collection transaction.
      // Refusal throws before any registry, shard, cache or event mutation.
      if (options.guard && options.guard(subtree) !== true) throw new RemovalGuardError({ sessionID })
      for (const id of allDescendantIDs) {
        db.delete(SessionTable).where(eq(SessionTable.id, id)).run()
      }
      db.delete(SessionTable).where(eq(SessionTable.id, sessionID)).run()
    })
    if (protectedByRecentSession) return 0
    if (rootMissing) {
      // A concurrent remove() deleted the row between get() and this
      // transaction; that call already cascaded the subtree and published
      // events. Report "nothing removed" explicitly instead of masking the
      // race as retention protection.
      log.warn("session remove raced with concurrent delete", { sessionID })
      return 0
    }
    // Shard-side cascade (Slice 5): the registry FK cascade only covers the
    // global copies of message/part/todo/session_goal/event_log/task_queue.
    // Their `session_id` FKs were dropped in the shard (§5 of the plan), so
    // delete the shard copies explicitly. The traversal above filters every
    // descendant by session.projectID, so all deleted rows — including rows
    // parseRow could not recover — live in this project's shard. Pass the raw
    // ids so unrecoverable rows do not leak shard data. A failure here must
    // not abort the remaining cleanup: the registry delete is already
    // committed, and sweepOrphans reconciles leftover shard rows later.
    try {
      SessionShard.deleteSessions(session.projectID, [sessionID, ...allDescendantIDs])
    } catch (err) {
      log.warn("session shard cleanup failed", { sessionID, error: err })
    }
    // Cleanup ordering — every step before the final publish must finish
    // so subscribers can treat `session.deleted` as an "all resources
    // released" signal (BUG-013):
    //
    //   1. SessionPrompt.cancel — must complete BEFORE clearing
    //      in-process state. The prompt's blast-radius writes go through
    //      `BlastRadius.get` which lazily re-creates an entry on miss; if
    //      we cleared first and the dying prompt then logged one final
    //      tool call, we'd leak a fresh State. Awaiting cancel guarantees
    //      no further writes can land on a cleared map.
    //   2. Drop in-process per-session caches — `SelfCorrection`,
    //      `BlastRadius`, `SessionStatus` (BUG-001 / BUG-002).
    //      `SessionStatus.clear` is used instead of `set(..., idle)` so
    //      we don't fire spurious `session.status` / `session.idle`
    //      events for a session that's being destroyed, not transitioning
    //      idle.
    //   3. Publish `session.deleted` directly via `Bus.publishDetached`
    //      (not `Database.effect`) — we're outside the transaction
    //      context anyway, so `Database.effect` would fall through to
    //      immediate execution; calling Bus directly is clearer.
    const items = [...allDescendants, session]
    const ownersBySession = new Map<string, Array<{ directory: string; context: typeof Instance.current }>>()
    const inOwningContexts = async (info: Info, fn: () => unknown) => {
      if (!options.global) {
        await fn()
        return
      }
      let owners = ownersBySession.get(info.id)
      if (!owners) {
        const candidates: Array<{ directory: string; context: typeof Instance.current; knownOwner: boolean }> = []
        for (const directory of Instance.list()) {
          await Instance.withExisting(directory, () => {
            if (Instance.project.id !== info.projectID) return
            candidates.push({
              directory,
              context: Instance.current,
              knownOwner:
                Instance.directory === Filesystem.resolve(info.directory) ||
                createdInInstance.get(Instance.current)?.has(info.id) === true ||
                SessionPrompt.isRunning(info.id),
            })
          })
        }
        owners = candidates.filter((candidate) => candidate.knownOwner)
        // Historical paths can move while the creating instance remains live.
        // Unknown checkout ownership uses only the authoritative global event.
        ownersBySession.set(info.id, owners)
      }
      for (const owner of owners) {
        await Instance.withExisting(owner.directory, async () => {
          if (Instance.current === owner.context) await fn()
        })
      }
    }
    for (const item of items) {
      const cancel = () =>
        (options.global ? SessionPrompt.cancel(item.id, { silent: true }) : SessionPrompt.cancel(item.id)).catch((e) =>
          log.warn("session cancel failed", { sessionID: item.id, error: e }),
        )
      await inOwningContexts(item, cancel)
    }
    for (const item of items) {
      // These registries are process-owned, not Instance.state. They must be
      // cleared even when the recorded directory has no cached runtime.
      SelfCorrection.reset(item.id)
      BlastRadius.reset(item.id)
      await inOwningContexts(item, () => {
        SessionStatus.clear(item.id)
        createdInInstance.get(Instance.current)?.delete(item.id)
      })
      await BackgroundShell.killForSession(item.id).catch((e) =>
        log.warn("background shell cleanup failed", { sessionID: item.id, error: e }),
      )
      BackgroundNotification.forgetSession(item.id)
      // Drop the out-of-band session_diff blob written by revert/summary.
      // CASCADE only covers DB rows, so without this every session that ever
      // recorded a diff would leak its file on delete.
      await Storage.remove(["session_diff", item.id]).catch((e) =>
        log.warn("session_diff cleanup failed", { sessionID: item.id, error: e }),
      )
    }
    const publishLifecycle = async (event: typeof Event.Deleted | typeof Event.Updated, info: Info) => {
      if (options.global) {
        await inOwningContexts(info, () => Bus.publishDetached(event, { info }, { localOnly: true }))
        GlobalBus.emit("event", { directory: info.directory, payload: { type: event.type, properties: { info } } })
      } else {
        Bus.publishDetached(event, { info })
      }
    }
    for (const desc of allDescendants) {
      await publishLifecycle(Event.Deleted, desc)
      // Per-session derived state (token ledger, revision counter) dies with
      // the session (ADR-139 D2); it is keyed by content, never persisted.
      TokenLedger.disposeSession(desc.id)
    }
    await publishLifecycle(Event.Deleted, session)
    TokenLedger.disposeSession(sessionID)
    for (const info of retainedDescendants) {
      await publishLifecycle(Event.Updated, info)
    }
    // User lifecycle hooks (SessionEnd, reason "remove") — observation-only,
    // fire-and-forget; fired once for the removed session after deletion.
    if (!options.global) fireLifecycleHook("SessionEnd", sessionID, { sessionID, reason: "remove" })
    return allDescendantIDs.size + 1
  }

  export async function remove(sessionID: SessionID, guard?: RemovalGuard): Promise<void> {
    await removeInternal(SessionID.zod.parse(sessionID), { guard })
  }

  /** Stored-history maintenance never boots a retired project or runs its lifecycle hooks. */
  export async function removeArchivedGlobally(sessionID: SessionID): Promise<void> {
    const session = await get(SessionID.zod.parse(sessionID))
    await removeInternal(session.id, {
      archivedOnly: true,
      directory: Filesystem.resolve(session.directory),
      global: true,
    })
  }

  /**
   * Prune sessions older than `ttlDays`. Returns the count of pruned
   * sessions. Uses `time_updated` (not `time_created`) so active
   * sessions are never pruned regardless of age.
   */
  export function validatePruneTtlDays(ttlDays: unknown): number {
    if (typeof ttlDays !== "number" || !Number.isInteger(ttlDays) || ttlDays < 1) {
      throw new Error("Session prune ttlDays must be a positive integer")
    }
    return ttlDays
  }

  export async function pruneExpired(ttlDays: number): Promise<number> {
    ttlDays = validatePruneTtlDays(ttlDays)
    const cutoff = Date.now() - ttlDays * 24 * 60 * 60 * 1000
    const project = Instance.project
    const rows = Database.use((db) =>
      db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(and(eq(SessionTable.project_id, project.id), lt(SessionTable.time_updated, cutoff)))
        .all(),
    )
    let pruned = 0
    for (const row of rows) {
      try {
        pruned += await removeInternal(row.id as SessionID, { updatedBefore: cutoff })
      } catch (err) {
        // An expired descendant may already have been removed by an earlier
        // cascading parent deletion in this pass.
        if (!NotFoundError.isInstance(err)) log.warn("prune remove failed", { id: row.id, err })
      }
    }
    if (pruned > 0) log.info("session prune completed", { pruned, ttlDays })
    return pruned
  }

  // Synchronous, transaction-safe writer. `updateMessage` is async, so calling
  // it (even via `.force`) inside a synchronous `store.transaction` callback
  // discards the returned promise: a failed row write rejects in the background
  // while the transaction still commits. Callers that already hold a write
  // transaction use this so a failure throws and rolls the batch back.
  export function updateMessageSync(msg: MessageV2.Info): MessageV2.Info {
    const execution = SessionExecutionContext.stamp(msg.sessionID)
    const time_updated = Date.now()
    const store = SessionShard.storeFor(msg.sessionID, { write: true })
    let updated = msg
    store.transaction((db) => {
      updated = MessageWrite.message(db, updated, time_updated, execution)
      store.effect(() =>
        Bus.publishDetached(MessageV2.Event.Updated, {
          info: updated,
        }),
      )
    })
    return updated
  }

  export const updateMessage = fn(MessageV2.Info, async (msg) => updateMessageSync(msg))

  export const removeMessage = fn(
    z.object({
      sessionID: SessionID.zod,
      messageID: MessageID.zod,
    }),
    async (input) => {
      SessionExecutionContext.assertWritable()
      const store = SessionShard.storeFor(input.sessionID, { write: true })
      // One transaction: the registry schema cascades parts from the message
      // row, but the shard "part" table carries no foreign key, so delete them
      // explicitly in both modes and never leave a half-deleted message behind.
      store.transaction((db) => {
        db.delete(PartTable)
          .where(and(eq(PartTable.message_id, input.messageID), eq(PartTable.session_id, input.sessionID)))
          .run()
        db.delete(MessageTable)
          .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
          .run()
        store.effect(() =>
          Bus.publishDetached(MessageV2.Event.Removed, {
            sessionID: input.sessionID,
            messageID: input.messageID,
          }),
        )
      })
      return input.messageID
    },
  )

  export const removePart = fn(
    z.object({
      sessionID: SessionID.zod,
      messageID: MessageID.zod,
      partID: PartID.zod,
    }),
    async (input) => {
      SessionExecutionContext.assertWritable()
      const store = SessionShard.storeFor(input.sessionID, { write: true })
      store.use((db) => {
        db.delete(PartTable)
          .where(
            and(
              eq(PartTable.id, input.partID),
              eq(PartTable.session_id, input.sessionID),
              eq(PartTable.message_id, input.messageID),
            ),
          )
          .run()
        store.effect(() =>
          Bus.publishDetached(MessageV2.Event.PartRemoved, {
            sessionID: input.sessionID,
            messageID: input.messageID,
            partID: input.partID,
          }),
        )
      })
      return input.partID
    },
  )

  const UpdatePartInput = MessageV2.Part

  // See `updateMessageSync`: callers inside an open synchronous transaction use
  // this sync form so a write failure throws and rolls the transaction back
  // instead of rejecting in the background.
  // `publish: false` stores the part without announcing it. SessionProcessor
  // makes a finished text or reasoning part durable ahead of the final
  // transaction, which writes it again and announces it once, after every
  // delta of that part has been delivered.
  export function updatePartSync(part: MessageV2.Part, options?: { publish?: boolean }): MessageV2.Part {
    SessionExecutionContext.assertWritable()
    const time = Date.now()
    const store = SessionShard.storeFor(part.sessionID, { write: true })
    store.use((db) => {
      MessageWrite.parts(db, [part], time, Date.now())
      if (options?.publish === false) return
      store.effect(() =>
        Bus.publishDetached(MessageV2.Event.PartUpdated, {
          part: { ...part },
        }),
      )
    })
    return part
  }

  export const updatePart = fn(UpdatePartInput, async (part) => updatePartSync(part))

  export const WriteScopeError = MessageWrite.ScopeError

  function validatePartScope(parts: MessageV2.Part[], sessionID: SessionID, messageID?: MessageID) {
    for (const part of parts) {
      if (part.sessionID !== sessionID) {
        throw new WriteScopeError({ message: `Part ${part.id} must belong to session ${sessionID}` })
      }
      if (messageID !== undefined && part.messageID !== messageID) {
        throw new WriteScopeError({ message: `Part ${part.id} must belong to message ${messageID}` })
      }
    }
  }

  // Batch variant of updatePart: one transaction per chunk instead of one DB
  // round-trip per part. Chunked so a single transaction never holds the write
  // lock for an unbounded number of rows — inserts are idempotent via
  // onConflictDoUpdate, so splitting the batch into separate commits is safe.
  export async function updateParts(parts: MessageV2.Part[]) {
    SessionExecutionContext.assertWritable()
    if (parts.length === 0) return parts
    // Validate the entire array before routing or committing its first chunk.
    validatePartScope(parts, parts[0].sessionID)
    const time = Date.now()
    const PARTS_BATCH_SIZE = 500
    // All parts in a batch belong to one session.
    const store = SessionShard.storeFor(parts[0].sessionID, { write: true })
    for (let i = 0; i < parts.length; i += PARTS_BATCH_SIZE) {
      const batch = parts.slice(i, i + PARTS_BATCH_SIZE)
      store.transaction((db) => {
        MessageWrite.parts(db, batch, time, Date.now())
        store.effect(() => {
          for (const part of batch) {
            Bus.publishDetached(MessageV2.Event.PartUpdated, { part: { ...part } })
          }
        })
      })
    }
    return parts
  }

  // Pruning owns bounded batches; each call reads and marks one atomic batch.
  export async function compactToolParts(
    sessionID: SessionID,
    parts: MessageV2.ToolPart[],
    timestamp: number,
  ): Promise<number> {
    SessionExecutionContext.assertWritable()
    if (parts.length === 0) return 0
    validatePartScope(parts, sessionID)
    const store = SessionShard.storeFor(sessionID, { write: true })
    return store.transaction((db) => {
      const updated = MessageWrite.compactToolParts(db, parts, timestamp)
      store.effect(() => {
        for (const part of updated) Bus.publishDetached(MessageV2.Event.PartUpdated, { part })
      })
      return updated.length
    })
  }

  export async function updateMessageWithParts(
    info: MessageV2.Info,
    parts: MessageV2.Part[],
    admission?: { beforeCommit?(): void; afterCommit(): void },
  ) {
    const execution = SessionExecutionContext.stamp(info.sessionID)
    validatePartScope(parts, info.sessionID, info.id)
    const messageTimeUpdated = Date.now()
    const partTime = Date.now()
    const store = SessionShard.storeFor(info.sessionID, { write: true })
    store.transaction((db) => {
      admission?.beforeCommit?.()
      info = MessageWrite.message(db, info, messageTimeUpdated, execution)
      MessageWrite.parts(db, parts, partTime, Date.now())
    })

    admission?.afterCommit()
    await Bus.publish(MessageV2.Event.Updated, { info })
    for (const part of parts) {
      await Bus.publish(MessageV2.Event.PartUpdated, { part })
    }
    return { info, parts }
  }

  export const updatePartDelta = fn(
    z.object({
      sessionID: SessionID.zod,
      messageID: MessageID.zod,
      partID: PartID.zod,
      field: z.string(),
      delta: z.string().max(100_000),
      // Accumulated text length before this delta; lets consumers reconcile
      // against full part snapshots. Optional for backward compatibility.
      offset: z.number().optional(),
    }),
    async (input) => {
      SessionExecutionContext.assertWritable()
      const store = SessionShard.storeFor(input.sessionID)
      const part = store.use((db) =>
        db
          .select({ id: PartTable.id })
          .from(PartTable)
          .where(
            and(
              eq(PartTable.id, input.partID),
              eq(PartTable.session_id, input.sessionID),
              eq(PartTable.message_id, input.messageID),
            ),
          )
          .get(),
      )
      if (!part) throw new NotFoundError({ message: `Part not found: ${input.partID}` })
      Bus.publishDetached(MessageV2.Event.PartDelta, input)
    },
  )

  export const getUsage = fn(
    z.object({
      model: z.custom<Provider.Model>(),
      usage: z.custom<LanguageModelV2Usage>(),
      metadata: z.custom<ProviderMetadata>().optional(),
    }),
    (input) => {
      const safe = (value: unknown): number => {
        if (typeof value === "number" && Number.isFinite(value)) return value
        if (value && typeof value === "object" && "total" in value) return safe((value as { total: unknown }).total)
        return 0
      }
      const usage = input.usage as Record<string, unknown>
      const asRecord = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === "object" ? (value as Record<string, unknown>) : undefined
      // The AI SDK (v6) normalizes usage to `{ inputTokens: number, inputTokenDetails: {...} }`,
      // while the raw provider spec nests the breakdown inside `inputTokens` itself.
      // Read whichever shape is present so both normalize the same way.
      const inputTokenDetails = asRecord(usage.inputTokenDetails) ?? asRecord(usage.inputTokens)
      const outputTokenDetails = asRecord(usage.outputTokenDetails) ?? asRecord(usage.outputTokens)
      const inputTokens = safe(usage.inputTokens ?? 0)
      const outputTokens = safe(usage.outputTokens ?? 0)
      const reasoningTokens = safe(
        usage.reasoningTokens ?? outputTokenDetails?.["reasoningTokens"] ?? outputTokenDetails?.["reasoning"] ?? 0,
      )

      const cacheReadInputTokens = safe(
        usage.cachedInputTokens ?? inputTokenDetails?.["cacheReadTokens"] ?? inputTokenDetails?.["cacheRead"] ?? 0,
      )

      const anthropicMeta = (input.metadata as Record<string, unknown>)?.["anthropic"] as
        | Record<string, number>
        | undefined
      const veniceMeta = (input.metadata as Record<string, unknown> | undefined)?.["venice"]
      const veniceUsage =
        veniceMeta && typeof veniceMeta === "object" && "usage" in veniceMeta
          ? (veniceMeta.usage as Record<string, unknown> | undefined)
          : undefined
      const cacheWriteInputTokens = safe(
        (anthropicMeta?.["cacheCreationInputTokens"] ??
          veniceUsage?.["cacheCreationInputTokens"] ??
          inputTokenDetails?.["cacheWriteTokens"] ??
          inputTokenDetails?.["cacheWrite"] ??
          0) as number,
      )

      // When the usage carries a structured breakdown, `inputTokens` is the TOTAL
      // prompt size including cached tokens (both the AI SDK v6 normalization and
      // the provider spec promise this), so cache is subtracted to get the NET
      // input the rest of the pipeline (token ledger, compaction) expects. A bare
      // legacy number with no breakdown keeps the historical per-provider rule:
      // Anthropic reported net input and a cache-excluding total.
      const structuredDetails = inputTokenDetails !== undefined
      const adjustedInputTokens =
        structuredDetails || !anthropicMeta
          ? Math.max(0, safe(inputTokens - cacheReadInputTokens - cacheWriteInputTokens))
          : safe(inputTokens)

      // Structured SDK/provider output totals include reasoning. Store only
      // the remaining completion tokens in output so consumers can sum the
      // disjoint components without counting reasoning twice. Flat legacy
      // usage retains its historical separate output/reasoning semantics.
      const adjustedOutputTokens = outputTokenDetails ? Math.max(0, outputTokens - reasoningTokens) : outputTokens

      const rawTotal = structuredDetails
        ? usage.totalTokens
        : anthropicMeta
          ? safe(usage.totalTokens ?? 0) + cacheReadInputTokens + cacheWriteInputTokens
          : usage.totalTokens
      const reportedTotal = rawTotal != null ? safe(rawTotal) : undefined
      const componentTotal =
        adjustedInputTokens + adjustedOutputTokens + reasoningTokens + cacheReadInputTokens + cacheWriteInputTokens
      const total = Math.max(reportedTotal ?? 0, componentTotal)

      const tokens = {
        ...(usageScope(input.usage) === "run" || isCliUsageModel(input.model)
          ? { scope: "run" as const, context: usageContext(input.usage) }
          : {}),
        total,
        input: adjustedInputTokens,
        output: adjustedOutputTokens,
        reasoning: reasoningTokens,
        cache: {
          write: cacheWriteInputTokens,
          read: cacheReadInputTokens,
        },
      }

      return { tokens, source: usageSource(input.usage) }
    },
  )

  export class BusyError extends Error {
    constructor(public readonly sessionID: string) {
      super(`Session ${sessionID} is busy`)
    }
  }

  export const initialize = fn(
    z.object({
      sessionID: SessionID.zod,
      modelID: ModelID.zod,
      providerID: ProviderID.zod,
      messageID: MessageID.zod,
    }),
    async (input) => {
      await SessionPrompt.command({
        sessionID: input.sessionID,
        messageID: input.messageID,
        model: providerModelKey(input),
        command: Command.Default.INIT,
        arguments: "",
      })
    },
  )
}
