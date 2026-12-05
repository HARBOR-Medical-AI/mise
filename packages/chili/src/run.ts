/**
 * @file In-process library entry for the chili (ChILI) CLI.
 *
 * Exposes {@link run}, which builds a fresh Commander program and executes a
 * single chili command, returning when it completes. Unlike the bin entry
 * (`index.ts`), importing this module has no side effect of running the CLI and
 * never calls `process.exit`, so a host process such as chell can drive chili
 * in-process instead of spawning a separate `node` subprocess.
 *
 * @module
 */

import { createRequire } from "module";
import { Command, CommanderError } from "commander";
import figlet from "figlet";

import { connectCommand_setup } from "./connect/connectHandler.js";
import { FeedGroupHandler, FeedMemberHandler } from "./feeds/feedHandler.js";
import {
  PluginGroupHandler,
  PluginMemberHandler,
} from "./plugins/pluginHandler.js";
import { PluginMetaGroupHandler } from "./plugins/pluginMetaHandler.js";
import { PluginContextGroupHandler } from "./plugins/pluginGroupHandler.js";
import { inodeCommand_setup } from "./filesystem/inodeCommand.js";
import { contextCommand_setup } from "./context/contextCommand.js";
import { pathCommand_setup } from "./path/pathCommand.js";
import { fileBrowserCommand_setup } from "./filesystem/filesystemHandler.js";
import { manCommand_setup } from "./man/man.js";
import { chefsCommand_setup } from "./chefs/chefs.js";
import { PACSServerGroupHandler } from "./pacs/pacsServerHandler.js";
import { PACSQueryGroupHandler } from "./pacs/pacsQueryHandler.js";
import { PACSRetrieveGroupHandler } from "./pacs/pacsRetrieveHandler.js";
import {
  chrisConnection_init,
  NodeStorageProvider,
} from "@fnndsc/cumin";
import { FileGroupHandler } from "./filesystem/fileGroupHandler.js";
import { chiliErrLog, chiliLog, chili_capture, type ChiliCaptured } from "./screen/output.js";

/**
 * Suppress the DEP0169 (`url.parse()`) warning emitted transitively by
 * axios -> proxy-from-env, which we do not control. Installed once at import.
 * See the tracking note in the original bin entry for context.
 */
const originalEmitWarning = process.emitWarning;
process.emitWarning = function (
  warning: string | Error,
  ...args: unknown[]
): void {
  if (
    typeof warning === "string" &&
    (warning.includes("DEP0169") || warning.includes("url.parse()"))
  ) {
    return;
  }
  return (originalEmitWarning as (...a: unknown[]) => void).call(
    process,
    warning,
    ...args
  );
};

/**
 * Registers every chili command handler on the supplied program. The handler
 * setup functions are program-parameterised, so a fresh program can be wired on
 * each call without sharing Commander state across invocations.
 *
 * @param program - The Commander program to register commands on.
 */
async function handlers_initialize(program: Command): Promise<void> {
  // Connection is intentionally not enforced here so that `--help` works; each
  // command fails individually if it needs a connection that is not present.
  fileBrowserCommand_setup(program);
  contextCommand_setup(program);
  pathCommand_setup(program);
  manCommand_setup(program);
  chefsCommand_setup(program);

  const pacsServerHandler: PACSServerGroupHandler = new PACSServerGroupHandler();
  pacsServerHandler.pacsServerCommand_setup(program);
  const pacsQueryHandler: PACSQueryGroupHandler = new PACSQueryGroupHandler();
  pacsQueryHandler.pacsQueryCommand_setup(program);
  const pacsRetrieveHandler: PACSRetrieveGroupHandler =
    new PACSRetrieveGroupHandler();
  pacsRetrieveHandler.pacsRetrieveCommand_setup(program);
  await inodeCommand_setup(program);

  const pluginGroupHandler: PluginGroupHandler = new PluginGroupHandler();
  pluginGroupHandler.pluginGroupCommand_setup(program);

  const pluginMetaGroupHandler: PluginMetaGroupHandler =
    new PluginMetaGroupHandler();
  pluginMetaGroupHandler.pluginMetaGroupCommand_setup(program);

  const feedGroupHandler: FeedGroupHandler = new FeedGroupHandler();
  feedGroupHandler.feedGroupCommand_setup(program);

  const feedMemberHandler: FeedMemberHandler = new FeedMemberHandler();
  feedMemberHandler.feedCommand_setup(program);

  const pluginMemberHandler: PluginMemberHandler = new PluginMemberHandler();
  pluginMemberHandler.pluginCommand_setup(program);

  // File-group and plugin-context commands register with no ChRIS context: each
  // handler resolves its context lazily, only when one of its actions runs. This
  // keeps setup free of network work, so an unrelated command (or a directory
  // that is not a ChRIS folder) pays no file-context cost and produces no
  // context-init noise.
  for (const assetName of ["files", "links", "dirs"]) {
    FileGroupHandler.handler_create(assetName).fileGroupCommand_setup(program);
  }
  for (const assetName of ["computesofplugin", "instancesofplugin", "parametersofplugin"]) {
    PluginContextGroupHandler.handler_create(assetName).pluginContextGroupCommand_setup(program);
  }
}

/**
 * The set of top-level chili command names. Builds a fresh program and registers
 * every handler — now a cheap, network-free operation — then reads the
 * registered command names. A host (the brasa engine) uses this to decide
 * whether an unknown chell command is worth delegating to chili at all.
 *
 * @returns The registered top-level command names.
 */
export async function commandNames_get(): Promise<Set<string>> {
  const program: Command = new Command();
  connectCommand_setup(program);
  await handlers_initialize(program);
  return new Set(program.commands.map((cmd: Command): string => cmd.name()));
}

/**
 * Extracts a leading `key=value` context string from an argv array.
 *
 * @param args - An argv array shaped like `process.argv` (exec, script, ...).
 * @returns A tuple of the context string (if any) and argv with it removed.
 */
function context_parse(args: string[]): [string | undefined, string[]] {
  for (let i = 2; i < args.length; i++) {
    const arg: string = args[i];
    if (arg.includes("=") && !arg.startsWith("-")) {
      const context: string = arg;
      const newArgs: string[] = [...args.slice(0, i), ...args.slice(i + 1)];
      return [context, newArgs];
    }
  }
  return [undefined, args];
}

/**
 * chili's own version, from its package.json (one level above dist/), so
 * `chili --version` says what is installed rather than a number written by
 * hand once (it said 1.0.1 from 3.x on).
 *
 * @returns The version, or `unknown` when the manifest cannot be read.
 */
export function chiliVersion_read(): string {
  try {
    const manifest = createRequire(import.meta.url)("../package.json") as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Executes a single chili command in the current process.
 *
 * Builds a fresh Commander program (so repeated calls do not share parser
 * state), wires all command handlers, and parses the supplied arguments. Help,
 * version and usage errors are handled gracefully (Commander's message is
 * already written) instead of terminating the process; genuine errors thrown by
 * a command action propagate to the caller.
 *
 * @param argv - The chili arguments, e.g. `["feeds", "list", "-s"]` (without
 *   the leading `node`/script entries).
 */
export async function run(argv: string[]): Promise<void> {
  const nodeStorageProvider: NodeStorageProvider = new NodeStorageProvider();
  const connection = await chrisConnection_init(nodeStorageProvider);

  // Commander's default parsing expects argv[0]/argv[1] to be exec/script.
  let fullArgv: string[] = ["node", "chili", ...argv];
  const [context, newArgs] = context_parse(fullArgv);
  if (context) {
    const contextSetSuccess: boolean = await connection.context_set(context);
    if (!contextSetSuccess) {
      chiliErrLog("Failed to set context.");
      process.exitCode = 1;
      return;
    }
    fullArgv = newArgs;
  }

  const program: Command = new Command();
  program
    .name("chili")
    .description("ChILI handles Intelligent Line Interactions")
    .version(chiliVersion_read())
    .option("-v, --verbose", "enable verbose output")
    .option("-c, --config <path>", "path to config file")
    .option("-s, --nosplash", "disable splash screen")
    .exitOverride();

  connectCommand_setup(program);
  await handlers_initialize(program);

  try {
    // --version is answered while the options are read, before any command:
    // its exit must be caught here too, or `chili --version` printed the
    // version and then a CommanderError's stack.
    program.parseOptions(fullArgv);
    const options = program.opts();
    if (!options.nosplash) {
      chiliLog(figlet.textSync("ChILI"));
      chiliLog("ChILI handles Intelligent Line Interactions");
    }
    await program.parseAsync(fullArgv);
  } catch (err: unknown) {
    // Under exitOverride, --help/--version/usage errors throw a CommanderError
    // whose message Commander has already written. Swallow these so the host
    // (e.g. a chell REPL) is not torn down; record nonzero status for the CLI.
    if (err instanceof CommanderError) {
      if (err.exitCode !== 0) process.exitCode = err.exitCode;
      return;
    }
    throw err;
  }
}

/**
 * Executes a single chili command with its output captured instead of printed.
 *
 * Runs {@link run} inside {@link chili_capture}, so everything the command
 * would have written to the output and error channels is collected and
 * returned. This is how an in-process host (the brasa engine) drives chili
 * headless and carries the result in an envelope, with no console monkeypatch.
 *
 * @param argv - The chili arguments, e.g. `["feeds", "list", "-s"]`.
 * @returns The captured output and error text.
 */
export async function run_capture(argv: string[]): Promise<ChiliCaptured> {
  const before: typeof process.exitCode = process.exitCode;
  try {
    return await chili_capture((): Promise<void> => run(argv));
  } finally {
    process.exitCode = before;
  }
}
