#!/usr/bin/env bun

import { createHash } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { execFileSync } from "node:child_process"

export const VERSION = "1.17.11"
export const TARGET = "aarch64-apple-darwin"
export const UPSTREAM_TAG = `v${VERSION}`
export const UPSTREAM_COMMIT = "67aec2212010d67775c35e696d8b8b54902eb338"
export const FORK_TAG = "product-opencode-v1.17.11-p4"
export const REVIEWED_PATCH_COMMITS = [
  "14c9607366e56d9c0c0f34c5575c7e9045b24c2b",
  "2a117b609748bc9bda24f74bdaea24600eeba676",
  "dd1c3809ac23b91ec2fbdebc47c18cc45d79ad03",
]
export const GHOSTTY_WEB_COMMIT = "20bd3613f59dfc0f088a9aec498db2fa1a08b768"
export const MODELS_DEV_SOURCE_REPOSITORY = "https://github.com/anomalyco/models.dev"
export const MODELS_DEV_SOURCE_COMMIT = "814f7e04e0f320a6a68fbdd85feae5dfb25e7611"
export const MODELS_DEV_SOURCE_COMMIT_DATE = "2026-07-28T18:54:24Z"
export const MODELS_DEV_SNAPSHOT_FILE = ".github/agencyai/models-dev-api.json"
export const MODELS_DEV_SNAPSHOT_METADATA_FILE = ".github/agencyai/models-dev-snapshot.json"
export const MODELS_DEV_SNAPSHOT_SHA256 = "586465440061b34b1575a968b8d04d2d302200a8fe37479be80831356d205b76"
export const ARCHIVE = "opencode-darwin-arm64.zip"
export const CHECKSUMS = "SHA256SUMS"
export const WORKFLOW_FILE = ".github/workflows/agencyai-runtime.yml"
export const SOURCE_DATE_EPOCH = 315532800
export const EXPECTED_RUNTIME_ENVIRONMENT = Object.freeze({
  OPENCODE_CHANNEL: "latest",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
  OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  OPENCODE_ENABLE_OPENAI_OAUTH: "1",
  OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_REMOTE_CONFIG: "1",
  OPENCODE_DISABLE_REMOTE_INSTRUCTIONS: "1",
  OPENCODE_DISABLE_REMOTE_SKILLS: "1",
  OPENCODE_DISABLE_RUNTIME_DOWNLOADS: "1",
  OPENCODE_DISABLE_SHARE: "1",
  OPENCODE_ENABLE_EXA: "0",
  OPENCODE_TRUSTED_PLUGIN_PATHS: "[]",
})

export const ARTIFACT_FILES = [
  "AGENCYAI_FORK_NOTICE.md",
  "LICENSE-OpenCode",
  CHECKSUMS,
  ARCHIVE,
  "opencode-build-source.cdx.json",
  "opencode-darwin-arm64.cdx.json",
  "opencode-darwin-arm64.spdx.json",
  "provenance.json",
].sort()

export const CHECKSUM_FILES = ARTIFACT_FILES.filter((name) => name !== CHECKSUMS)

const ALLOWED_POST_REVIEW_PATHS = new Set([
  WORKFLOW_FILE,
  ".github/scripts/agencyai-runtime-artifact.mjs",
  ".github/scripts/agencyai-runtime-artifact.test.mjs",
  MODELS_DEV_SNAPSHOT_FILE,
  MODELS_DEV_SNAPSHOT_METADATA_FILE,
  "AGENCYAI_FORK_NOTICE.md",
  "packages/core/test/npm.test.ts",
  "packages/opencode/src/effect/runtime-flags.ts",
  "packages/opencode/src/plugin/index.ts",
  "packages/opencode/test/effect/runtime-flags.test.ts",
  "packages/opencode/test/plugin/auth-override.test.ts",
  "packages/app/package.json",
  "bun.lock",
])

function invariant(condition, message) {
  if (!condition) throw new Error(message)
}

function command(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim()
}

function git(sourceRoot, args) {
  return command("git", ["-C", sourceRoot, ...args])
}

function option(args, name, fallback) {
  const index = args.indexOf(name)
  if (index === -1) {
    if (fallback !== undefined) return fallback
    throw new Error(`Missing required option: ${name}`)
  }
  invariant(args[index + 1], `Missing value for option: ${name}`)
  return args[index + 1]
}

function canonical(path) {
  return resolve(path)
}

function hashBuffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex")
}

export function hashFile(path) {
  return hashBuffer(readFileSync(path))
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"))
}

function fullSha(value, label) {
  invariant(/^[0-9a-f]{40}$/.test(value), `${label} must be a full 40-character Git SHA`)
}

function inventory(artifactDir) {
  const entries = readdirSync(artifactDir).sort()
  invariant(
    JSON.stringify(entries) === JSON.stringify(ARTIFACT_FILES),
    `Artifact inventory mismatch.\nExpected: ${ARTIFACT_FILES.join(", ")}\nActual: ${entries.join(", ")}`,
  )
  for (const name of entries) {
    invariant(basename(name) === name, `Artifact path must be a top-level relative file: ${name}`)
    const stat = lstatSync(join(artifactDir, name))
    invariant(!stat.isSymbolicLink(), `Artifact entries cannot be symbolic links: ${name}`)
    invariant(stat.isFile(), `Artifact entries must be regular files: ${name}`)
  }
  return entries
}

export function verifySource(sourceRoot) {
  sourceRoot = canonical(sourceRoot)
  invariant(git(sourceRoot, ["rev-parse", "--is-inside-work-tree"]) === "true", "Source root is not a Git worktree")

  const head = git(sourceRoot, ["rev-parse", "HEAD"])
  const tagCommit = git(sourceRoot, ["rev-parse", `${UPSTREAM_TAG}^{commit}`])
  invariant(tagCommit === UPSTREAM_COMMIT, `${UPSTREAM_TAG} moved: expected ${UPSTREAM_COMMIT}, got ${tagCommit}`)
  const forkTagCommit = git(sourceRoot, ["rev-parse", `${FORK_TAG}^{commit}`])
  invariant(
    forkTagCommit === head,
    `${FORK_TAG} must identify the exact reviewed fork HEAD: expected ${head}, got ${forkTagCommit}`,
  )

  const mergeBase = git(sourceRoot, ["merge-base", UPSTREAM_COMMIT, head])
  invariant(
    mergeBase === UPSTREAM_COMMIT,
    `Fork does not descend exactly from reviewed upstream ${UPSTREAM_COMMIT}; merge base is ${mergeBase}`,
  )

  const merges = git(sourceRoot, ["rev-list", "--merges", `${UPSTREAM_COMMIT}..${head}`])
  invariant(merges === "", `Merge commits are not permitted in the reviewed fork patch queue:\n${merges}`)

  const patches = git(sourceRoot, ["rev-list", "--reverse", `${UPSTREAM_COMMIT}..${head}`])
    .split("\n")
    .filter(Boolean)
  invariant(
    patches.length >= REVIEWED_PATCH_COMMITS.length,
    `Fork patch queue is missing reviewed commits: ${patches.join(", ")}`,
  )
  for (const [index, expected] of REVIEWED_PATCH_COMMITS.entries()) {
    invariant(
      patches[index] === expected,
      `Reviewed patch ${index + 1} changed: expected ${expected}, got ${patches[index]}`,
    )
  }

  for (const commit of patches.slice(REVIEWED_PATCH_COMMITS.length)) {
    const changed = git(sourceRoot, ["diff-tree", "--no-commit-id", "--name-only", "-r", commit])
      .split("\n")
      .filter(Boolean)
    const forbidden = changed.filter((path) => !ALLOWED_POST_REVIEW_PATHS.has(path))
    invariant(
      forbidden.length === 0,
      `Post-review commit ${commit} changes paths outside the CI hardening boundary:\n${forbidden.join("\n")}`,
    )
  }

  const corePackage = readJson(join(sourceRoot, "packages/core/package.json"))
  invariant(corePackage.version === VERSION, `Core version must be ${VERSION}, got ${corePackage.version}`)

  const appPackage = readJson(join(sourceRoot, "packages/app/package.json"))
  const expectedGhostty = `github:anomalyco/ghostty-web#${GHOSTTY_WEB_COMMIT}`
  invariant(
    appPackage.dependencies?.["ghostty-web"] === expectedGhostty,
    `ghostty-web must use the full reviewed commit ${GHOSTTY_WEB_COMMIT}`,
  )

  const lock = readFileSync(join(sourceRoot, "bun.lock"), "utf8")
  invariant(
    lock.includes(`"ghostty-web": "${expectedGhostty}"`),
    "bun.lock does not contain the full ghostty-web source",
  )
  const ghosttyResolution = lock
    .split("\n")
    .find((line) => line.includes(`"ghostty-web": ["ghostty-web@${expectedGhostty}"`))
  invariant(
    ghosttyResolution && /"sha512-[A-Za-z0-9+/=]+"\]/.test(ghosttyResolution),
    "bun.lock is missing the exact ghostty-web resolution or integrity",
  )

  const snapshotMetadata = readJson(join(sourceRoot, MODELS_DEV_SNAPSHOT_METADATA_FILE))
  invariant(
    JSON.stringify(Object.keys(snapshotMetadata).sort()) ===
      JSON.stringify(
        [
          "buildCommand",
          "schemaVersion",
          "snapshotFile",
          "snapshotSha256",
          "sourceCommit",
          "sourceCommitDate",
          "sourcePath",
          "sourceRepository",
        ].sort(),
      ),
    "Unexpected models.dev snapshot metadata fields",
  )
  invariant(snapshotMetadata.schemaVersion === 1, "Unsupported models.dev snapshot metadata schema")
  invariant(
    snapshotMetadata.sourceRepository === MODELS_DEV_SOURCE_REPOSITORY,
    "Unexpected models.dev source repository",
  )
  invariant(snapshotMetadata.sourceCommit === MODELS_DEV_SOURCE_COMMIT, "Unexpected models.dev source commit")
  invariant(
    snapshotMetadata.sourceCommitDate === MODELS_DEV_SOURCE_COMMIT_DATE,
    "Unexpected models.dev source commit date",
  )
  invariant(
    snapshotMetadata.buildCommand === "bun run --cwd packages/web build",
    "Unexpected models.dev snapshot build command",
  )
  invariant(
    snapshotMetadata.sourcePath === "packages/web/dist/_api.json",
    "Unexpected models.dev generated source path",
  )
  invariant(snapshotMetadata.snapshotFile === MODELS_DEV_SNAPSHOT_FILE, "Unexpected models.dev snapshot path")
  invariant(
    snapshotMetadata.snapshotSha256 === MODELS_DEV_SNAPSHOT_SHA256,
    "Unexpected models.dev snapshot metadata hash",
  )
  invariant(
    hashFile(join(sourceRoot, MODELS_DEV_SNAPSHOT_FILE)) === MODELS_DEV_SNAPSHOT_SHA256,
    "Vendored models.dev snapshot hash changed",
  )
  const modelsDevCatalog = readJson(join(sourceRoot, MODELS_DEV_SNAPSHOT_FILE))
  invariant(
    modelsDevCatalog &&
      typeof modelsDevCatalog === "object" &&
      !Array.isArray(modelsDevCatalog) &&
      Object.keys(modelsDevCatalog).length > 0,
    "Vendored models.dev snapshot must be a non-empty JSON object",
  )
  const workflow = readFileSync(join(sourceRoot, WORKFLOW_FILE), "utf8")
  invariant(
    workflow.includes("MODELS_DEV_API_JSON: ${{ github.workspace }}/.github/agencyai/models-dev-api.json"),
    "Runtime workflow must build against the vendored models.dev snapshot",
  )

  fullSha(head, "Fork commit")
  return { head, patches }
}

export function createDeterministicArchive(binary, archive) {
  binary = canonical(binary)
  archive = canonical(archive)
  invariant(existsSync(binary), `Binary does not exist: ${binary}`)
  invariant(!existsSync(archive), `Archive already exists: ${archive}`)
  mkdirSync(dirname(archive), { recursive: true })

  const staging = mkdtempSync(join(tmpdir(), "agencyai-runtime-archive-"))
  try {
    const stagedBinary = join(staging, "opencode")
    copyFileSync(binary, stagedBinary)
    chmodSync(stagedBinary, 0o755)
    const timestamp = new Date(SOURCE_DATE_EPOCH * 1000)
    utimesSync(stagedBinary, timestamp, timestamp)
    command("zip", ["-X", "-9", "-q", archive, "opencode"], {
      cwd: staging,
      env: { ...process.env, LC_ALL: "C", TZ: "UTC", SOURCE_DATE_EPOCH: String(SOURCE_DATE_EPOCH) },
    })
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

export function stageArtifact({ sourceRoot, binary, artifactDir }) {
  sourceRoot = canonical(sourceRoot)
  binary = canonical(binary)
  artifactDir = canonical(artifactDir)
  invariant(!existsSync(artifactDir), `Artifact directory must not already exist: ${artifactDir}`)
  mkdirSync(artifactDir, { recursive: true })
  createDeterministicArchive(binary, join(artifactDir, ARCHIVE))
  copyFileSync(join(sourceRoot, "LICENSE"), join(artifactDir, "LICENSE-OpenCode"))
  copyFileSync(join(sourceRoot, "AGENCYAI_FORK_NOTICE.md"), join(artifactDir, "AGENCYAI_FORK_NOTICE.md"))
}

function toolVersion(commandName, args) {
  try {
    return command(commandName, args).split("\n")[0]
  } catch {
    return "unavailable"
  }
}

function toolOutput(commandName, args) {
  try {
    return command(commandName, args)
  } catch {
    return "unavailable"
  }
}

function environmentFlags() {
  return Object.fromEntries(Object.keys(EXPECTED_RUNTIME_ENVIRONMENT).map((name) => [name, process.env[name] ?? null]))
}

export function writeChecksumManifest(artifactDir) {
  artifactDir = canonical(artifactDir)
  for (const name of CHECKSUM_FILES) {
    const path = join(artifactDir, name)
    invariant(existsSync(path), `Cannot checksum missing artifact file: ${name}`)
  }
  const body = CHECKSUM_FILES.map((name) => `${hashFile(join(artifactDir, name))}  ${name}`).join("\n") + "\n"
  writeFileSync(join(artifactDir, CHECKSUMS), body)
}

export function finalizeArtifact({ sourceRoot, binary, artifactDir }) {
  sourceRoot = canonical(sourceRoot)
  binary = canonical(binary)
  artifactDir = canonical(artifactDir)
  const { head, patches } = verifySource(sourceRoot)

  const sboms = [
    { file: "opencode-darwin-arm64.spdx.json", format: "SPDX JSON", scope: "signed runtime binary" },
    { file: "opencode-darwin-arm64.cdx.json", format: "CycloneDX JSON", scope: "signed runtime binary" },
    { file: "opencode-build-source.cdx.json", format: "CycloneDX JSON", scope: "build source tree" },
  ].map((entry) => ({ ...entry, sha256: hashFile(join(artifactDir, entry.file)) }))

  const workflowHash = hashFile(join(sourceRoot, WORKFLOW_FILE))
  const lockHash = hashFile(join(sourceRoot, "bun.lock"))
  const modelsDevSnapshotHash = hashFile(join(sourceRoot, MODELS_DEV_SNAPSHOT_FILE))
  const modelsDevMetadataHash = hashFile(join(sourceRoot, MODELS_DEV_SNAPSHOT_METADATA_FILE))
  const archiveHash = hashFile(join(artifactDir, ARCHIVE))
  const binaryHash = hashFile(binary)
  const licenseHash = hashFile(join(artifactDir, "LICENSE-OpenCode"))
  const noticeHash = hashFile(join(artifactDir, "AGENCYAI_FORK_NOTICE.md"))
  const repository = process.env.GITHUB_REPOSITORY ?? "local/AgencyAI-OpenCode"
  const serverUrl = process.env.GITHUB_SERVER_URL ?? "https://github.com"
  const runId = process.env.GITHUB_RUN_ID ?? null

  const provenance = {
    schemaVersion: 2,
    component: "AgencyAI-OpenCode",
    version: VERSION,
    target: TARGET,
    sourceDateEpoch: SOURCE_DATE_EPOCH,
    upstream: {
      repository: "https://github.com/anomalyco/opencode",
      tag: UPSTREAM_TAG,
      commit: UPSTREAM_COMMIT,
    },
    fork: {
      repository: `${serverUrl}/${repository}`,
      tag: FORK_TAG,
      commit: head,
      patchCommits: patches,
    },
    workflow: {
      repository,
      runId,
      attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
      event: process.env.GITHUB_EVENT_NAME ?? "local",
      ref: process.env.GITHUB_REF ?? null,
      url: runId ? `${serverUrl}/${repository}/actions/runs/${runId}` : null,
      file: WORKFLOW_FILE,
      sha256: workflowHash,
    },
    build: {
      command: "bun packages/opencode/script/build.ts --single --skip-embed-web-ui --skip-install",
      outputBinary: "packages/opencode/dist/opencode-darwin-arm64/bin/opencode",
      binary: { sha256: binaryHash, signed: "ad-hoc codesign before archiving" },
      archive: { file: ARCHIVE, sha256: archiveHash },
      environment: environmentFlags(),
    },
    toolchain: {
      bun: toolVersion("bun", ["--version"]),
      git: toolVersion("git", ["--version"]),
      macos: toolVersion("sw_vers", ["-productVersion"]),
      xcode: toolOutput("xcodebuild", ["-version"]),
      zip:
        toolOutput("zip", ["-v"])
          .split("\n")
          .find((line) => line.includes("This is Zip")) ?? "unavailable",
      runner: {
        imageOS: process.env.ImageOS ?? null,
        imageVersion: process.env.ImageVersion ?? null,
        os: process.env.RUNNER_OS ?? process.platform,
        arch: process.env.RUNNER_ARCH ?? process.arch,
        name: process.env.RUNNER_NAME ?? null,
      },
    },
    dependencies: {
      lockFile: "bun.lock",
      lockSha256: lockHash,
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
        sha256: modelsDevSnapshotHash,
      },
    },
    sboms,
    notices: [
      { file: "LICENSE-OpenCode", sha256: licenseHash },
      { file: "AGENCYAI_FORK_NOTICE.md", sha256: noticeHash },
    ],
    materials: [
      { file: WORKFLOW_FILE, sha256: workflowHash },
      { file: "bun.lock", sha256: lockHash },
      { file: MODELS_DEV_SNAPSHOT_FILE, sha256: modelsDevSnapshotHash },
      { file: MODELS_DEV_SNAPSHOT_METADATA_FILE, sha256: modelsDevMetadataHash },
    ],
  }

  writeFileSync(join(artifactDir, "provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`)
  writeChecksumManifest(artifactDir)
  return provenance
}

function parseChecksumManifest(artifactDir) {
  const lines = readFileSync(join(artifactDir, CHECKSUMS), "utf8").split("\n").filter(Boolean)
  const entries = new Map()
  for (const line of lines) {
    const match = line.match(/^([0-9a-f]{64})  ([^/]+)$/)
    invariant(match, `Invalid relative SHA256SUMS entry: ${line}`)
    invariant(!entries.has(match[2]), `Duplicate SHA256SUMS entry: ${match[2]}`)
    entries.set(match[2], match[1])
  }
  invariant(
    JSON.stringify([...entries.keys()].sort()) === JSON.stringify(CHECKSUM_FILES),
    "SHA256SUMS does not cover the exact artifact inventory",
  )
  return entries
}

export function verifyArtifact(artifactDir) {
  artifactDir = canonical(artifactDir)
  inventory(artifactDir)
  const checksums = parseChecksumManifest(artifactDir)
  for (const [name, expected] of checksums) {
    const actual = hashFile(join(artifactDir, name))
    invariant(actual === expected, `SHA256 mismatch for ${name}: expected ${expected}, got ${actual}`)
  }

  const provenance = readJson(join(artifactDir, "provenance.json"))
  invariant(provenance.schemaVersion === 2, "Unsupported provenance schema")
  invariant(provenance.component === "AgencyAI-OpenCode", "Unexpected provenance component")
  invariant(provenance.version === VERSION, `Provenance version must be ${VERSION}`)
  invariant(provenance.target === TARGET, `Provenance target must be ${TARGET}`)
  invariant(provenance.sourceDateEpoch === SOURCE_DATE_EPOCH, "Unexpected provenance source date epoch")
  invariant(
    provenance.upstream?.repository === "https://github.com/anomalyco/opencode",
    "Unexpected upstream repository",
  )
  invariant(provenance.upstream?.tag === UPSTREAM_TAG, `Provenance tag must be ${UPSTREAM_TAG}`)
  invariant(provenance.upstream?.commit === UPSTREAM_COMMIT, "Unexpected upstream commit")
  fullSha(provenance.fork?.commit, "Provenance fork commit")
  invariant(provenance.fork?.tag === FORK_TAG, `Provenance fork tag must be ${FORK_TAG}`)
  invariant(
    REVIEWED_PATCH_COMMITS.every((commit, index) => provenance.fork?.patchCommits?.[index] === commit),
    "Provenance patch queue does not begin with the reviewed AgencyAI commits",
  )
  fullSha(provenance.dependencies?.ghosttyWeb?.commit, "ghostty-web provenance commit")
  invariant(
    provenance.dependencies.ghosttyWeb.commit === GHOSTTY_WEB_COMMIT,
    "Provenance contains an unreviewed ghostty-web commit",
  )
  invariant(
    provenance.dependencies.ghosttyWeb.source === `github:anomalyco/ghostty-web#${GHOSTTY_WEB_COMMIT}`,
    "Provenance contains an unreviewed ghostty-web source",
  )
  invariant(
    provenance.dependencies?.modelsDev?.source === MODELS_DEV_SOURCE_REPOSITORY,
    "Provenance contains an unreviewed models.dev source",
  )
  invariant(
    provenance.dependencies?.modelsDev?.commit === MODELS_DEV_SOURCE_COMMIT,
    "Provenance contains an unreviewed models.dev commit",
  )
  invariant(
    provenance.dependencies?.modelsDev?.buildCommand === "bun run --cwd packages/web build",
    "Provenance contains an unreviewed models.dev build command",
  )
  invariant(
    provenance.dependencies?.modelsDev?.sourcePath === "packages/web/dist/_api.json",
    "Provenance contains an unreviewed models.dev generated source path",
  )
  invariant(
    provenance.dependencies?.modelsDev?.file === MODELS_DEV_SNAPSHOT_FILE,
    "Provenance contains an unreviewed models.dev snapshot path",
  )
  invariant(
    provenance.dependencies?.modelsDev?.sha256 === MODELS_DEV_SNAPSHOT_SHA256,
    "Provenance contains an unreviewed models.dev snapshot hash",
  )
  invariant(provenance.workflow?.file === WORKFLOW_FILE, "Unexpected provenance workflow path")
  invariant(/^[0-9a-f]{64}$/.test(provenance.workflow?.sha256), "Invalid workflow hash")
  invariant(/^[0-9a-f]{64}$/.test(provenance.dependencies?.lockSha256), "Invalid lockfile hash")
  invariant(
    provenance.build?.command === "bun packages/opencode/script/build.ts --single --skip-embed-web-ui --skip-install",
    "Unexpected provenance build command",
  )
  invariant(
    JSON.stringify(provenance.build?.environment) === JSON.stringify(EXPECTED_RUNTIME_ENVIRONMENT),
    "Provenance runtime environment does not match the reviewed local-only boundary",
  )

  invariant(
    provenance.build?.archive?.sha256 === hashFile(join(artifactDir, ARCHIVE)),
    "Provenance archive hash does not match",
  )
  const archiveEntries = command("unzip", ["-Z1", join(artifactDir, ARCHIVE)])
    .split("\n")
    .filter(Boolean)
  invariant(
    archiveEntries.length === 1 && archiveEntries[0] === "opencode",
    `Runtime ZIP must contain only opencode, got: ${archiveEntries.join(", ")}`,
  )
  command("unzip", ["-tqq", join(artifactDir, ARCHIVE)])
  const archivedBinary = execFileSync("unzip", ["-p", join(artifactDir, ARCHIVE), "opencode"], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 512 * 1024 * 1024,
  })
  invariant(
    hashBuffer(archivedBinary) === provenance.build?.binary?.sha256,
    "Archived binary hash does not match provenance",
  )

  const expectedSboms = [
    "opencode-build-source.cdx.json",
    "opencode-darwin-arm64.cdx.json",
    "opencode-darwin-arm64.spdx.json",
  ]
  invariant(
    JSON.stringify((provenance.sboms ?? []).map((entry) => entry.file).sort()) === JSON.stringify(expectedSboms),
    "Provenance must describe the exact three SBOM files",
  )
  for (const entry of provenance.sboms) {
    invariant(CHECKSUM_FILES.includes(entry.file), `Unknown SBOM in provenance: ${entry.file}`)
    invariant(hashFile(join(artifactDir, entry.file)) === entry.sha256, `SBOM hash mismatch: ${entry.file}`)
    readJson(join(artifactDir, entry.file))
  }
  const expectedNotices = ["AGENCYAI_FORK_NOTICE.md", "LICENSE-OpenCode"]
  invariant(
    JSON.stringify((provenance.notices ?? []).map((entry) => entry.file).sort()) === JSON.stringify(expectedNotices),
    "Provenance must describe the exact notice files",
  )
  for (const entry of provenance.notices) {
    invariant(hashFile(join(artifactDir, entry.file)) === entry.sha256, `Notice hash mismatch: ${entry.file}`)
  }
  const expectedMaterials = [
    WORKFLOW_FILE,
    "bun.lock",
    MODELS_DEV_SNAPSHOT_FILE,
    MODELS_DEV_SNAPSHOT_METADATA_FILE,
  ].sort()
  invariant(
    JSON.stringify((provenance.materials ?? []).map((entry) => entry.file).sort()) ===
      JSON.stringify(expectedMaterials),
    "Provenance must describe the exact reviewed build materials",
  )
  for (const entry of provenance.materials) {
    invariant(/^[0-9a-f]{64}$/.test(entry.sha256), `Invalid material hash: ${entry.file}`)
  }
  const materialHashes = Object.fromEntries(provenance.materials.map((entry) => [entry.file, entry.sha256]))
  invariant(
    materialHashes[MODELS_DEV_SNAPSHOT_FILE] === MODELS_DEV_SNAPSHOT_SHA256,
    "models.dev material hash does not match its dependency provenance",
  )
  return provenance
}

export function roundTripArtifact(artifactDir) {
  artifactDir = canonical(artifactDir)
  verifyArtifact(artifactDir)
  const roundTrip = mkdtempSync(join(tmpdir(), "agencyai-artifact-download-"))
  const outerZip = join(roundTrip, "download.zip")
  const extracted = join(roundTrip, "download")
  mkdirSync(extracted)
  try {
    command("zip", ["-X", "-q", outerZip, ...ARTIFACT_FILES], {
      cwd: artifactDir,
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    })
    command("unzip", ["-q", outerZip, "-d", extracted])
    return verifyArtifact(extracted)
  } finally {
    rmSync(roundTrip, { recursive: true, force: true })
  }
}

function usage() {
  return [
    "Usage:",
    "  agencyai-runtime-artifact.mjs verify-source --source-root <path>",
    "  agencyai-runtime-artifact.mjs stage --source-root <path> --binary <path> --artifact-dir <path>",
    "  agencyai-runtime-artifact.mjs finalize --source-root <path> --binary <path> --artifact-dir <path>",
    "  agencyai-runtime-artifact.mjs verify --artifact-dir <path>",
    "  agencyai-runtime-artifact.mjs roundtrip --artifact-dir <path>",
  ].join("\n")
}

async function main(args) {
  const [subcommand, ...rest] = args
  if (!subcommand || subcommand === "--help") {
    console.log(usage())
    return
  }
  if (subcommand === "verify-source") {
    const result = verifySource(option(rest, "--source-root", process.cwd()))
    console.log(`Verified source provenance at ${result.head}`)
    return
  }
  if (subcommand === "stage") {
    stageArtifact({
      sourceRoot: option(rest, "--source-root", process.cwd()),
      binary: option(rest, "--binary"),
      artifactDir: option(rest, "--artifact-dir"),
    })
    console.log("Staged deterministic runtime archive and notices")
    return
  }
  if (subcommand === "finalize") {
    const provenance = finalizeArtifact({
      sourceRoot: option(rest, "--source-root", process.cwd()),
      binary: option(rest, "--binary"),
      artifactDir: option(rest, "--artifact-dir"),
    })
    console.log(`Finalized self-verifying artifact for ${provenance.fork.commit}`)
    return
  }
  if (subcommand === "verify") {
    verifyArtifact(option(rest, "--artifact-dir"))
    console.log("Artifact verification passed")
    return
  }
  if (subcommand === "roundtrip") {
    roundTripArtifact(option(rest, "--artifact-dir"))
    console.log("Post-download artifact round trip passed")
    return
  }
  throw new Error(`Unknown subcommand: ${subcommand}\n${usage()}`)
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.stack ?? error.message)
    process.exit(1)
  })
}
