import { Text } from "@chakra-ui/react"
import { getVersion } from "@tauri-apps/api/app"
import { type ReactNode, useState } from "react"
import { LinkButton } from "./components/common"
import { toaster } from "./components/ui/toaster"
import { getFlag, updateFlag } from "./state/settings"

export async function checkWhatsNew() {
    const version = await getVersion()
    const flag = `v${version}`

    queueMicrotask(() => {
        const flagValue = getFlag(flag)
        if (flagValue) return

        updateFlag(flag, true)

        if (version in versions) {
            toaster.create({
                id: "whats-new",
                title: `What's new in DTM ${version}`,
                description: versions[version],
                closable: true,
                duration: Infinity,
            })
        }
    })
}

const versions: Record<string, ReactNode> = {
    "0.7.0": (
        <>
            <CompareDetails />
            <p>
                Pinch-to-zoom and two-finger-pan has been enabled when previewing images. Hate it?
                Using a mouse? Switch back through the Options menu.
            </p>
            <p></p>
        </>
    ),
}

function CompareDetails(props: ChakraProps) {
    const [showInfo, setShowInfo] = useState(false)
    return (
        <p>
            Compare: Send images from Metadata or Projects over to the new image comparison tool.
            <LinkButton
                display={showInfo ? "none" : "inline"}
                mx={2}
                onClick={() => setShowInfo(true)}
            >
                More info
            </LinkButton>
            {showInfo && (
                <>
                    <Text margin={1}>
                        For an upcoming feature I needed a way to visualize the effects of image
                        compression, so I started building an image comparison tool. After adding a
                        few additional features to it, I decided it would be more useful if it was
                        generally available rather than tucked away in a project archive dialog.
                    </Text>
                    <Text margin={1}>
                        So Compare became the focus of this release, and after a round of UI
                        improvements, the next update will be for DTZip - a project archive that
                        preserves all project data, including moodboard, and remains searchable in
                        DTM.
                    </Text>
                </>
            )}
        </p>
    )
}
