import { invoke } from "@tauri-apps/api/core"
import { store } from "@tauri-store/valtio"
import { nanoid } from "nanoid"
import { type RefObject, useCallback, useRef } from "react"
import { type Snapshot, useSnapshot } from "valtio"
import type { Format } from "@/commands"
import { getStoreName } from "@/utils/helpers"

let settingStore: ReturnType<typeof initStore> | undefined
let storeSyncedAndReady = false
const subscriptions = new Map<SettingsKey, Set<(value: Settings[SettingsKey]) => void>>()
const loadTasks: (() => void | Promise<void>)[] = []

const defaultSettings = {
    "vidExport.framesFilenamePattern": "clip_%%%_frame_###",
    "vidExport.framesOutputDir": "",
    "vidExport.framesSource": "preview",
    "vidExport.videoSource": "preview",
    "projectExport.outputDir": "",
    "projectExport.source": "preview",
    "dtArchive.format": { jpg: 90 } as Format,
    "dtArchive.folder": null as string | null,
    "ui.imageSize": 200,
    "ui.defaultMute": true,
    "app.currentView": "metadata",
    "app.isSidebarVisible": true,
    "app.installId": null as string | null,
    "metadata.clearHistoryOnExit": true,
    "metadata.clearPinsOnExit": false,
    "projects.showSubpathInProjectList": false,
    "app.zoomMode": "pinch" as "pinch" | "scroll",
    "app.flags": [] as string[],
}
type Settings = typeof defaultSettings
type SettingsKey = keyof Settings

function initStore() {
    const storeInstance = store(
        getStoreName("settings"),
        {
            ...defaultSettings,
        },
        {
            autoStart: false, // must be started manually (main.tsx)
            saveOnChange: true,
            saveStrategy: "immediate",
            syncStrategy: "immediate",
            hooks: {
                beforeFrontendSync: (state) => {
                    // migration tasks for first sync
                    if (!storeSyncedAndReady) {
                        // if this key is not present, the app has never been launched before
                        const firstLaunch = !state["app.currentView"]

                        if (!state["app.zoomMode"] && !firstLaunch) {
                            loadTasks.push(() => updateFlag("notifyPinchZoom", true))
                        }
                    }
                    return state
                },
            },
        },
    )

    return storeInstance
}

/**
 * Must be called as early as possible (main.tsx)
 */
export async function loadSettingsStore() {
    const store = getSettingStore(true)
    await store.start()

    // it is unclear exactly how tauri store reconciles an updated initial value
    // with an existing saved store. we will assign any missing keys to be sure
    for (const key in defaultSettings) {
        if (key in store.state) continue
        update(store.state, key as SettingsKey, defaultSettings[key as keyof Settings])
    }

    storeSyncedAndReady = true

    while (loadTasks.length > 0) {
        await loadTasks.pop()?.()
    }
}

function getSettingStore(initialLoad = false) {
    if (!initialLoad && !storeSyncedAndReady) {
        console.warn(
            "Settings store is being used before being loaded! loadSettingsStore must be called to guarantee values have been loaded from storage",
        )
    }
    if (!settingStore) {
        settingStore = initStore()
    }
    return settingStore
}

// this is to help with type issues, specifically in the initializer
function update<K extends SettingsKey, V extends Settings[K]>(state: Settings, key: K, value: V) {
    if (state[key] === value) return

    state[key] = value

    if (subscriptions.has(key)) {
        const callbacks = subscriptions.get(key) as Set<(value: Settings[K]) => void>
        callbacks.forEach((callback) => {
            callback(value)
        })
    }
}

/** update a setting by key */
export function updateSetting<K extends SettingsKey, V extends Settings[K]>(key: K, value: V) {
    update(getSettingStore().state, key, value)
}

/** get a setting by key */
export function getSetting<K extends SettingsKey>(key: K) {
    return getSettingStore().state[key]
}

export function getFlag(flag: string): boolean {
    return getSetting("app.flags").includes(flag)
}

export function updateFlag(flag: string, value = true) {
    const flags = getSetting("app.flags")
    if (flags.includes(flag) === value) return

    updateSetting("app.flags", value ? [...flags, flag] : flags.filter((entry) => entry !== flag))
}

export function useFlag(flag: string) {
    const [flags, _] = useSetting("app.flags")
    const value = flags.includes(flag)
    const setFlag = useCallback(
        (value = true) => {
            updateFlag(flag, value)
        },
        [flag],
    )
    return [value, setFlag] as const
}

export function subscribeSetting<K extends SettingsKey>(
    key: K,
    callback: (value: Settings[K]) => void,
) {
    if (!subscriptions.has(key)) {
        subscriptions.set(key, new Set())
    }
    const callbacks = subscriptions.get(key) as Set<(value: Settings[K]) => void>
    callbacks.add(callback)
    return () => {
        callbacks.delete(callback)
    }
}

/**
 * Hook to use an app-wide setting. Mirrors the useState() api
 * @param key The setting key
 * @returns A tuple of [value, setValue]
 */
export function useSetting<K extends SettingsKey>(
    key: K,
): [
    Snapshot<Settings[K]>,
    (value: Settings[K] | ((prevState: Settings[K]) => Settings[K])) => void,
] {
    const store = getSettingStore()
    const snap = useSnapshot(store.state)

    const updateSetting = useCallback(
        (value: Settings[K] | ((prevState: Settings[K]) => Settings[K])) => {
            const newValue = typeof value === "function" ? value(store.state[key]) : value
            update(store.state, key, newValue)
        },
        [key, store],
    )

    return [snap[key], updateSetting] as const
}

/**
 * Hook to use an app-wide setting in a non-reactive context. Mirrors the useRef() api
 * @param key The setting key
 * @returns A ref to the setting value. Assign a new value to `current` will update the setting.
 */
export function useSettingRef<K extends SettingsKey>(key: K): RefObject<Settings[K]> {
    const store = getSettingStore()

    const ref = useRef<RefObject<Settings[K]>>(null)

    if (ref.current === null) {
        ref.current = {
            get current() {
                return store.state[key]
            },
            set current(value: Settings[K]) {
                update(store.state, key, value)
            },
        }
    }

    return ref.current
}

export async function getInstallId(): Promise<string> {
    const installId = getSetting("app.installId")
    if (installId) {
        return installId
    }

    const prefix = (await isDebugBuild()) ? "DEV_" : ""
    const newInstallId = `${prefix}${nanoid()}`
    updateSetting("app.installId", newInstallId)
    return newInstallId
}

async function isDebugBuild(): Promise<boolean> {
    try {
        return await invoke<boolean>("is_debug_build")
    } catch {
        return false
    }
}
