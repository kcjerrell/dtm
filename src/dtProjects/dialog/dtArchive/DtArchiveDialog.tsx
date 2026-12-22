import {
    createListCollection,
    Field,
    FormatByte,
    Grid,
    HStack,
    Input,
    Spinner,
    Text,
    VStack,
} from "@chakra-ui/react"
import { path } from "@tauri-apps/api"
import { type ComponentProps, useCallback, useEffect } from "react"
import { FiX } from "react-icons/fi"
import type { Snapshot } from "valtio"
import { proxyMap } from "valtio/utils"
import {
    clearDtArchivePlanCache,
    createDtArchive,
    createDtArchivePlan,
    type DtArchivePreview,
    type Format,
    type PngEffort,
    type TensorCounts,
} from "@/commands"
import {
    IconButton,
    PanelButton,
    PanelListItem,
    PanelSection,
    PanelSectionHeader,
    SliderWithInput,
} from "@/components"
import PanelList from "@/components/PanelList"
import {
    SelectContent,
    SelectItem,
    SelectRoot,
    SelectTrigger,
    SelectValueText,
} from "@/components/ui/select"
import { useDTP } from "@/dtProjects/state/context"
import type { ProjectState } from "@/dtProjects/state/projects"
import { makeSelectable, type Selectable, useSelectable } from "@/hooks/useSelectableV"
import { useProxyRef } from "@/hooks/valtioHooks"
import { useSetting } from "@/state/settings"
import { openFolder } from "@/utils/tauri"
import type { DialogProps, ProjectExportDialogState } from "../types"

type ProjectItemState = Selectable<{
    id: number
    project: ProjectState
}>

type ArchiveFormat = "jpg" | "png"

const DEFAULT_FORMAT = "jpg" as ArchiveFormat
const DEFAULT_PNG_EFFORT = "balanced" as PngEffort
const DEFAULT_JPG_QUALITY = 90 as number

const pngEffortItems: { label: string; value: PngEffort }[] = [
    { label: "No compression", value: "no_compression" },
    { label: "Fastest", value: "fastest" },
    { label: "Fast", value: "fast" },
    { label: "Balanced", value: "balanced" },
    { label: "High", value: "high" },
]

const pngEffortCollection = createListCollection({ items: pngEffortItems })

const tensorLabels: Record<keyof TensorCounts, string> = {
    tensorHistory: "Images",
    binaryMask: "Masks",
    shuffle: "Moodboard",
    custom: "Custom",
    depthMap: "Depth maps",
    colorPalette: "Color palettes",
    audio: "Audio",
    scribble: "Scribbles",
}

type ProjectPlanState = {
    preview?: DtArchivePreview
    status: "queued" | "loading" | "ready" | "error"
}

type DtArchiveDialogState = {
    outputDir: string
    format: ArchiveFormat
    jpgQuality: number
    pngEffort: PngEffort
    isPlanning: boolean
    isArchiving: boolean
    planError: string
    archiveError: string
    selectedProject: null | ProjectItemState
    preview: Map<number, ProjectPlanState> & {
        $$valtioSnapshot: Omit<Map<number, ProjectPlanState>, "clear" | "set" | "delete">
    }
    projects: ProjectItemState[]
    queue: number[]
    optsGeneration: number
}

function DtArchiveDialog(props: DialogProps<ProjectExportDialogState>) {
    const { onClose, projectIds, ...restProps } = props

    const { projects } = useDTP()
    const [formatSetting, setFormatSetting] = useSetting("dtArchive.format")
    const [folderSetting, setFolderSetting] = useSetting("dtArchive.folder")

    const { state, snap } = useProxyRef(
        () => {
            const ps = projectIds
                .map(
                    (id, index) =>
                        makeSelectable(
                            {
                                id,
                                project: projects.getProject(id),
                            },
                            index === 0,
                        ) as ProjectItemState,
                )
                .sort((a, b) => a.project.name.localeCompare(b.project.name))
            const queue = ps.map((p) => p.id).toReversed()
            const preview = proxyMap<number, ProjectPlanState>(
                projectIds.map((p) => [p, { status: "queued" }]),
            )
            const { format, pngEffort, jpgQuality } = getFormatFromSetting(formatSetting)
            const state = {
                outputDir: folderSetting ?? "",
                format,
                jpgQuality,
                pngEffort,
                isPlanning: false,
                isArchiving: false,
                planError: "",
                archiveError: "",
                selectedProject: ps[0] as ProjectItemState,
                preview: preview,
                projects: ps,
                queue: queue,
                optsGeneration: 0,
            }
            return state
        },
        {
            load: async (state) => startLoader(state),
        },
    )

    const totalSize = snap.projects.reduce((acc, curr) => acc + (curr.project?.filesize || 0), 0)

    const totalEstimate = [...snap.preview.values()].reduce(
        (acc, curr) => acc + (curr.preview?.estimate || 0),
        0,
    )

    useEffect(() => {
        return () => {
            void clearDtArchivePlanCache().catch((error) => {
                console.error("Failed to clear DTArchive plan cache", error)
            })
        }
    }, [])

    useEffect(() => {
        if (folderSetting !== null) return

        path.documentDir()
            .then((documentsDir) => path.join(documentsDir, "Draw Things Archives"))
            .then((outputDir) => {
                state.outputDir = outputDir
            })
            .catch((error) => {
                console.error("Failed to get the default archive output folder", error)
            })
    }, [folderSetting, state])

    // biome-ignore lint/correctness/useExhaustiveDependencies: proxy reads are triggered by the corresponding snapshot dependencies
    useEffect(() => {
        state.optsGeneration += 1

        state.queue.splice(0)
        state.queue.push(...projectIds.filter((id) => id !== state.selectedProject?.id))
        if (state.selectedProject?.id !== undefined) state.queue.push(state.selectedProject?.id)

        for (const preview of state.preview.values()) {
            preview.preview = undefined
            preview.status = "queued"
        }

        startLoader(state)
    }, [snap.format, snap.jpgQuality, snap.outputDir, snap.pngEffort])

    const createArchives = useCallback(async () => {
        if (!state.outputDir || projectIds.length === 0) return

        const outputDir = state.outputDir
        const _format = state.format
        const imageFormat = getImageFormat(state)

        state.isArchiving = true
        state.archiveError = ""
        try {
            for (const projectId of projectIds) {
                await createDtArchive({
                    projectId,
                    format: imageFormat,
                    target: outputDir,
                })
            }

            setFormatSetting(imageFormat)
            setFolderSetting(outputDir)
        } catch (error) {
            console.error("Failed to create DTArchive", error)
            state.archiveError = error instanceof Error ? error.message : String(error)
        } finally {
            state.isArchiving = false
        }
    }, [projectIds, setFolderSetting, setFormatSetting, state])

    return (
        <Grid
            width="100%"
            height="100%"
            gap={2}
            gridTemplateColumns={"1fr 1fr 16rem"}
            gridTemplateRows={"min-content 1fr min-content"}
            fontSize={"sm"}
            {...restProps}
        >
            <HStack justifyContent={"space-between"} gridColumn={"1 / span 3"}>
                <Text paddingX={2} color={"fg.1"} fontSize={"xl"} fontWeight={"600"}>
                    Convert to DTArchive
                </Text>
                <IconButton
                    role={"button"}
                    aria-label={"close export dialog"}
                    flex={"0 0 auto"}
                    size="min"
                    onClick={() => onClose()}
                >
                    <FiX />
                </IconButton>
            </HStack>

            <PanelSection variant={"dialog"} gridTemplateColumns={"1fr"}>
                <PanelList
                    variant={"grid"}
                    onSelectionChanged={(p) => (state.selectedProject = p[0] ?? null)}
                    selectionMode={"singleRequired"}
                    itemsState={state.projects}
                    keyFn={(p) => p.id}
                    scrollContainerProps={{
                        display: "grid",
                        gridTemplateColumns: "1fr minmax(3rem, auto) auto minmax(4rem, auto)",
                    }}
                >
                    {snap.projects.map((p) => (
                        <ProjectItem key={p.id} projectState={p} plan={snap.preview?.get(p.id)} />
                    ))}
                </PanelList>
            </PanelSection>

            <PanelSection variant={"dialog"} asChild>
                <VStack paddingX={4} paddingY={2} gap={4} alignItems={"stretch"}>
                    <PanelSectionHeader>Archive options</PanelSectionHeader>
                    <Field.Root width={"full"}>
                        <Field.Label>Output folder</Field.Label>
                        <HStack width={"full"} gap={1}>
                            <Input
                                aria-label={"DTArchive output folder"}
                                data-defctx={true}
                                layerStyle={"borderA"}
                                variant={"subtle"}
                                value={snap.outputDir}
                                onChange={(event) => {
                                    state.outputDir = event.target.value
                                }}
                            />
                            <PanelButton
                                aria-label={"Browse DTArchive output folder"}
                                flex={"0 0 auto"}
                                onClick={async () => {
                                    const dir = await openFolder({
                                        defaultPath: state.outputDir,
                                        canCreateDirectories: true,
                                        title: "Select output folder",
                                    })
                                    if (dir) state.outputDir = dir
                                }}
                            >
                                Browse
                            </PanelButton>
                        </HStack>
                        {!snap.outputDir && (
                            <Field.HelperText color="orange.solid">
                                Select an output folder
                            </Field.HelperText>
                        )}
                    </Field.Root>

                    <VStack alignItems="stretch" gap={2}>
                        <PanelSectionHeader>Output format</PanelSectionHeader>
                        <HStack gap={0} padding={0} borderRadius="lg" layerStyle={"borderA"}>
                            <PanelButton
                                aria-label={"Use JPEG archive images"}
                                flex={1}
                                size="sm"
                                tone={snap.format === "jpg" ? "selected" : "none"}
                                onClick={() => {
                                    state.format = "jpg"
                                }}
                                borderRadius="md"
                                borderRightRadius={0}
                            >
                                JPG
                            </PanelButton>
                            <PanelButton
                                aria-label={"Use PNG archive images"}
                                flex={1}
                                size="sm"
                                tone={snap.format === "png" ? "selected" : "none"}
                                onClick={() => {
                                    state.format = "png"
                                }}
                                borderRadius="md"
                                borderLeftRadius={0}
                            >
                                PNG
                            </PanelButton>
                        </HStack>
                        <Text fontSize="sm" color="fg.1">
                            {snap.format === "jpg"
                                ? "Smaller archive using JPEG images."
                                : "Larger archive using lossless PNG images."}
                        </Text>
                        {snap.format === "jpg" ? (
                            <SliderWithInput
                                aria-label={"JPEG quality"}
                                label={"JPEG quality"}
                                value={snap.jpgQuality}
                                min={1}
                                max={100}
                                step={1}
                                strictStep
                                size="sm"
                                onValueChange={(quality) => {
                                    state.jpgQuality = quality
                                }}
                            />
                        ) : (
                            <Field.Root width={"full"}>
                                <Field.Label>PNG compression effort</Field.Label>
                                <SelectRoot
                                    collection={pngEffortCollection}
                                    value={[snap.pngEffort]}
                                    onValueChange={(details) => {
                                        const effort = details.value[0] as PngEffort | undefined
                                        if (effort !== undefined) state.pngEffort = effort
                                    }}
                                    size="sm"
                                >
                                    <SelectTrigger
                                        aria-label={"PNG compression effort"}
                                        data-defctx={true}
                                        layerStyle={"borderA"}
                                    >
                                        <SelectValueText placeholder="Select PNG effort" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {pngEffortCollection.items.map((item) => (
                                            <SelectItem item={item} key={item.value}>
                                                {item.label}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </SelectRoot>
                            </Field.Root>
                        )}
                    </VStack>
                </VStack>
            </PanelSection>

            <PanelSection variant={"dialog"} asChild>
                <VStack paddingX={4} paddingY={2} gap={3} alignItems={"stretch"}>
                    <PanelSectionHeader>Project details</PanelSectionHeader>
                    {snap.isPlanning ? (
                        <Text color="fg.2" fontSize="sm">
                            Creating archive plan…
                        </Text>
                    ) : snap.planError ? (
                        <Text color="red.solid" fontSize="sm">
                            {snap.planError}
                        </Text>
                    ) : snap.preview ? (
                        <ArchivePlanDetails
                            preview={snap.preview.get(snap.selectedProject?.id)?.preview}
                        />
                    ) : (
                        <Text color="fg.2" fontSize="sm">
                            Select a project to see its archive details.
                        </Text>
                    )}
                </VStack>
            </PanelSection>

            <HStack gridColumn={"1 / span 3"} justifyContent="space-between" gap={2} marginTop={2}>
                <HStack alignItems="center" justifyContent={"end"} gap={2}>
                    <Text color="fg.1">Total project size:</Text>
                    <Text fontSize={"lg"}>
                        <FormatByte value={totalSize} />
                    </Text>
                    {snap.preview && (
                        <>
                            <Text color="fg.1" ml={2}>
                                Estimated archive size:
                            </Text>
                            {snap.isPlanning ? (
                                <Spinner size="sm" />
                            ) : (
                                <Text fontSize={"lg"}>
                                    <FormatByte value={totalEstimate} />
                                </Text>
                            )}
                        </>
                    )}
                    {snap.archiveError && (
                        <Text color="red.solid" fontSize="sm">
                            {snap.archiveError}
                        </Text>
                    )}
                </HStack>
                <PanelButton
                    aria-label={"Create DTArchive"}
                    onClick={createArchives}
                    disabled={
                        !snap.outputDir || !snap.preview || snap.isPlanning || snap.isArchiving
                    }
                >
                    {snap.isArchiving ? "Creating…" : "Create Archive"}
                </PanelButton>
            </HStack>
        </Grid>
    )
}

async function startLoader(state: DtArchiveDialogState) {
    if (state.isPlanning) return
    state.isPlanning = true

    while (state.queue.length > 0) {
        const projectId = state.queue.pop()
        if (projectId === undefined) continue
        const previewState = state.preview.get(projectId)
        if (previewState === undefined) continue

        previewState.status = "loading"
        const optsGen = state.optsGeneration
        const preview = await createDtArchivePlan({
            projectId: projectId,
            format: getImageFormat(state),
            target: state.outputDir,
        })
        // if optsgen has changed, this preview is stale. The status will be have been changed already
        if (optsGen !== state.optsGeneration) continue

        previewState.preview = preview
        previewState.status = "ready"
    }

    state.isPlanning = false
}

function getImageFormat(state: DtArchiveDialogState): Format {
    return state.format === "png" ? { png: state.pngEffort } : { jpg: state.jpgQuality }
}

function getFormatFromSetting(dtArchiveFormat?: Format | null) {
    if (dtArchiveFormat && typeof dtArchiveFormat === "object") {
        if ("png" in dtArchiveFormat)
            return {
                format: "png" as ArchiveFormat,
                pngEffort: dtArchiveFormat.png,
                jpgQuality: DEFAULT_JPG_QUALITY,
            }
        if ("jpg" in dtArchiveFormat)
            return {
                format: "jpg" as ArchiveFormat,
                jpgQuality: dtArchiveFormat.jpg,
                pngEffort: DEFAULT_PNG_EFFORT,
            }
    }
    return {
        format: DEFAULT_FORMAT as ArchiveFormat,
        pngEffort: DEFAULT_PNG_EFFORT,
        jpgQuality: DEFAULT_JPG_QUALITY,
    }
}

function ArchivePlanDetails({ preview }: { preview?: Snapshot<DtArchivePreview> }) {
    const tensorEntries = (
        Object.entries(preview?.tensors ?? {}) as [keyof TensorCounts, number][]
    ).filter(([, value]) => value > 0)

    return (
        <VStack alignItems="stretch" gap={3} fontSize="sm">
            <DetailsGrid>
                <Detail label="Current project size">
                    {preview && <FormatByte value={preview?.filesize} />}
                </Detail>
                <Detail label="Generated images" value={preview?.genImages} />
                <Detail label="Generated video clips" value={preview?.genVideos} />
                <Detail label="Video frames" value={preview?.videoFrames} />
                <Detail label="Extra tensors" value={preview?.extraTensors} />
            </DetailsGrid>

            {tensorEntries.length > 0 && (
                <VStack alignItems="stretch" gap={1}>
                    <Text color="fg.1" fontWeight="medium">
                        Tensor resources
                    </Text>
                    <DetailsGrid gridTemplateRows="repeat(8, 1fr)">
                        {tensorEntries.map(([key, value]) => (
                            <Detail key={key} label={tensorLabels[key]} value={value} />
                        ))}
                    </DetailsGrid>
                </VStack>
            )}

            {preview?.fileInUse && (
                <Text color="orange.solid">This project is currently open in Draw Things.</Text>
            )}
        </VStack>
    )
}

function DetailsGrid(props: ChakraProps) {
    const { children, ...restProps } = props
    return (
        <Grid gridTemplateColumns="minmax(0, 1fr) auto" gapX={4} gapY={1} {...restProps}>
            {children}
        </Grid>
    )
}

function Detail({
    label,
    value,
    children,
}: React.PropsWithChildren<{ label: string; value?: number }>) {
    return (
        <>
            <Text color="fg.2">{label}</Text>
            <Text color="fg.1" textAlign="right">
                {children ?? value}
            </Text>
        </>
    )
}

interface ProjectItemProps extends ChakraProps {
    projectState: Snapshot<ProjectItemState>
    plan?: Snapshot<ProjectPlanState>
}
function ProjectItem(props: ProjectItemProps) {
    const { projectState, plan } = props
    const { handlers, isSelected } = useSelectable(projectState)

    const projectBytes = projectState.project.filesize
    const archiveBytes = plan?.preview?.estimate

    const [pSize, pSizeUnit] = formatBytes(projectBytes, { unitDisplay: "short" })
    const [aSize, aSizeUnit] = formatBytes(archiveBytes, { unitDisplay: "short" })

    return (
        <PanelListItem
            selectable
            selected={isSelected}
            display={"grid"}
            contain={"none"}
            gridTemplateColumns={"subgrid"}
            gridTemplateRows={"auto"}
            gridColumn={"1 / 5"}
            alignItems={"center"}
            justifyContent={"center"}
            {...handlers}
        >
            <Text gridColumn={1}>{projectState.project?.name.replace(/\.sqlite3$/, "")}</Text>
            {pSize && pSizeUnit && (
                <Text gridColumn={2}>
                    {pSize}
                    {pSizeUnit.toLocaleLowerCase()}
                </Text>
            )}
            <Text gridColumn={3} mx={1} justifySelf="center">
                →
            </Text>
            <Text gridColumn={4}>
                {plan?.status === "loading" ? (
                    <Spinner gridColumn={4} size="xs" />
                ) : plan?.status === "ready" && aSize && aSizeUnit ? (
                    <>
                        {aSize}
                        {aSizeUnit.toLocaleLowerCase()}
                    </>
                ) : (
                    <Text gridColumn={4}>...</Text>
                )}
            </Text>
        </PanelListItem>
    )
}

export default DtArchiveDialog

function formatBytes(
    bytes?: number | null,
    opts?: Omit<ComponentProps<typeof FormatByte>, "value">,
) {
    if (bytes) {
        const text = FormatByte({ value: bytes, ...opts }).props.children

        if (typeof text === "string" && text.includes(" ")) {
            const [value, unit] = text.split(" ")
            return [value.includes(".") ? parseFloat(value) : parseInt(value, 10), unit] as const
        }
    }
    return [0, "bytes"] as const
}
