import { invoke } from "@tauri-apps/api/core"
import { showPreview } from "./components/preview"
import { getMediaStore } from "./state/mediaStore"
import { getSetting, updateFlag, updateSetting } from "./state/settings"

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
        await getMediaStore().reset()
    }

    window.__reset_db = reset_db
    window.__resetFlags = () => updateSetting("app.flags", [])
    window.__showImagePreview = (image) => showPreview(image)
    window.__setZoomMode = (mode) => {
        const previous = getSetting("app.zoomMode")
        if (mode !== previous) {
            updateSetting("app.zoomMode", mode)
            updateFlag("notifyPinchZoom")
        }
        return previous
    }
}
