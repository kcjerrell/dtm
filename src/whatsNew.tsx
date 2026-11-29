import { getVersion } from "@tauri-apps/api/app"
import type { ReactNode } from "react"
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
            <p>
                Compare: Send images from Metadata or Projects over to the new image comparison
                tool.
            </p>
            <p>
                Pinch-to-zoom and two-finger-pan has been enabled when previewing images. Hate it?
                Using a mouse? Switch back through the Options menu.
            </p>
            <p></p>
        </>
    ),
}
