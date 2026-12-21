import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const driverFile = path.join(repoRoot, "driver.json");
const distSimpleCommands = path.join(repoRoot, "dist", "simpleCommands.js");
const outFile = path.join(repoRoot, "docs", "generated-simplecommands.md");

if (!existsSync(driverFile)) {
  console.error(`Missing ${path.relative(repoRoot, driverFile)}`);
  process.exit(1);
}

if (!existsSync(distSimpleCommands)) {
  console.error(`${path.relative(repoRoot, distSimpleCommands)} not found. Run 'npm run build' first.`);
  process.exit(1);
}

const driverJson = JSON.parse(await readFile(driverFile, "utf8"));
const version = driverJson.version;

const { ALL_SIMPLE_COMMANDS } = await import(pathToFileURL(distSimpleCommands));
const simpleCommands = [...ALL_SIMPLE_COMMANDS].sort();

const markdown = [
  "# Generated Simple Commands",
  "",
  "This integration creates a list of simple commands which are available for you in Web Configurator.",
  "",
  "On top of the list below, the integration adds simple commands for the names it learned from your AVR:",
  "",
  "- **Input sources**: if you renamed the input `STRM BOX` to `AppleTV` on your AVR, you get `INPUT_APPLETV`. Network services that your AVR reports get one too.",
  "- **Listening modes**: after your AVR has used `Dolby Atmos` once, there is `LISTENING_MODE_DOLBY_ATMOS`. The AVR still decides if a listening mode fits what is playing.",
  "",
  "Good to know:",
  "",
  "- You find them in the Web Configurator with the other commands of the media player and the remote entity. If a new one is not shown yet, reboot the remote.",
  "- The commands in the list below never change. For example, `INPUT_TV` always selects the TV input. If you rename `STRM BOX` to `TV`, the command for that input becomes `INPUT_TV_11`, where `11` is the code your AVR uses for `STRM BOX`.",
  "- When you rename an input later, for example from `AppleTV` to `Shield`, you get `INPUT_SHIELD` and `INPUT_APPLETV` keeps working. When you then give the name `AppleTV` to another input, `INPUT_APPLETV` selects that input.",
  "",
  "## Available simple commands",
  "",
  `These are the available \`simple commands\` in \`v${version}\` (${simpleCommands.length} commands):`,
  "",
  ...simpleCommands.map((cmd) => `- \`${cmd}\``),
  ""
].join("\n");

await writeFile(outFile, markdown);
console.log(`Wrote ${simpleCommands.length} simple commands (v${version}) to ${path.relative(repoRoot, outFile)}`);
