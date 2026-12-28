import {
    copyFile,
    mkdir,
    mkdtemp,
    readFile,
    realpath,
    rm,
    rmdir,
    stat,
    writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import DTProjects from "../pageobjects/DTProjects"
import { expectCompareImageA, sendCompareFixture } from "../util/compare"
import { DesktopProcess } from "../util/desktopProcess"
import { getAppDataDir, getTestDataPath } from "../util/paths"

describe("Tauri WebdriverIO Plugin", () => {
    it("should have plugin available", async () => {
        expect(typeof browser.tauri?.execute).toBe("function")

        const available = await browser.tauri.execute(() => {
            return typeof window.wdioTauri?.execute === "function"
        })

        expect(available).toBe(true)
    })

    it("creates the E2E Projects database and migration version file", async () => {
        const appDataDir = getAppDataDir()
        for (const name of ["projects4-e2e.db", "e2e_version.txt"]) {
            expect((await stat(join(appDataDir, name))).isFile()).toBe(true)
        }
    })

    it("keeps reset unavailable when the Projects database opens successfully", async () => {
        const error = await browser.execute(async () => {
            const tauri = window.__TAURI__ as { core: typeof import("@tauri-apps/api/core") }
            try {
                await tauri.core.invoke("dtp_reset_projects_database")
            } catch (error) {
                return String(error)
            }
        })
        expect(error).toBe("Projects database reset is unavailable")
        expect((await stat(join(getAppDataDir(), "projects4-e2e.db"))).isFile()).toBe(true)
    })

    it("opens Metadata and Compare with a damaged Projects database and recovers after reset", async () => {
        const runnerPort = browser.options.port
        const dataDir = await mkdtemp(join(await realpath(tmpdir()), "dtm-index-e2e-"))
        const indexPath = join(dataDir, "projects4-e2e.db")
        const versionPath = join(dataDir, "e2e_version.txt")
        const oldVersion = "0.4.0"
        const damagedIndex = Buffer.from("This file is not a SQLite database.")
        const sidecars = ["-wal", "-shm", "-journal"].map((suffix) => indexPath + suffix)
        const projectName = "test-project-a2.sqlite3"
        const projectFolder = join(dataDir, "draw-things-projects")
        const projectPath = join(projectFolder, projectName)
        const sourceProject = getTestDataPath("projects", projectName)
        let app: DesktopProcess | undefined
        let restarted = false

        try {
            await writeFile(indexPath, damagedIndex)
            await writeFile(versionPath, oldVersion)
            await mkdir(projectFolder)
            await copyFile(sourceProject, projectPath)
            const settingsDir = join(dataDir, "tauri-plugin-valtio")
            await mkdir(settingsDir)
            await writeFile(
                join(settingsDir, "e2e_settings.dev.json"),
                JSON.stringify({ "app.currentView": "projects" }),
            )

            app = await DesktopProcess.start(dataDir)
            await app.connect()
            const alert = $('[data-view-container="projects"] [role="alert"]')
            await expect(alert).toHaveText(expect.stringContaining("Projects could not start"))
            await expect(alert).toHaveText(expect.stringContaining(indexPath))
            await expect(alert).toHaveText(expect.stringContaining("add your watch folders again"))
            await expect($("button=Show DTM Data Folder")).toBeDisplayed()
            await expect($("#dt-projects")).not.toExist()

            await $("button=Metadata").click()
            await expect($("#metadata")).toBeDisplayed()
            const { src } = await sendCompareFixture("astro.png")
            await $("button=Compare").click()
            expect(await expectCompareImageA(src)).toEqual([512, 512])
            await $("button=Projects").click()

            await $("button=Reset Projects Database").click()
            const confirmation = $('[role="alertdialog"]')
            await expect(confirmation).toBeDisplayed()
            await confirmation.$("button=Cancel").click()
            await expect(confirmation).not.toBeDisplayed()
            expect(await readFile(indexPath)).toEqual(damagedIndex)
            expect(await readFile(versionPath, "utf8")).toBe(oldVersion)

            const [wal, shm, journal] = sidecars
            await writeFile(shm, "disposable sidecar")
            await writeFile(journal, "disposable sidecar")
            await mkdir(wal)
            await $("button=Reset Projects Database").click()
            await confirmation.$("button=Reset and Restart").click()
            await expect(confirmation.$('[role="alert"]')).toHaveText(expect.stringContaining(wal))
            expect(await readFile(indexPath)).toEqual(damagedIndex)
            expect(await readFile(shm, "utf8")).toBe("disposable sidecar")
            await rmdir(wal)
            await writeFile(wal, "disposable sidecar")

            await confirmation.$("button=Reset and Restart").click()
            await app.reconnectAfterRestart()
            restarted = true
            await expect($("#dt-projects")).toBeDisplayed()
            const currentVersion = await browser.execute(() => {
                const tauri = window.__TAURI__ as { app: typeof import("@tauri-apps/api/app") }
                return tauri.app.getVersion()
            })
            expect(await readFile(versionPath, "utf8")).toBe(currentVersion)
            expect(await readFile(indexPath)).not.toEqual(damagedIndex)
            for (const path of sidecars) {
                const contents = await readFile(path).catch((error: NodeJS.ErrnoException) => {
                    if (error.code !== "ENOENT") throw error
                    return null
                })
                expect(contents?.toString()).not.toBe("disposable sidecar")
            }
            expect(await readFile(projectPath)).toEqual(await readFile(sourceProject))

            await browser.execute((path) => {
                window.__E2E_FILE_PATH__ = path
            }, projectFolder)
            await $("aria/Add folder").click()
            await expect($(`div=${projectFolder}`)).toBeDisplayed()
            await $("aria/Close dialog").click()
            await expect(DTProjects.projectA).toBeDisplayed()
        } finally {
            try {
                if (restarted) await app?.close()
            } finally {
                try {
                    await browser.reloadSession({ hostname: "127.0.0.1", port: runnerPort })
                } finally {
                    try {
                        await app?.stop()
                    } finally {
                        await rm(dataDir, { recursive: true, force: true })
                    }
                }
            }
        }
    })
})
