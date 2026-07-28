import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { afterEach, describe, expect, test } from "bun:test"
import {
  assertTrustedPluginSpec,
  loadTrustedPluginAllowlist,
  TrustedPluginPolicyError,
  trustedPluginPolicyEnabled,
} from "@opencode-ai/core/local-runtime-policy"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const created = await fs.mkdtemp(path.join(os.tmpdir(), "opencode-local-policy-"))
  const root = await fs.realpath(created)
  roots.push(root)
  const allowed = path.join(root, "allowed.ts")
  const blocked = path.join(root, "blocked.ts")
  const directory = path.join(root, "directory")
  await Promise.all([
    fs.writeFile(allowed, "export default {}\n"),
    fs.writeFile(blocked, "export default {}\n"),
    fs.mkdir(directory),
  ])
  return { root, allowed, blocked, directory }
}

async function expectPolicyError(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(TrustedPluginPolicyError)
    return
  }
  throw new Error("Expected trusted plugin policy validation to fail")
}

describe("trusted local plugin policy", () => {
  test("is opt-in and accepts an exact JSON list of canonical regular files", async () => {
    const { allowed } = await fixture()

    expect(trustedPluginPolicyEnabled({})).toBe(false)
    expect(trustedPluginPolicyEnabled({ OPENCODE_TRUSTED_PLUGIN_PATHS: "[]" })).toBe(true)
    expect(await loadTrustedPluginAllowlist(undefined)).toBeNull()
    expect(await loadTrustedPluginAllowlist("[]")).toEqual(new Set())
    expect(await loadTrustedPluginAllowlist(JSON.stringify([allowed]))).toEqual(new Set([allowed]))
  })

  test.each([
    ["malformed JSON", "{"],
    ["non-array JSON", "{}"],
    ["non-string entry", "[1]"],
    ["relative path", '["./plugin.ts"]'],
  ])("rejects %s", async (_name, raw) => {
    await expectPolicyError(loadTrustedPluginAllowlist(raw))
  })

  test("rejects duplicates, missing paths, directories, and symbolic links", async () => {
    const { allowed, blocked, directory, root } = await fixture()
    const symlink = path.join(root, "plugin-link.ts")
    const linkedParent = path.join(root, "linked-parent")
    const realParent = path.join(root, "real-parent")
    await fs.symlink(blocked, symlink)
    await fs.mkdir(realParent)
    await fs.writeFile(path.join(realParent, "nested.ts"), "export default {}\n")
    await fs.symlink(realParent, linkedParent)

    for (const raw of [
      JSON.stringify([allowed, allowed]),
      JSON.stringify([path.join(root, "missing.ts")]),
      JSON.stringify([directory]),
      JSON.stringify([symlink]),
      JSON.stringify([path.join(linkedParent, "nested.ts")]),
    ]) {
      await expectPolicyError(loadTrustedPluginAllowlist(raw))
    }
  })

  test("allows only the exact absolute file path or equivalent file URL", async () => {
    const { allowed, blocked, directory, root } = await fixture()
    const symlink = path.join(root, "plugin-link.ts")
    await fs.symlink(blocked, symlink)
    const allowlist = await loadTrustedPluginAllowlist(JSON.stringify([allowed]))

    expect(await assertTrustedPluginSpec(allowed, allowlist)).toBe(allowed)
    expect(await assertTrustedPluginSpec(pathToFileURL(allowed).href, allowlist)).toBe(allowed)

    for (const spec of [
      blocked,
      directory,
      symlink,
      "./allowed.ts",
      "example-plugin@latest",
      "https://example.com/plugin.ts",
      `${pathToFileURL(allowed).href}?version=1`,
    ]) {
      await expectPolicyError(assertTrustedPluginSpec(spec, allowlist))
    }
  })
})
