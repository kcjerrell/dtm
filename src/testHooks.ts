import { invoke } from "@tauri-apps/api/core"
import { getSetting, updateSetting } from "./state/settings"

const overrideData: E2ETestOverrides = {}

export async function getOverrideOr<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
    if (name in overrideData && overrideData[name]) {
        const data = overrideData[name]
        overrideData[name] = undefined
        return data as T
    }
    return fn() as Promise<T>
}

async function reset_db() {
    const { preloadDTP } = await import("./dtProjects/state/context")
    // this ensures the db has started
    await preloadDTP()
    await invoke("dtp_reset_db")
}

export function addTestHooks() {
    window.__E2E_TEST_OVERRIDE = (name: string, data: unknown) => {
        overrideData[name] = data
    }
    window.__E2E_TEST_OVERRIDE_DATA = overrideData

    window.__reset_media_store = async () => {
        const { default: MediaStore } = await import("./state/mediaStore")
        await MediaStore.waitForReady()
        await MediaStore.reset()
    }

    window.__reset_db = reset_db
    window.__set_zoom_mode = (mode) => {
        const previous = getSetting("app.zoomMode")
        updateSetting("app.zoomMode", mode)
        return previous
    }
}
