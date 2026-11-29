// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react"
import { proxy } from "valtio"
import { beforeEach, expect, it, vi } from "vitest"

const savedSettings = vi.hoisted(() => ({ state: {} as Record<string, unknown> }))

vi.mock("@tauri-store/valtio", () => ({
    store: (
        _name: string,
        defaults: Record<string, unknown>,
        options: {
            hooks?: {
                beforeFrontendSync: (saved: Record<string, unknown>) => Record<string, unknown>
            }
        },
    ) => {
        const state = proxy(defaults)
        return {
            state,
            start: async () => {
                const saved = savedSettings.state
                Object.assign(state, options.hooks?.beforeFrontendSync(saved) ?? saved)
            },
        }
    },
}))

beforeEach(() => {
    vi.resetModules()
    savedSettings.state = {}
})

it("loads saved flags and adds or removes flags without duplicates", async () => {
    savedSettings.state = { "app.zoomMode": "pinch", "app.flags": ["mediastore_migration"] }
    const { getFlag, getSetting, loadSettingsStore, updateFlag } = await import("./settings")
    await loadSettingsStore()

    expect(getFlag("mediastore_migration")).toBe(true)
    expect(getFlag("notify_pinch_zoom")).toBe(false)
    updateFlag("notify_pinch_zoom")
    updateFlag("notify_pinch_zoom")
    expect(getSetting("app.flags")).toEqual(["mediastore_migration", "notify_pinch_zoom"])
    updateFlag("mediastore_migration", false)
    expect(getSetting("app.flags")).toEqual(["notify_pinch_zoom"])
})

it.each([
    { description: "a first launch", saved: {}, mode: "pinch", flags: [] },
    {
        description: "an upgrade from before zoom settings",
        saved: { "app.installId": "existing-install", "app.flags": ["another_flag"] },
        mode: "pinch",
        flags: ["another_flag", "notifyPinchZoom"],
    },
    {
        description: "an upgrade without an install ID",
        saved: { "app.currentView": "projects" },
        mode: "pinch",
        flags: ["notifyPinchZoom"],
    },
    {
        description: "a launch after the notification was consumed",
        saved: { "app.installId": "existing-install", "app.zoomMode": "scroll", "app.flags": [] },
        mode: "scroll",
        flags: [],
    },
    {
        description: "a launch with a pending notification",
        saved: { "app.zoomMode": "scroll", "app.flags": ["notifyPinchZoom"] },
        mode: "scroll",
        flags: ["notifyPinchZoom"],
    },
])(
    "loads the zoom mode and notification flags for $description",
    async ({ saved, mode, flags }) => {
        savedSettings.state = saved
        const { getSetting, loadSettingsStore } = await import("./settings")
        await loadSettingsStore()

        expect(getSetting("app.zoomMode")).toBe(mode)
        expect(getSetting("app.flags")).toEqual(flags)
    },
)

it("reacts to the selected flag and follows changes to the flag name", async () => {
    const { getFlag, loadSettingsStore, updateFlag, updateSetting, useFlag } = await import(
        "./settings"
    )
    await loadSettingsStore()

    const { result, rerender } = renderHook(useFlag, { initialProps: "notify_pinch_zoom" })
    expect(result.current[0]).toBe(false)

    await act(async () => updateFlag("unrelated"))
    expect(result.current[0]).toBe(false)

    await act(async () => updateSetting("app.flags", ["notify_pinch_zoom"]))
    expect(result.current[0]).toBe(true)

    rerender("another_tip")
    expect(result.current[0]).toBe(false)
    await act(async () => result.current[1]())
    expect(result.current[0]).toBe(true)
    expect(getFlag("another_tip")).toBe(true)

    await act(async () => result.current[1](false))
    expect(result.current[0]).toBe(false)
    expect(getFlag("another_tip")).toBe(false)
    expect(getFlag("notify_pinch_zoom")).toBe(true)
})
