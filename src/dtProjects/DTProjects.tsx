import {
    Alert,
    Button,
    Center,
    chakra,
    Dialog,
    HStack,
    Portal,
    Spinner,
    Text,
    VStack,
} from "@chakra-ui/react"
import { appDataDir } from "@tauri-apps/api/path"
import { revealItemInDir } from "@tauri-apps/plugin-opener"
import { useEffect, useRef, useState } from "react"
import DTPService from "@/commands/DtpService"
import { useSidebarStyle } from "@/components/sidebar/useSidebarStyle"
import { toaster } from "@/components/ui/toaster"
import ControlPane from "./controlPane/ControlPane"
import Overlay from "./detailsOverlay/Overlay"
import DialogPresenter from "./dialog/DialogPresenter"
import EmptyGrid from "./EmptyGrid"
import ImportProgress from "./ImportProgress"
import ImagesList from "./imagesList/ImagesList"
import Toolbar from "./imagesList/Toolbar"
import { MenuProvider } from "./MenuContext"
import { preloadDTP } from "./state/context"

type StartupFailure = { message: string; canReset: boolean }

function DTProjects(props: ChakraProps) {
    const [startup, setStartup] = useState<StartupFailure | "ready" | null>(null)

    useSidebarStyle("attached")

    useEffect(() => {
        let active = true
        preloadDTP().then(
            () => {
                if (active) setStartup("ready")
            },
            (error: unknown) => {
                if (!active) return
                const details =
                    typeof error === "object" && error !== null && "message" in error ? error : null
                setStartup({
                    message: typeof details?.message === "string" ? details.message : String(error),
                    canReset:
                        details !== null && "canReset" in details && details.canReset === true,
                })
            },
        )
        return () => {
            active = false
        }
    }, [])

    if (startup === null) {
        return (
            <Center {...props} role="status" gap={3}>
                <Spinner size="sm" />
                Opening Projects…
            </Center>
        )
    }

    if (startup !== "ready") {
        return (
            <Center {...props} padding={6} overflow="auto" alignItems="flex-start">
                <Alert.Root status="error" maxWidth="xl" alignItems="flex-start" my="auto">
                    <Alert.Indicator />
                    <Alert.Content gap={3}>
                        <VStack role="alert" align="stretch" gap={3}>
                            <Alert.Title>Projects could not start</Alert.Title>
                            <Alert.Description
                                overflowWrap="anywhere"
                                userSelect="text"
                                data-defctx=""
                            >
                                {startup.message}
                            </Alert.Description>
                            {startup.canReset && (
                                <Text>
                                    The best way to recover is to reset the Projects database. After
                                    DTM restarts, add your watch folders again.
                                </Text>
                            )}
                        </VStack>
                        <HStack flexWrap="wrap" justifyContent={"center"} width={"full"}>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={async () => {
                                    try {
                                        await revealItemInDir(await appDataDir())
                                    } catch (error) {
                                        toaster.error({
                                            title: "Could not show DTM data folder",
                                            description: String(error),
                                        })
                                    }
                                }}
                            >
                                Show DTM Data Folder
                            </Button>
                            {startup.canReset && <ResetProjectsDatabase />}
                        </HStack>
                    </Alert.Content>
                </Alert.Root>
            </Center>
        )
    }

    return (
        <MenuProvider>
            <Container id={"dt-projects"} position={"relative"} {...props}>
                <ControlPane />
                <VStack
                    id={"project-content-pane"}
                    position="relative"
                    alignItems={"stretch"}
                    justifyContent={"flex-start"}
                    overflow={"hidden"}
                    padding={0}
                    gap={4}
                    borderRadius={0}
                >
                    <ImportProgress />
                    <Toolbar
                        position={"absolute"}
                        top={3}
                        left={undefined}
                        right={5}
                        width={"auto"}
                        zIndex={5}
                        margin={"0"}
                        flex={"0 0 auto"}
                        border={"1px solid {gray/50}"}
                    />
                    <ImagesList flex={"1 1 auto"} width={"full"} maxWidth={"full"} />
                    <EmptyGrid
                        position={"absolute"}
                        top={"50%"}
                        left={"50%"}
                        transform={"translate(-50%, -50%)"}
                    />
                </VStack>
                <Overlay zIndex={10} />
                <DialogPresenter />
            </Container>
        </MenuProvider>
    )
}

function ResetProjectsDatabase() {
    const cancelRef = useRef<HTMLButtonElement>(null)
    const [status, setStatus] = useState<"resetting" | { error: string } | null>(null)
    const resetting = status === "resetting"

    async function reset() {
        setStatus("resetting")
        try {
            await DTPService.resetProjectsDatabase()
        } catch (error) {
            setStatus({ error: String(error) })
        }
    }

    return (
        <Dialog.Root
            role="alertdialog"
            placement="center"
            initialFocusEl={() => cancelRef.current}
            closeOnEscape={!resetting}
            closeOnInteractOutside={!resetting}
        >
            <Dialog.Trigger asChild>
                <Button size="sm" colorPalette="red">
                    Reset Projects Database
                </Button>
            </Dialog.Trigger>
            <Portal>
                <Dialog.Backdrop />
                <Dialog.Positioner>
                    <Dialog.Content>
                        <Dialog.Header>
                            <Dialog.Title>Reset the Projects database?</Dialog.Title>
                        </Dialog.Header>
                        <Dialog.Body>
                            <Dialog.Description>
                                DTM will delete its Projects database, including the watch folder
                                list, and restart. Your Draw Things projects will be kept.
                            </Dialog.Description>
                            {status && status !== "resetting" && (
                                <Text role="alert" mt={3} color="fg.error" overflowWrap="anywhere">
                                    {status.error}
                                </Text>
                            )}
                        </Dialog.Body>
                        <Dialog.Footer>
                            <Dialog.ActionTrigger asChild>
                                <Button ref={cancelRef} variant="outline" disabled={resetting}>
                                    Cancel
                                </Button>
                            </Dialog.ActionTrigger>
                            <Button colorPalette="red" loading={resetting} onClick={reset}>
                                Reset and Restart
                            </Button>
                        </Dialog.Footer>
                    </Dialog.Content>
                </Dialog.Positioner>
            </Portal>
        </Dialog.Root>
    )
}

export const Container = chakra("div", {
    base: {
        flex: "1 1 auto",

        display: "grid",
        gridTemplateColumns: "18rem 1fr",
        gridTemplateRows: "100%",
        gridTemplateAreas: "controlPane content",

        width: "100%",
        height: "100%",

        gap: 0,
        padding: 0,

        justifyContent: "normal",
        alignItems: "stretch",

        overflow: "hidden",
        overscrollBehavior: "none none",
        zIndex: 2,
    },
})

export default DTProjects
