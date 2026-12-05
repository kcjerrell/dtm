// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react"
import { useRef } from "react"
import { beforeAll, expect, it, vi } from "vitest"
import { toaster } from "@/components/ui/toaster"
import { getFlag, loadSettingsStore, updateFlag, updateSetting } from "@/state/settings"
import { useZoomable } from "./useZoomable"

vi.mock("@tauri-store/valtio", () => import("@/mocks/tauri-store"))
vi.mock("@/components/ui/toaster", () => ({ toaster: { create: vi.fn() } }))

beforeAll(loadSettingsStore)

it("only shows a pending controls notice, once per flag even with multiple previews", async () => {
    function usePreviews() {
        useZoomable(useRef(null))
        useZoomable(useRef(null))
    }
    const { unmount } = renderHook(usePreviews, { reactStrictMode: true })
    await act(async () => {})
    expect(toaster.create).not.toHaveBeenCalled()

    await act(async () => {
        updateSetting("app.zoomMode", "scroll")
        updateFlag("notifyPinchZoom")
    })
    expect(toaster.create).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ title: "Controls have changed" }),
    )
    expect(getFlag("notifyPinchZoom")).toBe(false)

    unmount()
    updateSetting("app.zoomMode", "pinch")
    updateFlag("notifyPinchZoom")
    await act(async () => {
        renderHook(usePreviews, { reactStrictMode: true })
    })
    expect(toaster.create).toHaveBeenCalledTimes(2)
    expect(getFlag("notifyPinchZoom")).toBe(false)
})
