import { type ChildProcess, spawn } from "node:child_process"
import { createServer } from "node:net"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { focusApp } from "./helpers"

const root = fileURLToPath(new URL("../../", import.meta.url))

export class DesktopProcess {
    private constructor(
        private readonly child: ChildProcess,
        private readonly exited: Promise<{ code: number | null; signal: string | null }>,
        private readonly port: number,
    ) {}

    static async start(dataDir: string) {
        const port = await new Promise<number>((resolvePort, reject) => {
            const server = createServer()
            server.once("error", reject)
            server.listen(0, "127.0.0.1", () => {
                const address = server.address()
                if (!address || typeof address === "string") {
                    server.close()
                    reject(new Error("Could not reserve an embedded WebDriver port"))
                    return
                }
                server.close((error) => (error ? reject(error) : resolvePort(address.port)))
            })
        })
        const application = resolve(
            root,
            process.platform === "linux" ? "scripts/linux-app.sh" : "src-tauri/target/debug/dtm",
        )
        const child = spawn(application, [], {
            cwd: root,
            env: {
                ...process.env,
                DTM_E2E_DATA_DIR: dataDir,
                TAURI_WEBDRIVER_PORT: String(port),
                WDIO_EMBEDDED_SERVER: "true",
            },
            stdio: ["ignore", "ignore", "inherit"],
        })
        const exited = new Promise<{ code: number | null; signal: string | null }>(
            (resolveExit, reject) => {
                child.once("error", reject)
                child.once("exit", (code, signal) => resolveExit({ code, signal }))
            },
        )
        const app = new DesktopProcess(child, exited, port)
        try {
            await Promise.race([
                exited.then((result) => {
                    throw new Error(
                        `DTM exited before WebDriver was ready: ${JSON.stringify(result)}`,
                    )
                }),
                app.waitForDriver(),
            ])
            return app
        } catch (error) {
            await app.stop()
            throw error
        }
    }

    async connect() {
        await browser.reloadSession({ hostname: "127.0.0.1", port: this.port })
        await focusApp()
    }

    async reconnectAfterRestart() {
        expect(await this.waitForExit()).toEqual({ code: 0, signal: null })
        await this.waitForDriver()
        await this.connect()
    }

    async close() {
        // Give the WebDriver evaluation its response before closing the main window.
        // The real window-close event runs Lifecycle.onExit and destroys the window.
        await browser.execute(() => {
            const { window: windows } = (
                window as unknown as {
                    __TAURI__: { window: typeof import("@tauri-apps/api/window") }
                }
            ).__TAURI__
            setTimeout(() => void windows.getCurrentWindow().close(), 0)
        })
        const result = await this.waitForExit()
        expect(result).toEqual({ code: 0, signal: null })
        await browser.waitUntil(async () => !(await this.driverReady()), {
            timeoutMsg: "DTM's embedded WebDriver did not stop after closing the window",
        })
    }

    async stop() {
        if (this.child.exitCode === null && this.child.signalCode === null) {
            this.child.kill("SIGKILL")
        }
        await this.waitForExit()
    }

    private waitForDriver() {
        return browser.waitUntil(() => this.driverReady(), {
            timeoutMsg: "DTM's embedded WebDriver did not become ready",
        })
    }

    private async driverReady() {
        try {
            const response = await fetch(`http://127.0.0.1:${this.port}/status`, {
                signal: AbortSignal.timeout(500),
            })
            return response.ok && (await response.json()).value?.ready === true
        } catch {
            return false
        }
    }

    private async waitForExit() {
        const timeout = AbortSignal.timeout(10_000)
        return await Promise.race([
            this.exited,
            new Promise<never>((_, reject) => {
                timeout.addEventListener("abort", () => reject(new Error("DTM did not exit")))
            }),
        ])
    }
}
