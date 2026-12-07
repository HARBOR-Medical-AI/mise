/**
 * @file Commander setup for inode-level filesystem commands.
 *
 * @module
 */

import { Command } from "commander";
import { FileGroupHandler, FileMemberHandler } from "./fileGroupHandler.js";
import { chiliErrLog } from "../screen/output.js";

/**
 * Sets up the 'inode' command for interacting with ChRIS filesystem resources.
 *
 * @param program - The Commander.js program instance.
 */
export async function inodeCommand_setup(program: Command): Promise<void> {
  const inodeCommand: Command = program
    .command("inode <path>")
    .description("Interact with ChRIS filesystem resources at a specific path")
    .action(async (path: string, options: Record<string, unknown>, command: Command) => {
      const args: string[] = command.args.slice(1);
      const subcommand: string = args[0];

      if (subcommand === "files") {
        const fileGroupHandler: FileGroupHandler = FileGroupHandler.handler_create("files", path);
        const filesProgram: Command = new Command().exitOverride();
        fileGroupHandler.fileGroupCommand_setup(filesProgram);
        await filesProgram.parseAsync(args);
      } else if (subcommand === "file") {
        const fileMemberHandler: FileMemberHandler = await FileMemberHandler.handler_create(path);
        const fileProgram: Command = new Command().exitOverride();
        fileMemberHandler.fileMemberCommand_setup(fileProgram);
        await fileProgram.parseAsync(args);
      } else {
        chiliErrLog("Usage: chili inode <path> <files|file> [options]");
        command.help();
      }
    });
}
