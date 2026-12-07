import { mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { TauriCapabilities } from "@wdio/tauri-service"
import type { Options } from "@wdio/types"
import { config as dotenvConfig } from "dotenv"
import { focusApp } from "./util/helpers"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

dotenvConfig({ path: resolve(__dirname, ".env"), override: false })

const appBinaryPath = resolve(
    __dirname,
    "..",
    process.platform === "linux" ? "scripts/linux-app.sh" : "src-tauri/target/debug/dtm",
)

const SCREENSHOT_DIR = resolve(__dirname, "artifacts", "screenshots")

function safeFileName(value: string) {
    return value.replace(/[^a-z0-9-_]+/gi, "_").slice(0, 120)
}

export const config: Options.Testrunner & Record<string, unknown> = {
    tsConfigPath: "./tsconfig.wdio.json",
    runner: "local",
    maxInstances: 1,
    specs: [
        "./specs/tauri-wdio.e2e.ts",
        "./specs/project-subpath.e2e.ts",
        "./specs/projects-a.e2e.ts",
        "./specs/model-selector-popup.e2e.ts",
        "./specs/projects.e2e.ts",
        "./specs/video-export.e2e.ts",
        "./specs/metadata-a.e2e.ts",
        "./specs/compare.e2e.ts",
        "./specs/compare-modes.e2e.ts",
        "./specs/zoom-controls.e2e.ts",
        "./specs/settings-flags.e2e.ts",
        "./specs/media-store.e2e.ts",
        "./specs/project-export.e2e.ts",
    ],
    exclude: [],

    reporters: ["spec"],

    services: [
        [
            "@wdio/tauri-service",
            {
                appBinaryPath,
                driverProvider: "embedded",
            },
        ],
    ],

    capabilities: [
        {
            browserName: "tauri",
            "tauri:options": {
                application: appBinaryPath,
                webviewOptions: { width: 800, height: 600 },
            },
            "wdio:tauriServiceOptions": {
                captureBackendLogs: true,
            },
        } as TauriCapabilities,
    ],

    logLevel: "warn",
    bail: 0,
    baseUrl: "http://localhost:4444",
    waitforTimeout: 10_000,
    connectionRetryTimeout: 90_000,
    connectionRetryCount: 3,

    framework: "mocha",
    mochaOpts: {
        ui: "bdd",
        timeout: 60_000,
        rootHooks: { beforeAll: focusApp },
    },

    onPrepare: async () => {
        mkdirSync(SCREENSHOT_DIR, { recursive: true })
    },

    afterTest: async (test, _context, result) => {
        if (result.passed) return
        try {
            const diagnostics = await browser.execute(() => {
                const appRoot = document.querySelector("[data-current-view]")
                const viewContainers = Array.from(
                    document.querySelectorAll<HTMLElement>("[data-view-container]"),
                ).map((el) => {
                    const rect = el.getBoundingClientRect()
                    const style = window.getComputedStyle(el)
                    return {
                        view: el.dataset.viewContainer,
                        active: el.dataset.activeView,
                        mode: el.dataset.activityMode,
                        rect: {
                            x: rect.x,
                            y: rect.y,
                            width: rect.width,
                            height: rect.height,
                        },
                        display: style.display,
                        opacity: style.opacity,
                        visibility: style.visibility,
                    }
                })
                return {
                    currentView: appRoot?.getAttribute("data-current-view"),
                    mountedViews: appRoot?.getAttribute("data-mounted-views"),
                    activeButton: document
                        .querySelector("[aria-current='page']")
                        ?.textContent?.trim(),
                    metadataExists: !!document.getElementById("metadata"),
                    projectsExists: !!document.getElementById("dt-projects"),
                    bodyText: document.body.innerText.slice(0, 1000),
                    viewContainers,
                }
            })
            console.log(`Failure diagnostics: ${JSON.stringify(diagnostics, null, 2)}`)
            mkdirSync(SCREENSHOT_DIR, { recursive: true })
            const stamp = new Date().toISOString().replace(/[:.]/g, "-")
            const suite = safeFileName(test.parent || "suite")
            const title = safeFileName(test.title || "test")
            const filename = `${stamp}__${suite}__${title}.png`
            const targetPath = resolve(SCREENSHOT_DIR, filename)
            await browser.saveScreenshot(targetPath)
            console.log(`Saved failure screenshot: ${targetPath}`)
        } catch (err) {
            console.error("Unable to save failure screenshot", err)
        }
    },
}
