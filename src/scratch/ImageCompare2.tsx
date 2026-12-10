import { CheckRoot } from "@/components"
import ImageCompare from "@/components/imageCompare"

const TEST_IMG_A = "/check_light_2.png"
const TEST_IMG_B = "/check_dark_2.png"

function Empty() {
    return (
        <CheckRoot width={"full"} height={"full"} padding={0}>
            <ImageCompare.Root a={TEST_IMG_A} b={TEST_IMG_B} />
        </CheckRoot>
    )
}

export default Empty
