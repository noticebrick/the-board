// The entry of the desktop part. `bun run build:gui` bundles it into gui/init.js, which gui/plugin.toml names: the app reads only
// that folder, and the panel shares its logic with the rest of src/.
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { setup } from "./app.js"

export default plugin.defineWindow((ctx) => setup(ctx, ui))
