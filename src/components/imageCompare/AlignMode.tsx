import { Box } from "@chakra-ui/react"
import { isTauri } from "@tauri-apps/api/core"
import { LogicalPosition } from "@tauri-apps/api/dpi"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { motion } from "motion/react"
import {
    type CSSProperties,
    type PointerEvent,
    type RefObject,
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
} from "react"
import { RiResetLeftFill } from "react-icons/ri"
import { TbLayersIntersect2, TbLayersOff, TbLayersSelectedBottom } from "react-icons/tb"
import ToolbarButton from "../toolbar/ToolbarButton"
import { ToolbarSection } from "../toolbar/ToolbarSection"
import AlignmentPanel from "./AlignmentPanel"
import {
    type AlignmentHandle,
    type AlignmentPin,
    type AlignmentRect,
    alignAroundPin,
    getAlignmentScreenGeometry,
    resizeAlignment,
} from "./alignmentGeometry"
import {
    type ImageCompareMode,
    type ModeButtonProps,
    type ModeSettingProps,
    type ModeViewProps,
    useImageCompareHooks,
} from "./hooks"
import { AlignCompare, AlignmentPinMarker } from "./icons"
import {
    getComparisonGeometry,
    getComparisonImageStyle,
    getZoomedLength,
    getZoomedPosition,
} from "./imageGeometry"
import { releaseRaster, renderRaster } from "./raster"
import { ImageCompareContext, type ImageCompareState } from "./state"

interface Gesture {
    pointerId: number
    target: HTMLDivElement
    cursorWindow?: ReturnType<typeof getCurrentWindow>
    handle?: AlignmentHandle
    startX: number
    startY: number
    rect: AlignmentRect
    pixelsPerA: number
    offset: { x: number; y: number }
    scaleX: number
    scaleY: number
    pinned?: {
        pin: AlignmentPin
        grabbed: AlignmentPin
        sensitivity: { x: number; y: number }
    }
}

const RESIZE_HANDLES = [
    { handle: "nw", left: -8, top: -8, cursor: "nwse-resize" },
    { handle: "n", left: "50%", top: -8, marginLeft: -8, cursor: "ns-resize" },
    { handle: "ne", right: -8, top: -8, cursor: "nesw-resize" },
    { handle: "e", right: -8, top: "50%", marginTop: -8, cursor: "ew-resize" },
    { handle: "se", right: -8, bottom: -8, cursor: "nwse-resize" },
    { handle: "s", left: "50%", bottom: -8, marginLeft: -8, cursor: "ns-resize" },
    { handle: "sw", left: -8, bottom: -8, cursor: "nesw-resize" },
    { handle: "w", left: -8, top: "50%", marginTop: -8, cursor: "ew-resize" },
] as const

const DRAG_SENSITIVITY = 0.5
const AXIS_DAMPING_RATIO = 0.25
const PIN_COLOR = "#ffd740"

// White edges become #ffa0a0 / #a0c8ff without regenerating the raster buffers.
const EDGE_FILTERS = {
    A: "1 0 0 0 0  0 0.627451 0 0 0  0 0 0.627451 0 0  0 0 0 1 0",
    B: "0.627451 0 0 0 0  0 0.784314 0 0 0  0 0 1 0 0  0 0 0 1 0",
} as const

const DISPLAY_MODES = [
    { value: "b-edges", label: "Show B edges", Icon: TbLayersSelectedBottom },
    { value: "both-edges", label: "Show A and B edges", Icon: TbLayersIntersect2 },
    { value: "original", label: "Show original images", Icon: TbLayersOff },
] as const

type ImageSide = "A" | "B"
type EdgeInput = Pick<
    ImageCompareState,
    "imageASrc" | "imageBSrc" | "imageAWidth" | "imageAHeight" | "imageBWidth" | "imageBHeight"
>

function getEdgeTarget(state: EdgeInput, side: ImageSide) {
    const { imageASrc, imageBSrc, imageAWidth, imageAHeight, imageBWidth, imageBHeight } = state
    // Fit both maps on the same pixel grid so their edge widths match.
    const { a, b } = getComparisonGeometry({ imageAWidth, imageAHeight, imageBWidth, imageBHeight })
    const fitted = side === "A" ? a : b
    return {
        src: side === "A" ? imageASrc : imageBSrc,
        naturalWidth: side === "A" ? imageAWidth : imageBWidth,
        naturalHeight: side === "A" ? imageAHeight : imageBHeight,
        width: Math.max(1, Math.round(fitted.width)),
        height: Math.max(1, Math.round(fitted.height)),
    }
}

function getEdgeKey({
    src,
    width,
    height,
    naturalWidth,
    naturalHeight,
}: ReturnType<typeof getEdgeTarget>) {
    return JSON.stringify([src, width, height, naturalWidth, naturalHeight])
}

interface AlignmentEdgesProps {
    side: ImageSide
    imageRef: RefObject<HTMLImageElement | null>
    rasterKey: string
    style: CSSProperties
}

function AlignmentEdges({ side, imageRef, rasterKey, style }: AlignmentEdgesProps) {
    const [state, snap] = ImageCompareContext.useContext()
    const { imagePairRevision, mode, alignDisplay, smoothing } = snap
    const active =
        mode === "align" &&
        !!snap.imageASrc &&
        !!snap.imageBSrc &&
        alignDisplay !== "original" &&
        (side === "B" || alignDisplay === "both-edges")
    const edgeCanvas = useRef<HTMLCanvasElement>(null)
    const painted = useRef(false)

    useLayoutEffect(() => {
        const canvas = edgeCanvas.current
        // A hidden Activity can reconnect before its subscription catches up.
        if (canvas && getEdgeKey(getEdgeTarget(state, side)) !== rasterKey) {
            painted.current = false
            canvas.width = 0
            canvas.height = 0
        }
    }, [state, side, rasterKey])

    useEffect(() => {
        const canvas = edgeCanvas.current
        const image = imageRef.current
        const target = getEdgeTarget(state, side)
        const { src, width, height, naturalWidth, naturalHeight } = target
        if (!active || !canvas || !image || !src || getEdgeKey(target) !== rasterKey) return

        let request: AbortController | undefined
        const current = () =>
            state.mode === "align" &&
            state.alignDisplay !== "original" &&
            (side === "B" || state.alignDisplay === "both-edges") &&
            state.imagePairRevision === imagePairRevision &&
            edgeCanvas.current === canvas &&
            imageRef.current === image
        const loaded = () =>
            image.getAttribute("src") === src &&
            image.complete &&
            image.naturalWidth === naturalWidth &&
            image.naturalHeight === naturalHeight &&
            naturalWidth > 0 &&
            naturalHeight > 0
        const clear = () => {
            request?.abort()
            request = undefined
            painted.current = false
            canvas.width = 0
            canvas.height = 0
        }
        const update = async () => {
            if (painted.current || request || !current() || !loaded()) return

            const pending = new AbortController()
            request = pending
            try {
                const raster = await renderRaster(
                    {
                        kind: "edges",
                        image,
                        width,
                        height,
                        upscale: Math.min(width / naturalWidth, height / naturalHeight),
                    },
                    pending.signal,
                )
                try {
                    if (pending.signal.aborted || !current() || !loaded()) return
                    const context = canvas.getContext("2d")
                    if (!context) throw new Error("Could not get a 2D context for alignment edges")
                    canvas.width = width
                    canvas.height = height
                    context.drawImage(raster, 0, 0)
                    painted.current = true
                } finally {
                    releaseRaster(raster)
                }
            } catch (error) {
                if (!pending.signal.aborted && current()) {
                    clear()
                    console.error(`Failed to generate image ${side} alignment edges`, error)
                }
            } finally {
                if (request === pending) request = undefined
            }
        }
        void update()
        image.addEventListener("load", update)
        image.addEventListener("error", clear)
        return () => {
            request?.abort()
            image.removeEventListener("load", update)
            image.removeEventListener("error", clear)
        }
    }, [active, state, imagePairRevision, imageRef, side, rasterKey])

    return (
        <canvas
            ref={edgeCanvas}
            role="img"
            aria-label={`${side} edges`}
            width={0}
            height={0}
            style={{
                imageRendering: smoothing ? "auto" : "pixelated",
                pointerEvents: "none",
                ...style,
            }}
        />
    )
}

function View({ containerStyle }: ModeViewProps<never>) {
    const [state, snap] = ImageCompareContext.useContext()
    const { zoomStyle, refs } = useImageCompareHooks()
    const gesture = useRef<Gesture | null>(null)
    const hiddenCursor = useRef<Gesture | null>(null)
    const outline = useRef<HTMLDivElement>(null)
    const imageBRef = useRef<HTMLImageElement>(null)
    const filterId = useId()
    const showOriginal = snap.alignDisplay === "original"
    const showBothEdges = snap.alignDisplay === "both-edges"
    const edgeAKey = getEdgeKey(getEdgeTarget(snap, "A"))
    const edgeBKey = getEdgeKey(getEdgeTarget(snap, "B"))
    const placingPin = snap.alignPinEnabled && !snap.pinState
    const bStyle: CSSProperties = {
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        maxWidth: "none",
        pointerEvents: "none",
        transform: `scale(${snap.imageBScaleX < 0 ? -1 : 1}, ${snap.imageBScaleY < 0 ? -1 : 1})`,
    }
    const ready =
        !!snap.imageASrc &&
        !!snap.imageBSrc &&
        snap.imageAWidth > 0 &&
        snap.imageAHeight > 0 &&
        snap.imageBWidth > 0 &&
        snap.imageBHeight > 0
    const animateBorder = snap.mode === "align" && ready && !placingPin
    const dashOffsets = snap.pinState ? ["16px", "0px"] : ["0px", "16px"]
    // Project positions from the same zoom origin as the image stage. Handles
    // and the pin keep their fixed screen size while their positions track it.
    const centerX = snap.contentOffset.left + snap.contentSize.width / 2
    const centerY = snap.contentOffset.top + snap.contentSize.height / 2
    const { a, rect, pixelsPerA } = getAlignmentScreenGeometry(snap, { x: 0, y: 0, scale: 1 })

    const finishGesture = useCallback((position?: LogicalPosition) => {
        const current = gesture.current
        gesture.current = null
        if (current?.target.hasPointerCapture(current.pointerId)) {
            current.target.releasePointerCapture(current.pointerId)
        }

        const showCursor = () => {
            if (!hiddenCursor.current) return
            hiddenCursor.current = null
            delete document.documentElement.dataset.alignDragging
        }
        if (position && current?.cursorWindow && document.hasFocus()) {
            void current.cursorWindow
                .setCursorPosition(position)
                .catch((error) => console.error("Failed to position the alignment cursor", error))
                .finally(() => {
                    if (hiddenCursor.current === current) showCursor()
                })
        } else {
            showCursor()
        }
    }, [])
    const cancelGesture = useCallback(() => finishGesture(), [finishGesture])

    // biome-ignore lint/correctness/useExhaustiveDependencies: end gestures when alignment inputs change
    useEffect(
        () => cancelGesture,
        [
            cancelGesture,
            snap.mode,
            snap.imageASrc,
            snap.imageBSrc,
            snap.viewportWidth,
            snap.viewportHeight,
            snap.alignPinEnabled,
            snap.pinState,
        ],
    )

    useEffect(() => {
        const viewport = refs.viewportRef.current
        // Alignment uses the viewport transform at the start of the drag.
        viewport?.addEventListener("wheel", cancelGesture, { capture: true })
        viewport?.addEventListener("gesturestart", cancelGesture, { capture: true })
        window.addEventListener("blur", cancelGesture)
        return () => {
            viewport?.removeEventListener("wheel", cancelGesture, { capture: true })
            viewport?.removeEventListener("gesturestart", cancelGesture, { capture: true })
            window.removeEventListener("blur", cancelGesture)
        }
    }, [refs, cancelGesture])

    const currentGeometry = () =>
        getAlignmentScreenGeometry(state, {
            x: zoomStyle.x.get(),
            y: zoomStyle.y.get(),
            scale: zoomStyle.scale.get(),
        })
    const applyResize = (
        start: Pick<Gesture, "rect" | "scaleX" | "scaleY" | "offset" | "pixelsPerA">,
        handle: AlignmentHandle,
        dx: number,
        dy: number,
    ) => {
        const viewport = refs.viewportRef.current
        const { rect, pixelsPerA } = start
        if (!viewport || pixelsPerA <= 0 || !rect.width || !rect.height) return
        const next = resizeAlignment(
            rect,
            handle,
            { x: dx, y: dy },
            { width: viewport.clientWidth, height: viewport.clientHeight },
        )
        state.imageBScaleX = start.scaleX * (next.width / rect.width)
        state.imageBScaleY = start.scaleY * (next.height / rect.height)
        state.imageBOffset = {
            x: start.offset.x + (next.x - rect.x + (next.width - rect.width) / 2) / pixelsPerA,
            y: start.offset.y + (next.y - rect.y + (next.height - rect.height) / 2) / pixelsPerA,
        }
    }
    const startGesture = (event: PointerEvent<HTMLDivElement>, handle?: AlignmentHandle) => {
        const target = outline.current
        if (event.button !== 0 || event.shiftKey || !target) return
        event.stopPropagation()
        if (gesture.current) return
        const geometry = currentGeometry()
        if (geometry.pixelsPerA <= 0) return
        const viewport = refs.viewportRef.current?.getBoundingClientRect()
        if (!viewport) return
        const x = event.clientX - viewport.left
        const y = event.clientY - viewport.top
        const point = {
            ax: (x - geometry.a.x) / geometry.pixelsPerA,
            ay: (y - geometry.a.y) / geometry.pixelsPerA,
            bx: geometry.b.width
                ? ((x - geometry.b.x) / geometry.b.width) * state.imageBWidth
                : (state.pinState?.bx ?? 0),
            by: geometry.b.height
                ? ((y - geometry.b.y) / geometry.b.height) * state.imageBHeight
                : (state.pinState?.by ?? 0),
        }
        if (state.alignPinEnabled && !state.pinState) {
            // A collapsed image has no unique inverse coordinate; use Values or Reset first.
            if (geometry.b.width && geometry.b.height) state.pinState = point
            return
        }
        const pin = state.alignPinEnabled ? state.pinState : null
        let pinned: Gesture["pinned"]
        if (pin) {
            const distanceX = Math.abs(point.ax - pin.ax)
            const distanceY = Math.abs(point.ay - pin.ay)
            if (distanceX === 0 && distanceY === 0) return
            const thresholdX = distanceY * AXIS_DAMPING_RATIO
            const thresholdY = distanceX * AXIS_DAMPING_RATIO
            // A short starting distance makes scale on that axis sensitive to pointer jitter.
            pinned = {
                pin: { ...pin },
                grabbed: point,
                sensitivity: {
                    x: distanceX < thresholdX ? distanceX / thresholdX : 1,
                    y: distanceY < thresholdY ? distanceY / thresholdY : 1,
                },
            }
        }
        target.setPointerCapture(event.pointerId)
        const mouseDrag = event.pointerType === "mouse"
        const current: Gesture = {
            pointerId: event.pointerId,
            target,
            cursorWindow: mouseDrag && isTauri() ? getCurrentWindow() : undefined,
            handle,
            startX: event.clientX,
            startY: event.clientY,
            rect: geometry.rect,
            pixelsPerA: geometry.pixelsPerA,
            offset: { ...state.imageBOffset },
            scaleX: state.imageBScaleX,
            scaleY: state.imageBScaleY,
            pinned,
        }
        gesture.current = current
        if (mouseDrag) {
            hiddenCursor.current = current
            document.documentElement.dataset.alignDragging = ""
        }
    }
    const moveGesture = (event: PointerEvent) => {
        const start = gesture.current
        if (!start || event.pointerId !== start.pointerId) return
        event.stopPropagation()
        if (event.shiftKey) {
            cancelGesture()
            return
        }
        const dx = (event.clientX - start.startX) * DRAG_SENSITIVITY
        const dy = (event.clientY - start.startY) * DRAG_SENSITIVITY
        if (start.pinned) {
            const { pin, grabbed, sensitivity } = start.pinned
            const next = alignAroundPin(state, pin, grabbed, {
                ax: grabbed.ax + (dx / start.pixelsPerA) * sensitivity.x,
                ay: grabbed.ay + (dy / start.pixelsPerA) * sensitivity.y,
            })
            if (
                [
                    next.imageBScaleX,
                    next.imageBScaleY,
                    next.imageBOffset.x,
                    next.imageBOffset.y,
                ].every(Number.isFinite)
            )
                Object.assign(state, next)
        } else if (start.handle) {
            applyResize(start, start.handle, dx, dy)
        } else
            state.imageBOffset = {
                x: start.offset.x + dx / start.pixelsPerA,
                y: start.offset.y + dy / start.pixelsPerA,
            }
    }
    const cursorPosition = (start: Gesture) => {
        const { b, rect } = currentGeometry()
        if (start.pinned) {
            const viewport = refs.viewportRef.current?.getBoundingClientRect()
            if (!viewport) return
            const { bx, by } = start.pinned.grabbed
            return new LogicalPosition(
                viewport.left + b.x + (bx / state.imageBWidth) * b.width,
                viewport.top + b.y + (by / state.imageBHeight) * b.height,
            )
        }

        // Follow the handle after corner projection or viewport clamping, keeping the grab offset.
        const { handle } = start
        const x = handle?.endsWith("w") ? 0 : handle?.endsWith("e") ? 1 : 0.5
        const y = handle?.startsWith("n") ? 0 : handle?.startsWith("s") ? 1 : 0.5
        return new LogicalPosition(
            start.startX + (rect.x - start.rect.x) + (rect.width - start.rect.width) * x,
            start.startY + (rect.y - start.rect.y) + (rect.height - start.rect.height) * y,
        )
    }
    const endGesture = (event: PointerEvent) => {
        const start = gesture.current
        if (!start || event.pointerId !== start.pointerId) return
        event.stopPropagation()
        finishGesture(
            event.type === "pointerup" && start.cursorWindow ? cursorPosition(start) : undefined,
        )
    }
    return (
        <Box
            position="absolute"
            inset={0}
            zIndex={1}
            pointerEvents="none"
            isolation="isolate"
            display={snap.mode === "align" && ready ? "block" : "none"}
        >
            <svg width={0} height={0} aria-hidden="true" style={{ position: "absolute" }}>
                <defs>
                    {(["A", "B"] as const).map((side) => (
                        <filter
                            key={side}
                            id={`${filterId}-${side}`}
                            colorInterpolationFilters="sRGB"
                        >
                            <feColorMatrix type="matrix" values={EDGE_FILTERS[side]} />
                        </filter>
                    ))}
                </defs>
            </svg>
            <motion.div style={containerStyle}>
                <AlignmentEdges
                    key={edgeAKey}
                    rasterKey={edgeAKey}
                    side="A"
                    imageRef={refs.imgARef}
                    style={{
                        ...getComparisonImageStyle(snap, "a"),
                        display: showBothEdges ? "block" : "none",
                        filter: `url(#${filterId}-A)`,
                        backgroundColor: "#77777777",
                    }}
                />
            </motion.div>
            <motion.div
                ref={outline}
                role="group"
                aria-label="Image B alignment"
                data-no-dragwin
                style={{
                    position: "absolute",
                    left: getZoomedPosition(rect.x, centerX, "x"),
                    top: getZoomedPosition(rect.y, centerY, "y"),
                    width: getZoomedLength(rect.width),
                    height: getZoomedLength(rect.height),
                    pointerEvents: "auto",
                    cursor: snap.shiftHeld ? "grab" : placingPin ? "crosshair" : "move",
                    touchAction: "none",
                    userSelect: "none",
                }}
                onPointerDown={(event) => startGesture(event)}
                onPointerMove={moveGesture}
                onPointerUp={endGesture}
                onPointerCancel={endGesture}
                onLostPointerCapture={endGesture}
            >
                <img
                    ref={imageBRef}
                    src={snap.imageBSrc}
                    alt="B original"
                    crossOrigin="anonymous"
                    draggable={false}
                    style={{ ...bStyle, display: showOriginal ? "block" : "none", opacity: 0.5 }}
                />
                <AlignmentEdges
                    key={edgeBKey}
                    rasterKey={edgeBKey}
                    side="B"
                    imageRef={imageBRef}
                    style={{
                        ...bStyle,
                        display: showOriginal ? "none" : "block",
                        opacity: showBothEdges ? 1 : 0.8,
                        filter: showBothEdges ? `url(#${filterId}-B)` : "none",
                        mixBlendMode: showBothEdges ? "screen" : "normal",
                    }}
                />
                <svg
                    aria-hidden="true"
                    style={{
                        position: "absolute",
                        inset: 0,
                        width: "100%",
                        height: "100%",
                        opacity: placingPin ? 0.7 : 1,
                        pointerEvents: "none",
                    }}
                >
                    <rect width="100%" height="100%" stroke="#FFF" strokeWidth={4} fill="none" />
                    <motion.rect
                        width="100%"
                        height="100%"
                        stroke="#000"
                        strokeWidth={4}
                        strokeDasharray="8px"
                        fill="none"
                        animate={{ strokeDashoffset: animateBorder ? dashOffsets : "0px" }}
                        transition={
                            animateBorder
                                ? { duration: 1, ease: "linear", repeat: Infinity }
                                : { duration: 0 }
                        }
                    />
                </svg>
                {!snap.alignPinEnabled &&
                    snap.imageBScaleX !== 0 &&
                    snap.imageBScaleY !== 0 &&
                    RESIZE_HANDLES.map(({ handle, cursor, ...position }) => (
                        <div
                            key={handle}
                            data-alignment-handle={handle}
                            data-no-dragwin
                            aria-hidden="true"
                            style={{
                                ...position,
                                position: "absolute",
                                width: 16,
                                height: 16,
                                background: "var(--chakra-colors-info)",
                                border: "1px solid white",
                                borderRadius: "50%",
                                cursor: snap.shiftHeld ? "grab" : cursor,
                            }}
                            onPointerDown={(event) => startGesture(event, handle)}
                        />
                    ))}
            </motion.div>
            {snap.alignPinEnabled && snap.pinState && (
                <motion.button
                    type="button"
                    aria-label="Remove alignment pin"
                    data-no-dragwin
                    title="Remove pin and choose a new anchor"
                    style={{
                        position: "absolute",
                        left: getZoomedPosition(a.x + snap.pinState.ax * pixelsPerA, centerX, "x"),
                        top: getZoomedPosition(a.y + snap.pinState.ay * pixelsPerA, centerY, "y"),
                        width: 24,
                        height: 24,
                        padding: 0,
                        marginLeft: -12,
                        marginTop: -12,
                        display: "grid",
                        placeItems: "center",
                        color: PIN_COLOR,
                        borderRadius: "50%",
                        pointerEvents: "auto",
                        cursor: snap.shiftHeld ? "grab" : "pointer",
                        touchAction: "none",
                    }}
                    onPointerDown={(event) => {
                        if (event.button === 0 && !event.shiftKey) event.stopPropagation()
                    }}
                    onClick={(event) => {
                        if (!event.shiftKey) state.pinState = null
                    }}
                >
                    <AlignmentPinMarker
                        size={18}
                        fill={"#00000077"}
                        filter={"drop-shadow(0px 0px 3px #000000)"}
                    />
                </motion.button>
            )}
        </Box>
    )
}

function Settings(props: ModeSettingProps<never>) {
    const { selfProps: _selfProps, ...rest } = props
    const [state, snap] = ImageCompareContext.useContext()
    return (
        <>
            <ToolbarSection mode="select" {...rest}>
                {DISPLAY_MODES.map(({ value, label, Icon }) => (
                    <ToolbarButton
                        key={value}
                        itemId={value}
                        aria-label={label}
                        aria-pressed={snap.alignDisplay === value}
                        isSelected={snap.alignDisplay === value}
                        tipTitle={label}
                        onClick={() => {
                            state.alignDisplay = value
                        }}
                    >
                        <Icon />
                    </ToolbarButton>
                ))}
            </ToolbarSection>
            <ToolbarSection>
                <ToolbarButton
                    itemId="pin"
                    aria-label="Pin"
                    aria-pressed={snap.alignPinEnabled}
                    isActive={snap.alignPinEnabled && !!snap.pinState}
                    isWaiting={snap.alignPinEnabled && !snap.pinState}
                    tipTitle="Pin alignment"
                    tipText="Click B to anchor a point, then drag B to scale around it. Starting close to the pin’s horizontal or vertical line reduces movement across that line. Drag across the pin to flip. Hold Shift to pan."
                    disabled={!snap.imageASrc || !snap.imageBSrc}
                    onClick={() => {
                        state.alignPinEnabled = !state.alignPinEnabled
                        state.pinState = null
                    }}
                >
                    <AlignmentPinMarker />
                </ToolbarButton>
            </ToolbarSection>
            <ToolbarSection>
                <AlignmentPanel />
                <ToolbarButton
                    itemId="reset"
                    aria-label="Reset alignment"
                    tipTitle="Reset alignment"
                    disabled={!snap.imageBSrc}
                    onClick={() => {
                        state.imageBOffset = { x: 0, y: 0 }
                        state.imageBScaleX = 1
                        state.imageBScaleY = 1
                        if (!state.pinState) state.alignPinEnabled = false
                        state.pinState = null
                    }}
                >
                    <RiResetLeftFill />
                </ToolbarButton>
            </ToolbarSection>
        </>
    )
}

function Button(props: ModeButtonProps) {
    return (
        <ToolbarButton
            itemId={"align"}
            aria-label="Align"
            tipTitle="Align"
            tipText="Drag image B to move it. Drag an edge handle to scale one axis or a corner to keep its proportions. Hold Shift and drag to pan. Use Adjust alignment to enter exact values."
            {...props}
        >
            <AlignCompare />
        </ToolbarButton>
    )
}

export default {
    name: "align",
    useMode: () => ({}),
    View,
    Settings,
    Button,
} satisfies ImageCompareMode<never>
