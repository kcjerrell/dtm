import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { decode, encode } from "fast-png"
import { build } from "plist"
import App from "../pageobjects/App"
import Metadata from "../pageobjects/Metadata"
import { setPasteboardOverride } from "../util/clipdump"
import {
    compareThumbnail,
    compareTiles,
    expectCompareImageA,
    listMediaFiles,
    openCompareSelector,
    readMediaItems,
    type StoredMediaItem,
    sendToCompare,
    waitForMediaItem,
    waitForMediaItems,
} from "../util/compare"
import { DesktopProcess } from "../util/desktopProcess"
import { setTestOverride } from "../util/helpers"

type Membership = { id: string; collection: "metadata" | "icompare"; pin: number | null }

const storeFile = (dir: string, name: string) =>
    join(dir, "tauri-plugin-valtio", `e2e_${name}.dev.json`)

const metadataThumbnail = (item: StoredMediaItem) =>
    $(
        `[role="tablist"][aria-label="Image history"] [role="tab"]:has(img[src=${JSON.stringify(item.thumbUrl)}])`,
    )

const compareTile = (item: StoredMediaItem) =>
    $(
        `[data-testid="comparison-image-selector"] [data-testid="comparison-image-tile"]:not([inert]):has(img[src=${JSON.stringify(item.thumbUrl)}])`,
    )

function png(width: number, rgb: readonly number[]) {
    const height = 12
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => rgb[i % 4] ?? 255)
    return Buffer.from(encode({ width, height, data, channels: 4 }))
}

const red = png(16, [255, 0, 0])
const blue = png(24, [0, 0, 255])

async function dropFile(file: string) {
    await setPasteboardOverride({ NSFilenamesPboardType: build([file]) })
    await Metadata.triggerDrop()
}

async function expectDecoded(image: ChainablePromiseElement) {
    // Background WebKit can pause opacity animations even when the image has decoded.
    await image.waitForExist()
    return await image.execute(async (el) => {
        const img = el as HTMLImageElement
        await img.decode()
        return [img.naturalWidth, img.naturalHeight]
    })
}

async function selectMetadata(item: StoredMediaItem, pinned = false) {
    const tab = metadataThumbnail(item)
    await expectDecoded(tab.$("img"))
    await tab.click()
    await expect(tab).toHaveAttribute("aria-selected", "true")
    await expect(Metadata.currentImage).toHaveAttribute("src", item.url)
    await expect(pinned ? Metadata.toolbar.unpinImage : Metadata.toolbar.pinImage).toBeDisplayed()
    return expectDecoded(Metadata.currentImage)
}

function memberships(items: StoredMediaItem[]): Membership[] {
    return items
        .flatMap((item) =>
            (["metadata", "icompare"] as const).flatMap((collection) => {
                const state = item.$col[collection]
                return state ? [{ id: item.id, collection, pin: state.pin ?? null }] : []
            }),
        )
        .sort((a, b) => a.id.localeCompare(b.id) || a.collection.localeCompare(b.collection))
}

describe("MediaStore", () => {
    let dataDir: string
    let app: DesktopProcess | undefined
    let runnerPort: number | undefined

    before(() => {
        runnerPort = browser.options.port
    })

    beforeEach(async () => {
        dataDir = await mkdtemp(join(await realpath(tmpdir()), "dtm-media-e2e-"))
        await mkdir(join(dataDir, "tauri-plugin-valtio"))
    })

    afterEach(async () => {
        try {
            if (app) await browser.reloadSession({ hostname: "127.0.0.1", port: runnerPort })
        } finally {
            try {
                await app?.stop()
            } finally {
                app = undefined
                await rm(dataDir, { recursive: true, force: true })
            }
        }
    })

    async function launch() {
        app = await DesktopProcess.start(dataDir)
        await app.connect()
        await expect($("[data-current-view]")).toBeDisplayed()
        await setTestOverride({ skipDropFocus: true })
    }

    async function launchWithSettings(history = false, pins = false) {
        await writeFile(
            storeFile(dataDir, "settings"),
            JSON.stringify({
                "app.currentView": "metadata",
                "app.zoomMode": "pinch",
                "metadata.clearHistoryOnExit": history,
                "metadata.clearPinsOnExit": pins,
            }),
        )
        await launch()
        await expect(App.metadataButton).toHaveAttribute("aria-current", "page")
    }

    async function relaunch() {
        if (!app) throw new Error("DTM was not started")
        await app.close()
        await launch()
    }

    async function expectMembership(expected: Membership[]) {
        const sorted = [...expected].sort(
            (a, b) => a.id.localeCompare(b.id) || a.collection.localeCompare(b.collection),
        )
        const items = await waitForMediaItems(
            (items) => JSON.stringify(memberships(items)) === JSON.stringify(sorted),
            `memberships ${JSON.stringify(sorted)}`,
            dataDir,
        )
        expect(items.map(({ id }) => id).sort()).toEqual([...new Set(sorted.map(({ id }) => id))])
    }

    async function importImage(file: string, excludeId?: string) {
        await dropFile(file)
        const match = (item: StoredMediaItem) =>
            item.source.file === file && item.id !== excludeId && !!item.$col.metadata
        const item = await waitForMediaItem(match, `the import of ${file}`, dataDir)
        await expect(Metadata.currentImage).toHaveAttribute("src", item.url)
        await expectDecoded(Metadata.currentImage)
        return item
    }

    async function fixture(name: string, bytes = red) {
        const file = join(dataDir, `${name}.png`)
        await writeFile(file, bytes)
        return file
    }

    async function snapshots(item: StoredMediaItem) {
        expect(item.storage).toEqual({ kind: "app", fname: `${item.id}.png` })
        return {
            original: await readFile(join(dataDir, "e2e_media", `${item.id}.png`)),
            thumbnail: await readFile(join(dataDir, "e2e_media", `${item.id}t.png`)),
        }
    }

    it("migrates legacy history once and preserves the pinned item on relaunch", async () => {
        const pinnedId = "legacypinned"
        const unpinnedId = "legacyunpind"
        const legacyStore = storeFile(dataDir, "metadata")
        const legacyImageStore = storeFile(dataDir, "images")
        const legacyCache = join(dataDir, "e2e_images")
        const legacyIndex = JSON.stringify({
            images: {
                [pinnedId]: { id: pinnedId, type: "png" },
                [unpinnedId]: { id: unpinnedId, type: "png" },
            },
        })
        const legacyHistory = JSON.stringify({
            items: [
                { id: pinnedId, type: "png", pin: 1, source: {}, loadedAt: 1 },
                { id: unpinnedId, type: "png", pin: null, source: {}, loadedAt: 2 },
            ],
        })
        await mkdir(legacyCache)
        await Promise.all([
            writeFile(legacyStore, legacyHistory),
            writeFile(legacyImageStore, legacyIndex),
            writeFile(join(legacyCache, `${pinnedId}.png`), red),
            writeFile(join(legacyCache, `${unpinnedId}.png`), blue),
        ])

        await launchWithSettings()
        const migrated = await waitForMediaItems(
            (items) => items.length === 2,
            "both legacy images",
            dataDir,
        )
        const pinned = migrated.find((item) => item.$col.metadata?.legacyId === pinnedId)
        const unpinned = migrated.find((item) => item.$col.metadata?.legacyId === unpinnedId)
        if (!pinned || !unpinned) throw new Error("Expected both legacy IDs in Metadata")
        expect(pinned.id).not.toBe(unpinned.id)
        expect((await snapshots(pinned)).original).toEqual(red)
        expect((await snapshots(unpinned)).original).toEqual(blue)
        expect(await selectMetadata(pinned, true)).toEqual([16, 12])
        expect(await selectMetadata(unpinned)).toEqual([24, 12])
        await expectMembership([
            { id: pinned.id, collection: "metadata", pin: 1 },
            { id: unpinned.id, collection: "metadata", pin: null },
        ])

        await Metadata.toolbar.clearUnpinned.click()
        await expect(Metadata.history.items).toBeElementsArrayOfSize(1)
        await expectMembership([{ id: pinned.id, collection: "metadata", pin: 1 }])
        await relaunch()

        await expect(App.metadataButton).toHaveAttribute("aria-current", "page")
        expect(await selectMetadata(pinned, true)).toEqual([16, 12])
        await expect(Metadata.history.items).toBeElementsArrayOfSize(1)
        await expect(metadataThumbnail(unpinned)).not.toExist()
        await expectMembership([{ id: pinned.id, collection: "metadata", pin: 1 }])
        expect(await readFile(legacyStore, "utf8")).toBe(legacyHistory)
        expect(await readFile(legacyImageStore, "utf8")).toBe(legacyIndex)
        expect(await readFile(join(legacyCache, `${pinnedId}.png`))).toEqual(red)
        expect(await readFile(join(legacyCache, `${unpinnedId}.png`))).toEqual(blue)
    })

    const exitCases = [
        { history: false, pins: false, survivors: ["mp", "mu", "cp", "cu"] },
        { history: true, pins: false, survivors: ["mp", "cp"] },
        { history: false, pins: true, survivors: ["mp", "mu", "cu"] },
        { history: true, pins: true, survivors: [] },
    ]
    for (const { history, pins, survivors } of exitCases) {
        it(`applies exit settings with history ${history ? "on" : "off"} and pins ${pins ? "on" : "off"}`, async () => {
            await launchWithSettings(history, pins)

            const comparePinned = await importImage(await fixture("compare-pinned"))
            await sendToCompare($("aria/Compare image"), "success", "Image added to Compare")
            const compareUnpinned = await importImage(await fixture("compare-unpinned", blue))
            await sendToCompare($("aria/Compare image"), "success", "Image added to Compare")
            await Metadata.toolbar.clearUnpinned.click()
            await expect(Metadata.history.items).toBeElementsArrayOfSize(0)

            await openCompareSelector()
            await compareTile(comparePinned).$('button[aria-label="Pin item"]').click()
            await expect(
                compareTile(comparePinned).$('button[aria-label="Pin item"]'),
            ).toHaveAttribute("aria-pressed", "true")
            await expect(compareTiles()).toBeElementsArrayOfSize(2)

            await App.selectView("metadata")
            const metadataPinned = await importImage(await fixture("metadata-pinned"))
            await Metadata.toolbar.pinImage.click()
            const metadataUnpinned = await importImage(await fixture("metadata-unpinned", blue))
            await expect(Metadata.history.items).toBeElementsArrayOfSize(2)

            const seeded = [
                { key: "mp", item: metadataPinned, collection: "metadata", pin: 1 },
                { key: "mu", item: metadataUnpinned, collection: "metadata", pin: null },
                { key: "cp", item: comparePinned, collection: "icompare", pin: 1 },
                { key: "cu", item: compareUnpinned, collection: "icompare", pin: null },
            ] as const
            const toMembership = ({ item, collection, pin }: (typeof seeded)[number]) => ({
                id: item.id,
                collection,
                pin,
            })
            await expectMembership(seeded.map(toMembership))
            await relaunch()

            const remaining = seeded.filter(({ key }) => survivors.includes(key))
            await expectMembership(remaining.map(toMembership))
            await App.selectView("metadata")
            const metadata = remaining.filter(({ collection }) => collection === "metadata")
            await expect(Metadata.history.items).toBeElementsArrayOfSize(metadata.length)
            for (const { item, pin } of metadata) await selectMetadata(item, pin !== null)

            await openCompareSelector()
            const compare = remaining.filter(({ collection }) => collection === "icompare")
            await expect(compareTiles()).toBeElementsArrayOfSize(compare.length)
            for (const { item, pin } of compare) {
                await expect(compareThumbnail(item.thumbUrl)).toBeDisplayed()
                await expect(compareTile(item).$('button[aria-label="Pin item"]')).toHaveAttribute(
                    "aria-pressed",
                    String(pin !== null),
                )
            }
        })
    }

    for (const removed of ["metadata", "icompare"] as const) {
        it(`keeps the shared snapshot when removed from ${removed === "metadata" ? "Metadata" : "Compare"}`, async () => {
            await launchWithSettings()
            const item = await importImage(await fixture("shared"))
            const before = await snapshots(item)
            const files = await listMediaFiles(dataDir)
            await sendToCompare($("aria/Compare image"), "success", "Image added to Compare")
            await expectMembership([
                { id: item.id, collection: "metadata", pin: null },
                { id: item.id, collection: "icompare", pin: null },
            ])
            if (removed === "metadata") {
                await Metadata.toolbar.clearUnpinned.click()
                await expect(Metadata.history.items).toBeElementsArrayOfSize(0)
                // Vacate Compare's auto-filled slot so the tile must load it again.
                await openCompareSelector()
                const selectA = compareTile(item).$('button[aria-label$=" for A"]')
                await expect(selectA).toHaveAttribute("aria-pressed", "true")
                await selectA.click()
                await expect($("img#img-a[src]")).not.toExist()
                await selectA.click()
                expect(await expectCompareImageA(item.url)).toEqual([16, 12])
                expect(await expectDecoded(compareThumbnail(item.thumbUrl))).toEqual([180, 180])
            } else {
                await openCompareSelector()
                await compareTile(item).$('button[aria-label="Remove item"]').click()
                await expect(compareTiles()).toBeElementsArrayOfSize(0)
                await App.selectView("metadata")
                expect(await selectMetadata(item)).toEqual([16, 12])
            }
            await expectMembership([
                {
                    id: item.id,
                    collection: removed === "metadata" ? "icompare" : "metadata",
                    pin: null,
                },
            ])
            expect(await snapshots(item)).toEqual(before)
            expect(await listMediaFiles(dataDir)).toEqual(files)
        })
    }

    it("reuses the ID, original and thumbnail when dropping an unchanged path", async () => {
        await launchWithSettings()
        const file = await fixture("unchanged")
        const item = await importImage(file)
        const before = await snapshots(item)
        const files = await listMediaFiles(dataDir)

        await dropFile(file)
        await expect(
            $(
                '//*[@role="status" and @data-type="info" and @data-state="open" and normalize-space(.)="Image already in Metadata"]',
            ),
        ).toExist()
        await expect(Metadata.history.items).toBeElementsArrayOfSize(1)
        expect(await selectMetadata(item)).toEqual([16, 12])
        expect(await readMediaItems(dataDir)).toEqual([item])
        expect(await snapshots(item)).toEqual(before)
        expect(await listMediaFiles(dataDir)).toEqual(files)
    })

    it("keeps independent originals and thumbnails when the same path is overwritten", async () => {
        await launchWithSettings()
        const file = await fixture("replaced")
        const original = await importImage(file)
        const before = await snapshots(original)
        expect(before.original).toEqual(red)
        await writeFile(file, blue)
        const replacement = await importImage(file, original.id)

        await expect(Metadata.history.items).toBeElementsArrayOfSize(2)
        expect(await selectMetadata(original)).toEqual([16, 12])
        expect(await selectMetadata(replacement)).toEqual([24, 12])
        expect(replacement.id).not.toBe(original.id)
        const stored = await readMediaItems(dataDir)
        expect(stored.map((item) => item.id).sort()).toEqual([original.id, replacement.id].sort())
        expect(stored.map((item) => item.source.file)).toEqual([file, file])
        expect(await snapshots(original)).toEqual(before)
        const after = await snapshots(replacement)
        expect(after.original).toEqual(blue)
        const thumbnail = decode(after.thumbnail)
        expect([thumbnail.width, thumbnail.height]).toEqual([180, 180])
        expect(Array.from(thumbnail.data.slice(0, 3))).toEqual([0, 0, 255])
        expect(await listMediaFiles(dataDir)).toEqual(
            [original.id, replacement.id].flatMap((id) => [`${id}.png`, `${id}t.png`]).sort(),
        )
    })
})
