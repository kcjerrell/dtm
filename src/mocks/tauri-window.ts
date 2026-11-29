export const getCurrentWindow = () => ({
    onCloseRequested: async (_cb: (event: any) => void) => {
        return () => {}
    },
    hide: async () => {},
    destroy: async () => {},
    close: async () => {},
    show: async () => {},
})
