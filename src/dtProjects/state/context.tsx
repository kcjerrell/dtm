import { Channel } from "@tauri-apps/api/core"
import DTPService from "@/commands/DtpService"
import { UIController } from "@/dtProjects/state/uiState"
import { Container } from "../../utils/container/container"
import DetailsService from "./details"
import ImagesController from "./images"
import ModelsController from "./models"
import ProjectsController from "./projects"
import SearchController from "./search"
import type { DTPEvents, DTPServices } from "./types"
import WatchFoldersController from "./watchFolders"

let startup: { container: Container<DTPServices, DTPEvents>; ready: Promise<void> } | undefined
function getStartup() {
    if (!startup || startup.container.isDisposed) {
        const channel = new Channel<{ type: string; data: unknown }>()
        const container = createContainer(channel)
        const { watchFolders, projects, models } = container.services
        const ready = DTPService.connect(channel).then(async () => {
            await watchFolders.assignPaths()
            await Promise.all([projects.loadProjects(), models.refreshModels()])
        })
        startup = { container, ready }
    }
    return startup
}

export function useDTP() {
    return getStartup().container.services
}

export async function preloadDTP() {
    return getStartup().ready
}

// let _unwatch: () => void
// async function _connectDevMode(controllers: DTPServices) {
//     if (_unwatch) _unwatch()

//     let _devUpdate: ReturnType<typeof setTimeout> | null = null
//     if (import.meta.env.DEV) {
//         const devStore = await import("@/Dev.tsx")
//         _unwatch = watch((get) => {
//             if (_devUpdate) clearTimeout(_devUpdate)

//             for (const value of Object.values(controllers)) {
//                 if ("state" in value) get(value.state)
//             }

//             _devUpdate = setTimeout(() => {
//                 console.log("it's happening")
//                 const update = {} as Record<string, unknown>
//                 update.jobs = controllers.jobs?.jobs
//                 for (const [key, value] of Object.entries(controllers)) {
//                     if ("state" in value) update[key] = snapshot(value.state)
//                 }
//                 devStore.updateDevState("projects", update)
//                 _devUpdate = null
//             }, 200)
//         })
//     }
// }

function createContainer(channel: Channel<{ type: string; data: unknown }>) {
    console.log("creating container")
    return new Container<DTPServices, DTPEvents>(channel, () => {
        const uiState = new UIController()
        const projects = new ProjectsController()
        const watchFolders = new WatchFoldersController()
        const models = new ModelsController()
        const images = new ImagesController()
        const search = new SearchController()
        const details = new DetailsService(projects)

        search.onSearch = (text, filters) => {
            images.buildImageSource({ text: text ?? "", filters: filters ?? [] })
        }

        const controllers = {
            projects,
            uiState,
            models,
            watchFolders,
            search,
            images,
            details,
        } as DTPServices

        // connectDevMode(controllers)

        return controllers
    })
}
