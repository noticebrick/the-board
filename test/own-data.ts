// Loaded before every test file (see bunfig.toml): what the board saves for the whole machine, such as accounts and settings,
// goes to a folder of this run and not to that of the person who runs the tests.
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), "board-data-"))
