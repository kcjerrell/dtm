import { MediaItemBase } from "@/state/mediaStore/MediaItem"
import { type MediaState, VALID_VIDEO_TYPES } from "@/state/mediaStore/types"
import { getSetting } from "@/state/settings"
import type { DrawThingsMetaData } from "@/types"
import type { ExifType } from "./imageMetadata"

type MetadataItemState = {
    pin: number | null
}

abstract class MdItem extends MediaItemBase<MetadataItemState> {
    constructor(item: MediaState, state: MetadataItemState) {
        super(item, state)
        if (!item.source) throw new Error("MdItem must have a source")
        if (!item.type) throw new Error("MdItem must have a type")
    }

    get pin(): number | null {
        return this.cState.pin
    }

    get clearOnExit(): boolean {
        return (
            getSetting("metadata.clearHistoryOnExit") &&
            (getSetting("metadata.clearPinsOnExit") || this.pin == null)
        )
    }

    get isVideo() {
        return VALID_VIDEO_TYPES.includes(this.type)
    }

    abstract get metadata(): ExifType | null | undefined
    abstract get dtData(): DrawThingsMetaData | null | undefined

    abstract hasMetadata(): Promise<boolean>
}

export default MdItem
