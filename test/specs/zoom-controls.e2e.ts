import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import App from "../pageobjects/App"
import Metadata from "../pageobjects/Metadata"
import { expectCompareImageA, loadMetadataFixture, sendCompareFixture } from "../util/compare"
import { DesktopProcess } from "../util/desktopProcess"

type ZoomMode = Parameters<Window["__setZoomMode"]>[0]
type Rect = Pick<DOMRect, "x" | "y" | "width" | "height">

const previewImage = '[data-testid="zoom-preview-image"]'
const compareImage = "#img-a"
const compareViewport = "#image-compare-viewport"
const fixture = "astro.png"
const zoomFactor = 2.2
const panX = 32
const panY = 24

const near = (value: number, expected: number) => Math.abs(value - expected) < 1

async function waitForRect(selector: string, matches: (rect: Rect) => boolean, timeoutMsg: string) {
    let rect: Rect | null | undefined
    await browser
        .waitUntil(
            async () => {
                rect = await browser.execute((selector) => {
                    const image = document.querySelector<HTMLImageElement>(selector)
                    if (!image?.complete || !image.naturalWidth || !image.checkVisibility())
                        return null
                    const { x, y, width, height } = image.getBoundingClientRect()
                    return width > 0 && height > 0 ? { x, y, width, height } : null
                }, selector)
                return rect !== null && matches(rect)
            },
            { timeoutMsg },
        )
        .catch((cause) => {
            throw new Error(`${timeoutMsg}. Last image bounds: ${JSON.stringify(rect)}`, { cause })
        })
    if (!rect) throw new Error(timeoutMsg)
    return rect
}

async function openPreview() {
    const src = await loadMetadataFixture(fixture)
    await Metadata.currentImage.waitForDisplayed()
    await Metadata.currentImage.click()
    await expect($(previewImage)).toHaveAttribute("src", src)
    const bounds = await browser.execute(() => ({ width: innerWidth, height: innerHeight }))
    const size = Math.min(bounds.width, bounds.height)
    return waitForRect(
        previewImage,
        (rect) =>
            near(rect.width, size) &&
            near(rect.height, size) &&
            near(rect.x, (bounds.width - size) / 2) &&
            near(rect.y, (bounds.height - size) / 2),
        "Metadata preview did not reach its fitted bounds",
    )
}

async function openCompare() {
    const { src } = await sendCompareFixture(fixture)
    const compare = $("button=Compare")
    await compare.click()
    await expect(compare).toHaveAttribute("aria-current", "page")
    await $(compareViewport).waitForDisplayed()
    expect(await expectCompareImageA(src)).toEqual([512, 512])
    const bounds = (await $(compareViewport).execute((el) =>
        el.getBoundingClientRect().toJSON(),
    )) as Rect
    const fitted = await waitForRect(
        compareImage,
        (rect) =>
            near(rect.x + rect.width / 2, bounds.x + bounds.width / 2) &&
            near(rect.y + rect.height / 2, bounds.y + bounds.height / 2),
        "Compare image did not fit in the viewport",
    )
    return { fitted, bounds }
}

function point(rect: Rect, horizontal = 0.5) {
    return {
        x: Math.round(rect.x + rect.width * horizontal),
        y: Math.round(rect.y + rect.height / 2),
    }
}

async function waitForZoom(selector: string, fitted: Rect) {
    let previous: Rect | undefined
    return waitForRect(
        selector,
        (rect) => {
            // The image's position can still be settling after its scale reaches the target.
            const settled =
                previous &&
                Math.abs(rect.x - previous.x) < 0.1 &&
                Math.abs(rect.y - previous.y) < 0.1 &&
                Math.abs(rect.width - previous.width) < 0.1 &&
                Math.abs(rect.height - previous.height) < 0.1
            previous = rect
            return (
                !!settled &&
                near(rect.width, fitted.width * zoomFactor) &&
                near(rect.height, fitted.height * zoomFactor)
            )
        },
        `${selector} did not settle at ${zoomFactor} times its fitted size`,
    )
}

async function expectPan(selector: string, zoomed: Rect) {
    await waitForRect(
        selector,
        (rect) =>
            near(rect.x, zoomed.x + panX) &&
            near(rect.y, zoomed.y + panY) &&
            near(rect.width, zoomed.width) &&
            near(rect.height, zoomed.height),
        `${selector} did not translate by (${panX}, ${panY}) from ${JSON.stringify(zoomed)} at the zoomed scale`,
    )
}

async function scrollUp(at: ReturnType<typeof point>) {
    await browser
        .action("wheel")
        .scroll({ ...at, deltaX: 0, deltaY: -600 })
        .perform()
}

async function drag(at: ReturnType<typeof point>) {
    await browser
        .action("pointer")
        .move(at)
        .down()
        .move({ x: at.x + panX, y: at.y + panY })
        .up()
        .perform()
}

async function pinch(surface: string, at: ReturnType<typeof point>) {
    await $(surface).execute(
        (el, input) => {
            const { x, y, finalScale } = input as ReturnType<typeof point> & { finalScale: number }
            // WebKit exposes GestureEvent but disallows constructing it from script.
            for (const [type, scale] of [
                ["gesturestart", 1],
                ["gesturechange", 1.5],
                ["gesturechange", finalScale],
                ["gestureend", finalScale],
            ] as const) {
                el.dispatchEvent(
                    Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
                        scale,
                        clientX: x,
                        clientY: y,
                    }),
                )
            }
        },
        { ...at, finalScale: zoomFactor },
    )
}

async function twoFingerPan(surface: string, { x, y }: ReturnType<typeof point>) {
    await $(surface).execute(
        (el, init) => {
            el.dispatchEvent(
                new WheelEvent("wheel", {
                    ...(init as WheelEventInit),
                    deltaMode: WheelEvent.DOM_DELTA_PIXEL,
                }),
            )
        },
        { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaX: -panX, deltaY: -panY },
    )
}

describe("Zoom controls", () => {
    let app: DesktopProcess | undefined
    let dataDir: string | undefined
    let runnerPort: number | undefined
    let previousMode: ZoomMode | undefined

    before(() => {
        runnerPort = browser.options.port
    })

    beforeEach(async () => {
        dataDir = await mkdtemp(join(await realpath(tmpdir()), "dtm-zoom-e2e-"))
        app = await DesktopProcess.start(dataDir)
        await app.connect()
        await App.selectView("metadata")
    })

    afterEach(async () => {
        try {
            if (previousMode)
                await browser.execute((mode) => window.__setZoomMode(mode), previousMode)
        } finally {
            try {
                if (app) await browser.reloadSession({ hostname: "127.0.0.1", port: runnerPort })
            } finally {
                await app?.stop()
                if (dataDir) await rm(dataDir, { recursive: true, force: true })
                previousMode = undefined
                app = undefined
                dataDir = undefined
            }
        }
    })

    async function setMode(mode: ZoomMode) {
        previousMode = await browser.execute((mode) => window.__setZoomMode(mode), mode)
    }

    it("zooms and drags the Metadata preview with a mouse without closing it", async () => {
        await setMode("scroll")
        const fitted = await openPreview()
        // Keep coordinate-based input clear of the bottom-right notification stack.
        const at = point(fitted, 0.3)
        await scrollUp(at)
        const zoomed = await waitForZoom(previewImage, fitted)
        await drag(at)
        // The embedded driver emits a click only if the press and release coordinates match.
        // Exercise the preview's click suppression after releasing over the dragged image.
        await $(previewImage).execute(
            (el, release) => {
                el.dispatchEvent(new MouseEvent("click", release as MouseEventInit))
            },
            { bubbles: true, cancelable: true, clientX: at.x + panX, clientY: at.y + panY },
        )
        await expectPan(previewImage, zoomed)
        await expect($('[aria-label="Primary"]')).toHaveAttribute("inert", "")
    })

    it("zooms and drags the Compare image with a mouse", async () => {
        await setMode("scroll")
        const { fitted, bounds } = await openCompare()
        const at = point(bounds, 0.3)
        await scrollUp(at)
        const zoomed = await waitForZoom(compareImage, fitted)
        await drag(at)
        await expectPan(compareImage, zoomed)
    })

    it("pinches and pans the Metadata preview with trackpad input", async () => {
        await setMode("pinch")
        const fitted = await openPreview()
        const at = point(fitted)
        await pinch(previewImage, at)
        const zoomed = await waitForZoom(previewImage, fitted)
        await twoFingerPan(previewImage, at)
        await expectPan(previewImage, zoomed)
    })

    it("pinches and pans the Compare image with trackpad input", async () => {
        await setMode("pinch")
        const { fitted, bounds } = await openCompare()
        const at = point(bounds)
        await pinch(compareViewport, at)
        const zoomed = await waitForZoom(compareImage, fitted)
        await twoFingerPan(compareViewport, at)
        await expectPan(compareImage, zoomed)
    })
})
