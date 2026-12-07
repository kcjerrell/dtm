export const exists = async () => true
export const mkdir = async () => {}
export const writeFile = async () => {}
export const readFile = async () => new Uint8Array()
export const remove = async () => {}
export const copyFile = async () => {}
export const stat = async () => ({
    size: 1000,
    mtime: new Date(),
    isDirectory: () => false,
    isFile: () => true,
    isSymlink: () => false,
})

export const readDir = async (_path: string) => {
    return []
}

export const watch = async (_path: string, _cb: (event: any) => void, _options?: any) => {
    return () => {}
}

export const writeTextFile = async (_path: string, _contents: string) => {}
