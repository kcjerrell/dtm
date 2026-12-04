import path from "node:path"
import App from "../pageobjects/App"
import DTProjects from "../pageobjects/DTProjects"
import {
    compareThumbnail,
    expectCompareImageA,
    openCompareSelector,
    sendToCompare,
    waitForMediaItem,
} from "../util/compare"
import { cmdClick, shiftClick } from "../util/helpers"
import { getTestDataPath } from "../util/paths"
import { mountFolderB, resetProjects } from "../util/projects"

const testProjectsDir = getTestDataPath("temp")
const detailsOverlay = () => $("#details-overlay")

async function closeSettings() {
    const close = $("aria/Close dialog")
    await close.execute((element) => element.scrollIntoView({ behavior: "instant" }))
    await close.click()
}

async function openProjectImage(project: string, previewId: number) {
    await App.selectView("projects")
    if (await DTProjects.imageToolbar.clearProjects.isExisting()) {
        await DTProjects.imageToolbar.clearProjects.click()
    }
    await DTProjects.selectProject(project)
    const projectId = await DTProjects.getProjectId(project)
    const item = $(
        `[data-testid="image-item"]:has(img[src="dtm://dtproject/thumbhalf/${projectId}/${previewId}"])`,
    )
    await item.waitForDisplayed()
    await item.execute((element) =>
        element.scrollIntoView({ behavior: "instant", block: "center" }),
    )
    await item.waitForClickable()
    // In offscreen WebKit the opacity transition can leave an open dialog unpainted.
    await detailsOverlay().execute((element) =>
        (element as HTMLElement).style.setProperty("transition", "none", "important"),
    )
    await item.click()
    await detailsOverlay().waitForDisplayed()
}

async function expectProjectImageInCompare(project: string, nodeId: number, tensorId: string) {
    const item = await waitForMediaItem(
        (item) => item.source.tensorId === tensorId && !!item.$col.icompare,
        `${project} tensor ${tensorId} in Compare`,
    )
    expect(path.basename(item.source.projectFile ?? "")).toBe(`${project}.sqlite3`)
    expect(item.source.nodeId).toBe(nodeId)
    expect(item.type).toBe("png")

    await browser.keys("Escape")
    await detailsOverlay().waitForDisplayed({ reverse: true })
    await openCompareSelector()
    await expect(compareThumbnail(item.thumbUrl)).toBeDisplayed()
    expect(await expectCompareImageA(item.url)).toEqual([512, 512])
}

async function useClipAnimationFrames() {
    // Offscreen WebKit can suspend requestAnimationFrame while the clip is seeking.
    await browser.execute(() => {
        const requestFrame = window.requestAnimationFrame
        const cancelFrame = window.cancelAnimationFrame
        window.requestAnimationFrame = (callback) =>
            -window.setTimeout(() => callback(performance.now()), 16)
        window.cancelAnimationFrame = (id) => {
            if (id < 0) window.clearTimeout(-id)
            else cancelFrame.call(window, id)
        }
        window.addEventListener(
            "wdio:restore-clip-animation-frames",
            () => {
                window.requestAnimationFrame = requestFrame
                window.cancelAnimationFrame = cancelFrame
            },
            { once: true },
        )
    })
    return () =>
        browser.execute(() => {
            window.dispatchEvent(new Event("wdio:restore-clip-animation-frames"))
        })
}

describe("Projects", () => {
    let failed = false

    before(async () => {
        // In the packaged E2E app the window starts hidden, which suspends video frame updates.
        await browser.execute(async () => {
            const invoke = window.__TAURI__?.core?.invoke
            if (!invoke) throw new Error("Tauri window commands are unavailable")
            await invoke("plugin:window|show", { label: "main" })
            await invoke("plugin:window|set_focus", { label: "main" })
        })
    })

    afterEach(function () {
        if (this.currentTest?.state === "failed") {
            failed = true
        }
    })
    beforeEach(function () {
        if (failed) {
            this.skip()
        }
    })

    it("can add a watchfolder", async () => {
        // reset data
        await App.clearAllData()

        await resetProjects()

        // go to projects view
        await App.selectView("projects")
        await DTProjects.selectTab("projects")

        // assert settings panel appears
        await expect($("p*=Settings")).toBeDisplayedInViewport()

        // add a watchfolder
        const projectsAPath = path.resolve(path.join(testProjectsDir, "folder-a"))

        await browser.execute((folderPath) => {
            // inject folder path to bypass native dialog
            ;(window as any).__E2E_FILE_PATH__ = folderPath
        }, projectsAPath)

        await $("aria/Add folder").click()

        // ideally would confirm progress bar appears, but it goes by too fast with these projects
        // await progressBarWait
        // await $("div*=images scanned").waitForDisplayed({ timeout: 5000, reverse: true })

        // assert folder was added
        await expect($(`div=${projectsAPath}`)).toBeDisplayedInViewport()

        await closeSettings()

        await expect($("div=test-project-a2")).toBeDisplayedInViewport()
        await expect($("div=test-project-c-9")).toBeDisplayedInViewport()

        await DTProjects.settings.click()

        // assert settings panel appears
        await expect($("p*=Settings")).toBeDisplayedInViewport()

        // add a watchfolder
        const projectsBPath = mountFolderB()

        await browser.execute((folderPath) => {
            // inject folder path to bypass native dialog
            ;(window as any).__E2E_FILE_PATH__ = folderPath
        }, projectsBPath)

        await $("aria/Add folder").click()

        // assert folder was added
        await expect($(`div=${projectsBPath}`)).toBeDisplayedInViewport()

        await closeSettings()

        await expect($("div=test-project-e2")).toBeDisplayedInViewport()
    })

    it("sends a still image from the Projects details toolbar to Compare A", async () => {
        await browser.execute(() => window.__reset_media_store())
        await openProjectImage("test-project-a2", 174466878)

        await sendToCompare(
            detailsOverlay().$("aria/Send to Compare"),
            "success",
            "Image added to Compare",
        )
        await expectProjectImageInCompare("test-project-a2", 10, "tensor_history_174466878")
    })

    it("sends a non-first clip frame from the Projects details toolbar as a still image", async () => {
        await browser.execute(() => window.__reset_media_store())
        const restoreAnimationFrames = await useClipAnimationFrames()
        try {
            await openProjectImage("test-project-e2", 195272171)

            const seekbar = detailsOverlay().$("aria/Video seekbar")
            await seekbar.waitForDisplayed()
            const frameNumber = detailsOverlay().$("aria/Play video")
            // Clip 5 has 17 frames. Aim inside the ninth frame's range to allow pixel rounding.
            const width = await seekbar.getSize("width")
            const offset = Math.round(width / 32)
            try {
                await browser
                    .action("pointer", { id: "clip-seek" })
                    .move({ origin: seekbar, x: -offset })
                    .down()
                    .perform(true)
                await expect(frameNumber).toHaveText(expect.stringMatching(/^\d+$/))
                await browser
                    .action("pointer", { id: "clip-seek" })
                    .move({ origin: seekbar, x: offset })
                    .perform(true)
                await expect(frameNumber).toHaveText("9")
            } finally {
                await browser.releaseActions()
            }

            await sendToCompare(
                detailsOverlay().$("aria/Send frame to Compare"),
                "success",
                "Image added to Compare",
            )
            await expectProjectImageInCompare("test-project-e2", 87, "tensor_history_110663666")
        } finally {
            await restoreAnimationFrames()
        }
    })

    it("can select, hide, show projects", async () => {
        await App.selectView("projects")
        await DTProjects.imageToolbar.clearProjects.click()
        const initialImageCount = await DTProjects.getTotalImages()
        expect(initialImageCount).toBeGreaterThan(0)
        const initialProjectCount = await DTProjects.getTotalProjects()
        expect(initialProjectCount).toBeGreaterThan(0)

        // select a project
        await DTProjects.selectProject("test-project-a2")

        // assert project is selected, images have changed, and "1 project" appears in the statusbar
        await expect(DTProjects.imageToolbar.projects).toHaveText("1 project", {
            containing: true,
        })

        // click hide project button
        await DTProjects.hideSelectedProject()

        // assert project is removed from list, statusbar entry is removed, and "show hidden projects" group appears in project list
        await DTProjects.getProject("test-project-a2").waitForDisplayed({
            reverse: true,
        })
        await DTProjects.imageToolbar.projects.waitForDisplayed({ reverse: true })
        await DTProjects.showHiddenProjects.waitForDisplayed()
        expect(await DTProjects.getTotalImages()).toBeLessThan(initialImageCount)

        // click "show hidden projects" to expand the group
        await DTProjects.showHiddenProjects.click()

        // assert project name appears and "show hidden projects" changes to "hide projects"
        await DTProjects.getProject("test-project-a2").waitForDisplayed()
        await DTProjects.hideProjects.waitForDisplayed()

        // select project
        await DTProjects.selectProject("test-project-a2")

        // assert project is selected, "1 project" is in statusbar, and "No images found in project" appears in the image grid
        await expect(DTProjects.imageToolbar.projects).toHaveText("1 project", {
            containing: true,
        })
        await expect($("div*=No images found in this project")).toBeDisplayed()

        // click show project
        await DTProjects.showSelectedProject()

        // assert project appears in list with an image count, and hidden projects group is removed
        await new Promise((resolve) => setTimeout(resolve, 1000))
        await expect(DTProjects.getProject("test-project-a2")).toBeDisplayed()
        await expect(DTProjects.showHiddenProjects).not.toExist()

        // select both projects with shift click
        await DTProjects.selectProject("test-project-a2")
        await expect(DTProjects.imageToolbar.projects).toHaveText("1 project", {
            containing: true,
        })
        await shiftClick(DTProjects.getProject("test-project-c-9"))
        await expect(DTProjects.imageToolbar.projects).toHaveText("2 projects", {
            containing: true,
        })

        // clear selection with toolbar
        await DTProjects.imageToolbar.clearProjects.click()
        await expect(DTProjects.imageToolbar.projects).not.toExist()

        // reselect both using cmd+click
        await DTProjects.selectProject("test-project-a2")
        await expect(DTProjects.imageToolbar.projects).toHaveText("1 project", {
            containing: true,
        })
        await cmdClick(DTProjects.getProject("test-project-c-9"))
        await expect(DTProjects.imageToolbar.projects).toHaveText("2 projects", {
            containing: true,
        })
    })
})
