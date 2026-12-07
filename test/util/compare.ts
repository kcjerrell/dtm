import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { build } from "plist"
import Metadata from "../pageobjects/Metadata"
import { setPasteboardOverride } from "./clipdump"
import { getAppDataDir } from "./paths"
import { getFile } from "./testData"

export type ComparisonImage = { src: string; thumbSrc: string }

export type StoredMediaItem = {
    id: string
    type: string
    url: string
    thumbUrl: string
    storage: { kind: string; fname?: string }
    source: { file?: string; projectFile?: string; nodeId?: number; tensorId?: string }
    $col: {
        metadata?: { pin?: number | null; legacyId?: string }
        icompare?: { pin?: number | null }
    }
}

export async function readMediaItems(dataDir = getAppDataDir()): Promise<StoredMediaItem[]> {
    const storePath = join(dataDir, "tauri-plugin-valtio", "e2e_media.dev.json")
    const store = JSON.parse(await readFile(storePath, "utf8")) as { items?: StoredMediaItem[] }
    return store.items ?? []
}

export async function waitForMediaItems(
    match: (items: StoredMediaItem[]) => boolean,
    description: string,
    dataDir = getAppDataDir(),
): Promise<StoredMediaItem[]> {
    let items: StoredMediaItem[] = []
    await browser.waitUntil(
        async () => {
            try {
                items = await readMediaItems(dataDir)
            } catch (error) {
                // The store can be missing before the first save or truncated during a write.
                if (
                    error instanceof SyntaxError ||
                    (error as NodeJS.ErrnoException).code === "ENOENT"
                ) {
                    return false
                }
                throw error
            }
            return match(items)
        },
        { timeoutMsg: `MediaStore did not persist ${description}` },
    )
    return items
}

export async function waitForMediaItem(
    match: (item: StoredMediaItem) => boolean,
    description: string,
    dataDir?: string,
): Promise<StoredMediaItem> {
    const items = await waitForMediaItems((items) => items.some(match), description, dataDir)
    const item = items.find(match)
    if (!item) throw new Error(`Missing MediaStore item for ${description}`)
    return item
}

export async function listMediaFiles(dataDir = getAppDataDir()) {
    const entries = await readdir(join(dataDir, "e2e_media"), { withFileTypes: true })
    return entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort()
}

export async function sendToCompare(
    command: ChainablePromiseElement,
    type: "success" | "info",
    title: string,
) {
    const selector = `//*[@role="status" and @data-type="${type}" and @data-state="open" and normalize-space(.)="${title}"]`
    const toastIds = () => $$(selector).map((toast) => toast.getAttribute("id"))
    const previousIds = new Set(await toastIds())
    await command.click()
    await browser.waitUntil(
        async () => (await toastIds()).some((id) => !!id && !previousIds.has(id)),
        { timeoutMsg: `Expected a new ${type} toast titled "${title}"` },
    )
}

const compareSelector = () => $('[data-testid="comparison-image-selector"]')
export const compareTiles = () =>
    compareSelector().$$('[data-testid="comparison-image-tile"]:not([inert])')

export async function openCompareSelector() {
    const compare = $("button=Compare")
    await compare.click()
    await expect(compare).toHaveAttribute("aria-current", "page")
    if (!(await compareSelector().isDisplayed())) {
        await $("aria/Choose comparison images").click()
    }
    await expect(compareSelector()).toBeDisplayed()
}

export function compareThumbnail(src: string) {
    return compareSelector().$(
        `[data-testid="comparison-image-tile"]:not([inert]) img[src=${JSON.stringify(src)}]`,
    )
}

export async function expectCompareImageA(src: string) {
    const slot = $("img#img-a")
    await expect(slot).toHaveAttribute("src", src)
    return await slot.execute(async (element) => {
        const image = element as HTMLImageElement
        await image.decode()
        return [image.naturalWidth, image.naturalHeight]
    })
}

export async function hoverOpenCompareSelector() {
    // The embedded WebDriver's pointerMove emits mousemove without mouseover or mouseout.
    await $("aria/Choose comparison images").execute((button) => {
        button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
    })
    await expect(compareSelector()).toBeDisplayed()
}

export async function loadMetadataFixture(filename: string, previousSrc?: string) {
    await setPasteboardOverride({ NSFilenamesPboardType: build([getFile(filename)]) })
    await Metadata.triggerDrop()
    await browser.waitUntil(
        () =>
            browser.execute((previous) => {
                const image = document.querySelector<HTMLImageElement>(
                    'img[data-testid="current-image"]',
                )
                return image && image.getAttribute("src") !== previous && image.naturalWidth > 0
            }, previousSrc ?? null),
        { timeoutMsg: `Metadata did not load ${filename}` },
    )
    const src = await Metadata.currentImage.getAttribute("src")
    if (!src) throw new Error(`Missing image URL for ${filename}`)
    return src
}

export async function sendCompareFixture(
    filename: string,
    previousSrc?: string,
): Promise<ComparisonImage> {
    const src = await loadMetadataFixture(filename, previousSrc)
    const thumbnail = $('[role="tablist"][aria-label="Image history"] [aria-selected="true"] img')
    await thumbnail.waitForExist()
    const thumbSrc = await thumbnail.getAttribute("src")
    if (!thumbSrc) throw new Error(`Missing thumbnail URL for ${filename}`)
    await $("aria/Compare image").click()
    return { src, thumbSrc }
}
