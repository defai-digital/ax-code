import os from "os"
import z from "zod"
import { Process } from "@/util/process"
import { toErrorMessage } from "@/util/error-message"
import {
  AX_ENGINE_ERROR,
  AX_ENGINE_MIN_MACOS_MAJOR,
  AX_ENGINE_MIN_MEMORY_BYTES,
  AX_ENGINE_RECOMMENDED_MEMORY_BYTES,
} from "./constants"

export const AxEngineChipGeneration = z.enum(["unknown", "m1", "m2", "m3", "m4", "m5-or-newer"])
export type AxEngineChipGeneration = z.infer<typeof AxEngineChipGeneration>

export const AxEnginePlatformEligibility = z.object({
  supported: z.boolean(),
  platform: z.string(),
  arch: z.string(),
  macosVersion: z.string().optional(),
  macosMajor: z.number().optional(),
  chip: z.string().optional(),
  chipGeneration: AxEngineChipGeneration.default("unknown"),
  memoryBytes: z.number().optional(),
  blockers: z.array(z.string()).default([]),
  warnings: z.array(z.string()).default([]),
})
export type AxEnginePlatformEligibility = z.infer<typeof AxEnginePlatformEligibility>

export type AxEnginePlatformProbeInput = {
  platform?: string
  arch?: string
  macosVersion?: string
  chip?: string
  memoryBytes?: number
}

export function parseMacosMajor(version: string | undefined) {
  if (!version) return undefined
  const match = version.match(/^(\d+)(?:\.\d+)*$/)
  if (!match) return undefined
  const major = Number(match[1])
  return Number.isFinite(major) ? major : undefined
}

export function parseChipGeneration(chip: string | undefined): AxEngineChipGeneration {
  const normalized = (chip ?? "").toLowerCase()
  if (/\bm1\b/.test(normalized)) return "m1"
  if (/\bm2\b/.test(normalized)) return "m2"
  if (/\bm3\b/.test(normalized)) return "m3"
  if (/\bm4\b/.test(normalized)) return "m4"
  if (/\bm([5-9]|\d{2,})\b/.test(normalized)) return "m5-or-newer"
  return "unknown"
}

function chipSupported(generation: AxEngineChipGeneration) {
  return generation === "m2" || generation === "m3" || generation === "m4" || generation === "m5-or-newer"
}

export function evaluatePlatformEligibility(input: AxEnginePlatformProbeInput): AxEnginePlatformEligibility {
  const platform = input.platform ?? process.platform
  const arch = input.arch ?? process.arch
  const macosMajor = parseMacosMajor(input.macosVersion)
  const chipGeneration = parseChipGeneration(input.chip)
  const blockers: string[] = []
  const warnings: string[] = []

  if (platform !== "darwin") blockers.push(`${AX_ENGINE_ERROR.UnsupportedPlatform}: ax-engine provider requires macOS`)
  if (arch !== "arm64") blockers.push(`${AX_ENGINE_ERROR.UnsupportedArch}: ax-engine provider requires arm64`)

  if (platform === "darwin") {
    if (macosMajor === undefined) {
      blockers.push(`${AX_ENGINE_ERROR.UnsupportedMacos}: unable to determine macOS version`)
    } else if (macosMajor < AX_ENGINE_MIN_MACOS_MAJOR) {
      blockers.push(`${AX_ENGINE_ERROR.UnsupportedMacos}: macOS ${AX_ENGINE_MIN_MACOS_MAJOR} or later is required`)
    }

    if (!chipSupported(chipGeneration)) {
      blockers.push(`${AX_ENGINE_ERROR.UnsupportedChip}: Apple Silicon M2 or later is required`)
    }
  }

  if (input.memoryBytes === undefined) {
    warnings.push(`${AX_ENGINE_ERROR.InsufficientMemory}: unable to determine system memory`)
  } else if (input.memoryBytes < AX_ENGINE_MIN_MEMORY_BYTES) {
    blockers.push(`${AX_ENGINE_ERROR.InsufficientMemory}: 32 GB unified memory or more is required`)
  } else if (input.memoryBytes < AX_ENGINE_RECOMMENDED_MEMORY_BYTES) {
    warnings.push(
      `${AX_ENGINE_ERROR.InsufficientMemory}: less than 32 GB unified memory; the smallest managed local model needs 32 GB or more`,
    )
  }

  return {
    supported: blockers.length === 0,
    platform,
    arch,
    macosVersion: input.macosVersion,
    macosMajor,
    chip: input.chip,
    chipGeneration,
    memoryBytes: input.memoryBytes,
    blockers,
    warnings,
  }
}

async function probeText(cmd: string[]) {
  return Process.text(cmd, { timeout: 1500, nothrow: true })
    .then((out) => (out.code === 0 ? out.text.trim() : undefined))
    .catch(() => undefined)
}

async function probeSystemProfilerChip() {
  const text = await Process.text(["system_profiler", "SPHardwareDataType"], { timeout: 5000, nothrow: true })
    .then((out) => (out.code === 0 ? out.text : undefined))
    .catch(() => undefined)
  return text?.match(/^\s*Chip:\s*(.+?)\s*$/m)?.[1]
}

type PlatformProbe = { macosVersion: string | undefined; chip: string | undefined }

// sw_vers and sysctl are subprocesses (~7 ms) that every provider-state init
// awaits, yet their answers cannot change while the process runs. The probe
// promise is shared so repeated and concurrent callers spawn the pair once.
let platformProbe: Promise<PlatformProbe> | undefined

async function probePlatformUncached(): Promise<PlatformProbe> {
  if (process.platform !== "darwin") return { macosVersion: undefined, chip: undefined }
  const [macosVersion, chip] = await Promise.all([
    probeText(["sw_vers", "-productVersion"]),
    probeText(["sysctl", "-n", "machdep.cpu.brand_string"]).then((value) => value || probeSystemProfilerChip()),
  ])
  return { macosVersion, chip }
}

function probePlatform(): Promise<PlatformProbe> {
  if (platformProbe) return platformProbe
  // The probes swallow timeouts and spawn failures and resolve with undefined
  // fields, so only a complete answer is kept: a probe that timed out under
  // startup load must not mark the host unsupported for the whole process.
  const pending: Promise<PlatformProbe> = probePlatformUncached().then(
    (result) => {
      const incomplete = process.platform === "darwin" && (!result.macosVersion || !result.chip)
      if (incomplete && platformProbe === pending) platformProbe = undefined
      return result
    },
    (error: unknown) => {
      if (platformProbe === pending) platformProbe = undefined
      throw error
    },
  )
  platformProbe = pending
  return pending
}

/** Test-only: forget the memoized platform probe so the next check spawns again. */
export function resetPlatformProbeCacheForTests(): void {
  platformProbe = undefined
}

export async function getPlatformEligibility(): Promise<AxEnginePlatformEligibility> {
  const platform = process.platform
  const arch = process.arch
  const { macosVersion, chip } = await probePlatform()

  try {
    return evaluatePlatformEligibility({
      platform,
      arch,
      macosVersion,
      chip,
      memoryBytes: os.totalmem(),
    })
  } catch (error) {
    return {
      supported: false,
      platform,
      arch,
      macosVersion,
      chip,
      chipGeneration: "unknown",
      memoryBytes: os.totalmem(),
      blockers: [`${AX_ENGINE_ERROR.UnsupportedPlatform}: ${toErrorMessage(error)}`],
      warnings: [],
    }
  }
}

export function isPlausiblySupportedHost() {
  return process.platform === "darwin" && process.arch === "arm64"
}

export async function isSupportedHost() {
  return (await getPlatformEligibility()).supported
}

export async function requirePlatformEligibility() {
  const eligibility = await getPlatformEligibility()
  if (!eligibility.supported) {
    throw new Error(eligibility.blockers.join("; ") || "ax-engine provider is not supported on this host")
  }
  return eligibility
}
