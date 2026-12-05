// @vitest-environment jsdom

import { LogicalPosition } from "@tauri-apps/api/dpi"
import { motionValue } from "motion/react"
import { Activity, act, type PropsWithChildren } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useDragWindow } from "../../hooks/useDragWindow"
import { useZoomable } from "../preview/useZoomable"
import AlignMode from "./AlignMode"
import type { AlignmentHandle } from "./alignmentGeometry"
import { releaseRaster, renderRaster } from "./raster"
import { ImageCompareContext, type ImageCompareState } from "./state"

const setCursorPosition = vi.fn<(position: LogicalPosition) => Promise<void>>()
const startDragging = vi.fn(async () => {})
vi.mock("@tauri-apps/api/window", () => ({
    getCurrentWindow: () => ({ setCursorPosition, startDragging, onMoved: async () => () => {} }),
}))

// Observe pan targets without waiting for spring animation frames.
vi.mock("motion/react", async (importOriginal) => {
    const motion = await importOriginal<typeof import("motion/react")>()
    return { ...motion, useSpring: motion.useMotionValue }
})

vi.mock("@chakra-ui/react", () => ({
    Box: ({ children }: PropsWithChildren) => <div>{children}</div>,
}))
vi.mock("../toolbar/ToolbarButton", () => ({
    default: ({
        children,
        onClick,
        disabled,
        "aria-label": label,
        "aria-pressed": pressed,
    }: {
        children: React.ReactNode
        onClick?: () => void
        disabled?: boolean
        "aria-label"?: string
        "aria-pressed"?: boolean
    }) => (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            aria-pressed={pressed}
        >
            {children}
        </button>
    ),
}))
vi.mock("./AlignmentPanel", () => ({ default: () => null }))
vi.mock("../toolbar/ToolbarSection", () => ({
    ToolbarSection: ({ children }: PropsWithChildren) => <div>{children}</div>,
}))
vi.mock("./hooks", () => ({ useImageCompareHooks: () => testHooks }))
vi.mock("@/state/settings", () => ({
    useFlag: vi.fn().mockReturnValue([false, vi.fn()]),
    useSettingRef: () => ({ current: "pinch" }),
}))
vi.mock("../ui/toaster", () => ({
    toaster: { create: vi.fn() },
}))
vi.mock("./raster", () => ({
    renderRaster: vi.fn(),
    releaseRaster: vi.fn(),
}))

const testHooks = {
    zoomStyle: { x: motionValue(0), y: motionValue(0), scale: motionValue(1) },
    refs: {
        imgARef: { current: null as HTMLImageElement | null },
        viewportRef: { current: document.createElement("div") },
    },
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const captured = new WeakMap<Element, number>()
HTMLElement.prototype.setPointerCapture = function (id) {
    captured.set(this, id)
}
HTMLElement.prototype.hasPointerCapture = function (id) {
    return captured.get(this) === id
}
HTMLElement.prototype.releasePointerCapture = function () {
    captured.delete(this)
}
const cleanups: (() => void)[] = []
beforeEach(() => {
    setCursorPosition.mockReset().mockResolvedValue(undefined)
    startDragging.mockClear()
})
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) act(cleanup)
    vi.mocked(renderRaster).mockReset()
    vi.mocked(releaseRaster).mockReset()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

const isCursorHidden = () => document.documentElement.hasAttribute("data-align-dragging")

async function setup(
    imageAWidth = 100,
    imageAHeight = 100,
    imageBWidth = 200,
    imageBHeight = 200,
    viewportTop = 30,
) {
    let state = {} as ImageCompareState
    function Harness() {
        useDragWindow()
        const [Provider, current, snap] = ImageCompareContext.useCreate()
        const pan = useZoomable(testHooks.refs.viewportRef, { allowShiftDrag: true })
        testHooks.zoomStyle = pan.style
        state = current
        return (
            <Provider>
                <div ref={testHooks.refs.viewportRef} {...pan.handlers}>
                    <img ref={testHooks.refs.imgARef} alt="A original" src={snap.imageASrc} />
                    <Activity mode={snap.mode === "align" ? "visible" : "hidden"}>
                        <AlignMode.View />
                    </Activity>
                </div>
                <AlignMode.Settings />
            </Provider>
        )
    }
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => root.render(<Harness />))
    Object.defineProperties(testHooks.refs.viewportRef.current, {
        clientWidth: { value: 500 },
        clientHeight: { value: 500 },
        getBoundingClientRect: {
            value: () => ({ left: 20, top: viewportTop, width: 500, height: 500 }),
        },
    })
    await act(async () => {
        Object.assign(state, {
            mode: "align",
            alignDisplay: "both-edges",
            imageASrc: "a.png",
            imageBSrc: "b.png",
            viewportWidth: 500,
            viewportHeight: 500,
            imageAWidth,
            imageAHeight,
            imageBWidth,
            imageBHeight,
        })
    })
    cleanups.push(() => {
        root.unmount()
        container.remove()
    })
    const find = (label: string) => {
        const element = container.querySelector<HTMLElement>(
            `[aria-label="${label}"], [alt="${label}"]`,
        )
        if (!element) throw new Error(`Missing ${label}`)
        return element
    }
    const click = async (label: string) => {
        await act(async () => find(label).click())
    }
    const findHandle = (handle: AlignmentHandle) => {
        const element = container.querySelector<HTMLElement>(`[data-alignment-handle="${handle}"]`)
        if (!element) throw new Error(`Missing alignment handle ${handle}`)
        return element
    }
    const pointer = async (
        type: string,
        x: number,
        y: number,
        shiftKey = false,
        target = find("Image B alignment"),
        button = 0,
    ) => {
        await act(async () => {
            const event = new MouseEvent(type, {
                bubbles: true,
                clientX: x + 20,
                clientY: y + viewportTop,
                button,
                shiftKey,
            })
            Object.defineProperties(event, {
                pointerId: { value: 1 },
                pointerType: { value: "mouse" },
            })
            target.dispatchEvent(event)
        })
    }
    return { state, find, findHandle, click, pointer }
}

function rasterCanvas(width: number, height: number) {
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    return canvas
}

function mockRaster() {
    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        drawImage,
    } as unknown as CanvasRenderingContext2D)
    vi.mocked(renderRaster).mockImplementation(async (request) => {
        if (request.kind !== "edges") throw new Error("Expected an Align edge request")
        return rasterCanvas(request.width, request.height)
    })
    return drawImage
}

async function loadImage(image: HTMLElement, width: number, height: number) {
    await act(async () => {
        Object.defineProperties(image, {
            complete: { value: true, configurable: true },
            naturalWidth: { value: width, configurable: true },
            naturalHeight: { value: height, configurable: true },
        })
        image.dispatchEvent(new Event("load"))
    })
}

describe("Align mode", () => {
    it("paints generated edge buffers and reuses them across display modes and alignment", async () => {
        const drawImage = mockRaster()
        const { state, find, click } = await setup(5, 5, 5, 5)
        await loadImage(find("A original"), 5, 5)
        await loadImage(find("B original"), 5, 5)
        expect(find("A edges").getAttribute("width")).toBe("5")
        expect(find("B edges").getAttribute("width")).toBe("5")
        expect(find("B edges").style.opacity).toBe("1")
        expect(drawImage).toHaveBeenCalledTimes(2)
        expect(releaseRaster).toHaveBeenCalledTimes(2)
        await act(async () => {
            state.imageBOffset = { x: 10, y: 20 }
            state.imageBScaleX = -1
            state.imageBScaleY = 2
            testHooks.zoomStyle.x.set(50)
            testHooks.zoomStyle.scale.set(2)
        })
        expect(find("B edges").style.transform).toBe("scale(-1, 1)")
        expect(renderRaster).toHaveBeenCalledTimes(2)
        for (const smoothing of [false, true]) {
            await act(async () => {
                state.smoothing = smoothing
            })
            const rendering = smoothing ? "auto" : "pixelated"
            expect(find("A edges").style.imageRendering).toBe(rendering)
            expect(find("B edges").style.imageRendering).toBe(rendering)
            expect(renderRaster).toHaveBeenCalledTimes(2)
        }
        for (const label of ["Show original images", "Show B edges", "Show A and B edges"]) {
            await click(label)
            expect(renderRaster).toHaveBeenCalledTimes(2)
            expect(state.imageBOffset).toEqual({ x: 10, y: 20 })
            expect(state.imageBScaleX).toBe(-1)
            expect(state.imageBScaleY).toBe(2)
        }
        await act(async () => {
            Object.defineProperty(find("A original"), "complete", { value: false })
            state.imageASrc = "new-a.png"
            state.imagePairRevision++
        })
        expect(find("A edges").getAttribute("width")).toBe("0")
        expect(find("B edges").getAttribute("width")).toBe("5")
    })

    it("switches between original, white B edges, and filtered screen-blended edges", async () => {
        const { state, find, click, pointer } = await setup()
        expect(find("Show A and B edges").getAttribute("aria-pressed")).toBe("true")
        const redFilter = find("A edges").style.filter
        const blueFilter = find("B edges").style.filter
        expect(redFilter).toMatch(/^url\("?#.+-A"?\)$/)
        expect(blueFilter).toMatch(/^url\("?#.+-B"?\)$/)
        expect(find("A edges").style.display).toBe("block")
        expect(find("B edges").style.opacity).toBe("1")
        expect(find("B edges").style.mixBlendMode).toBe("screen")
        expect(find("B original").style.display).toBe("none")
        await click("Pin")
        await pointer("pointerdown", 100, 150)
        const pin = { ...state.pinState }

        await click("Show original images")
        expect(state.alignDisplay).toBe("original")
        expect(find("Show original images").getAttribute("aria-pressed")).toBe("true")
        expect(find("Show A and B edges").getAttribute("aria-pressed")).toBe("false")
        expect(find("B original").getAttribute("src")).toBe("b.png")
        expect(find("B original").style.display).toBe("block")
        expect(find("B original").style.opacity).toBe("0.5")
        expect(find("A edges").style.display).toBe("none")
        expect(find("B edges").style.display).toBe("none")

        await click("Show B edges")
        expect(state.alignDisplay).toBe("b-edges")
        expect(find("Show B edges").getAttribute("aria-pressed")).toBe("true")
        expect(find("Show original images").getAttribute("aria-pressed")).toBe("false")
        expect(find("B original").style.display).toBe("none")
        expect(find("A edges").style.display).toBe("none")
        expect(find("B edges").style.display).toBe("block")
        expect(find("B edges").style.opacity).toBe("0.8")
        expect(find("B edges").style.filter).toBe("none")
        expect(find("B edges").style.mixBlendMode).toBe("normal")

        await click("Show A and B edges")
        expect(state.alignDisplay).toBe("both-edges")
        expect(find("A edges").style.filter).toBe(redFilter)
        expect(find("B edges").style.filter).toBe(blueFilter)
        expect(find("B edges").style.opacity).toBe("1")
        expect(find("B edges").style.mixBlendMode).toBe("screen")
        expect(state.pinState).toEqual(pin)
        expect(state.alignPinEnabled).toBe(true)
    })

    it.each([
        [512, 512, 1024, 1024, 1024, 1024, 1024, 1024],
        [384, 512, 1024, 1024, 768, 1024, 1024, 1024],
        [512, 384, 1024, 1024, 1024, 768, 1024, 1024],
        [1024, 1024, 384, 512, 1024, 1024, 768, 1024],
        [512, 1024, 1024, 512, 512, 1024, 1024, 512],
        [512, 512, 512, 512, 512, 512, 512, 512],
    ])(
        "fits %sx%s and %sx%s to a shared edge resolution",
        async (aw, ah, bw, bh, expectedAW, expectedAH, expectedBW, expectedBH) => {
            mockRaster()
            const { find, state } = await setup(aw, ah, bw, bh)
            const imageA = find("A original")
            const imageB = find("B original")
            await loadImage(imageA, aw, ah)
            await loadImage(imageB, bw, bh)
            expect(find("A edges").getAttribute("width")).toBe(String(expectedAW))
            expect(find("A edges").getAttribute("height")).toBe(String(expectedAH))
            expect(find("B edges").getAttribute("width")).toBe(String(expectedBW))
            expect(find("B edges").getAttribute("height")).toBe(String(expectedBH))
            expect(renderRaster).toHaveBeenNthCalledWith(
                1,
                {
                    kind: "edges",
                    image: imageA,
                    width: expectedAW,
                    height: expectedAH,
                    upscale: Math.min(expectedAW / aw, expectedAH / ah),
                },
                expect.any(AbortSignal),
            )
            expect(renderRaster).toHaveBeenNthCalledWith(
                2,
                {
                    kind: "edges",
                    image: imageB,
                    width: expectedBW,
                    height: expectedBH,
                    upscale: Math.min(expectedBW / bw, expectedBH / bh),
                },
                expect.any(AbortSignal),
            )

            // Changing the partner's resolution also updates the shared raster scale.
            if (aw === 384 && ah === 512) {
                await act(async () => {
                    Object.defineProperty(imageB, "complete", { value: false })
                    state.imageBSrc = "larger-b.png"
                    state.imageBWidth = 2048
                    state.imageBHeight = 2048
                    state.imagePairRevision++
                })
                expect(find("A edges").getAttribute("width")).toBe("1536")
                expect(find("A edges").getAttribute("height")).toBe("2048")
                expect(renderRaster).toHaveBeenCalledTimes(3)
                expect(find("B edges").getAttribute("width")).toBe("0")
            }
        },
    )

    it("releases an old raster and catches up to a same-size replacement on reveal", async () => {
        const drawImage = mockRaster()
        const { state, find } = await setup(5, 5, 5, 5)
        await act(async () => {
            state.alignDisplay = "b-edges"
        })
        const imageB = find("B original")
        const delayed = Promise.withResolvers<HTMLCanvasElement>()
        vi.mocked(renderRaster).mockReturnValueOnce(delayed.promise)
        await loadImage(imageB, 5, 5)
        const [, signal] = vi.mocked(renderRaster).mock.calls[0]
        const oldCanvas = find("B edges")

        await act(async () => {
            state.mode = "slider"
        })
        expect(signal.aborted).toBe(true)
        await act(async () => {
            Object.defineProperty(imageB, "complete", { value: false })
            state.imageBSrc = "next-b.png"
            state.imagePairRevision++
        })
        await loadImage(imageB, 5, 5)
        expect(renderRaster).toHaveBeenCalledTimes(1)
        await act(async () => {
            state.mode = "align"
        })
        const currentCanvas = find("B edges")
        expect(currentCanvas).not.toBe(oldCanvas)
        expect(imageB.getAttribute("src")).toBe("next-b.png")
        expect(currentCanvas.getAttribute("width")).toBe("5")
        expect(renderRaster).toHaveBeenCalledTimes(2)
        expect(drawImage).toHaveBeenCalledTimes(1)

        const staleRaster = rasterCanvas(5, 5)
        await act(async () => delayed.resolve(staleRaster))
        expect(releaseRaster).toHaveBeenCalledWith(staleRaster)
        expect(drawImage).toHaveBeenCalledTimes(1)

        await act(async () => {
            state.mode = "slider"
        })
        await act(async () => {
            state.mode = "align"
        })
        expect(find("B edges")).toBe(currentCanvas)
        expect(renderRaster).toHaveBeenCalledTimes(2)
    })

    it.each(["unpinned", "pinning", "pinned"])(
        "pans without changing alignment when %s and Shift is held",
        async (mode) => {
            const { state, click, find, pointer } = await setup()
            if (mode !== "unpinned") await click("Pin")
            if (mode === "pinned") await pointer("pointerdown", 100, 150)
            const pin = state.pinState ? { ...state.pinState } : null

            await pointer("pointerdown", 300, 350, true)
            expect(find("Image B alignment").hasPointerCapture(1)).toBe(false)
            expect(testHooks.refs.viewportRef.current.hasPointerCapture(1)).toBe(true)
            await pointer("pointermove", 350, 375, true)
            await pointer("pointerup", 350, 375, true)

            expect(testHooks.zoomStyle.x.get()).toBe(50)
            expect(testHooks.zoomStyle.y.get()).toBe(25)
            expect(state.imageBOffset).toEqual({ x: 0, y: 0 })
            expect(state.imageBScaleX).toBe(1)
            expect(state.imageBScaleY).toBe(1)
            expect(state.pinState).toEqual(pin)
            expect(testHooks.refs.viewportRef.current.hasPointerCapture(1)).toBe(false)
        },
    )

    it("pans from a resize handle with Shift and moves B from its interior without Shift", async () => {
        const { state, findHandle, pointer } = await setup()
        await pointer("pointerdown", 6, 6, true, findHandle("nw"))
        await pointer("pointermove", 56, 56, true)
        await pointer("pointerup", 56, 56, true)
        expect(state.imageBScaleX).toBe(1)
        expect(state.imageBOffset).toEqual({ x: 0, y: 0 })
        expect(testHooks.zoomStyle.x.get()).toBe(50)
        expect(testHooks.zoomStyle.y.get()).toBe(50)

        await pointer("pointerdown", 150, 150)
        await pointer("pointermove", 200, 200)
        await pointer("pointerup", 200, 200)
        expect(state.imageBScaleX).toBe(1)
        expect(state.imageBScaleY).toBe(1)
        expect(state.imageBOffset).toEqual({ x: 5, y: 5 })
        expect(testHooks.zoomStyle.x.get()).toBe(50)
        expect(testHooks.zoomStyle.y.get()).toBe(50)
    })

    it("resizes from the top handle inside the window drag region", async () => {
        const { state, findHandle, pointer } = await setup(100, 100, 200, 200, 0)
        const handle = findHandle("n")
        await pointer("pointerdown", 250, 4, false, handle)
        await pointer("pointermove", 250, 54)
        await pointer("pointerup", 250, 54)
        handle.click()

        expect(state.imageBScaleY).toBeCloseTo(0.95)
        expect(startDragging).not.toHaveBeenCalled()

        // The resize exposes the viewport behind the handle's original position.
        const viewport = testHooks.refs.viewportRef.current
        await pointer("pointerdown", 250, 4, false, viewport)
        await pointer("pointerup", 250, 4, false, viewport)
        viewport.click()
        expect(startDragging).toHaveBeenCalledOnce()
    })

    it("places and removes a pin inside the window drag region", async () => {
        const { state, click, find, pointer } = await setup(100, 100, 200, 200, 0)
        await click("Pin")
        await pointer("pointerdown", 250, 10)
        await pointer("pointerup", 250, 10)
        expect(state.pinState).not.toBeNull()

        const pin = find("Remove alignment pin")
        await pointer("pointerdown", 250, 10, false, pin)
        await pointer("pointerup", 250, 10, false, pin)
        await click("Remove alignment pin")
        expect(state.pinState).toBeNull()
        expect(startDragging).not.toHaveBeenCalled()
    })

    it("pans with middle drag over the active alignment pin", async () => {
        const { state, click, find, pointer } = await setup()
        await click("Pin")
        await pointer("pointerdown", 100, 150)
        const pin = state.pinState
        await pointer("pointerdown", 100, 150, false, find("Remove alignment pin"), 1)
        expect(testHooks.refs.viewportRef.current.hasPointerCapture(1)).toBe(true)
        await pointer("pointermove", 120, 175)
        await pointer("pointerup", 120, 175)
        expect(testHooks.zoomStyle.x.get()).toBe(20)
        expect(testHooks.zoomStyle.y.get()).toBe(25)
        expect(state.pinState).toEqual(pin)
        expect(state.imageBOffset).toEqual({ x: 0, y: 0 })
    })

    it.each([
        ["e", 394, 250, -0.66, 0.4, 3, 0],
        ["s", 250, 344, -0.6, 0.44, 0, 2],
        ["se", 394, 344, -0.66, 0.44, 3, 2],
    ] as const)(
        "resizes a reflected image from the %s handle",
        async (handle, x, y, scaleX, scaleY, offsetX, offsetY) => {
            const { state, find, findHandle, pointer } = await setup()
            await act(async () => {
                state.imageBScaleX = -0.6
                state.imageBScaleY = 0.4
            })
            await pointer("pointerdown", x, y, false, findHandle(handle))
            expect(find("Image B alignment").hasPointerCapture(1)).toBe(true)
            await pointer("pointermove", x + 60, y + 40)
            await pointer("pointerup", x + 60, y + 40)

            expect(state.imageBScaleX).toBeCloseTo(scaleX)
            expect(state.imageBScaleY).toBeCloseTo(scaleY)
            expect(state.imageBOffset.x).toBeCloseTo(offsetX)
            expect(state.imageBOffset.y).toBeCloseTo(offsetY)
            expect(testHooks.zoomStyle.x.get()).toBe(0)
            expect(testHooks.zoomStyle.y.get()).toBe(0)
            expect(find("Image B alignment").hasPointerCapture(1)).toBe(false)
        },
    )

    it.each([false, true])("ends alignment when Shift is pressed (pinned: %s)", async (pinned) => {
        const { state, click, find, pointer } = await setup()
        if (pinned) {
            await click("Pin")
            await pointer("pointerdown", 100, 150)
        }
        await pointer("pointerdown", 300, 350)
        await pointer("pointermove", 350, 375)
        const alignment = {
            offset: { ...state.imageBOffset },
            scaleX: state.imageBScaleX,
            scaleY: state.imageBScaleY,
        }
        expect(find("Image B alignment").hasPointerCapture(1)).toBe(true)
        await pointer("pointermove", 400, 400, true)
        expect(find("Image B alignment").hasPointerCapture(1)).toBe(false)
        await pointer("pointermove", 450, 450, true)
        await pointer("pointerup", 450, 450, true)
        expect(state.imageBOffset).toEqual(alignment.offset)
        expect(state.imageBScaleX).toBe(alignment.scaleX)
        expect(state.imageBScaleY).toBe(alignment.scaleY)
        expect(testHooks.zoomStyle.x.get()).toBe(0)
        expect(testHooks.zoomStyle.y.get()).toBe(0)
    })

    it("toggles normal, pinning and pinned, including removal and replacement", async () => {
        const { state, click, find, pointer } = await setup()
        const imageB = find("Image B alignment")
        const border = imageB.querySelector("svg")
        const handles = () => imageB.querySelectorAll("[data-alignment-handle]")
        expect(state.alignPinEnabled).toBe(false)
        expect(handles()).toHaveLength(8)
        expect(border?.style.opacity).toBe("1")
        await click("Pin")
        expect(find("Pin").getAttribute("aria-pressed")).toBe("true")
        expect(handles()).toHaveLength(0)
        expect(imageB.style.cursor).toBe("crosshair")
        expect(border?.style.opacity).toBe("0.7")
        await pointer("pointerdown", 100, 150)
        await pointer("pointermove", 150, 200)
        await pointer("pointerup", 150, 200)
        expect(state.pinState).toEqual({ ax: 20, ay: 30, bx: 40, by: 60 })
        expect(state.imageBOffset).toEqual({ x: 0, y: 0 })
        expect(state.imageBScaleX).toBe(1)
        expect(state.imageBScaleY).toBe(1)
        expect(handles()).toHaveLength(0)
        expect(border?.style.opacity).toBe("1")
        await click("Remove alignment pin")
        expect(state.pinState).toBeNull()
        expect(state.alignPinEnabled).toBe(true)
        expect(border?.style.opacity).toBe("0.7")
        await pointer("pointerdown", 150, 200)
        expect(state.pinState).toEqual({ ax: 30, ay: 40, bx: 60, by: 80 })
        await click("Pin")
        expect(state.pinState).toBeNull()
        expect(state.alignPinEnabled).toBe(false)
        expect(handles()).toHaveLength(8)
    })

    it.each(["Pin", "Reset alignment"])("cancels pin placement with %s", async (action) => {
        const { state, click, find } = await setup()
        await click("Pin")
        await click(action)
        expect(state.alignPinEnabled).toBe(false)
        expect(state.pinState).toBeNull()
        expect(find("Pin").getAttribute("aria-pressed")).toBe("false")
        const imageB = find("Image B alignment")
        expect(imageB.querySelectorAll("[data-alignment-handle]")).toHaveLength(8)
    })

    it("preserves an active pin when leaving and returning to Align", async () => {
        const { state, click, find, pointer } = await setup()
        await click("Pin")
        await pointer("pointerdown", 100, 150)
        await pointer("pointerup", 100, 150)
        const pin = state.pinState
        await act(async () => {
            state.mode = "slider"
        })
        expect(state.alignPinEnabled).toBe(true)
        expect(state.pinState).toBe(pin)
        await act(async () => {
            state.mode = "align"
        })
        expect(find("Pin").getAttribute("aria-pressed")).toBe("true")
        expect(find("Remove alignment pin")).toBeTruthy()
        await pointer("pointerdown", 300, 350)
        await pointer("pointermove", 400, 450)
        await pointer("pointerup", 400, 450)
        expect(state.imageBScaleX).toBeCloseTo(1.25)
        expect(state.imageBScaleY).toBeCloseTo(1.25)
        expect(state.pinState).toBe(pin)
    })

    it("releases pointer capture when hidden", async () => {
        const { state, find, pointer } = await setup()
        const alignment = find("Image B alignment")
        await pointer("pointerdown", 150, 150)
        expect(alignment.hasPointerCapture(1)).toBe(true)

        await act(async () => {
            state.mode = "slider"
        })

        expect(alignment.hasPointerCapture(1)).toBe(false)
    })

    it.each([
        { mode: "move", start: [150, 150], end: [200, 200], position: [195, 205] },
        { mode: "resize", start: [500, 500], end: [450, 500], position: [507.5, 517.5] },
        { mode: "pin", start: [125, 350], end: [225, 400], position: [170, 405] },
    ])("restores the cursor at the adjusted $mode position", async (test) => {
        vi.stubGlobal("isTauri", true)
        vi.spyOn(document, "hasFocus").mockReturnValue(true)
        const { click, find, findHandle, pointer } = await setup()
        if (test.mode === "pin") {
            await click("Pin")
            await pointer("pointerdown", 100, 150)
            expect(isCursorHidden()).toBe(false)
        }
        const target = test.mode === "resize" ? findHandle("se") : find("Image B alignment")
        const hoverCursor = test.mode === "resize" ? "nwse-resize" : "move"
        expect(target.style.cursor).toBe(hoverCursor)
        await pointer("pointerdown", test.start[0], test.start[1], false, target)
        expect(isCursorHidden()).toBe(true)
        await pointer("pointermove", test.end[0], test.end[1])
        expect(setCursorPosition).not.toHaveBeenCalled()
        await pointer("pointerup", test.end[0], test.end[1])

        expect(setCursorPosition).toHaveBeenCalledExactlyOnceWith(
            new LogicalPosition(test.position[0], test.position[1]),
        )
        expect(isCursorHidden()).toBe(false)
        expect(target.style.cursor).toBe(hoverCursor)
    })

    it.each(["pointercancel", "lostpointercapture", "blur", "mode change"])(
        "restores cursor visibility without moving it on %s",
        async (cancel) => {
            vi.stubGlobal("isTauri", true)
            const { state, pointer } = await setup()
            await pointer("pointerdown", 150, 150)
            expect(isCursorHidden()).toBe(true)
            await pointer("pointermove", 200, 200)
            if (cancel === "blur") {
                await act(async () => window.dispatchEvent(new Event("blur")))
            } else if (cancel === "mode change") {
                await act(async () => {
                    state.mode = "slider"
                })
            } else {
                await pointer(cancel, 200, 200)
            }
            expect(isCursorHidden()).toBe(false)
            expect(setCursorPosition).not.toHaveBeenCalled()
        },
    )

    it("keeps the cursor hidden while positioning and restores it even if positioning fails", async () => {
        vi.stubGlobal("isTauri", true)
        vi.spyOn(document, "hasFocus").mockReturnValue(true)
        const log = vi.spyOn(console, "error").mockImplementation(() => {})
        const positioning = Promise.withResolvers<void>()
        setCursorPosition.mockReturnValueOnce(positioning.promise)
        const { pointer } = await setup()
        await pointer("pointerdown", 150, 150)
        await pointer("pointermove", 200, 200)
        await pointer("pointerup", 200, 200)
        expect(setCursorPosition).toHaveBeenCalledOnce()
        expect(isCursorHidden()).toBe(true)

        const error = new Error("Could not move cursor")
        await act(async () => positioning.reject(error))
        expect(isCursorHidden()).toBe(false)
        expect(log).toHaveBeenCalledWith("Failed to position the alignment cursor", error)
    })

    it("keeps the cursor hidden when a previous drag finishes positioning during a new drag", async () => {
        vi.stubGlobal("isTauri", true)
        vi.spyOn(document, "hasFocus").mockReturnValue(true)
        const positioning = Promise.withResolvers<void>()
        setCursorPosition.mockReturnValueOnce(positioning.promise)
        const { pointer } = await setup()
        await pointer("pointerdown", 150, 150)
        await pointer("pointermove", 200, 200)
        await pointer("pointerup", 200, 200)
        await pointer("pointerdown", 200, 200)

        await act(async () => positioning.resolve())
        expect(isCursorHidden()).toBe(true)

        await pointer("pointermove", 250, 250)
        await pointer("pointerup", 250, 250)
        expect(setCursorPosition).toHaveBeenLastCalledWith(new LogicalPosition(245, 255))
        expect(isCursorHidden()).toBe(false)
    })

    it.each([
        {
            description: "keeps Y fixed for a horizontal grab",
            start: [300, 150],
            end: [400, 50],
            scale: [1.25, 1],
            offset: [20, -5],
        },
        {
            description: "keeps X fixed for a vertical grab",
            start: [100, 350],
            end: [200, 450],
            scale: [1, 1.25],
            offset: [10, -1.25],
        },
        {
            description: "damps X to a quarter of the pointer delta at a 12.5% starting ratio",
            start: [125, 350],
            end: [225, 400],
            scale: [2, 1.125],
            offset: [50, -3.125],
        },
        {
            description: "damps Y to a quarter of the pointer delta at a 12.5% starting ratio",
            start: [300, 125],
            end: [350, 25],
            scale: [1.125, 2],
            offset: [15, 10],
        },
        {
            description: "uses half the pointer delta on both axes at the 25% threshold",
            start: [150, 350],
            end: [175, 450],
            scale: [1.25, 1.25],
            offset: [20, -1.25],
        },
        {
            description: "uses half the pointer delta on both axes above the 25% threshold",
            start: [160, 350],
            end: [190, 400],
            scale: [1.25, 1.125],
            offset: [20, -3.125],
        },
    ])("$description", async (test) => {
        const { state, click, pointer } = await setup()
        await act(async () => {
            state.imageBOffset = { x: 10, y: -5 }
        })
        await click("Pin")
        await pointer("pointerdown", 100, 150)
        await pointer("pointerdown", test.start[0], test.start[1])
        await pointer("pointermove", test.end[0], test.end[1])
        await pointer("pointerup", test.end[0], test.end[1])

        expect(state.imageBScaleX).toBeCloseTo(test.scale[0])
        expect(state.imageBScaleY).toBeCloseTo(test.scale[1])
        expect(state.imageBOffset.x).toBeCloseTo(test.offset[0])
        expect(state.imageBOffset.y).toBeCloseTo(test.offset[1])
    })

    it("keeps the anchor fixed through zero and negative scaling", async () => {
        const { state, click, pointer } = await setup()
        await click("Pin")
        await pointer("pointerdown", 100, 150)
        await pointer("pointerdown", 300, 350)
        await pointer("pointermove", -100, 150)
        expect(state.imageBScaleX).toBe(0)
        expect(state.imageBScaleY).toBe(0.5)
        await pointer("pointermove", -300, -250)
        await pointer("pointerup", -300, -250)
        expect(state.imageBScaleX).toBe(-0.5)
        expect(state.imageBScaleY).toBe(-0.5)
        expect(state.pinState).toEqual({ ax: 20, ay: 30, bx: 40, by: 60 })
        expect(state.imageBOffset).toEqual({ x: -45, y: -30 })
        await click("Reset alignment")
        expect(state.pinState).toBeNull()
        expect(state.alignPinEnabled).toBe(true)
        expect(state.imageBScaleX).toBe(1)
        expect(state.imageBScaleY).toBe(1)
    })

    it("cancels pointer capture on toggle and restores normal translation", async () => {
        const { state, click, pointer, find } = await setup()
        await click("Pin")
        await pointer("pointerdown", 100, 150)
        await pointer("pointerdown", 300, 350)
        expect(find("Image B alignment").hasPointerCapture(1)).toBe(true)
        await click("Pin")
        expect(find("Image B alignment").hasPointerCapture(1)).toBe(false)
        await pointer("pointermove", 400, 450)
        expect(state.imageBScaleX).toBe(1)
        expect(state.imageBOffset).toEqual({ x: 0, y: 0 })
        await pointer("pointerdown", 300, 350)
        await pointer("pointermove", 350, 375)
        await pointer("pointerup", 350, 375)
        expect(state.imageBOffset).toEqual({ x: 5, y: 2.5 })
        expect(testHooks.zoomStyle.x.get()).toBe(0)
        expect(testHooks.zoomStyle.y.get()).toBe(0)
    })
})
