import fs from "fs/promises"
import path from "path"
import { describe, expect, test } from "bun:test"
import { NodeFileSystem } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { Npm } from "@opencode-ai/core/npm"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { tmpdir } from "./fixture/tmpdir"

const win = process.platform === "win32"

const writePackage = (dir: string, pkg: Record<string, unknown>) =>
  Bun.write(
    path.join(dir, "package.json"),
    JSON.stringify({
      version: "1.0.0",
      ...pkg,
    }),
  )

const npmLayer = (cache: string) =>
  Npm.layer.pipe(
    Layer.provide(EffectFlock.layer),
    Layer.provide(FSUtil.layer),
    Layer.provide(Global.layerWith({ cache, state: path.join(cache, "state") })),
    Layer.provide(NodeFileSystem.layer),
  )

const withRuntimeDownloadsDisabled = async <T>(run: () => Promise<T>) => {
  const original = process.env.OPENCODE_DISABLE_RUNTIME_DOWNLOADS
  process.env.OPENCODE_DISABLE_RUNTIME_DOWNLOADS = "true"
  try {
    return await run()
  } finally {
    if (original === undefined) delete process.env.OPENCODE_DISABLE_RUNTIME_DOWNLOADS
    else process.env.OPENCODE_DISABLE_RUNTIME_DOWNLOADS = original
  }
}

describe("Npm.sanitize", () => {
  test("keeps normal scoped package specs unchanged", () => {
    expect(Npm.sanitize("@opencode/acme")).toBe("@opencode/acme")
    expect(Npm.sanitize("@opencode/acme@1.0.0")).toBe("@opencode/acme@1.0.0")
    expect(Npm.sanitize("prettier")).toBe("prettier")
  })

  test("handles git https specs", () => {
    const spec = "acme@git+https://github.com/opencode/acme.git"
    const expected = win ? "acme@git+https_//github.com/opencode/acme.git" : spec
    expect(Npm.sanitize(spec)).toBe(expected)
  })
})

describe("Npm.add", () => {
  test("reifies when package cache directory exists without the package installed", async () => {
    await using tmp = await tmpdir()
    await fs.mkdir(path.join(tmp.path, "fixture-provider"))
    await writePackage(path.join(tmp.path, "fixture-provider"), {
      name: "fixture-provider",
      main: "index.js",
    })
    await Bun.write(path.join(tmp.path, "fixture-provider", "index.js"), "export const fixture = true\n")

    const spec = `fixture-provider@file:${path.join(tmp.path, "fixture-provider")}`
    await fs.mkdir(path.join(tmp.path, "cache", "packages", Npm.sanitize(spec)), { recursive: true })

    const entry = await Effect.gen(function* () {
      const npm = yield* Npm.Service
      return yield* npm.add(spec)
    }).pipe(Effect.scoped, Effect.provide(npmLayer(path.join(tmp.path, "cache"))), Effect.runPromise)

    expect(entry.entrypoint).toBeDefined()
  })

  test("returns an installed package when runtime downloads are disabled", async () => {
    await using tmp = await tmpdir()
    const packageDir = path.join(tmp.path, "cache", "packages", "fixture-provider", "node_modules", "fixture-provider")
    await fs.mkdir(packageDir, { recursive: true })
    await writePackage(packageDir, {
      name: "fixture-provider",
      main: "index.js",
    })
    await Bun.write(path.join(packageDir, "index.js"), "export const fixture = true\n")

    const entry = await withRuntimeDownloadsDisabled(() =>
      Effect.gen(function* () {
        const npm = yield* Npm.Service
        return yield* npm.add("fixture-provider")
      }).pipe(Effect.scoped, Effect.provide(npmLayer(path.join(tmp.path, "cache"))), Effect.runPromise),
    )

    expect(entry.directory).toBe(packageDir)
  })

  test("fails before creating a package cache on a runtime download", async () => {
    await using tmp = await tmpdir()
    const cache = path.join(tmp.path, "cache")

    const error = await withRuntimeDownloadsDisabled(() =>
      Effect.gen(function* () {
        const npm = yield* Npm.Service
        return yield* npm.add("fixture-provider")
      }).pipe(Effect.scoped, Effect.provide(npmLayer(cache)), Effect.flip, Effect.runPromise),
    )

    expect(error).toBeInstanceOf(Npm.RuntimeDownloadDisabledError)
    expect(error._tag).toBe("NpmRuntimeDownloadDisabledError")
    await expect(fs.stat(path.join(cache, "packages", "fixture-provider"))).rejects.toThrow()
  })
})

describe("Npm.install", () => {
  test("respects omit from project .npmrc", async () => {
    await using tmp = await tmpdir()

    await writePackage(tmp.path, {
      name: "fixture",
      dependencies: {
        "prod-pkg": "file:./prod-pkg",
      },
      devDependencies: {
        "dev-pkg": "file:./dev-pkg",
      },
    })
    await Bun.write(path.join(tmp.path, ".npmrc"), "omit=dev\n")
    await fs.mkdir(path.join(tmp.path, "prod-pkg"))
    await fs.mkdir(path.join(tmp.path, "dev-pkg"))
    await writePackage(path.join(tmp.path, "prod-pkg"), { name: "prod-pkg" })
    await writePackage(path.join(tmp.path, "dev-pkg"), { name: "dev-pkg" })

    await Npm.install(tmp.path)

    await expect(fs.stat(path.join(tmp.path, "node_modules", "prod-pkg"))).resolves.toBeDefined()
    await expect(fs.stat(path.join(tmp.path, "node_modules", "dev-pkg"))).rejects.toThrow()
  })

  test("fails before creating node_modules when runtime downloads are disabled", async () => {
    await using tmp = await tmpdir()
    await writePackage(tmp.path, {
      name: "fixture",
      dependencies: {
        "prod-pkg": "1.0.0",
      },
    })

    const error = await withRuntimeDownloadsDisabled(() =>
      Npm.install(tmp.path).then(
        () => null,
        (cause) => cause,
      ),
    )

    expect(error).toBeInstanceOf(Npm.RuntimeDownloadDisabledError)
    await expect(fs.stat(path.join(tmp.path, "node_modules"))).rejects.toThrow()
  })
})

describe("Npm.which", () => {
  test("returns an installed executable when runtime downloads are disabled", async () => {
    await using tmp = await tmpdir()
    const binDir = path.join(tmp.path, "cache", "packages", "fixture-cli", "node_modules", ".bin")
    await fs.mkdir(binDir, { recursive: true })
    await Bun.write(path.join(binDir, "fixture-cli"), "#!/bin/sh\n")

    const executable = await withRuntimeDownloadsDisabled(() =>
      Effect.gen(function* () {
        const npm = yield* Npm.Service
        return yield* npm.which("fixture-cli")
      }).pipe(Effect.provide(npmLayer(path.join(tmp.path, "cache"))), Effect.runPromise),
    )

    expect(executable).toBe(path.join(binDir, "fixture-cli"))
  })

  test("fails before deleting the package lock on a runtime download", async () => {
    await using tmp = await tmpdir()
    const cache = path.join(tmp.path, "cache")
    const packageDir = path.join(cache, "packages", "fixture-cli")
    const lockPath = path.join(packageDir, "package-lock.json")
    await fs.mkdir(packageDir, { recursive: true })
    await Bun.write(lockPath, '{"lockfileVersion":3}\n')

    const error = await withRuntimeDownloadsDisabled(() =>
      Effect.gen(function* () {
        const npm = yield* Npm.Service
        return yield* npm.which("fixture-cli")
      }).pipe(Effect.provide(npmLayer(cache)), Effect.flip, Effect.runPromise),
    )

    expect(error).toBeInstanceOf(Npm.RuntimeDownloadDisabledError)
    expect(await Bun.file(lockPath).text()).toBe('{"lockfileVersion":3}\n')
  })
})

describe("runtime-download network boundary", () => {
  test.serial("fails closed across empty-cache APIs without registry traffic or filesystem mutations", async () => {
    await using tmp = await tmpdir()
    const cache = path.join(tmp.path, "cache")
    const project = path.join(tmp.path, "project")
    await fs.mkdir(project)
    await writePackage(project, {
      name: "offline-project",
      dependencies: {
        "offline-install": "1.0.0",
      },
    })
    const packageBefore = await Bun.file(path.join(project, "package.json")).text()

    let requests = 0
    const registry = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        requests++
        return new Response("registry access is forbidden", { status: 503 })
      },
    })
    const originalRegistry = process.env.npm_config_registry
    process.env.npm_config_registry = registry.url.toString()

    try {
      const addError = await withRuntimeDownloadsDisabled(() =>
        Effect.gen(function* () {
          const npm = yield* Npm.Service
          return yield* npm.add("offline-add")
        }).pipe(Effect.scoped, Effect.provide(npmLayer(cache)), Effect.flip, Effect.runPromise),
      )
      const installError = await withRuntimeDownloadsDisabled(() =>
        Effect.gen(function* () {
          const npm = yield* Npm.Service
          return yield* npm.install(project)
        }).pipe(Effect.scoped, Effect.provide(npmLayer(cache)), Effect.flip, Effect.runPromise),
      )
      const whichError = await withRuntimeDownloadsDisabled(() =>
        Effect.gen(function* () {
          const npm = yield* Npm.Service
          return yield* npm.which("offline-which")
        }).pipe(Effect.provide(npmLayer(cache)), Effect.flip, Effect.runPromise),
      )

      expect(addError).toBeInstanceOf(Npm.RuntimeDownloadDisabledError)
      expect(installError).toBeInstanceOf(Npm.RuntimeDownloadDisabledError)
      expect(whichError).toBeInstanceOf(Npm.RuntimeDownloadDisabledError)
      expect(requests).toBe(0)
      expect(await Bun.file(path.join(project, "package.json")).text()).toBe(packageBefore)
      await expect(fs.stat(path.join(cache, "packages", "offline-add"))).rejects.toThrow()
      await expect(fs.stat(path.join(cache, "packages", "offline-which"))).rejects.toThrow()
      await expect(fs.stat(path.join(project, "node_modules"))).rejects.toThrow()
      await expect(fs.stat(path.join(project, "package-lock.json"))).rejects.toThrow()
    } finally {
      registry.stop(true)
      if (originalRegistry === undefined) delete process.env.npm_config_registry
      else process.env.npm_config_registry = originalRegistry
    }
  })
})
