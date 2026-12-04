import { decode } from "fast-png"
import { Key } from "webdriverio"
import App from "../pageobjects/App"
import { expectCompareImageA, hoverOpenCompareSelector, sendCompareFixture } from "../util/compare"

type Point = { x: number; y: number }
type Rect = Point & { width: number; height: number }

const viewport = () => $("#image-compare-viewport")
const divider = () => $("#image-compare-divider")
const button = (name: string) => $(`button[aria-label="${name}"]`)
const chooser = () => $('[data-testid="comparison-image-selector"]')
const outline = () => $('[role="group"][aria-label="Image B alignment"]')
const imageA = () => $("#img-a")

async function rect(element: ChainablePromiseElement): Promise<Rect> {
    return (await element.execute((el) => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return { x, y, width, height }
    })) as Rect
}

function point({ x, y, width, height }: Rect, u = 0.5, v = 0.5): Point {
    return { x: Math.round(x + u * width), y: Math.round(y + v * height) }
}

async function drag(from: Point, dx: number, dy: number, whileHeld?: () => Promise<void>) {
    // Embedded actions dispatch synthetic events. Keep the actual desktop mouse
    // from joining that gesture while the E2E window is in front.
    await browser.execute(() => {
        const controller = new AbortController()
        window.addEventListener(
            "pointermove",
            (event) => {
                if (event.isTrusted) event.stopImmediatePropagation()
            },
            { capture: true, signal: controller.signal },
        )
        window.addEventListener("wdio:compare-drag-end", () => controller.abort(), { once: true })
    })
    try {
        await browser
            .action("pointer", { id: "compare-drag" })
            .move(from)
            .down()
            .move({ x: from.x + dx, y: from.y + dy })
            .perform(true)
        await whileHeld?.()
    } finally {
        try {
            await browser.action("pointer", { id: "compare-drag" }).up().perform()
        } finally {
            await browser.execute(() => window.dispatchEvent(new Event("wdio:compare-drag-end")))
        }
    }
}

async function hover(element: ChainablePromiseElement, enter: boolean) {
    // Embedded pointer actions omit mouseover and mouseout.
    await element.execute((el, enter) => {
        el.dispatchEvent(
            new MouseEvent(enter ? "mouseover" : "mouseout", {
                bubbles: true,
                relatedTarget: document.body,
            }),
        )
    }, enter)
}

async function setSlider(thumb: ChainablePromiseElement, fraction: number) {
    const previous = await thumb.getAttribute("aria-valuenow")
    if (previous === null) throw new Error("Slider has no current value")
    const at = point(await rect(thumb.$("..")), fraction)
    await browser.action("pointer").move(at).down().up().perform()
    await expect(thumb).not.toHaveAttribute("aria-valuenow", previous)
    return Number(await thumb.getAttribute("aria-valuenow"))
}

async function screenshotPixel(at: Point) {
    const { width, height, channels, data } = decode(
        Buffer.from(await browser.takeScreenshot(), "base64"),
    )
    const screen = await browser.execute(() => ({ width: innerWidth, height: innerHeight }))
    const x = Math.floor((at.x * width) / screen.width)
    const y = Math.floor((at.y * height) / screen.height)
    const offset = (y * width + x) * channels
    return Array.from(data.slice(offset, offset + 3))
}

async function dividerBoundary() {
    return await browser.execute(() => {
        const divider = document.querySelector("#image-compare-divider")?.getBoundingClientRect()
        const layer = document.querySelector("#img-b-slider")?.parentElement?.parentElement
        if (!divider || !layer) throw new Error("Slider divider or image B layer is missing")
        const bounds = layer.getBoundingClientRect()
        const clip = getComputedStyle(layer).clipPath.match(
            /^inset\(0(?:px)? 0(?:px)? 0(?:px)? ([\d.]+)%\)$/,
        )
        return {
            divider: divider.x + divider.width / 2,
            boundary: clip ? bounds.x + (bounds.width * Number(clip[1])) / 100 : null,
        }
    })
}

async function swapDisplay() {
    return await browser.execute(() => {
        const layer = document.querySelector("#img-b-alt")?.parentElement
        if (!layer) throw new Error("Swap image B layer is missing")
        const style = getComputedStyle(layer)
        return {
            side: style.visibility === "visible" ? "B" : "A",
            duration: Number.parseFloat(style.animationDuration),
            playState: style.animationPlayState,
            time: layer.getAnimations()[0]?.currentTime,
        }
    })
}

async function panes() {
    return await browser.execute(() => {
        const layout = document.querySelector("#image-compare-sbs")
        if (!layout) throw new Error("Side-by-side layout is missing")
        const [a, b] = Array.from(layout.children, (el) => el.getBoundingClientRect())
        const relativeImage = (id: string, pane: DOMRect) => {
            const image = document.querySelector(id)
            if (!image) throw new Error(`Compare image ${id} is missing`)
            const { x, y, width } = image.getBoundingClientRect()
            return { x: x - pane.x, y: y - pane.y, width }
        }
        return {
            a: a.toJSON() as Rect,
            b: b.toJSON() as Rect,
            imageA: relativeImage("#img-a", a),
            imageB: relativeImage("#img-b-sbs", b),
        }
    })
}

async function waitForZoomToSettle(minWidth: number) {
    let previousWidth = 0
    let current = await panes()
    await browser.waitUntil(
        async () => {
            current = await panes()
            const width = current.imageA.width
            const settled = width > minWidth && Math.abs(width - previousWidth) < 0.05
            previousWidth = width
            return settled
        },
        { timeoutMsg: "Wheel over A did not settle at an enlarged scale" },
    )
    return current
}

async function alignmentValues() {
    const settings = button("Adjust alignment")
    await settings.click()
    const fields = ["X offset", "Y offset", "Scale X (%)", "Scale Y (%)"].map((label) =>
        $(
            `//*[@data-part="label" and normalize-space(.)="${label}"]/ancestor::*[@data-part="root"]//input`,
        ),
    )
    await fields[0].waitForDisplayed()
    const values = await Promise.all(fields.map(async (field) => Number(await field.getValue())))
    await settings.click()
    await fields[0].waitForDisplayed({ reverse: true })
    return { x: values[0], y: values[1], scaleX: values[2], scaleY: values[3] }
}

function expectSameRect(actual: Rect, expected: Rect) {
    // Popover focus can nudge the WebView layout by a CSS pixel.
    expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(actual.width - expected.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(actual.height - expected.height)).toBeLessThanOrEqual(1)
}

describe("Compare modes", () => {
    before(async () => {
        // The packaged E2E window starts hidden, which can suspend WebKit animations.
        await browser.execute(async () => {
            const invoke = window.__TAURI__?.core?.invoke
            if (!invoke) throw new Error("Tauri window commands are unavailable")
            await invoke("plugin:window|show", { label: "main" })
            await invoke("plugin:window|set_focus", { label: "main" })
        })
        await browser.execute(() => window.__reset_media_store())
        await App.selectView("metadata")
        const first = await sendCompareFixture("astro.png")
        const second = await sendCompareFixture("astro2.png", first.src)
        expect(second.src).not.toBe(first.src)

        const compare = $("button=Compare")
        await compare.click()
        await expect(compare).toHaveAttribute("aria-current", "page")
        await hoverOpenCompareSelector()
        await chooser()
            .$('[aria-label^="Select image "][aria-label$=" for B"][aria-pressed="true"]')
            .waitForExist()
        await hover(chooser(), false)
        await chooser().waitForDisplayed({ reverse: true })

        await button("Slider").click()
        expect(await expectCompareImageA(first.src)).toEqual([512, 512])
        await expect($("#img-b-slider")).toHaveAttribute("src", second.src)
        await $("#img-b-slider").execute((el) => (el as HTMLImageElement).decode())
    })

    it("keeps the Slider divider and A/B boundary at the dragged position", async () => {
        await button("No effect").click()
        const start = await dividerBoundary()
        expect(start.boundary).toBeCloseTo(start.divider, 1)
        const frame = await rect(viewport())
        expect(start.divider).toBeCloseTo(frame.x + frame.width / 2, 1)
        const distance = Math.round(frame.width * 0.15)
        let held = start
        await drag(point(await rect(divider())), distance, 0, async () => {
            await browser
                .waitUntil(
                    async () => {
                        held = await dividerBoundary()
                        return (
                            Math.abs(held.divider - start.divider - distance) < 2 &&
                            held.boundary !== null &&
                            Math.abs(held.boundary - held.divider) < 1
                        )
                    },
                    { timeoutMsg: "The divider and B clipping edge did not follow the pointer" },
                )
                .catch((error) => {
                    throw new Error(
                        `Slider did not move and clip together from ${JSON.stringify(start)} to ${JSON.stringify(held)} for drag of ${distance}px`,
                        { cause: error },
                    )
                })
        })
        await browser.waitUntil(() =>
            divider().execute((el) => getComputedStyle(el).cursor !== "none"),
        )
        expect(await dividerBoundary()).toEqual(held)
    })

    it("retains Difference gain and shows the full effect only while Shift is held", async () => {
        await button("Difference").click()
        await expect(button("Difference")).toHaveAttribute("aria-pressed", "true")
        const settings = button("Slider effect settings")
        await hover(settings, true)
        const gainSlider = $(
            '//*[@data-part="label" and normalize-space(.)="Gain"]/ancestor::*[@data-part="root"]//*[@role="slider"]',
        )
        await gainSlider.waitForDisplayed()
        const gain = await setSlider(gainSlider, 0.85)
        expect(gain).toBeGreaterThan(10)
        await hover(settings, false)
        await gainSlider.waitForDisplayed({ reverse: true })
        await hover(settings, true)
        await gainSlider.waitForDisplayed()
        await expect(gainSlider).toHaveAttribute("aria-valuenow", String(gain))
        await hover(settings, false)
        await gainSlider.waitForDisplayed({ reverse: true })

        const at = point(await rect(imageA()), 0.25, 0.52)
        const center = (await dividerBoundary()).divider
        expect(center - at.x).toBeGreaterThan(30)
        const split = await screenshotPixel(at)
        await browser.action("key", { id: "compare-shift" }).down(Key.Shift).perform(true)
        try {
            await browser.waitUntil(
                async () => {
                    const full = await screenshotPixel(at)
                    return full.some((value, i) => Math.abs(value - split[i]) > 12)
                },
                { timeoutMsg: "Difference did not change the rendered pixel away from the split" },
            )
        } finally {
            await browser.action("key", { id: "compare-shift" }).up(Key.Shift).perform()
        }
        await browser.waitUntil(
            async () => (await screenshotPixel(at)).every((value, i) => value === split[i]),
            { timeoutMsg: "Releasing Shift did not restore the split pixel" },
        )
        expect((await dividerBoundary()).divider).toBe(center)
    })

    it("alternates both Swap images and pauses and resumes at the chosen speed with Space", async () => {
        await button("Swap").click()
        const waitForSide = async (side: string) => {
            const showing = await browser.executeAsync(
                (side: string, done: (result: boolean) => void) => {
                    const until = performance.now() + 5000
                    const layer = document.querySelector("#img-b-alt")?.parentElement
                    if (!layer) return done(false)
                    const check = () => {
                        if ((getComputedStyle(layer).visibility === "visible" ? "B" : "A") === side)
                            done(true)
                        else if (performance.now() >= until) done(false)
                        else setTimeout(check, 40)
                    }
                    check()
                },
                side,
            )
            if (!showing) {
                throw new Error(
                    `Swap did not show image ${side}: ${JSON.stringify(await swapDisplay())}`,
                )
            }
        }
        await waitForSide("A")
        await waitForSide("B")

        const speed = $('[role="slider"][aria-label="Alternation speed"]')
        const chosen = await setSlider(speed, 0.25)
        const duration = 4 / chosen
        expect((await swapDisplay()).duration).toBeCloseTo(duration, 4)

        await viewport().execute((el) => (el as HTMLElement).focus({ preventScroll: true }))
        await expect(viewport()).toBeFocused()
        await browser.keys(" ")
        await expect(speed).toHaveAttribute("aria-valuenow", "0")
        const paused = await swapDisplay()
        expect(paused.playState).toBe("paused")
        expect(typeof paused.time).toBe("number")
        const start = Date.now()
        await browser.waitUntil(
            async () => {
                const frame = await swapDisplay()
                expect(frame.side).toBe(paused.side)
                expect(frame.time).toBe(paused.time)
                return Date.now() - start >= paused.duration * 1000
            },
            { interval: 50 },
        )

        await browser.keys(" ")
        await expect(speed).toHaveAttribute("aria-valuenow", String(chosen))
        await waitForSide(paused.side === "A" ? "B" : "A")
        expect(await swapDisplay()).toMatchObject({ playState: "running" })
        expect((await swapDisplay()).duration).toBeCloseTo(duration, 4)
    })

    it("moves and proportionally resizes B while A stays fixed", async () => {
        await button("Align").click()
        await button("Reset alignment").click()
        const a = await rect(imageA())
        await drag(point(await rect(outline())), 40, 26)
        expectSameRect(await rect(imageA()), a)
        const moved = await alignmentValues()
        expect(moved.x).toBeGreaterThan(0)
        expect(moved.y).toBeGreaterThan(0)
        expect(moved).toMatchObject({ scaleX: 100, scaleY: 100 })

        await drag(point(await rect($('[data-alignment-handle="nw"]'))), 42, 42)
        const resized = await alignmentValues()
        expect(resized.x).toBeGreaterThan(moved.x)
        expect(resized.y).toBeGreaterThan(moved.y)
        expect(resized.scaleX).toBeLessThan(100)
        expect(resized.scaleY).toBeCloseTo(resized.scaleX, 3)
        expectSameRect(await rect(imageA()), a)
    })

    it("scales B around a fixed pin and resets the offsets, scales, and marker", async () => {
        await button("Align").click()
        await button("Reset alignment").click()
        const a = await rect(imageA())
        const b = await rect(outline())
        const pinPoint = point(b, 0.35, 0.35)
        const pin = button("Remove alignment pin")
        await button("Pin").click()
        await expect(button("Pin")).toHaveAttribute("aria-pressed", "true")
        await browser.action("pointer").move(pinPoint).down().up().perform()
        await pin.waitForDisplayed()
        const marker = await rect(pin)
        expect(point(marker)).toEqual(pinPoint)

        await drag(point(b, 0.65, 0.65), 32, 32)
        const scaled = await rect(outline())
        expect(scaled.width).toBeGreaterThan(b.width)
        expect(scaled.height).toBeGreaterThan(b.height)
        const u = (pinPoint.x - b.x) / b.width
        const v = (pinPoint.y - b.y) / b.height
        expect(Math.abs(scaled.x + u * scaled.width - pinPoint.x)).toBeLessThan(1)
        expect(Math.abs(scaled.y + v * scaled.height - pinPoint.y)).toBeLessThan(1)
        expectSameRect(await rect(pin), marker)
        expectSameRect(await rect(imageA()), a)

        await button("Reset alignment").click()
        await expect(pin).not.toExist()
        expect(await alignmentValues()).toEqual({ x: 0, y: 0, scaleX: 100, scaleY: 100 })
        expectSameRect(await rect(outline()), b)
        expectSameRect(await rect(imageA()), a)
    })

    it("changes pane placement and synchronizes wheel zoom and primary-button pan", async () => {
        const previous = await browser.execute(() => window.__set_zoom_mode("scroll"))
        try {
            await button("Side-by-side").click()
            await button("Horizontal layout").click()
            await expect(button("Horizontal layout")).toHaveAttribute("aria-pressed", "true")
            const stacked = await panes()
            expect(stacked.a.x).toBeCloseTo(stacked.b.x, 1)
            expect(stacked.a.y + stacked.a.height).toBeCloseTo(stacked.b.y, 1)

            await button("Vertical layout").click()
            await expect(button("Vertical layout")).toHaveAttribute("aria-pressed", "true")
            const adjacent = await panes()
            expect(adjacent.a.y).toBeCloseTo(adjacent.b.y, 1)
            expect(adjacent.a.x + adjacent.a.width).toBeCloseTo(adjacent.b.x, 1)

            const zoomPoint = point(adjacent.a)
            await browser
                .action("wheel")
                .scroll({ ...zoomPoint, deltaX: 0, deltaY: -600 })
                .perform()
            const zoomed = await waitForZoomToSettle(adjacent.imageA.width * 1.2)
            expect(zoomed.imageA.width / adjacent.imageA.width).toBeCloseTo(
                zoomed.imageB.width / adjacent.imageB.width,
                2,
            )
            await drag(point(adjacent.b), 30, 24)
            await browser
                .waitUntil(async () => (await panes()).imageB.x > zoomed.imageB.x + 20, {
                    timeoutMsg: "Dragging over B did not pan the images",
                })
                .catch(async (error) => {
                    throw new Error(
                        `Pan from ${JSON.stringify(zoomed)} ended at ${JSON.stringify(await panes())}`,
                        { cause: error },
                    )
                })
            const panned = await panes()
            expect(panned.imageA.x - zoomed.imageA.x).toBeCloseTo(
                panned.imageB.x - zoomed.imageB.x,
                1,
            )
            expect(panned.imageA.y - zoomed.imageA.y).toBeCloseTo(
                panned.imageB.y - zoomed.imageB.y,
                1,
            )
            expect(panned.imageB.y - zoomed.imageB.y).toBeGreaterThan(15)
            expect(panned.imageA.width).toBeCloseTo(zoomed.imageA.width, 1)
            expect(panned.imageB.width).toBeCloseTo(zoomed.imageB.width, 1)
        } finally {
            await browser.execute((mode) => window.__set_zoom_mode(mode), previous)
        }
    })
})
