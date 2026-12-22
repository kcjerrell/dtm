export const listen = async (_event: string, _handler: (event: any) => void) => {
    return () => {}
}

export const emit = async (_event: string, _payload?: any) => {}

export const emitTo = async (_target: EventTarget | string, _event: string, _payload?: any) => {}
