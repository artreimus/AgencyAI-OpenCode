import { createHash } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "bun:test"
import {
  ARCHIVE,
  EXPECTED_RUNTIME_ENVIRONMENT,
  FORK_TAG,
  GHOSTTY_WEB_COMMIT,
  MODELS_DEV_SNAPSHOT_FILE,
  MODELS_DEV_SNAPSHOT_METADATA_FILE,
  MODELS_DEV_SNAPSHOT_SHA256,
  MODELS_DEV_SOURCE_COMMIT,
  MODELS_DEV_SOURCE_REPOSITORY,
  REVIEWED_PATCH_COMMITS,
  TARGET,
  UPSTREAM_COMMIT,
  UPSTREAM_TAG,
  VERSION,
  WORKFLOW_FILE,
  createDeterministicArchive,
  hashFile,
  roundTripArtifact,
  verifyArtifact,
  writeChecksumManifest,
} from "./agencyai-runtime-artifact.mjs"

const roots = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temporaryRoot(name) {
  const root = mkdtempSync(join(tmpdir(), `agencyai-${name}-`))
  roots.push(root)
  return root
}

function sha(value) {
  return createHash("sha256").update(value).digest("hex")
}

function fixtureArtifact() {
  const root = temporaryRoot("artifact")
  const binary = join(root, "binary")
  const artifact = join(root, "artifact")
  mkdirSync(artifact)
  writeFileSync(binary, "#!/bin/sh\necho 1.17.11\n")
  chmodSync(binary, 0o755)
  createDeterministicArchive(binary, join(artifact, ARCHIVE))

  writeFileSync(join(artifact, "opencode-darwin-arm64.spdx.json"), '{"spdxVersion":"SPDX-2.3"}\n')
  writeFileSync(join(artifact, "opencode-darwin-arm64.cdx.json"), '{"bomFormat":"CycloneDX","specVersion":"1.6"}\n')
  writeFileSync(join(artifact, "opencode-build-source.cdx.json"), '{"bomFormat":"CycloneDX","specVersion":"1.6"}\n')
  writeFileSync(join(artifact, "LICENSE-OpenCode"), "MIT fixture\n")
  writeFileSync(join(artifact, "AGENCYAI_FORK_NOTICE.md"), "AgencyAI fixture\n")

  const provenance = {
    schemaVersion: 2,
    component: "AgencyAI-OpenCode",
    version: VERSION,
    target: TARGET,
    sourceDateEpoch: 315532800,
    upstream: {
      repository: "https://github.com/anomalyco/opencode",
      tag: UPSTREAM_TAG,
      commit: UPSTREAM_COMMIT,
    },
    fork: {
      tag: FORK_TAG,
      commit: "a".repeat(40),
      patchCommits: [...REVIEWED_PATCH_COMMITS, "b".repeat(40)],
    },
    workflow: { file: WORKFLOW_FILE, sha256: sha("workflow") },
    build: {
      command: "bun packages/opencode/script/build.ts --single --skip-embed-web-ui --skip-install",
      environment: EXPECTED_RUNTIME_ENVIRONMENT,
      archive: { file: ARCHIVE, sha256: hashFile(join(artifact, ARCHIVE)) },
      binary: { sha256: hashFile(binary) },
    },
    dependencies: {
      lockSha256: sha("lock"),
      ghosttyWeb: {
        source: `github:anomalyco/ghostty-web#${GHOSTTY_WEB_COMMIT}`,
        commit: GHOSTTY_WEB_COMMIT,
      },
      modelsDev: {
        source: MODELS_DEV_SOURCE_REPOSITORY,
        commit: MODELS_DEV_SOURCE_COMMIT,
        buildCommand: "bun run --cwd packages/web build",
        sourcePath: "packages/web/dist/_api.json",
        file: MODELS_DEV_SNAPSHOT_FILE,
        sha256: MODELS_DEV_SNAPSHOT_SHA256,
      },
    },
    sboms: [
      {
        file: "opencode-darwin-arm64.spdx.json",
        sha256: hashFile(join(artifact, "opencode-darwin-arm64.spdx.json")),
      },
      {
        file: "opencode-darwin-arm64.cdx.json",
        sha256: hashFile(join(artifact, "opencode-darwin-arm64.cdx.json")),
      },
      {
        file: "opencode-build-source.cdx.json",
        sha256: hashFile(join(artifact, "opencode-build-source.cdx.json")),
      },
    ],
    notices: [
      { file: "LICENSE-OpenCode", sha256: hashFile(join(artifact, "LICENSE-OpenCode")) },
      { file: "AGENCYAI_FORK_NOTICE.md", sha256: hashFile(join(artifact, "AGENCYAI_FORK_NOTICE.md")) },
    ],
    materials: [
      { file: WORKFLOW_FILE, sha256: sha("workflow") },
      { file: "bun.lock", sha256: sha("lock") },
      { file: MODELS_DEV_SNAPSHOT_FILE, sha256: MODELS_DEV_SNAPSHOT_SHA256 },
      { file: MODELS_DEV_SNAPSHOT_METADATA_FILE, sha256: sha("models metadata") },
    ],
  }
  writeFileSync(join(artifact, "provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`)
  writeChecksumManifest(artifact)
  return { root, binary, artifact }
}

describe("deterministic runtime archive", () => {
  test("is byte-identical when source mtimes differ", () => {
    const root = temporaryRoot("zip")
    const binary = join(root, "opencode")
    const first = join(root, "first.zip")
    const second = join(root, "second.zip")
    writeFileSync(binary, "fixture executable\n")
    chmodSync(binary, 0o755)

    utimesSync(binary, new Date("2024-01-01T00:00:00Z"), new Date("2024-01-01T00:00:00Z"))
    createDeterministicArchive(binary, first)
    utimesSync(binary, new Date("2026-07-28T12:00:00Z"), new Date("2026-07-28T12:00:00Z"))
    createDeterministicArchive(binary, second)

    expect(readFileSync(first)).toEqual(readFileSync(second))
  })
})

describe("downloadable artifact verification", () => {
  test("uses relative checksums and survives a download-style ZIP round trip", () => {
    const { artifact } = fixtureArtifact()
    const manifest = readFileSync(join(artifact, "SHA256SUMS"), "utf8")

    expect(manifest).not.toContain(artifact)
    expect(manifest).not.toContain("/")
    expect(() => verifyArtifact(artifact)).not.toThrow()
    expect(() => roundTripArtifact(artifact)).not.toThrow()
  })

  test("rejects a tampered file", () => {
    const { artifact } = fixtureArtifact()
    writeFileSync(join(artifact, "LICENSE-OpenCode"), "tampered\n")
    expect(() => verifyArtifact(artifact)).toThrow("SHA256 mismatch")
  })

  test("rejects an unreviewed models.dev snapshot", () => {
    const { artifact } = fixtureArtifact()
    const provenancePath = join(artifact, "provenance.json")
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"))
    provenance.dependencies.modelsDev.sha256 = "f".repeat(64)
    writeFileSync(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`)
    writeChecksumManifest(artifact)
    expect(() => verifyArtifact(artifact)).toThrow("unreviewed models.dev snapshot hash")
  })

  test("rejects missing and extra artifact paths", () => {
    const missing = fixtureArtifact()
    rmSync(join(missing.artifact, "LICENSE-OpenCode"))
    expect(() => verifyArtifact(missing.artifact)).toThrow("Artifact inventory mismatch")

    const extra = fixtureArtifact()
    writeFileSync(join(extra.artifact, "unexpected.txt"), "unexpected\n")
    expect(() => verifyArtifact(extra.artifact)).toThrow("Artifact inventory mismatch")
  })

  test("rejects symbolic links", () => {
    const { root, artifact } = fixtureArtifact()
    const target = join(root, "license-target")
    copyFileSync(join(artifact, "LICENSE-OpenCode"), target)
    rmSync(join(artifact, "LICENSE-OpenCode"))
    symlinkSync(target, join(artifact, "LICENSE-OpenCode"))
    expect(() => verifyArtifact(artifact)).toThrow("cannot be symbolic links")
  })
})
