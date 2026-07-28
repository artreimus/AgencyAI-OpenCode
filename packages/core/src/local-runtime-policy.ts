import fs from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const TRUSTED_PLUGIN_PATHS_ENV = "OPENCODE_TRUSTED_PLUGIN_PATHS"

export type TrustedPluginAllowlist = ReadonlySet<string> | null

export class TrustedPluginPolicyError extends Error {
  readonly code = "OPENCODE_TRUSTED_PLUGIN_POLICY"

  constructor(message: string) {
    super(message)
    this.name = "TrustedPluginPolicyError"
  }
}

function policyError(message: string, cause?: unknown) {
  return new TrustedPluginPolicyError(
    cause instanceof Error && cause.message ? `${message}: ${cause.message}` : message,
  )
}

function samePath(left: string, right: string) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right
}

async function canonicalRegularFile(input: string, label: string) {
  if (!input || input !== input.trim()) {
    throw policyError(`${label} must be a non-empty path without surrounding whitespace`)
  }
  if (!path.isAbsolute(input)) {
    throw policyError(`${label} must be an absolute filesystem path`)
  }

  const resolved = path.resolve(input)
  if (!samePath(input, resolved)) {
    throw policyError(`${label} must be a normalized absolute filesystem path`)
  }

  let stat
  try {
    stat = await fs.lstat(resolved)
  } catch (error) {
    throw policyError(`${label} must identify an existing regular file`, error)
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw policyError(`${label} must identify a regular non-symlink file`)
  }

  let real
  try {
    real = await fs.realpath(resolved)
  } catch (error) {
    throw policyError(`${label} could not be resolved`, error)
  }
  if (!samePath(real, resolved)) {
    throw policyError(`${label} must not traverse a symbolic link`)
  }
  return real
}

function pluginSpecPath(spec: string) {
  if (!spec || spec !== spec.trim()) {
    throw policyError("Plugin spec must be a non-empty path without surrounding whitespace")
  }
  if (path.isAbsolute(spec)) return spec
  if (!spec.startsWith("file:")) {
    throw policyError("Plugin spec must be an absolute path or file URL")
  }

  let url
  try {
    url = new URL(spec)
  } catch (error) {
    throw policyError("Plugin file URL is invalid", error)
  }
  if (url.protocol !== "file:" || url.username || url.password || url.hostname || url.search || url.hash) {
    throw policyError("Plugin file URL must not include authority, credentials, query, or fragment")
  }
  try {
    return fileURLToPath(url)
  } catch (error) {
    throw policyError("Plugin file URL could not be converted to a local path", error)
  }
}

export function trustedPluginPolicyEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env[TRUSTED_PLUGIN_PATHS_ENV] !== undefined
}

export async function loadTrustedPluginAllowlist(
  raw: string | undefined = process.env[TRUSTED_PLUGIN_PATHS_ENV],
): Promise<TrustedPluginAllowlist> {
  if (raw === undefined) return null

  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error) {
    throw policyError(`${TRUSTED_PLUGIN_PATHS_ENV} must be a JSON array of absolute file paths`, error)
  }
  if (!Array.isArray(value)) {
    throw policyError(`${TRUSTED_PLUGIN_PATHS_ENV} must be a JSON array of absolute file paths`)
  }

  const allowlist = new Set<string>()
  for (let index = 0; index < value.length; index++) {
    const item = value[index]
    if (typeof item !== "string") {
      throw policyError(`${TRUSTED_PLUGIN_PATHS_ENV}[${index}] must be an absolute file path`)
    }
    const file = await canonicalRegularFile(item, `${TRUSTED_PLUGIN_PATHS_ENV}[${index}]`)
    if (allowlist.has(file)) {
      throw policyError(`${TRUSTED_PLUGIN_PATHS_ENV} must not contain duplicate paths`)
    }
    allowlist.add(file)
  }
  return allowlist
}

export async function assertTrustedPluginSpec(spec: string, allowlist: TrustedPluginAllowlist) {
  if (allowlist === null) return undefined
  const file = await canonicalRegularFile(pluginSpecPath(spec), "Plugin spec")
  if (!allowlist.has(file)) {
    throw policyError(`Plugin path is not present in ${TRUSTED_PLUGIN_PATHS_ENV}`)
  }
  return file
}
