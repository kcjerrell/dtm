import App from "../pageobjects/App"
import { type ComparisonImage, hoverOpenCompareSelector, sendCompareFixture } from "../util/compare"

type Side = "A" | "B"

const compareButton = () => $("button=Compare")
const panel = () => $('[data-testid="comparison-image-selector"]')
const tileSelector = (image: ComparisonImage) =>
    `[data-testid="comparison-image-tile"]:not([inert]):has(img[src=${JSON.stringify(image.thumbSrc)}])`
const tile = (image: ComparisonImage) => panel().$(tileSelector(image))
const sideButton = (image: ComparisonImage, side: Side) =>
    tile(image).$(`button[aria-label^="Select image "][aria-label$=" for ${side}"]`)
const pinButton = (image: ComparisonImage) => tile(image).$('button[aria-label="Pin item"]')
const clearImagesSelector = 'button[aria-label="Clear images"]'
const clearImages = () => panel().$(clearImagesSelector)
const undoClearImages = () => panel().$('button[aria-label="Undo clear images"]')
const resetPins = () => panel().$('button[aria-label="Reset pins"]')
const slotSelector = (side: Side) => (side === "A" ? "#img-a" : "#img-b-slider")

async function expectSlotImage(side: Side, image: ComparisonImage) {
    const slot = $(slotSelector(side))
    await expect(slot).toHaveAttribute("src", image.src)
    await browser.waitUntil(() =>
        slot.execute((element) => {
            const image = element as HTMLImageElement
            return image.complete && image.naturalWidth > 0
        }),
    )
}

async function expectEmptySlot(side: Side) {
    await expect($(`${slotSelector(side)}[src]`)).not.toExist()
}

async function expectTilesAroundClearButton(above: ComparisonImage[], below: ComparisonImage[]) {
    await browser.waitUntil(
        () =>
            browser.execute(
                (clearSelector, above, below) => {
                    const divider = document.querySelector(clearSelector)?.parentElement
                    if (!divider) return false
                    return (
                        above.every((selector) => {
                            const tile = document.querySelector<HTMLElement>(selector)
                            return tile && tile.offsetTop < divider.offsetTop
                        }) &&
                        below.every((selector) => {
                            const tile = document.querySelector<HTMLElement>(selector)
                            return tile && tile.offsetTop > divider.offsetTop
                        })
                    )
                },
                clearImagesSelector,
                above.map(tileSelector),
                below.map(tileSelector),
            ),
        { timeoutMsg: "The image tiles did not move into their expected groups" },
    )
}

async function expectTileBefore(first: ComparisonImage, second: ComparisonImage) {
    await browser.waitUntil(
        () =>
            browser.execute(
                (firstSelector, secondSelector) => {
                    const first = document.querySelector<HTMLElement>(firstSelector)
                    const second = document.querySelector<HTMLElement>(secondSelector)
                    return (
                        first &&
                        second &&
                        (first.offsetTop < second.offsetTop ||
                            (first.offsetTop === second.offsetTop &&
                                first.offsetLeft < second.offsetLeft))
                    )
                },
                tileSelector(first),
                tileSelector(second),
            ),
        { timeoutMsg: "The image tiles did not appear in the expected order" },
    )
}

describe("Compare image selector", () => {
    let first: ComparisonImage
    let second: ComparisonImage

    beforeEach(async () => {
        await browser.execute(() => window.__reset_media_store())
        await App.selectView("metadata")
        first = await sendCompareFixture("astro.png")
        second = await sendCompareFixture("astro2.png", first.src)

        await compareButton().click()
        await expect(compareButton()).toHaveAttribute("aria-current", "page")
        await hoverOpenCompareSelector()
        await expect(tile(first)).toBeDisplayed()
        await expect(tile(second)).toBeDisplayed()
    })

    it("assigns images to both sides and toggles the selected A image off", async () => {
        await sideButton(second, "A").click()
        await sideButton(first, "B").click()
        await expectSlotImage("A", second)
        await expectSlotImage("B", first)
        await expect(sideButton(second, "A")).toHaveAttribute("aria-pressed", "true")
        await expect(sideButton(first, "B")).toHaveAttribute("aria-pressed", "true")

        await sideButton(second, "A").click()
        await expectEmptySlot("A")
        await expectSlotImage("B", first)
        await expect(sideButton(second, "A")).toHaveAttribute("aria-pressed", "false")
        await expect(sideButton(first, "B")).toHaveAttribute("aria-pressed", "true")
        await expect(tile(first)).toBeDisplayed()
        await expect(tile(second)).toBeDisplayed()
    })

    it("moves a tile between pin groups and clears its assigned side when removed", async () => {
        await expect(pinButton(second)).toHaveAttribute("aria-pressed", "false")
        await expectTilesAroundClearButton([], [first, second])
        await pinButton(second).click()
        await expect(pinButton(second)).toHaveAttribute("aria-pressed", "true")
        await expectTilesAroundClearButton([second], [first])

        await pinButton(second).click()
        await expect(pinButton(second)).toHaveAttribute("aria-pressed", "false")
        await expectTilesAroundClearButton([], [first, second])
        // The other image occupies B so assigning this tile changes that slot.
        await sideButton(first, "B").click()
        await expectSlotImage("B", first)
        await sideButton(second, "B").click()
        await expectSlotImage("B", second)

        await tile(second).$('button[aria-label="Remove item"]').click()
        await expectEmptySlot("B")
        await expect(tile(second)).not.toExist()
        await expect(tile(first)).toBeDisplayed()
    })

    it("undoes an image clear until closing the selector commits it", async () => {
        await pinButton(first).click()
        await expect(pinButton(first)).toHaveAttribute("aria-pressed", "true")
        await expectTilesAroundClearButton([first], [second])
        await expectSlotImage("A", first)
        await expectSlotImage("B", second)

        await clearImages().click()
        await expect(tile(second)).not.toExist()
        await expectEmptySlot("B")
        await expectSlotImage("A", first)
        await expect(tile(first)).toBeDisplayed()

        await undoClearImages().click()
        await expect(tile(second)).toBeDisplayed()
        await sideButton(second, "B").click()
        await expectSlotImage("B", second)

        await clearImages().click()
        await expect(undoClearImages()).toBeDisplayed()
        await panel().execute((element) => {
            element.dispatchEvent(
                new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
            )
        })
        await panel().waitForDisplayed({ reverse: true })
        await hoverOpenCompareSelector()
        await expect(tile(second)).not.toExist()
        await expect(undoClearImages()).not.toExist()
        await expectEmptySlot("B")
        await expectSlotImage("A", first)
        await expect(tile(first)).toBeDisplayed()
    })

    it("resets both pins and restores their order when undone", async () => {
        await expectTileBefore(first, second)
        await pinButton(second).click()
        await expect(pinButton(second)).toHaveAttribute("aria-pressed", "true")
        await expectTilesAroundClearButton([second], [first])
        await pinButton(first).click()
        await expect(pinButton(first)).toHaveAttribute("aria-pressed", "true")
        await expectTileBefore(second, first)

        await resetPins().click()
        await expect(pinButton(first)).toHaveAttribute("aria-pressed", "false")
        await expect(pinButton(second)).toHaveAttribute("aria-pressed", "false")
        await expectTilesAroundClearButton([], [first, second])
        await expectTileBefore(first, second)

        await panel().$('button[aria-label="Undo reset pins"]').click()
        await expect(pinButton(first)).toHaveAttribute("aria-pressed", "true")
        await expect(pinButton(second)).toHaveAttribute("aria-pressed", "true")
        await expectTileBefore(second, first)
    })
})
