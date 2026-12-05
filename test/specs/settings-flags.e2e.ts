import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expectCompareImageA, sendCompareFixture } from "../util/compare"
import { DesktopProcess } from "../util/desktopProcess"
import { setTestOverride } from "../util/helpers"

const whatsNew = '[role="status"][id="toast:whats-new"][data-state="open"]'
const controlsNotice =
    '//*[@role="status" and @data-state="open" and .//*[@data-part="title" and normalize-space(.)="Controls have changed"]]'
const previewImage = '[data-testid="zoom-preview-image"]'

async function afterRender() {
    // Let React commit toast updates from effects and their queued microtasks.
    await browser.executeAsync((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done(true)))
    })
}

async function dismissToast(toast: ChainablePromiseElement) {
    await toast.$('[data-part="close-trigger"]').click()
    await expect(toast).not.toExist()
}

async function expectOneControlsNotice(instructions: string) {
    const toast = $(controlsNotice)
    await toast.waitForExist()
    await afterRender()
    expect(await $$(controlsNotice).length).toBe(1)
    await expect(toast.$('[data-part="description"]')).toHaveText(
        expect.stringContaining(instructions),
    )
    return toast.getAttribute("id")
}

async function openPreviewOverCompare(src: string) {
    await $("#img-a").execute((image) => window.__showImagePreview(image as HTMLImageElement))
    const preview = $(previewImage)
    await expect(preview).toHaveAttribute("src", src)
    await expect(preview).toBeDisplayed()
    // Compare must stay active so its React Activity keeps the zoom effects connected.
    await expect(
        $(
            '[data-current-view="compare"] [data-view-container="compare"][data-activity-mode="visible"] #image-compare-viewport',
        ),
    ).toBeDisplayed()
}

describe("Settings flags", () => {
    let app: DesktopProcess | undefined
    let dataDir: string
    let settingsFile: string
    let runnerPort: number | undefined

    before(() => {
        runnerPort = browser.options.port
    })

    beforeEach(async () => {
        dataDir = await mkdtemp(join(await realpath(tmpdir()), "dtm-settings-e2e-"))
        const storeDir = join(dataDir, "tauri-plugin-valtio")
        await mkdir(storeDir)
        settingsFile = join(storeDir, "e2e_settings.dev.json")
    })

    afterEach(async () => {
        try {
            if (app) await browser.reloadSession({ hostname: "127.0.0.1", port: runnerPort })
        } finally {
            try {
                await app?.stop()
            } finally {
                app = undefined
                await rm(dataDir, { recursive: true, force: true })
            }
        }
    })

    async function launch() {
        app = await DesktopProcess.start(dataDir, { timerAnimationFrames: true })
        await app.connect()
        await expect($("[data-current-view]")).toBeDisplayed()
        await browser.waitUntil(() => browser.execute(() => !!window.__whatsNewChecked), {
            timeoutMsg: "DTM did not start its What's New check",
        })
        await browser.execute(() => window.__whatsNewChecked)
        await afterRender()
        return app
    }

    async function readSettings(): Promise<Record<string, unknown> & { "app.flags"?: string[] }> {
        return JSON.parse(await readFile(settingsFile, "utf8"))
    }

    it("shows What's New once per version across normal app restarts", async () => {
        const initial = await launch()
        const version = await browser.execute(() => {
            const { app } = (
                window as unknown as { __TAURI__: { app: typeof import("@tauri-apps/api/app") } }
            ).__TAURI__
            return app.getVersion()
        })
        await browser.execute(() => window.__resetFlags())
        await browser.waitUntil(async () => (await readSettings())["app.flags"]?.length === 0, {
            timeoutMsg: "DTM did not persist the cleared flags",
        })
        await initial.close()

        const priorFlag = "v0.6.0"
        const currentFlag = `v${version}`
        expect(priorFlag).not.toBe(currentFlag)
        await writeFile(
            settingsFile,
            JSON.stringify({ ...(await readSettings()), "app.flags": [priorFlag] }),
        )

        const upgraded = await launch()
        const toast = $(whatsNew)
        await expect(toast.$('[data-part="title"]')).toHaveText(`What's new in DTM ${version}`)
        await browser.waitUntil(
            async () => (await readSettings())["app.flags"]?.includes(currentFlag),
            {
                timeoutMsg: `DTM did not persist the ${currentFlag} flag`,
            },
        )
        expect((await readSettings())["app.flags"]).toEqual(
            expect.arrayContaining([priorFlag, currentFlag]),
        )
        await dismissToast(toast)
        await upgraded.close()

        await launch()
        expect(await $(whatsNew).isExisting()).toBe(false)
    })

    it("shows one controls notice per mode change with Compare and preview open", async () => {
        await launch()
        if (await $(whatsNew).isExisting()) await dismissToast($(whatsNew))
        await setTestOverride({ skipDropFocus: true })
        const { src } = await sendCompareFixture("astro.png")
        await $("button=Compare").click()
        expect(await expectCompareImageA(src)).toEqual([512, 512])
        await openPreviewOverCompare(src)

        expect(await browser.execute(() => window.__setZoomMode("scroll"))).toBe("pinch")
        const mouseNotice = await expectOneControlsNotice("Zoom: Scroll to zoom in and out")
        await dismissToast($(controlsNotice))
        await $(previewImage).click()
        await expect($(previewImage)).not.toExist()
        await openPreviewOverCompare(src)
        await afterRender()
        expect(await $$(controlsNotice).length).toBe(0)

        expect(await browser.execute(() => window.__setZoomMode("pinch"))).toBe("scroll")
        const trackpadNotice = await expectOneControlsNotice("Zoom: Pinch to zoom in and out")
        expect(trackpadNotice).not.toBe(mouseNotice)
    })
})
