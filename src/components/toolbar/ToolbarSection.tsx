import { chakra } from "@chakra-ui/react"
import { motion } from "motion/react"
import { buildStateContext } from "@/hooks/buildStateContext"

let toolbarSectionId = 0
const getToolbarSectionId = () => `toolbarSectionActiveItem${toolbarSectionId++}`

export const ToolbarSectionContext = buildStateContext(
    (props?: Pick<ToolbarSectionProps<unknown>, "activeItemId" | "mode">) => {
        return {
            get activeItemId() {
                return props?.activeItemId
            },
            activeItemLayoutId: getToolbarSectionId(),
            mode: props?.mode ?? "normal",
        }
    },
    {
        nullDefault: true,
    },
)

const ToolbarSectionBase = chakra("div", {
    base: {
        bgColor: "grayc.14",
        borderRadius: "none",
        position: "relative",
        display: "flex",

        paddingX: 0,
        paddingY: 0,
        gap: 0,
        overflow: "visible",

        _dark: {
            bgColor: "grayc.16",
        },
    },
})

interface ToolbarSectionProps<K = string> extends ChakraProps {
    mode?: "normal" | "select"
    activeItemId?: K
    onSelectItem?: (itemId: K | null) => Promise<void> | void
}

export function ToolbarSection<K = string>(props: ToolbarSectionProps<K>) {
    const { children, mode, onSelectItem, activeItemId, ...restProps } = props

    const [Provider, _] = ToolbarSectionContext.useCreateState(props)

    return (
        <Provider>
            <ToolbarSectionBase {...restProps} asChild>
                <motion.div>{children}</motion.div>
            </ToolbarSectionBase>
        </Provider>
    )
}

export const ToolbarSeparator = chakra("div", {
    base: {
        bgColor: "fg.2",
        opacity: 0.5,
        width: "1px",
        height: "50%",
        boxShadow: "lg",
        marginInline: 0,
    },
})
