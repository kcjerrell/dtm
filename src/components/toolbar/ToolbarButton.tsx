import { chakra } from "@chakra-ui/react"
import { AnimatePresence } from "motion/react"
import type { ComponentProps, PropsWithChildren } from "react"
import { MotionBox } from "../common"
import Tooltip from "../Tooltip"
import { ToolbarSectionContext } from "./ToolbarSection"

export interface ToolbarButtonProps
    extends ComponentProps<typeof Base>,
        Pick<ComponentProps<typeof Tooltip>, "tip" | "tipTitle" | "tipText"> {
    itemId: string
    /**
     * This is the selected item in a select group. Should only be one. Will render the selected item indicator
     * and animate from previous selected item
     */
    isSelected?: boolean
    /** indicates an ongoing state or process. For toggleable buttons. Will show yellow indicator */
    isActive?: boolean
    /** indicates a separate UI is open associated with this button. will show blue indicator */
    isOpen?: boolean
    /** indicates this item is awaiting input or will receive the next action. Will show green indicator. */
    isWaiting?: boolean
}

function ToolbarButton(props: ToolbarButtonProps) {
    const {
        children,
        itemId,
        isSelected,
        isActive,
        isOpen,
        isWaiting,
        tip,
        tipTitle,
        tipText,
        ...restProps
    } = props

    const [, { activeItemLayoutId, mode }] = ToolbarSectionContext.useContext()

    const showIndicator = isActive || isOpen || isWaiting || isSelected

    return (
        <TooltipWrapper tip={tip} tipText={tipText} tipTitle={tipTitle}>
            <Base
                tbSelected={isSelected || showIndicator}
                css={{
                    "& > *": {
                        zIndex: 5,
                    },
                }}
                {...restProps}
            >
                <AnimatePresence mode={"wait"}>
                    {showIndicator && (
                        <SelectedIndicator
                            name={activeItemLayoutId}
                            indicatorColor={getIndicatorColor(
                                isSelected,
                                isActive,
                                isOpen,
                                isWaiting,
                            )}
                            {...{ mode }}
                        />
                    )}
                </AnimatePresence>
                {children}
            </Base>
        </TooltipWrapper>
    )
}

interface SelectedIndicatorProps {
    name: string
    isSelected?: boolean
    mode: "normal" | "select"
    indicatorColor: string
}

function SelectedIndicator(props: SelectedIndicatorProps) {
    const { name, mode, indicatorColor } = props
    return (
        <MotionBox
            layoutId={mode === "select" ? name : undefined}
            layout={mode === "select" ? "position" : false}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className={"indicator"}
            aria-hidden="true"
            pointerEvents="none"
            position="absolute"
            zIndex={0}
            border="0px solid"
            borderColor={indicatorColor}
            borderTopWidth="4px"
            borderBottomWidth="4px"
            borderLeft={"1px solid {colors.grayc.12}"}
            borderRight={"1px solid {colors.grayc.12}"}
            inset="-2px 0px -2px 0px"
            boxShadow={"pane0"}
            bgColor={"#ffffff44"}
            _dark={{
                bgColor: "#00000011",
            }}
            transition={{ opacity: { duration: 0.2 }, layout: { duration: 0.2 } }}
        />
    )
}

type TooltipWrapperProps = Pick<ComponentProps<typeof Tooltip>, "tip" | "tipTitle" | "tipText">
function TooltipWrapper(props: PropsWithChildren<TooltipWrapperProps>) {
    const { tip, tipTitle, tipText, children } = props

    if (tip || tipTitle || tipText) {
        return (
            <Tooltip tip={tip} tipTitle={tipTitle} tipText={tipText} whiteSpace="normal">
                {children}
            </Tooltip>
        )
    }

    return children
}

function getIndicatorColor(
    isSelected?: boolean,
    isActive?: boolean,
    isOpen?: boolean,
    isWaiting?: boolean,
) {
    if (isSelected) return "{colors.highlight.1}"
    if (isOpen) return "{colors.info}"
    if (isActive) return "#ffd740"
    if (isWaiting) return "{colors.success.1}"
    return "transparent"
}

const baseTransition = ["background-color", "border-color", "color"].map((t) => `${t} 0.2s ease`)

const Base = chakra("button", {
    base: {
        display: "flex",
        position: "relative",
        appearance: "none",
        overflow: "visible",

        margin: 0,
        paddingY: 0,
        height: "min-content",
        aspectRatio: "1",
        flexShrink: "0",

        justifyContent: "center",
        alignItems: "center",
        verticalAlign: "middle",

        focusVisibleRing: "outside",
        transformOrigin: "center center",
        userSelect: "none",
        whiteSpace: "nowrap",
        fontWeight: "medium",

        background: "transparent",
        color: "grayc.3",
        borderRadius: "0",
        borderWidth: "0px",
        borderColor: "transparent",
        outline: "0",

        transition: baseTransition,

        _disabled: {
            layerStyle: "disabled",
            cursor: "default",
            pointerEvents: "none",
            _hover: { scale: 1 },
        },

        _hover: {
            color: "grayc.1",
        },

        _expanded: {},

        _icon: {},

        _focusVisible: {
            outline: "none",
        },
        "--tb-open-color": "{colors.info}",
    },

    variants: {
        tbSelected: {
            true: {
                color: "grayc.2",
                _dark: {
                    color: "grayc.2",
                    transition: `${baseTransition}, box-shadow 0.8s ease`,
                },
            },
            false: {
                color: "grayc.5",
                _dark: {
                    color: "grayc.5",
                    transition: `${baseTransition}, box-shadow 0.1s ease`,
                },
            },
        },
        tbIndicator: {
            true: {
                _after: {
                    backgroundColor: "var(--tb-indicator-color)/100",
                },
            },
            false: {
                _after: {
                    backgroundColor: "var(--tb-indicator-color)/0",
                },
            },
        },
        size: {
            min: {
                h: "min-content",
                minH: 0,
                w: "min-content",
                minW: 0,
                textStyle: "xs",
                _icon: {
                    width: "round(1rem, 2px)",
                    height: "round(1rem, 2px)",
                },
            },
            "2xs": {
                h: "6",
                minW: "6",
                textStyle: "xs",
                px: "2",
                gap: "1",
                _icon: {
                    width: "round(0.875rem, 2px)",
                    height: "round(0.875rem, 2px)",
                },
            },
            xs: {
                h: "8",
                minW: "8",
                textStyle: "xs",
                px: "2.5",
                gap: "1",
                _icon: {
                    width: "round(1rem, 2px)",
                    height: "round(1rem, 2px)",
                },
            },
            sm: {
                h: "8",
                minW: "8",
                px: "0",
                textStyle: "sm",
                gap: "2",
                fontSize: "18px",
                _icon: {
                    width: "round(1.25rem, 2px)",
                    height: "round(1.25rem, 2px)",
                },
            },
            md: {
                h: "10",
                minW: "10",
                textStyle: "sm",
                px: "0",
                gap: "2",
                _icon: {
                    width: "round(1.5rem, 2px)",
                    height: "round(1.5rem, 2px)",
                },
            },
            lg: {
                h: "11",
                minW: "11",
                textStyle: "md",
                px: "5",
                gap: "3",
                _icon: {
                    width: "round(1.25rem, 2px)",
                    height: "round(1.25rem, 2px)",
                },
            },
            xl: {
                h: "12",
                minW: "12",
                textStyle: "md",
                px: "5",
                gap: "2.5",
                _icon: {
                    width: "round(1.25rem, 2px)",
                    height: "round(1.25rem, 2px)",
                },
            },
            "2xl": {
                h: "16",
                minW: "16",
                textStyle: "lg",
                px: "7",
                gap: "3",
                _icon: {
                    width: "round(1.5rem, 2px)",
                    height: "round(1.5rem, 2px)",
                },
            },
        },
    },

    defaultVariants: {
        size: "sm",
    },
})

export default ToolbarButton
