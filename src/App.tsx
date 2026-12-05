import { getCurrentWindow } from "@tauri-apps/api/window"
import { LayoutGroup } from "motion/react"
import { useEffect, useRef } from "react"
import { useSnapshot } from "valtio"
import { AppRoot, CheckRoot, Sidebar, ViewContainer } from "@/components"
import { Preview, useIsPreviewActive } from "@/components/preview"
import { useColorMode } from "./components/ui/color-mode"
import { Toaster } from "./components/ui/toaster"
import AppStore from "./hooks/appState"
import { useDragWindow } from "./hooks/useDragWindow"
import { useMetadataDrop } from "./hooks/useDrop"
import { updateMenu } from "./menu"
import { useSetting } from "./state/settings"
import { getView, viewDescription } from "./views"
import { checkWhatsNew } from "./whatsNew"

function App() {
    const mountedViews = useRef<Set<string>>(new Set())
    const firstRender = useRef(true)

    const snap = useSnapshot(AppStore.store)
    const [currentView, setCurrentView] = useSetting("app.currentView")
    mountedViews.current.add(currentView)

    const isPreviewActive = useIsPreviewActive()
    const { colorMode } = useColorMode()

    const { handlers: dropHandlers } = useMetadataDrop()
    useDragWindow()

    useEffect(() => {
        if (firstRender.current) {
            ;(async () => {
                firstRender.current = false
                await updateMenu().catch(console.error)
                await getCurrentWindow().show().catch(console.error)
                await getCurrentWindow().setFocus().catch(console.error)
                console.debug("Loaded app")
            })()
        }
    }, [])

    useEffect(() => {
        const checked = checkWhatsNew()
        if (import.meta.env.MODE === "e2e") window.__whatsNewChecked = checked
    }, [])

    return (
        <AppRoot
            data-current-view={currentView}
            data-mounted-views={Array.from(mountedViews.current).join(",")}
            onContextMenu={(e) => {
                if (!(e.target as HTMLElement)?.closest("[data-defctx")) e.preventDefault()
            }}
            {...dropHandlers}
        >
            <LayoutGroup>
                <Sidebar
                    inert={isPreviewActive}
                    aria-label="Primary"
                    variant={snap.sidebarStyle.variant}
                >
                    {viewDescription.map((item) => (
                        <Sidebar.Button
                            key={item.viewId}
                            item={item}
                            isActive={currentView === item.viewId}
                            onClick={() => setCurrentView(item.viewId)}
                        />
                    ))}
                    <Sidebar.UpgradeButton marginTop={4} />
                    <Sidebar.Spacer />
                    <Sidebar.Footer>
                        <Sidebar.ColorModeToggle />
                        <Sidebar.FontSizeToggle />
                    </Sidebar.Footer>
                </Sidebar>
                <CheckRoot
                    id={"check-root"}
                    dark={colorMode === "dark"}
                    variant={snap.sidebarStyle.variant}
                >
                    {Array.from(mountedViews.current).map((v) => {
                        const View = getView(v)
                        const isActiveView = v === currentView
                        return (
                            <ViewContainer key={v} viewId={v} isActiveView={isActiveView}>
                                <View flex={"1 1 auto"} />
                            </ViewContainer>
                        )
                    })}
                </CheckRoot>
            </LayoutGroup>
            <Preview />
            <Toaster />
        </AppRoot>
    )
}

export default App
