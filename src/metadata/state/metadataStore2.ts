import { proxy } from "valtio"
import { computed } from "valtio-reactive"
import { getMediaStore } from "@/state/mediaStore"
import type { MediaCollection } from "@/state/mediaStore/collections"
import {
    type MediaItemSource,
    VALID_IMAGE_TYPES,
    VALID_VIDEO_TYPES,
} from "@/state/mediaStore/types"
import { getSetting } from "@/state/settings"
import { bindProxy } from "@/utils/valtio"
import { MdImage } from "./MdImage"
import type MdItem from "./MdItem"
import { MdVideo } from "./MdVideo"

type MetadataStore = {
    state: {
        isLoadingImage: boolean
        currentItem?: MdItem
        settings: {
            clearHistoryOnExit: boolean
            clearPinsOnExit: boolean
        }
        items: MdItem[]
    }
    collection: MediaCollection<MdItem["cState"], MdItem>
    selectImage: (id: string | null) => void
    clearAll: (keepPins?: boolean) => Promise<void>
    addMediaFromFile: (file: string, source?: MediaItemSource) => Promise<void>
    addMediaFromUrl: (url: string, source?: MediaItemSource) => Promise<void>

    pinImage(useCurrent: true, pin: boolean): void
    pinImage(image: MdItem, pin: boolean): void
}

let _mdStore: MetadataStore

function getStore() {
    if (!_mdStore) {
        _mdStore = initStore()
    }
    return _mdStore
}

function initStore(): MetadataStore {
    const collection = getMediaStore().defineCollection<MdItem["cState"], MdItem>(
        "metadata",
        { pin: null as number | null },
        {
            allowVideo: true,
            itemFactory: (item, state) => {
                let mdItem: MdItem | undefined
                if (VALID_IMAGE_TYPES.includes(item.type)) mdItem = new MdImage(item, state)
                else if (VALID_VIDEO_TYPES.includes(item.type)) mdItem = new MdVideo(item, state)
                if (!mdItem) throw new Error(`Invalid item type: ${item.type}`)

                return bindProxy(proxy(mdItem))
            },
            onItemsChanged: () => {
                const state = getStore().state
                if (state.currentItem && !state.items.includes(state.currentItem)) {
                    state.currentItem = undefined
                }
            },
            version: 1,
        },
    )

    const settings = computed({
        clearHistoryOnExit: () => getSetting("metadata.clearHistoryOnExit"),
        clearPinsOnExit: () => getSetting("metadata.clearPinsOnExit"),
    })

    const state: MetadataStore["state"] = proxy({
        settings,
        isLoadingImage: false,
        currentItem: undefined,
        get items() {
            return collection.items
        },
    })

    function selectImage(id: string | null) {
        const item = id ? collection.getItemById(id) : undefined
        state.currentItem = item
    }

    async function clearAll(keepPins?: boolean) {
        await collection.waitForReady()
        if (keepPins) {
            const ids = collection.items.filter((item) => !item.pin).map((item) => item.id)
            await collection.removeItems(ids)
        } else {
            await collection.clear()
        }
    }

    async function addMediaFromFile(file: string, source?: MediaItemSource) {
        const item = await collection.addMediaFromFile(file, source)
        if (item) selectImage(item.id)
    }

    async function addMediaFromUrl(url: string, source?: MediaItemSource) {
        const item = await collection.addMediaFromUrl(url, source)
        if (item) selectImage(item.id)
    }

    function pinImage(useCurrent: true, pin: boolean): void
    function pinImage(item: MdItem, pin: boolean): void
    function pinImage(arg: true | MdItem, pin: boolean): void {
        const item = arg === true ? state.currentItem : arg
        if (item) item.cState.pin = pin ? Number.POSITIVE_INFINITY : null
        reconcilePins()
    }

    function reconcilePins() {
        const pinned = collection.items.filter((item) => item.pin !== null)
        pinned.sort((a, b) => (a.pin ?? 0) - (b.pin ?? 0))
        pinned.forEach((item, index) => {
            item.cState.pin = index + 1
        })
    }

    return {
        state,
        collection,
        selectImage,
        clearAll,
        addMediaFromFile,
        addMediaFromUrl,
        pinImage,
    }
}

export function useMetadataStore() {
    return getStore()
}

// yes this is the same thing, but eventually this will be deprecated in favor of the hook. Although this is async.
export async function getMetadataStore() {
    const store = getStore()
    await store.collection.waitForReady()
    return store
}
